"""Video Translator — web server.

Run:  .venv/bin/python app.py        (PORT env, default 8611)
UI:   http://localhost:8611/
API:  POST /api/jobs {url, mode: subs|dub|both, voice_style}
      GET  /api/jobs/<id>            job state + step list
      GET  /api/jobs/<id>/download   finished .mp4
      GET  /api/voices               voice styles (build 200)
"""
import hashlib
import json
import math
import os
import re
import secrets
import shutil
import signal
import tempfile
import threading
import time
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

from flask import (Flask, Response, jsonify, request, send_file,
                   send_from_directory)

# CA patch must land before edge_tts/aiohttp are imported anywhere
from pipeline.common import ensure_system_ca

ensure_system_ca()

from pipeline import accounts
from pipeline import download as dl_mod
from pipeline import envfile
from pipeline import gemini_translate as gt_mod
from pipeline import fx as fx_mod
from pipeline import pasteback as pb_mod
from pipeline import srtdub as sd_mod
from pipeline import run_job, tts
from pipeline.common import (encode_threads, job_context, probe_duration,
                             run as sh, set_active_jobs_provider,
                             terminate_job_processes)

ROOT = Path(__file__).resolve().parent
JOBS_DIR = ROOT / "jobs"
JOBS_DIR.mkdir(exist_ok=True)
PREVIEWS_DIR = ROOT / "previews"
PREVIEWS_DIR.mkdir(exist_ok=True)
UPLOADS_DIR = ROOT / "uploads"
UPLOADS_DIR.mkdir(exist_ok=True)
# Build 298: top-up proof screenshots live here (the topups
# table's proof column holds the bare filename — the backup
# pass already copies this dir, build 275).
TOPUPS_DIR = ROOT / "topups"
TOPUPS_DIR.mkdir(exist_ok=True)

# Build 298 customer pricing (owner-set): 1 credit = 5 kyat,
# a customer dub costs 40 credits per started minute
# (200 kyat/min). Packages carry a small bonus over the
# straight kyat/5 rate.
CREDIT_KYAT = 5
DUB_CREDITS_PER_MIN = 40
TOPUP_PACKAGES = [
    {"kyat": 5000, "credits": 1000},
    {"kyat": 10000, "credits": 2100},
    {"kyat": 25000, "credits": 5500},
    {"kyat": 50000, "credits": 11500},
]
_REG_ATTEMPTS = {}  # client ip -> [register attempt stamps]

app = Flask(__name__, static_folder=None)
# Build 193: the single source of truth for the running build. The
# page's footer tag (static/index.html #buildTag) must carry the
# same string — proof193 asserts they are equal — and the page
# polls /api/version so a device still showing an older shell
# reloads itself once instead of sitting on a stale build.
# Build 286: deploy-only fix — apply-update.sh decides updates
# from an applied-sha marker instead of the git-pull delta (a
# shared-clone pull had stranded an update); this bump carries
# the build-285 LegendDub rebrand live.
# Build 287: premium redesign — a LegendDub gold-on-navy skin
# (a second <style> block in static/index.html) plus a CSS-only
# button hierarchy/placement pass. Visual layer only: no
# behaviour, string or handler changes.
# Build 288: skin contrast fix — the 287 gold-primary rule
# recoloured every <button> dark, leaving unselected chips
# and other navy-surface controls with dark text on navy;
# corrective rules inside the same skin block restore light
# text on dark surfaces (dark text only on gold now).
# Build 298: the customer layer is restored (owner-approved
# 2026-12-19) — registration, credit packages + top-ups with
# admin approval, and customer jobs auto-translated server-
# side (pipeline/gemini_translate.py) at 40 credits per
# started minute, charged only on success. Admin jobs keep
# the build-297 paste-back park, uncharged.
BUILD_TAG = "build 298"
JOBS = {}  # id -> dict (also persisted to jobs/<id>/job.json)

STEP_LABELS = {
    "download": "ဗီဒီယို ဒေါင်းလုပ်",
    "transcribe": "စကားသံကို စာသားထုတ်",
    "translate": "မြန်မာ ဘာသာပြန်",
    # Build 294: the Admin-only paste-back mode's own step — the
    # human translation wait (AI chat), replacing the API
    # translate step; the job parks here until the admin pastes.
    "pasteback": "ကိုယ်တိုင် ဘာသာပြန် (paste-back)",
    # Build 296: the Admin-only SRT direct-dub mode's own step
    # — the SRT file is parsed into segments at creation (no
    # download, no transcribe, no translate); the step is done
    # before the job is even queued.
    "srtdub": "SRT မှ မြန်မာ စာသားယူ",
    "tts": "မြန်မာ အသံထုတ်",
    "retime": "အချိန်ကိုက် ညှိ (လိုရင် ဖရိမ်ရပ်)",
    "finalize": "စာတန်းထိုး (ရုပ်ရှင်ပုံစံ) + Logo/Blur + ဗီဒီယို ပေါင်းစပ်",
}

# Build 294: the Admin-only paste-back mode's steps — the API
# translate step is replaced by the human paste-back wait; the
# rest (download, transcribe, TTS, retime, finalize) is the
# unchanged dub pipeline in mode "both".
PASTEBACK_STEPS = ["download", "transcribe", "pasteback",
                   "tts", "retime", "finalize"]

# Build 296: the Admin-only SRT direct-dub mode's steps — the
# SRT is parsed into segments at creation (no download, no
# transcribe, no translate step at all), then the unchanged
# phase-2 dub pipeline in mode "both" (TTS, retime, finalize).
SRTDUB_STEPS = ["srtdub", "tts", "retime", "finalize"]


# ---------- durable job state (build 204, audit V10 + V09) ----------
# _save used to truncate job.json in place, unlocked, while three
# writer classes (worker progress, the 45 s heartbeat, route
# handlers) raced on it: readers routinely parsed a half-written
# file — _all_jobs silently skipped the job (it vanished from the
# UI) and _load_job 500'd. Now each job's saves serialise on a
# per-job lock and land via a unique temp file in the same
# directory + os.replace (the envfile.py build-192 pattern), so a
# reader sees the old snapshot or the new one, never a torn one.
# The tombstone set is the V09 half: once a job's files are
# cleaned up, a late save from a still-unwinding worker must not
# resurrect job.json (and the job) behind the cleanup.
_SAVE_LOCKS = {}
_SAVE_LOCKS_GUARD = threading.Lock()
_DELETED_JOBS = {}  # jid -> True, insertion-ordered; capped below
_DELETED_CAP = 4096


def _save_lock(jid):
    with _SAVE_LOCKS_GUARD:
        lk = _SAVE_LOCKS.get(jid)
        if lk is None:
            lk = _SAVE_LOCKS[jid] = threading.Lock()
        return lk


def _tombstone(jid):
    """Mark a job deleted: future _save calls for it no-op.
    Called at the TOP of _cleanup_job, before any file is removed,
    so the check-then-write window in _save stays closed."""
    _DELETED_JOBS[jid] = True
    while len(_DELETED_JOBS) > _DELETED_CAP:
        _DELETED_JOBS.pop(next(iter(_DELETED_JOBS)), None)


def _tombstoned(jid):
    return jid in _DELETED_JOBS


def _save(job):
    jid = job["id"]
    if _tombstoned(jid):
        return
    with _save_lock(jid):
        # Re-check under the lock: cleanup tombstones first and
        # then drains this lock, so a save that was queued behind
        # an in-flight cleanup still lands nowhere.
        if _tombstoned(jid):
            return
        data = json.dumps(job, ensure_ascii=False, indent=2)
        d = JOBS_DIR / jid
        d.mkdir(parents=True, exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=str(d), prefix=".job-",
                                   suffix=".tmp")
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as f:
                f.write(data)
            os.replace(tmp, d / "job.json")
        except BaseException:
            try:
                os.unlink(tmp)
            except OSError:
                pass
            raise


class JobCancelled(Exception):
    """Raised inside a worker when the user asked to stop the job."""


# ---------- build 246: graceful shutdown ----------
# A deploy restart (SIGTERM from systemd) must never kill a job
# mid-stage with no trace: the handler below only SETS a flag.
# Workers notice it at the next progress mark (between stages),
# stop WITHOUT failing or charging, and leave the job "running"
# on disk — the startup recovery then resumes it from its first
# incomplete stage. A reaper thread gives running workers a
# bounded grace window to reach that clean stop before the
# process exits, so systemd's restart proceeds promptly instead
# of waiting for its SIGKILL timeout.
_SHUTDOWN = {"requested": False}


class _ShutdownInterrupt(Exception):
    """Raised inside a worker when a shutdown was requested —
    deliberately NOT a JobCancelled: the job is not cancelled,
    it is parked on disk for resume after the restart."""


def _on_sigterm(signum, frame):
    _SHUTDOWN["requested"] = True


def _shutdown_reaper():
    while not _SHUTDOWN["requested"]:
        time.sleep(0.5)
    deadline = time.time() + 75
    while time.time() < deadline:
        if not any(t.is_alive() for t in list(_WORKER_THREADS)):
            break
        time.sleep(0.5)
    os._exit(0)


def _install_shutdown_hook():
    """Production only: serve.py imports this module with
    TRANSLATOR_APP_DIR set (a plain `python app.py` run counts
    too). Proof harnesses import the module with neither, so the
    hook stays inert there and they drive _SHUTDOWN directly."""
    if not (os.environ.get("TRANSLATOR_APP_DIR")
            or __name__ == "__main__"):
        return
    try:
        signal.signal(signal.SIGTERM, _on_sigterm)
    except Exception:
        return
    threading.Thread(target=_shutdown_reaper, daemon=True,
                     name="shutdown-reaper").start()


def _shutdown_stop(job):
    """A worker's clean stop on shutdown: settle the active-time
    span, persist the job exactly as it stands (status stays
    "running", nothing failed) and return — startup recovery
    resumes it after the restart."""
    try:
        _timing_close(job)
    except Exception:
        pass
    job.pop("_run_t0", None)
    try:
        _save(job)
    except Exception:
        pass


# ---------- per-stage job timings (build 213) ----------
# The owner wants to SEE which pipeline stage eats the time
# before deciding on any hardware purchase. Raw marks have
# lived in job["phase_s"] since build 171 (run_job measures
# download / transcribe / tts / retime / finalize
# and the dispatcher stamps the queue wait); build 213 folds
# them into one canonical job["timings"] dict — per-stage
# seconds, queue_s, and an accumulated active-processing
# total_s — shown on the job's own progress/done views and
# averaged for the owner in the Admin panel. Presentation
# only: nothing here feeds a gate or a decision
# inside a worker.

_TIMING_STAGES = ("download", "transcribe", "translate",
                  "script", "tts", "render")


def _fold_timing(job, key, secs):
    """Fold one raw phase mark into job["timings"]. retime +
    finalize are ONE presentation stage ("render": retime,
    fx/blur, subtitle burn and the encode are a single
    customer-visible step), recomputed from both phase_s
    parts so a mid-render fold never drops the retime half;
    the dispatcher's queue wait becomes queue_s."""
    if key == "transcribe_engine":
        # Build 259: a label, not a duration — the engine that
        # produced this job's transcript (groq / local-fallback
        # / local), carried in phase_s by run_job from
        # transcribe_report.json. Stored beside the seconds;
        # the Admin averages iterate fixed numeric keys only
        # and never see it.
        if isinstance(secs, str) and secs:
            job.setdefault("timings", {})["transcribe_engine"] = secs
        return
    try:
        secs = round(float(secs), 1)
    except (TypeError, ValueError):
        return
    t = job.setdefault("timings", {})
    if key in _TIMING_STAGES:
        t[key] = secs
    elif key in ("retime", "finalize"):
        ph = job.get("phase_s") or {}
        t["render"] = round(sum(
            float(ph[k]) for k in ("retime", "finalize")
            if isinstance(ph.get(k), (int, float))), 1)
    elif key == "queue_wait":
        t["queue_s"] = secs


def _timings_of(job):
    """The job's timings for display/aggregation: the
    canonical dict when the job has one, else derived
    read-only from a pre-213 job's phase_s marks (stage keys
    + queue only — a legacy total is never fabricated)."""
    t = job.get("timings")
    if t:
        return t
    ph = job.get("phase_s") or {}
    if not ph:
        return {}
    out = {}
    for k in _TIMING_STAGES:
        if isinstance(ph.get(k), (int, float)):
            out[k] = ph[k]
    parts = [ph[k] for k in ("retime", "finalize")
             if isinstance(ph.get(k), (int, float))]
    if parts:
        out["render"] = round(sum(parts), 1)
    if isinstance(ph.get("queue_wait"), (int, float)):
        out["queue_s"] = ph["queue_wait"]
    elif isinstance(job.get("queue_wait_s"), (int, float)):
        out["queue_s"] = job["queue_wait_s"]
    return out


def _timing_start(job):
    """Stamp the start of a worker's active-processing span
    (monotonic — immune to wall-clock jumps)."""
    job["_run_t0"] = time.monotonic()


def _timing_close(job):
    """Close the active span into timings["total_s"],
    ACCUMULATED across a job's workers: a job's human
    review park between phase 1 and phase 2 is not machine
    time and must not inflate the hardware-decision number."""
    t0 = job.pop("_run_t0", None)
    if t0 is None:
        return
    try:
        secs = round(time.monotonic() - float(t0), 1)
    except (TypeError, ValueError):
        return
    t = job.setdefault("timings", {})
    t["total_s"] = round(float(t.get("total_s") or 0) + secs, 1)


def _progress_fn(job):
    starts = {}

    def progress(step, state, note="", phase_s=None):
        if job.get("cancel_requested"):
            raise JobCancelled()
        if _SHUTDOWN["requested"]:
            # Build 246: a deploy restart is not a cancellation —
            # stop at this stage boundary and let startup
            # recovery resume the job afterwards.
            raise _ShutdownInterrupt()
        job["updated_at"] = time.time()
        for s in job["steps"]:
            if s["key"] == step:
                s["state"] = state
                if note:
                    s["note"] = note
        job["current"] = step
        if phase_s:
            # Build 171: per-phase seconds measured in run_job
            # — kept on the job (and in job.json) so a slow job
            # can be diagnosed phase by phase. Build 213: the
            # same marks fold into the canonical timings dict
            # the UI + Admin averages read.
            try:
                job.setdefault("phase_s", {}).update(phase_s)
                for k, v in phase_s.items():
                    _fold_timing(job, k, v)
            except Exception:
                pass
            starts.pop(step, None)
        elif state == "running":
            # Build 213: a step announced directly through
            # progress() — which has no run_job marks — is
            # timed here, from its own running/done pair.
            starts[step] = time.monotonic()
        elif state == "done" and step in starts:
            secs = round(time.monotonic() - starts.pop(step), 1)
            try:
                job.setdefault("phase_s", {})[step] = secs
                _fold_timing(job, step, secs)
            except Exception:
                pass
        _save(job)
    return progress


def _heartbeat(job):
    """Keep updated_at (and the on-disk copy) fresh while a worker is
    alive, so stale-job detection — here and in the launcher gate — can
    tell a genuinely running job from a wedged one."""
    while job.get("status") in ("queued", "running") \
            and not job.get("cancel_requested") \
            and not _SHUTDOWN["requested"]:
        job["updated_at"] = time.time()
        try:
            _save(job)
        except Exception:
            pass
        time.sleep(45)


# ---------- auto-cleanup: no job data stays on the server ----------
# Build 215 (owner order 2026-11-16): ONE retention rule for every
# job — 24 hours after a job reaches a FINISHED state (done, error
# or cancelled) its whole folder is deleted: source (downloaded or
# uploaded), intermediates, output video/audio AND the text records
# (job.json with its script / segments / translations). Nothing
# job-related remains. Accounts, the credits ledger, top-ups and
# settings are not job data and are never touched here. Queued /
# running jobs and parked review states (waiting_review /
# waiting_translation) are not finished states and are never reaped.
#
# Build 275 (owner-approved hidden-problem batch): the rule
# SPLITS in two. The MEDIA still goes at 24 h (source,
# intermediates, outputs, segment/script files, previews —
# everything heavy), but the RECORD (job.json: id, owner, mode,
# status, timings) is kept for 30 days, so the job
# history outlives the files; at 30 days
# _cleanup_job purges the record in full, exactly as the old
# single rule did at 24 h. The credits ledger lives in
# users.db, not in job data, and is never pruned by any of
# this. A user-initiated delete (DELETE /api/jobs/<jid>) and a
# cancel still remove everything at once, as before.
CLEANUP_DELAY = 24 * 3600
RECORD_RETENTION = 30 * 24 * 3600
CLEANUP_TIMERS = {}


def _job_retention(job):
    """The MEDIA window (build 215's 24h rule, kept verbatim):
    every finished job, web or bot, done, error or cancelled,
    keeps its files exactly CLEANUP_DELAY after it finished.
    Build 275: at that point only the media is stripped —
    the record's own window is _job_record_retention."""
    return CLEANUP_DELAY


def _job_record_retention(job):
    """Build 275: the RECORD window — a finished job's
    job.json (metadata only, media already stripped) is kept
    exactly RECORD_RETENTION after it finished, then purged
    in full by _cleanup_job."""
    return RECORD_RETENTION


def _arm_retention(job, now=None):
    """Build 275: arm the job's NEXT retention event from its
    finish time — the media strip (_strip_job_media) at the
    24 h window while the media is still here, the full purge
    (_cleanup_job) at the 30-day window once it is gone. An
    event already due fires on a near-zero timer (callers —
    the finish paths, the disk scan — must not block on file
    IO). Sets cleanup_at to the armed event's time, the value
    the job card counts down to."""
    jid = job["id"]
    if now is None:
        now = time.time()
    ref = float(job.get("finished_at") or job.get("created_at")
                or now)
    if job.get("media_gone"):
        delay = _job_record_retention(job) - (now - ref)
        target = _cleanup_job
    else:
        delay = _job_retention(job) - (now - ref)
        target = _strip_job_media
    job["cleanup_at"] = now + max(delay, 0.0)
    t = threading.Timer(max(delay, 0.05), target, args=(jid,))
    t.daemon = True
    t.start()
    CLEANUP_TIMERS[jid] = t


def _schedule_cleanup(job):
    jid = job["id"]
    old = CLEANUP_TIMERS.pop(jid, None)
    if old:
        old.cancel()
    _arm_retention(job)


# ---------- Job queue (build 180) ----------

_JOB_QUEUE = []   # (jid, kind) FIFO for the dispatcher; kind "main" or "rerun"
MAX_CONCURRENT_JOBS = 4  # build 180: four heavy jobs at once (YTA 3, 4 cores)
















def _backup_loop():
    """Daily snapshot of the money/identity data (users.db, keys,
    recipients) — 14 days kept, private perms. Same-host protection
    against corruption; off-host copies come with the launch setup."""
    time.sleep(90)
    names = ["users.db", ".env", ".tg_recipients.json",
             ".translate_good", ".tg_daily.json"]
    while True:
        try:
            # Build 204 (audit V11): the periodic re-run of the
            # disk recovery pass (its operative run is at startup;
            # in a single-process app disk-only jobs can only
            # appear across a restart, so this is a safety net —
            # and it keeps the dormant sweep below seeing every
            # job that exists, exactly as the old disk-scanning
            # _all_jobs did).
            _scan_disk_jobs()
        except Exception:
            pass
        try:
            dest = ROOT / "backups" / time.strftime("%Y-%m-%d")
            dest.mkdir(parents=True, exist_ok=True)
            try:
                os.chmod(ROOT / "backups", 0o700)
            except Exception:
                pass
            for n in names:
                src = ROOT / n
                if src.exists():
                    shutil.copy2(src, dest / n)
            # users.db again — this time CONSISTENTLY: a live copy2
            # of a SQLite file mid-write can capture a torn page.
            # The backup API snapshots through SQLite itself
            # (audit B4); this copy is the one to restore from.
            try:
                import sqlite3 as _sq
                _c1 = _sq.connect(str(ROOT / "users.db"))
                _c2 = _sq.connect(str(dest / "users.db.consistent"))
                _c1.backup(_c2)
                _c2.close()
                _c1.close()
            except Exception:
                pass
            # Payment proof screenshots + the payment QR are money
            # evidence too — they were not backed up at all (B4).
            if (ROOT / "topups").is_dir():
                shutil.copytree(ROOT / "topups", dest / "topups",
                                dirs_exist_ok=True)
            if (ROOT / "payqr.png").exists():
                shutil.copy2(ROOT / "payqr.png", dest / "payqr.png")
            days = sorted(p.name for p in (ROOT / "backups").iterdir()
                          if p.is_dir())
            for old in days[:-14]:
                shutil.rmtree(ROOT / "backups" / old, ignore_errors=True)
            # Dormant-account sweep (owner rule): accounts with no
            # login for 60 days, zero credits and no jobs ever are
            # deleted (archived in deleted_users). Admin accounts,
            # credit holders and anyone who ever ran a job are
            # untouchable here.
            active = {j.get("user_id") for j in _all_jobs()
                      if j.get("user_id")}
            for u in accounts.dormant_users(60, active):
                accounts.delete_user(u["id"], why="dormant60")
        except Exception:
            pass
        time.sleep(24 * 3600)


def _any_active_worker():
    return _active_worker_count() > 0


def _active_worker_count():
    """Jobs whose worker thread is actually running right now.
    Queued jobs waiting for a slot do NOT count — worker_started is
    only set by the dispatcher at the moment a worker launches."""
    return sum(1 for j in list(JOBS.values())
               if j.get("worker_started")
               and j.get("status") in ("queued", "running"))


# Build 198: the pipeline's adaptive encode-thread helper reads
# its active-job count from here — a libx264 encode built while
# one job runs alone gets 4 threads; with 2+ active jobs every
# encode is back to the build-193 cap of 2.
set_active_jobs_provider(_active_worker_count)


def _enqueue_job(job, kind="main"):
    """Park a job for the dispatcher (build 180). Submissions are
    never refused for concurrency: they wait here, in order, until
    one of the MAX_CONCURRENT_JOBS worker slots frees up.
    Build 186 (audit fix #7): the enqueue instant is stamped so
    the dispatcher can record how long the job actually waited."""
    job["enqueued_at"] = time.time()
    # Build 246: persist WHICH worker owns this job — after a
    # restart the in-memory queue is gone, and startup recovery
    # re-queues the job under this kind.
    job["worker_kind"] = kind
    try:
        _save(job)
    except Exception:
        pass
    _JOB_QUEUE.append((job["id"], kind))


def _tg_shrink_for_send(out, dest, budget=47_000_000):
    """Re-encode an oversized output so the bot can send it: fit into
    a 480p-class box and cap the bitrate so the file lands under
    `budget` bytes for its duration. Returns dest on success (and the
    file really is under the bot cap), else None."""
    from pipeline import telegram_send as tg
    try:
        dur = probe_duration(out)
        if dur <= 0:
            return None
        from pipeline.common import probe_streams
        vw = vh = None
        for s in probe_streams(out):
            if s.get("codec_type") == "video":
                vw, vh = int(s["width"]), int(s["height"])
                break
        if not vw:
            return None
        # 480p-class box, orientation-aware, exact dims computed here:
        # expression sizes AND force_original_aspect_ratio both make
        # this ffmpeg build's filter setup fail, plain scale=W:H works.
        box_w, box_h = (854, 480) if vw >= vh else (480, 854)
        k = min(box_w / vw, box_h / vh, 1.0)
        tw = max(2, int(vw * k) // 2 * 2)
        th = max(2, int(vh * k) // 2 * 2)
        vf = f"scale={tw}:{th}"
        total_k = budget * 8 / dur / 1000.0 * 0.94
        video_k = int(max(220, total_k - 96))
        # Build 193 capped this encode's CPU ("-threads 2") so a
        # small-copy/shrink pass cannot starve the web server
        # sharing the box (same cap in retime/burn/fx). Build 198:
        # the cap is adaptive (common.encode_threads) — 4 threads
        # when no other job is active, still 2 with 2+ active.
        sh(["ffmpeg", "-y", "-v", "error", "-i", str(out), "-vf", vf,
            "-c:v", "libx264", "-preset", "ultrafast", "-crf", "26",
            "-maxrate", f"{video_k}k", "-bufsize", f"{2 * video_k}k",
            "-c:a", "aac", "-b:a", "96k",
            "-threads", str(encode_threads()),
            str(dest)], timeout=1800)
        if dest.exists() and dest.stat().st_size <= tg.MAX_BYTES:
            return dest
    except Exception:
        pass
    return None


def _small_budget(dur):
    """Byte budget for a job's compact download copy: ~1 Mbit/s of
    video (~7.5 MB per minute) — several times smaller than the HD
    master, so a phone download finishes in a fraction of the time,
    while staying watchable. Floored so very short clips still get
    reasonable quality; capped at the Telegram shrink's budget."""
    if not dur or dur <= 0:
        return 8_000_000
    return max(2_500_000, min(47_000_000, int(dur * 125_000)))


def _ensure_small_copy(job):
    """Build 179: a finished job's compact copy, output_small.mp4,
    made with the Telegram shrink's exact recipe (480p-class box,
    x264 ultrafast/crf 26, duration-capped bitrate, AAC 96k) but
    budgeted for download speed instead of the bot's 50 MB cap.
    The done-state's main download button serves this copy; the
    full master stays one tap away (?v=full). Lives in the job
    dir, so the single 24h retention rule (a whole-dir delete)
    covers it — no orphans.

    Build 198: LAZY — nothing calls this at finish time any more
    (build 186 already had it off the _finish path, in a
    background thread; now it is not made at all until asked).
    The only caller is _small_on_demand, on the first ?v=small
    download/stream request. Every exit that produces NO copy
    stamps job["small_na"] so later taps serve the full master
    immediately instead of re-running a doomed encode; _finish
    clears the stamp for a fresh render. Failure is non-fatal,
    exactly as before: the full file always remains downloadable."""
    jdir = JOBS_DIR / job["id"]
    out = jdir / "output.mp4"
    small = jdir / "output_small.mp4"
    try:
        job.pop("small", None)
        if not out.exists():
            job["small_na"] = True
            return
        full_size = out.stat().st_size
        job["output_size"] = full_size
        if small.exists():
            small.unlink()
        got = _tg_shrink_for_send(
            out, small, budget=_small_budget(probe_duration(out)))
        if not got or not small.exists():
            job["small_na"] = True
            return
        ssize = small.stat().st_size
        # A "compact" copy that barely shrinks the master (short or
        # low-res sources) is pointless weight: drop it; the route
        # then serves the full download for this job's taps.
        if ssize >= full_size * 0.9:
            small.unlink(missing_ok=True)
            job["small_na"] = True
            return
        w = h = None
        from pipeline.common import probe_streams
        for s in probe_streams(small):
            if s.get("codec_type") == "video":
                w, h = int(s["width"]), int(s["height"])
                break
        job["small"] = {"size": ssize, "w": w, "h": h}
        job.pop("small_na", None)
    except Exception:
        job["small_na"] = True
        try:
            small.unlink(missing_ok=True)
        except Exception:
            pass


_SMALL_LOCKS = {}
_SMALL_LOCKS_GUARD = threading.Lock()


def _small_lock(jid):
    with _SMALL_LOCKS_GUARD:
        return _SMALL_LOCKS.setdefault(jid, threading.Lock())


def _small_on_demand(jid):
    """Build 198: generate the compact copy on FIRST demand (the
    ?v=small download/stream routes), synchronously under the
    per-job lock — the copy is a 480p ultrafast encode, seconds
    even for a long video, and the lock means concurrent first
    taps share ONE generation instead of racing two encodes.
    Never raises: any failure leaves the job stamped small_na
    and the routes fall back to the full master, so the main
    download can never be broken by the copy. The generation's
    seconds are recorded in the job's timings, as the build-186
    background thread recorded them."""
    job = JOBS.get(jid)
    if job is None or job.get("status") != "done" \
            or job.get("small_na"):
        return
    with _small_lock(jid):
        small = JOBS_DIR / jid / "output_small.mp4"
        if small.exists() or job.get("small_na"):
            return
        t0 = time.time()
        try:
            _ensure_small_copy(job)
        except Exception:
            job["small_na"] = True
        try:
            secs = round(time.time() - t0, 1)
            job["small_copy_s"] = secs
            job.setdefault("phase_s", {})["small_copy"] = secs
        except Exception:
            pass
        # Guarded save, as the old background thread did: the job
        # dir may have been reaped meanwhile (24h retention) —
        # never resurrect a deleted job.
        try:
            if (JOBS_DIR / jid).exists() and JOBS.get(jid) is job:
                _save(job)
        except Exception:
            pass


def _deliver_video_core(job, chat_id, record, cap_full, cap_shrunk,
                        notify_failure):
    """The Telegram delivery itself — one implementation shared by
    bot jobs (_tg_deliver_async) and web-job auto-send (build 188,
    _web_tg_autosend), so the rules can never drift apart:

    * LOCAL Bot API (build 184): the full file goes as-is up to
      the local 2 GB-class cap; if that send fails for any reason,
      the cloud behaviour below takes over, so a broken local
      server can never strand a finished video.
    * Cloud: a file up to the 50 MB bot cap goes directly; a
      larger one goes as a 480p-class compact copy made by
      _tg_shrink_for_send, plus a message pointing at the
      full-quality file in the web app.

    `record(d)` stores each state dict under the caller's own job
    key (the caller merges in its "to"). With notify_failure (bot
    jobs) the chat also gets a plain message when the video cannot
    be sent at all — for a bot customer the chat is the only place
    they would look. Web auto-send passes False: that customer is
    already looking at the web app, so a failure is only recorded
    on the job (and the manual ✉️ button stays available)."""
    from pipeline import telegram_send as tg
    out = JOBS_DIR / job["id"] / "output.mp4"
    try:
        if not out.exists():
            return
        size = out.stat().st_size
        if tg.is_local() and tg.MAX_BYTES < size <= tg.LOCAL_MAX_BYTES:
            try:
                record({"state": "sending"})
                _save(job)
                tg.send_video(chat_id, out, caption=cap_full)
                record({"state": "sent", "direct": True})
                _save(job)
                return
            except Exception:
                pass  # compact copy + web link below, as on cloud
        if size > tg.MAX_BYTES:
            small = _tg_shrink_for_send(
                out, out.with_name("output_tg.mp4"))
            if small:
                record({"state": "sending"})
                _save(job)
                tg.send_video(chat_id, small, caption=cap_shrunk)
                tg.send_message(
                    chat_id,
                    "🌐 quality အပြည့် ကို ဒီမှာ ယူနိုင်ပါတယ်: "
                    + APP_LINK
                    + "\n(Jobs စာရင်းထဲမှာ ၂၄ နာရီ အတွင်း ယူပေးပါ)")
                record({"state": "sent", "shrunk": True})
            else:
                if notify_failure:
                    tg.send_message(
                        chat_id,
                        f"✅ video ပြီးပါပြီ — ဒါပေမဲ့ ဖိုင် {size / 1e6:.0f}MB "
                        "ဖြစ်နေလို့ Telegram bot ကနေ ပို့လို့ မရပါ (အများဆုံး 50MB ပါ)\n"
                        "🌐 web app မှာ ယူနိုင်ပါတယ်: " + APP_LINK
                        + "\n(Jobs စာရင်းထဲမှာ ၂၄ နာရီ အတွင်း ယူပေးပါ) 🙏")
                record({"state": "failed", "error": "file > 50MB"})
        else:
            record({"state": "sending"})
            _save(job)
            tg.send_video(chat_id, out, caption=cap_full)
            record({"state": "sent"})
    except Exception as e:
        record({"state": "failed", "error": str(e)[:200]})
        if notify_failure:
            # A failed delivery must not be silent: tell the
            # customer where else to get the video (same promise
            # as oversized).
            try:
                tg.send_message(
                    chat_id,
                    "🙏 တောင်းပန်ပါတယ် — video ပို့လို့ အဆင်မပြေ ဖြစ်သွားပါတယ်\n"
                    "🌐 web app မှာ ယူနိုင်ပါတယ်: " + APP_LINK
                    + "\n(Jobs စာရင်းထဲမှာ ၂၄ နာရီ အတွင်း ယူပေးပါ)")
            except Exception:
                pass
    _save(job)


def _tg_deliver_async(job):
    """A bot-submitted job finished: send the video back to its
    chat. Over the bot API's 50 MB cap the user still gets the
    video: a 480p-class compressed copy goes to the chat and the
    full-quality file stays in their web jobs list (bot jobs are
    kept 24h). The delivery itself lives in _deliver_video_core,
    shared with web-job auto-send (build 188)."""
    chat_id = job.get("tg_chat_id")
    if not chat_id:
        return

    def record(d):
        job["tg"] = {**d, "to": job.get("tg_from")}

    def go():
        _deliver_video_core(
            job, chat_id, record,
            cap_full="🎬 မြန်မာ ဘာသာပြန် ဗီဒီယို\n"
                     + (job.get("url") or "")
                     + "\n🙏 ကျေးဇူးတင်ပါတယ်",
            cap_shrunk="🎬 မြန်မာ ဘာသာပြန် ဗီဒီယို\n"
                       "(ဖိုင် ကြီးလို့ Telegram အတွက် ချုံ့ ထားပါတယ် — "
                       "quality အပြည့် ကို web app မှာ ယူနိုင်ပါတယ် 🙏)",
            notify_failure=True)

    threading.Thread(target=go, daemon=True).start()


def _web_tg_autosend(job):
    """Build 188 (owner order 2026-11-15): a finished WEB job is
    delivered to the account's linked Telegram chat automatically
    — "web job ပြီးတာနဲ့ TG ကို အလိုအလျောက် ပို့ပေး" — so the
    customer finds the video in their Telegram without tapping
    the ✉️ button. Same delivery core and rules as bot jobs
    (_deliver_video_core), with a caption naming it as a web job
    result. Boundaries:

    * Bot-origin jobs never come here: job["tg_chat_id"] is the
      origin marker set at bot submission, and _tg_deliver_async
      already delivered those to their chat — a second send
      would be a duplicate.
    * The target is ONLY the account's own linked chat (the
      build-159 rule); no linked chat → nothing happens and the
      web download stands as today.
    * Fires after the done flip, fire-and-forget:
      a failed send is recorded on the job (job["auto_tg"]) and
      can never fail the job; the manual ✉️ button
      remains available.
    * Exactly-once: the job["auto_tg"] record is set and saved
      BEFORE the thread fires, so a re-finish (a review re-render
      calls _finish again) or a restart can never send twice.
    * Build 277 (owner re-order 2026-11-28 — "နှိပ်စရာမလိုဘူး
      အော်တိုပို့", no button, no toggle): the size gate sits
      HERE, before the delivery core. An output over the bot's
      send cap (tg.send_cap() — the local Bot API server's
      2 GB class, the same cap the manual button enforces) can
      never be sent at all, so instead of the core's
      shrink-a-copy fallback the linked chat gets ONE plain
      message: the video is done, it is too big for Telegram,
      take it from the web app within 24 hours. A web user is
      already looking at the app, so a plain message is
      enough here. No output.mp4 → nothing recorded,
      nothing sent — the manual button has nothing to send
      for those either."""
    if job.get("tg_chat_id") or job.get("auto_tg"):
        return
    uid = job.get("user_id")
    if not uid:
        return
    try:
        user = accounts.get_user(uid)
    except Exception:
        return
    chat_id = (user or {}).get("tg_chat_id")
    if not chat_id:
        return
    chat_id = int(chat_id)
    from pipeline import telegram_send as tg
    out = JOBS_DIR / job["id"] / "output.mp4"
    try:
        size = out.stat().st_size if out.exists() else None
    except Exception:
        size = None
    if size is None:
        return  # no output file (edge products): nothing to send
    if size > tg.send_cap():
        # Too big for Telegram at any quality: one text notice
        # instead of a file (or silence). The marker lands
        # BEFORE the thread fires — exactly-once, like the
        # send path below; a failed notice is recorded on the
        # job and can never touch its status.
        job["auto_tg"] = {"state": "too_big", "to": chat_id,
                          "at": time.time()}
        _save(job)

        def notify():
            try:
                tg.send_message(
                    chat_id,
                    "✅ ဗီဒီယို ပြီးပါပြီ — ဒါပေမဲ့ ဖိုင် "
                    f"{size / 1e6:.0f}MB ဖြစ်နေလို့ Telegram ကနေ "
                    "ပို့လို့ မရပါ\n"
                    "🌐 web app မှာ ယူနိုင်ပါတယ်: " + APP_LINK
                    + "\n(Jobs စာရင်းထဲမှာ ၂၄ နာရီ အတွင်း "
                      "ယူပေးပါ) 🙏")
                job["auto_tg"] = {"state": "too_big",
                                  "to": chat_id,
                                  "at": time.time(),
                                  "notified": True}
            except Exception as e:
                job["auto_tg"] = {"state": "failed",
                                  "to": chat_id,
                                  "at": time.time(),
                                  "error": str(e)[:200]}
            _save(job)

        threading.Thread(target=notify, daemon=True).start()
        return
    job["auto_tg"] = {"state": "sending", "to": chat_id}
    _save(job)

    def record(d):
        job["auto_tg"] = {**d, "to": chat_id, "at": time.time()}

    def go():
        _deliver_video_core(
            job, chat_id, record,
            cap_full="🎬 မြန်မာ ဘာသာပြန် ဗီဒီယို "
                     "(web app ကနေ လုပ်ထားတာ)\n"
                     + (job.get("url") or "")
                     + "\n🙏 ကျေးဇူးတင်ပါတယ်",
            cap_shrunk="🎬 မြန်မာ ဘာသာပြန် ဗီဒီယို "
                       "(web app ကနေ လုပ်ထားတာ)\n"
                       "(ဖိုင် ကြီးလို့ Telegram အတွက် ချုံ့ ထားပါတယ် — "
                       "quality အပြည့် ကို web app မှာ ယူနိုင်ပါတယ် 🙏)",
            notify_failure=False)

    threading.Thread(target=go, daemon=True).start()


def _tg_error_async(job):
    chat_id = job.get("tg_chat_id")
    if not chat_id:
        return

    def go():
        try:
            from pipeline import telegram_send as tg
            tg.send_message(chat_id, "🙏 တောင်းပန်ပါတယ် — ဒီ video ကို လုပ်လို့ မရပါ ဖြစ်သွားပါတယ်\nအကြောင်း: "
                            + str(job.get("error") or "")[:300] + "\nlink ကို ပြန်စစ်ပြီး နောက်တစ်ခါ ပို့ကြည့်ပေးပါ 🙏")
        except Exception:
            pass

    threading.Thread(target=go, daemon=True).start()


def _tg_resume_note_async(job):
    """Build 246: when a job is auto-resumed after a restart, tell
    its Telegram chat plainly that the server restarted and the
    job is CONTINUING from where it stopped — a reassurance,
    not an error. Mirrors _tg_error_async's shape."""
    chat_id = job.get("tg_chat_id")
    if not chat_id:
        return

    def go():
        try:
            from pipeline import telegram_send as tg
            tg.send_message(
                chat_id,
                "🔄 ဆာဗာ ပြန်စတင်ခဲ့ရလို့ ဒီ video အလုပ်ကို "
                "ရပ်သွားတဲ့နေရာကနေ ပြန်ဆက်လုပ်နေပါပြီ — "
                "ခဏစောင့်ပေးပါ 🙏")
        except Exception:
            pass

    threading.Thread(target=go, daemon=True).start()


# ---------- Telegram review flow (build 244) ----------
# The web review loop brought to the bot: a job parked at
# waiting_review notifies its chat (the job's TG origin chat,
# else its owner's linked chat — the build-159 rule, never
# any other chat) with the ORIGINAL transcript and the
# current Myanmar draft attached as .txt documents, plus
# re-pull buttons. A .txt document sent back to that chat
# while the job is parked is the edited full text: it is
# split with the SAME _split_bulk_units the web bulk-paste
# uses, applied through the SAME _apply_bulk_assign, and —
# only on an EXACT segment-count match — resumed through
# the SAME _resume_review_job tail the web confirm uses.

_TG_REVIEW_PENDING = {}  # chat_id -> {"file_id", "file_name", "ts"}


def _review_chat_for(job):
    """The ONE chat a job's review flow belongs to: its
    Telegram origin chat if it has one, else its owner's
    linked chat. None when neither exists."""
    if job.get("tg_chat_id"):
        return int(job["tg_chat_id"])
    uid = job.get("user_id")
    if uid:
        try:
            user = accounts.get_user(uid)
        except Exception:
            user = None
        if user and user.get("tg_chat_id"):
            return int(user["tg_chat_id"])
    return None


def _review_jobs_for_chat(chat_id):
    """Jobs parked at waiting_review whose review chat is
    this one, oldest first."""
    out = [j for j in JOBS.values()
           if j.get("status") == "waiting_review"
           and _review_chat_for(j) == chat_id]
    out.sort(key=lambda j: j.get("created_at") or 0)
    return out


def _review_export_files(job):
    """Write the review TXT files into the job dir and return
    [(kind, path)]: the original transcript ("src", segment
    key "text") always; the Myanmar draft ("my", key
    "text_my") only when a draft exists. Bodies come from
    _export_txt_body — the exact builder the web TXT
    download uses, under the web route's file names."""
    from pipeline.common import load_segments
    seg_path = JOBS_DIR / job["id"] / "segments_my.json"
    if not seg_path.exists():
        return []
    segs = load_segments(seg_path)
    out = []
    src = JOBS_DIR / job["id"] / f"{job['id']}_src.txt"
    src.write_text(_export_txt_body(segs, "text"),
                   encoding="utf-8")
    out.append(("src", src))
    if any((s.get("text_my") or "").strip() for s in segs):
        my = JOBS_DIR / job["id"] / f"{job['id']}_my.txt"
        my.write_text(_export_txt_body(segs, "text_my"),
                      encoding="utf-8")
        out.append(("my", my))
    return out


_REVIEW_TXT_CAPS = {
    "src": "📄 မူရင်း စာသား (မူရင်း ဘာသာစကား)",
    "my": "📄 မြန်မာ မူကြမ်း (လက်ရှိ ဘာသာပြန်)",
}


def _tg_review_send_files(chat_id, job):
    """Send the review TXT files to the job's chat (the park
    notification and the rv: re-pull share this)."""
    from pipeline import telegram_send as tg
    files = _review_export_files(job)
    for kind, path in files:
        tg.send_document(chat_id, path,
                         caption=_REVIEW_TXT_CAPS[kind])
    return files


def _tg_review_notify_async(job):
    """A job just parked at waiting_review: tell its review
    chat, with both TXT files attached and re-pull buttons
    on the message. Exactly-once per park — the record is
    set and saved BEFORE the thread fires (the
    _web_tg_autosend pattern), so a re-park or a restart
    can never send it twice."""
    chat_id = _review_chat_for(job)
    if not chat_id or job.get("review_tg"):
        return
    job["review_tg"] = {"state": "sending", "to": chat_id}
    _save(job)

    def go():
        from pipeline import telegram_send as tg
        try:
            from pipeline.common import load_segments
            seg_path = JOBS_DIR / job["id"] / "segments_my.json"
            n = (len(load_segments(seg_path))
                 if seg_path.exists() else 0)
            tg.send_message(
                chat_id,
                "✏️ စာသား စစ်ပြင် အဆင့် ရောက်ပါပြီ\n"
                f"အပိုင်း {n} ပိုင်း ရှိပါတယ် — မူရင်း စာသား နဲ့ "
                "မြန်မာ မူကြမ်း TXT တွေ ပို့ထားပါတယ်။\n"
                "ပြင်ပြီးသား စာသား အပြည့်အစုံ ကို .txt file "
                "အဖြစ် ဒီ chat ထဲ ပြန်ပို့ပေးပါ — အပိုင်း "
                f"အရေအတွက် {n} ပိုင်း အတိအကျ ဖြစ်ရပါမယ် 🙏",
                buttons=[[("📄 မူရင်း TXT",
                           f"rv:{job['id']}:src"),
                          ("📄 မူကြမ်း TXT",
                           f"rv:{job['id']}:my")]])
            _tg_review_send_files(chat_id, job)
            job["review_tg"] = {"state": "sent", "to": chat_id}
        except Exception as e:
            job["review_tg"] = {"state": "failed", "to": chat_id,
                                "error": str(e)[:200]}
        _save(job)

    threading.Thread(target=go, daemon=True).start()


def _tg_review_apply_doc(chat_id, job, file_id):
    """Download a returned .txt, validate it, apply it and
    resume the job. Every refusal leaves the job parked and
    its segments untouched."""
    from pipeline import telegram_send as tg
    from pipeline.common import load_segments
    jid = job["id"]
    dest = JOBS_DIR / jid / "review_in.txt"
    try:
        tg.download_file(file_id, dest)
        raw = dest.read_bytes()
    except Exception:
        tg.send_message(chat_id, "⚠️ တောင်းပန်ပါတယ် — file ကို "
                                 "ယူလို့ မရပါ။ နောက်တစ်ခါ "
                                 "ပြန်ပို့ပေးပါ 🙏")
        return
    finally:
        dest.unlink(missing_ok=True)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        tg.send_message(chat_id, "⚠️ ဒီ file ကို စာသား အဖြစ် "
                                 "ဖတ်လို့ မရပါ — UTF-8 .txt file "
                                 "ပြန်ပို့ပေးပါ 🙏")
        return
    text = text.strip()
    if not text:
        tg.send_message(chat_id, "⚠️ file က ဗလာ ဖြစ်နေပါတယ် — "
                                 "စာသား အပြည့် ထည့်ပြီး "
                                 "ပြန်ပို့ပေးပါ 🙏")
        return
    seg_path = JOBS_DIR / jid / "segments_my.json"
    if not seg_path.exists():
        tg.send_message(chat_id, "⚠️ တောင်းပန်ပါတယ် — ဒီ job ရဲ့ "
                                 "အပိုင်းတွေ မတွေ့တော့ပါ 🙏")
        return
    segs = load_segments(seg_path)
    units = _split_bulk_units(text, len(segs))
    if len(units) != len(segs):
        tg.send_message(
            chat_id,
            f"⚠️ အပိုင်း အရေအတွက် မကိုက်ပါ — လိုအပ်တာ "
            f"{len(segs)} ပိုင်း, ရရှိတာ {len(units)} ပိုင်း "
            "ဖြစ်နေပါတယ်။ အပိုင်း အရေအတွက် အတိအကျ ပြင်ပြီး "
            "ပြန်ပို့ပေးပါ 🙏 (job က ဒီအဆင့်မှာပဲ ရှိနေပါတယ်)")
        return
    changed = _apply_bulk_assign(
        job, segs, _bulk_assign(units, len(segs)))
    kind = "rerun"
    _resume_review_job(job, changed, kind)
    tg.send_message(
        chat_id,
        f"✅ စာသား လက်ခံပြီးပါပြီ — အပိုင်း {len(segs)} ပိုင်း "
        f"({changed} ပိုင်း ပြင်ထား) နဲ့ job ပြန်စ ပါပြီ 🙏")


def _tg_review_doc_step(msg, chat_id, doc):
    """A non-video, non-image document arrived in a chat.
    While one of the chat's jobs is parked at waiting_review
    the document is that job's edited full text coming back
    (build 244). Returns True when the document was handled
    here; False when no job is parked for this chat, so the
    bot's normal handling continues untouched."""
    from pipeline import telegram_send as tg
    parked = _review_jobs_for_chat(chat_id)
    if not parked:
        return False
    fname = doc.get("file_name") or ""
    if not fname.lower().endswith(".txt"):
        tg.send_message(
            chat_id,
            "✏️ စစ်ပြင် အဆင့် ရောက်နေတဲ့ job ရှိပါတယ် — "
            "ပြင်ထားတဲ့ စာသား ကို .txt file အဖြစ် "
            "ပို့ပေးပါ 🙏")
        return True
    if (doc.get("file_size") or 0) > tg.download_cap():
        cap_mb = tg.download_cap() // 1_000_000
        tg.send_message(
            chat_id,
            f"⚠️ တောင်းပန်ပါတယ် — ဒီ file က {cap_mb}MB ထက် "
            "ကြီးနေလို့ bot က လက်ခံလို့ မရပါ 🙏")
        return True
    if len(parked) > 1:
        # Never guess which job a text belongs to: stash the
        # document and let the user bind it with a tap.
        _TG_REVIEW_PENDING[chat_id] = {
            "file_id": doc.get("file_id"), "file_name": fname,
            "ts": time.time()}
        rows = [[(f"✏️ {j.get('type') or 'dub'} · {j['id'][:8]}",
                  f"rd:{j['id']}")] for j in parked]
        tg.send_message(
            chat_id,
            "✏️ စစ်ပြင် စောင့်နေတဲ့ job တွေ တစ်ခုထက် ပိုရှိနေပါတယ် — "
            "ဒီ file က ဘယ် job အတွက်လဲ ရွေးပေးပါ",
            buttons=rows)
        return True
    _tg_review_apply_doc(chat_id, parked[0], doc.get("file_id"))
    return True


def _tg_review_callback(chat_id, data):
    """Review-flow button taps (build 244): rv:<jid>:<src|my>
    re-pulls one TXT file; rd:<jid> binds the chat's pending
    returned document to one of several parked jobs. Both
    are fenced to the job's own review chat — a tap from any
    other chat is ignored entirely."""
    from pipeline import telegram_send as tg
    parts = data.split(":")
    if len(parts) < 2:
        return
    job = _load_job(parts[1])
    if not job or _review_chat_for(job) != chat_id:
        return
    if parts[0] == "rv":
        if job.get("status") != "waiting_review":
            tg.send_message(chat_id, "ဒီ job က စစ်ပြင် အဆင့် "
                                     "မရှိတော့ပါ 🙏")
            return
        kind = parts[2] if len(parts) > 2 else "src"
        path = dict(_review_export_files(job)).get(kind)
        if not path:
            tg.send_message(chat_id,
                            "📄 မူကြမ်း မရှိသေးပါ 🙏"
                            if kind == "my" else
                            "📄 file မရှိတော့ပါ 🙏")
            return
        try:
            tg.send_document(chat_id, path,
                             caption=_REVIEW_TXT_CAPS[kind])
        except Exception:
            pass
        return
    # rd:<jid> — the pending document goes to this job.
    pend = _TG_REVIEW_PENDING.get(chat_id)
    if not pend or time.time() - pend.get("ts", 0) > 30 * 60:
        _TG_REVIEW_PENDING.pop(chat_id, None)
        tg.send_message(chat_id, "⏰ အချိန် ကုန်သွားပါပြီ — file ကို "
                                 "ပြန်ပို့ပေးပါ 🙏")
        return
    if job.get("status") != "waiting_review":
        tg.send_message(chat_id, "ဒီ job က စစ်ပြင် အဆင့် "
                                 "မရှိတော့ပါ 🙏")
        return
    _TG_REVIEW_PENDING.pop(chat_id, None)
    _tg_review_apply_doc(chat_id, job, pend.get("file_id"))


def _on_tg_message(msg):
    """A Telegram user sent something to the bot. Build 298:
    the bot still takes no jobs or top-ups (those live on the
    web app) — it serves lockout recovery, password-reset
    codes, the Telegram link-code conversation, balance/help
    for linked customers, and edited review text coming back
    for a job parked at waiting_review. Private chats only."""
    from pipeline import telegram_send as tg
    chat = msg.get("chat") or {}
    if chat.get("type") != "private":
        return
    chat_id = chat.get("id")
    text = (msg.get("text") or msg.get("caption") or "").strip()
    if _tg_menu_step(msg, chat_id, text):
        return
    # Build 244: a document that is neither a video nor an
    # image may be a parked job's edited text coming back —
    # but only while a job really is parked for this chat;
    # otherwise normal handling.
    _doc = msg.get("document") or {}
    if _doc and not (_doc.get("mime_type") or "").startswith(
            ("video/", "image/")):
        if _tg_review_doc_step(msg, chat_id, _doc):
            return
    if text.startswith("/"):
        # /start always earns the welcome (it is also the registration
        # moment) and the persistent menu keyboard; other commands
        # stay silent.
        if text.startswith("/start"):
            # Welcome + menu keyboard in ONE call (two calls made
            # the menu visibly trail the greeting).
            tg.send_message(chat_id, tg.WELCOME, keyboard=_MENU_ROWS)
            if _recovery_allowed(chat_id):
                # Lockout hint (build 158): if an admin account is
                # disabled, tell the owner the recovery phrase.
                try:
                    if any(u["disabled"] for u in accounts.list_admins()):
                        tg.send_message(
                            chat_id, "⚠️ Admin account ပိတ်နေတာ တွေ့ပါတယ် — "
                                     "ပြန်ဖွင့်ဖို့ «" + _RECOVERY_PHRASE + "» လို့ "
                                     "ဒီမှာ ပို့ပေးပါ")
                except Exception:
                    pass
        return
    if not text:
        return
    tg.send_message(
        chat_id,
        "🙏 video ထုတ်ချင်ရင် web app ကနေ ထုတ်ပေးပါ — "
        "account ဖွင့်၊ credit ဖြည့်ပြီး လင့်ခ် ထည့်ရုံပါပဲ။ "
        "ပြီးသွားတဲ့ video ကို ဒီ chat ကို ပို့ပေးပါမယ်" + _LINK_HINT)



# ---------------- bot account menu: link --------
# Build 298: balance + help rows join the link row — the bot
# answers both from the linked account; job submission stays
# on the web app (not restored in the bot).
_MENU_ROWS = [["👤 Username ချိတ်"],
              ["💰 Credit လက်ကျန်", "❓ အကူအညီ"]]
_LINK_CODES = {}   # code -> (user_id, expires) — web-issued, bot-redeemed
_LINK_FAILS = {}   # chat_id -> (fail_count, locked_until) — code guessing
_RESET_CODES = {}  # code -> (user_id, expires) — bot-issued, web-redeemed (build 251)
_RESET_FAILS = {}  # client ip -> (fail_count, locked_until) — reset-code guessing (build 251)
_GOOGLE_FLOW = {}  # state -> (nonce, expires) — Google redirect flow, single-use (build 256)


def _issue_reset_code(chat_id, acct):
    """Hand the fixed admin chat a one-time password-reset code
    for ONE account (build 251; factored out in build 253 so the
    direct path and the pr: account-pick callback share it).
    Issuing kills that account's previous unused code. The
    message NAMES the account the code belongs to, so a code can
    never be redeemed against the wrong account by mistake. No
    password ever travels through Telegram — the bot only hands
    out the code; the new password is typed on the web form."""
    from pipeline import telegram_send as tg
    for c, (uid, _exp) in list(_RESET_CODES.items()):
        if uid == acct["id"]:
            _RESET_CODES.pop(c, None)
    code = str(secrets.randbelow(90000000) + 10000000)
    _RESET_CODES[code] = (acct["id"], time.time() + 600)
    tg.send_message(
        chat_id,
        f"🔑 '{acct['username']}' အကောင့် အတွက် Password "
        f"ပြန်သတ်မှတ် code: {code}\n"
        "⏱ ၁၀ မိနစ် အတွင်း သုံးပါ — တစ်ခါပဲ သုံးလို့ ရပါတယ်\n"
        "👉 web app ကို ဖွင့်ပါ → login card မှာ «🔑 code နဲ့ "
        "password အသစ် သတ်မှတ်မယ်» ကို နှိပ်ပါ → code နဲ့ "
        "password အသစ် ထည့်ပါ\n"
        "ပြီးရင် password အသစ်နဲ့ login ပြန်ဝင်နိုင်ပါပြီ 🙏")

# Whenever the bot sends a user off to the web app (to register or
# link), the message carries the app link AND the install reminder.
APP_LINK = os.environ.get("VT_APP_URL", "https://85-155-149-58.sslip.io")
_LINK_HINT = ("\n🔗 App: " + APP_LINK +
              "\n📲 app အဖြစ် ထည့်ထားနိုင်ပါတယ်: link ကို browser မှာ ဖွင့်ပြီး "
              "menu (⋮) → «Add to Home screen»")


def _pay_info():
    p = ROOT / ".env"
    if p.exists():
        for ln in p.read_text(encoding="utf-8").splitlines():
            if ln.startswith("PAY_INFO="):
                return ln.split("=", 1)[1].strip()
    return ""








# ---------- Google sign-in (build 180) ----------

# The owner's fixed Google identity for THIS app (same fixed-owner
# pattern as the MLBB platform): a Google sign-in presenting this
# email, verified by Google, lands in an admin account. No other
# Google account can ever gain admin through Google sign-in.
FIXED_ADMIN_EMAIL = "nnominalhuman@gmail.com"


def _env_value(key):
    """Read one KEY=value from the project .env, live (admin edits
    take effect without a restart), env var as fallback."""
    p = ROOT / ".env"
    if p.exists():
        for ln in p.read_text(encoding="utf-8").splitlines():
            if ln.startswith(key + "="):
                return ln.split("=", 1)[1].strip()
    return os.environ.get(key, "")


def _google_client_id():
    return _env_value("GOOGLE_CLIENT_ID")


_YANGON_TZ = timezone(timedelta(hours=6, minutes=30))  # no DST, ever


def _yangon_day(ts):
    return datetime.fromtimestamp(float(ts), _YANGON_TZ).date()




def _max_video_minutes():
    """Admin setting MAX_VIDEO_MINUTES: the longest video a
    NON-ADMIN account may submit, in started minutes (the
    house ceil convention), default 25
    (build 247). Build 291: valid range 1–120 — a stored
    value outside it is clamped here, and the Admin save
    route refuses it outright (old value kept). Read live,
    so an admin edit moves enforcement immediately, no
    restart. Admin accounts are exempt at every enforcement
    point: the web pre-checks and _accept_upload."""
    try:
        return max(1, min(120, int(
            _env_value("MAX_VIDEO_MINUTES") or 25)))
    except (TypeError, ValueError):
        return 25


def _too_long_msg(minutes):
    """The one polite refusal every over-cap path returns
    (build 247): names the measured length and the CURRENT
    admin-set limit — the figure is read from the setting
    at refusal time, never hard-coded."""
    return (f"ဒီ video က {minutes} မိနစ် ရှည်နေပါတယ် — "
            f"အများဆုံး {_max_video_minutes()} မိနစ် အထိပဲ "
            "လက်ခံပါတယ်")










def _setup_gate_message(user):
    """Build 187: None when this account may start jobs, else the
    polite Burmese refusal. A Google-born account must finish the
    one-time username+password setup first. The check lives at JOB
    START — every web create route calls it — so every submission
    route inherits it and a refusal always lands before any work
    starts.
    Admins are never gated (ensure_admin also clears the flag at
    promotion, so the owner cannot be locked out either way)."""
    if not user or user.get("role") == "admin":
        return None
    if user.get("needs_setup"):
        return ("📝 account ပြင်ဆင်ရန် လိုပါသေးတယ် — Google နဲ့ "
                "ဝင်ထားတာမို့ username နဲ့ password တစ်ခါ "
                "သတ်မှတ်ပေးပါ (ခဏလေးပဲ ကြာပါတယ်)၊ ပြီးမှ video "
                "ထုတ်လို့ရပါမယ် 🙏")
    return None






# ------------------------------------------------------------------
# Lockout recovery phrase (build 160). The Burmese words are built
# from explicit codepoints on purpose: the build-158 literals had
# the tone marks in the wrong order and dropped a consonant, so the
# owner's correctly typed phrase could never match and the bot fell
# through to the job flow (proven live 2026-11-12 00:25). Matching
# is tolerant: zero-width chars and quote marks are stripped, and a
# tone-mark-free skeleton accepts keyboard ordering variants; the
# legacy build-158 spelling stays accepted for copy-paste.
_RECOVERY_PHRASE = ("Admin " + "\u1015\u103c\u1014\u103a" + " "
                    + "\u1016\u103d\u1004\u103a\u1010\u1037")
_RECOVERY_LEGACY = ("Admin " + "\u1015\u103c\u1014\u103a" + " "
                    + "\u1016\u103d\u1004\u1037\u103a")


def _phrase_norm(s):
    s = s or ""
    for ch in ("\u200b", "\u200c", "\u00ab", "\u00bb", "\u201c",
               "\u201d", '"', "'"):
        s = s.replace(ch, "")
    return " ".join(s.split()).strip().lower()


def _phrase_skeleton(s):
    s = _phrase_norm(s)
    for ch in ("\u1037", "\u103a", "\u1039"):
        s = s.replace(ch, "")
    return s.replace(" ", "")


_RECOVERY_SET = {_phrase_norm(_RECOVERY_PHRASE),
                 _phrase_norm("\U0001F513 " + _RECOVERY_PHRASE),
                 _phrase_norm(_RECOVERY_LEGACY),
                 _phrase_norm("\U0001F513 " + _RECOVERY_LEGACY),
                 "/recover_admin"}
_RECOVERY_SKEL = {_phrase_skeleton(_RECOVERY_PHRASE),
                  _phrase_skeleton(_RECOVERY_LEGACY)}


def _is_recovery_text(text):
    return (_phrase_norm(text) in _RECOVERY_SET
            or _phrase_skeleton(text) in _RECOVERY_SKEL)


# ------------------------------------------------------------------
# Password-reset phrase (build 251). Same codepoint discipline as
# the recovery phrase above: the Burmese words are built from
# explicit codepoints so a tone-mark ordering slip in this file
# can never make the owner's correctly typed phrase unmatchable;
# matching is norm + skeleton tolerant, like _is_recovery_text.
_RESETPW_PHRASE = ("Password " + "\u1015\u103c\u1014\u103a" + " "
                   + "\u101e\u1010\u103a\u1019\u103e\u1010\u103a")
_RESETPW_SET = {_phrase_norm(_RESETPW_PHRASE), "/reset_password"}
_RESETPW_SKEL = {_phrase_skeleton(_RESETPW_PHRASE)}


def _is_resetpw_text(text):
    return (_phrase_norm(text) in _RESETPW_SET
            or _phrase_skeleton(text) in _RESETPW_SKEL)


def _recovery_allowed(chat_id):
    """Owner-only recovery: the fixed Telegram chat, or a chat
    linked to an admin account (linking itself required that
    account's web login, so the chat is the account holder's)."""
    from pipeline import telegram_send as tg
    if tg.is_admin(chat_id):
        return True
    acct = accounts.user_for_tg(chat_id)
    return bool(acct and acct.get("role") == "admin")


_TG_LINK = {}  # chat_id -> {"step": "link", "ts": ...} — the
# Telegram link-code conversation's own tiny state (build 297:
# the bot's job/topup choice-flow state is gone with those
# flows, so the link step keeps its own dict, in memory only).


def _tg_menu_step(msg, chat_id, text):
    """Bot account menu + the link conversation (build 298:
    lockout recovery, password reset, Telegram linking, and
    balance/help for linked customers — job submission and
    top-up stay on the web app). Returns True when the
    message was consumed by one of them."""
    from pipeline import telegram_send as tg
    if _is_recovery_text(text) and _recovery_allowed(chat_id):
        # Lockout recovery (build 158): ONLY the owner's fixed
        # Telegram chat can do this — that chat id IS the owner's
        # identity, no password involved. Re-enables every disabled
        # admin account so the owner can log straight back in with
        # the admin password they know.
        fixed = [u for u in accounts.list_admins() if u["disabled"]]
        n = sum(1 for u in fixed
                if accounts.set_disabled(u["id"], False))
        if n:
            tg.send_message(
                chat_id, f"✅ Admin account {n} ခု ပြန်ဖွင့်ပြီးပါပြီ — "
                         "web app မှာ မူလ password နဲ့ တန်း login "
                         "ဝင်နိုင်ပါပြီ 🙏")
        else:
            tg.send_message(
                chat_id, "ပြန်ဖွင့်စရာ ပိတ်နေတဲ့ admin account မရှိပါ — "
                         "အားလုံး ပုံမှန် ဖြစ်နေပါတယ်")
        return True
    if _is_resetpw_text(text) and tg.is_admin(chat_id):
        # Password reset (build 251; target selection fixed in
        # build 253): ONLY the owner's fixed Telegram chat — that
        # chat id IS the owner's identity. Candidate targets are
        # every ADMIN account PLUS the account linked to this
        # chat: the account the owner is locked out of (his
        # admin) need not be the linked one — live on 251 the
        # chat was linked to his test account while the locked-
        # out account was his separate admin, so the code could
        # never restore the account that mattered. One candidate
        # -> the code is issued at once; several -> the owner
        # picks by button (pr: callback in _on_tg_callback). The
        # owner redeems the code on the web login card with a NEW
        # password of his own choosing. No password ever travels
        # through Telegram — the bot only hands out the code. Any
        # other chat's message is not consumed here and falls
        # through, exactly like /recover_admin.
        linked = accounts.user_for_tg(chat_id)
        candidates = accounts.list_admins()
        if linked and all(u["id"] != linked["id"]
                          for u in candidates):
            candidates.append(linked)
        if not candidates:
            tg.send_message(
                chat_id, "⚠️ တောင်းပန်ပါတယ် — ဒီ Telegram chat နဲ့ "
                         "ချိတ်ထားတဲ့ account မရှိလို့ code ထုတ်ပေးလို့ "
                         "မရပါ 🙏")
            return True
        if len(candidates) == 1:
            _issue_reset_code(chat_id, candidates[0])
            return True
        tg.send_message(
            chat_id, "🔑 ဘယ် account ရဲ့ password ကို "
                     "ပြန်သတ်မှတ်ချင်ပါသလဲ — account ရွေးပေးပါ 👇",
            buttons=[[(u["username"], f"pr:{u['id']}")]
                     for u in candidates])
        return True
    flow = _TG_LINK.get(chat_id)
    if not text:
        return False
    # Build 298: balance + help rows. (This also defines `acct`
    # for the link branch below, which read it undefined.)
    acct = accounts.user_for_tg(chat_id)
    if text == "💰 Credit လက်ကျန်":
        if acct:
            tg.send_message(
                chat_id,
                f"👤 {acct['username']}\n"
                f"💰 Credit လက်ကျန်: {acct['credits']} credits\n"
                f"🎬 Video ၁ မိနစ် = {DUB_CREDITS_PER_MIN} credits "
                f"({DUB_CREDITS_PER_MIN * CREDIT_KYAT} ကျပ်)\n"
                "credit ဖြည့်ချင်ရင် web app ရဲ့ 👤 အကောင့် "
                "စာမျက်နှာမှာ ဖြည့်နိုင်ပါတယ်" + _LINK_HINT)
        else:
            tg.send_message(
                chat_id,
                "👤 အရင် account ချိတ်ပေးပါ — web app ရဲ့ 👤 "
                "account card မှာ «TG ချိတ်ရန် code» ထုတ်ပြီး "
                "«👤 Username ချိတ်» နှိပ်ကာ code ပို့ပေးပါ"
                + _LINK_HINT)
        return True
    if text == "❓ အကူအညီ":
        tg.send_message(
            chat_id,
            "❓ LegendDub သုံးနည်း\n"
            "1️⃣ web app မှာ account အသစ် ဖွင့်ပါ (သို့) "
            "login ဝင်ပါ\n"
            "2️⃣ 👤 အကောင့် စာမျက်နှာမှာ credit ဖြည့်ပါ "
            "(ငွေလွှဲပြီး screenshot တင်ပါ — admin စစ်ပြီး "
            "credit ထည့်ပေးပါမယ်)\n"
            f"3️⃣ video လင့်ခ် ထည့်ပြီး စတင်ပါ — ၁ မိနစ် = "
            f"{DUB_CREDITS_PER_MIN} credits "
            f"({DUB_CREDITS_PER_MIN * CREDIT_KYAT} ကျပ်)၊ "
            "ပြီးမှပဲ ဖြတ်ပါတယ်\n"
            "4️⃣ «👤 Username ချိတ်» နဲ့ Telegram ချိတ်ထားရင် "
            "ပြီးသွားတဲ့ video ဒီ chat ကို တန်းပို့ပေးပါမယ်"
            + _LINK_HINT)
        return True
    is_menu = text in ("👤 Username ချိတ်", "💰 Credit လက်ကျန်",
                       "❓ အကူအညီ")
    if flow and flow.get("step") == "link" and not is_menu:
        fails = _LINK_FAILS.get(chat_id)
        if fails and fails[1] > time.time():
            tg.send_message(chat_id, "🔒 code မှား ထည့်တာ များလို့ ခဏ ပိတ်ထားပါတယ် — "
                                     "၃၀ မိနစ် စောင့်ပြီးမှ ပြန် ကြိုးစားပေးပါ 🙏")
            return True
        entry = _LINK_CODES.pop(text.strip(), None)
        _TG_LINK.pop(chat_id, None)
        if not (entry and entry[1] > time.time()):
            count = (fails[0] + 1) if fails else 1
            until = time.time() + 1800 if count >= 5 else 0
            _LINK_FAILS[chat_id] = (count, until)
        if entry and entry[1] > time.time():
            _LINK_FAILS.pop(chat_id, None)
            if not accounts.link_tg(entry[0], chat_id):
                tg.send_message(
                    chat_id, "⚠️ တောင်းပန်ပါတယ် — ဒီ Telegram က အခြား account "
                             "တစ်ခု နဲ့ ချိတ်ထားပြီးသား ဖြစ်နေပါတယ်။ အရင် account "
                             "က ဖြုတ်ပြီးမှ ပြန် ကြိုးစားပေးပါ 🙏")
                return True
            user = accounts.get_user(entry[0])
            tg.send_message(
                chat_id, f"✅ ချိတ်ဆက် ပြီးပါပြီ — 👤 {user['username']}\n"
                         "ပြီးသွားတဲ့ video တွေ ဒီ chat ကို ပို့ပေးပါမယ် 🙏")
        else:
            tg.send_message(chat_id, "❌ တောင်းပန်ပါတယ် — code မမှန်ပါ (သို့) သက်တမ်း ကုန်သွားပါပြီ။ "
                                     "web app ရဲ့ account card မှာ code အသစ် ထုတ်ပြီး ပြန်ပို့ပေးပါ 🙏")
        return True
    if text == "👤 Username ချိတ်":
        if acct:
            tg.send_message(chat_id, f"✅ 👤 {acct['username']} နဲ့ "
                                     "ချိတ်ပြီးသား ဖြစ်ပါတယ်")
        else:
            _TG_LINK[chat_id] = {"step": "link", "ts": time.time()}
            tg.send_message(chat_id, "🔑 web app ရဲ့ 👤 account card မှာ "
                                     "«TG ချိတ်ရန် code» ထုတ်ပြီး အဲဒီ "
                                     "code ကို ဒီမှာ ပို့ပေးပါ" + _LINK_HINT)
        return True
    return False










def _on_tg_callback(cq):
    """Inline-button taps for the bot (build 297): review-flow
    buttons (rv:/rd:) and the password-reset account pick
    (pr:) only — job-flow and top-up buttons are gone."""
    from pipeline import telegram_send as tg
    tg.answer_callback(cq.get("id"))
    chat = (cq.get("message") or {}).get("chat") or {}
    chat_id = chat.get("id") or (cq.get("from") or {}).get("id")
    data = cq.get("data") or ""
    if data.startswith("rv:") or data.startswith("rd:"):
        # Review flow (build 244): TXT re-pulls and parked-job
        # binding.
        _tg_review_callback(chat_id, data)
        return
    if data.startswith("pr:"):
        # Password-reset account pick (build 253): the buttons
        # were offered ONLY to the fixed admin chat; a tap from
        # any other chat is ignored silently, matching the
        # admin-command pattern. The pick must still be a reset
        # candidate — an admin account, or the account linked to
        # the fixed chat — and must exist; anything else issues
        # nothing. Handled before the flow gate: the owner needs
        # this exactly when he has no flow running.
        if not tg.is_admin(chat_id):
            return
        try:
            uid = int(data[3:])
        except ValueError:
            return
        acct = accounts.get_user(uid)
        if not acct:
            return
        linked = accounts.user_for_tg(chat_id)
        if acct.get("role") != "admin" and (
                not linked or linked["id"] != acct["id"]):
            return
        _issue_reset_code(chat_id, acct)
        return
    return




def _job_dispatcher():
    """Feed the worker slots (build 180: MAX_CONCURRENT_JOBS = 4
    — the owner wants the full 4-core YTA 3 working).

    Every submission — web form, paste-back, review re-render —
    lands in _JOB_QUEUE with status "queued" and starts here, in
    order, as slots free up. Nothing is ever refused for
    concurrency; it waits. A job cancelled while waiting is settled
    as cancelled without burning a worker slot."""
    while True:
        try:
            while _JOB_QUEUE and not _SHUTDOWN["requested"] and \
                    _active_worker_count() < MAX_CONCURRENT_JOBS:
                jid, kind = _JOB_QUEUE.pop(0)
                job = JOBS.get(jid)
                if not job or job.get("status") != "queued":
                    continue
                if job.get("cancel_requested"):
                    _cancelled(job)
                    continue
                job["worker_started"] = True
                # Build 186 (audit fix #7): record the queue wait
                # in the job's timings — phase_s used to start at
                # the download step, so a job that waited minutes
                # for a slot looked "fast" in every report.
                try:
                    waited = round(
                        time.time() - float(job.get("enqueued_at")
                                            or job.get("created_at")
                                            or time.time()), 1)
                    job["queue_wait_s"] = waited
                    job.setdefault("phase_s", {})["queue_wait"] = waited
                    # Build 213: the same wait in the canonical
                    # timings dict (queue_s).
                    job.setdefault("timings", {})["queue_s"] = waited
                except Exception:
                    pass
                target = {"rerun": _worker2,
                          "pasteback1": _pasteback_worker}.get(
                              kind, _worker)
                wt = threading.Thread(target=target, args=(job,),
                                      daemon=True)
                # Build 204 (audit V09): registered BEFORE start
                # so a cancel landing in this window still finds
                # the thread and waits for it (see _stop_and_cleanup).
                _WORKER_THREADS[jid] = wt
                wt.start()
        except Exception:
            pass
        time.sleep(2)


# Worker threads by job id (build 204, audit V09): the cancel
# path waits for the job's worker to actually exit before its
# files are removed. Entries are set by the dispatcher just
# before the thread starts and dropped here in _cleanup_job.
_WORKER_THREADS = {}


def _cleanup_job(jid):
    # Build 204 (audit V09/V10): tombstone FIRST — from this
    # moment every late _save for this job is a no-op, so a
    # still-unwinding worker cannot resurrect job.json behind
    # the rmtree below — then drain the per-job save lock so an
    # in-flight save finishes (into the still-existing dir)
    # before any file is removed.
    _tombstone(jid)
    _lk = _save_lock(jid)
    with _lk:
        pass
    with _SAVE_LOCKS_GUARD:
        if _SAVE_LOCKS.get(jid) is _lk:
            _SAVE_LOCKS.pop(jid, None)
    _WORKER_THREADS.pop(jid, None)
    CLEANUP_TIMERS.pop(jid, None)
    job = JOBS.pop(jid, None)
    url = (job or {}).get("url")
    source_path = (job or {}).get("source_path")
    if not url:
        try:
            meta = json.loads((JOBS_DIR / jid / "job.json").read_text(encoding="utf-8"))
            url = meta.get("url")
            source_path = source_path or meta.get("source_path")
        except Exception:
            url = None
    shutil.rmtree(JOBS_DIR / jid, ignore_errors=True)
    # Build 203 (audit V08): drop EVERY preview entry this job's
    # URL owns — the legacy dir plus each quality-keyed dir —
    # and the dir this job's own source_path pointed into (the
    # bot's tg-file: entries live under neither URL key). Any
    # dir an ACTIVE job still references via its source_path is
    # skipped: one job's cleanup must not pull the source out
    # from under a queued/running sibling on the same link.
    keep = _active_preview_dirs()
    targets = []
    if url:
        targets += [pdir for _pid, pdir in _preview_dirs_for(url)]
    if source_path:
        parent = Path(source_path).parent
        if parent.parent == PREVIEWS_DIR:
            targets.append(parent)
    for pdir in targets:
        if str(pdir) not in keep:
            shutil.rmtree(pdir, ignore_errors=True)


def _strip_job_media(jid):
    """Build 275, retention phase 1 (24 h after a job finishes):
    delete the job's MEDIA — source, intermediates, outputs,
    segment/script files and previews — but KEEP the record:
    job.json stays, in memory and on disk, with media_gone set,
    so the job list and the owner's history
    survive until the 30-day purge (_cleanup_job, armed below).
    Never strips an active or parked job; a no-op when the
    record is already gone. NOT tombstoned — unlike
    _cleanup_job this is not the end of the job's life, and
    later _save calls must still land."""
    CLEANUP_TIMERS.pop(jid, None)
    job = JOBS.get(jid)
    if job is None:
        try:
            job = json.loads((JOBS_DIR / jid / "job.json")
                             .read_text(encoding="utf-8"))
            JOBS[jid] = job
        except Exception:
            return
    if job.get("status") not in ("done", "error", "cancelled"):
        return
    if not job.get("media_gone"):
        d = JOBS_DIR / jid
        try:
            for child in list(d.iterdir()):
                if child.name == "job.json":
                    continue
                if child.is_dir() and not child.is_symlink():
                    shutil.rmtree(child, ignore_errors=True)
                else:
                    try:
                        child.unlink()
                    except Exception:
                        pass
        except Exception:
            pass
        # Previews (build 203, audit V08 — the _cleanup_job
        # rule): every preview dir this job's URL owns, plus
        # the dir its own source_path pointed into, minus any
        # dir an ACTIVE job still references.
        keep = _active_preview_dirs()
        targets = []
        url = job.get("url")
        source_path = job.get("source_path")
        if url:
            targets += [pdir for _pid, pdir
                        in _preview_dirs_for(url)]
        if source_path:
            parent = Path(source_path).parent
            if parent.parent == PREVIEWS_DIR:
                targets.append(parent)
        for pdir in targets:
            if str(pdir) not in keep:
                shutil.rmtree(pdir, ignore_errors=True)
        job["media_gone"] = True
        job["media_deleted_at"] = time.time()
    _arm_retention(job)
    _save(job)
















def _fail(job, e):
    _timing_close(job)  # build 213: settle the timing span first
    job["status"] = "error"
    if job.get("current") == "download":
        # Build 166 (fix F1): download failures reach the user
        # (web card + Telegram) as a polite Burmese category; the
        # raw error stays in the server log. Other steps keep their
        # own composed messages.
        print(f"[job {job['id']}] download FAILED raw: "
              f"{str(e)[:400]}", flush=True)
        job["error"] = dl_mod.polite_error(e, job.get("url") or "")
    else:
        job["error"] = str(e)[-1500:]
    for s in job["steps"]:
        if s["key"] == job.get("current") and s["state"] == "running":
            s["state"] = "error"
    job["finished_at"] = time.time()
    _schedule_cleanup(job)
    _save(job)
    _tg_error_async(job)


def _run_phase2(job):
    workdir = JOBS_DIR / job["id"]
    run_job.run_phase2(workdir, mode=job["mode"], voice=job["voice"],
                       progress=_progress_fn(job), fx=job.get("fx"),
                       font=job.get("font") or "noto",
                       voice_rate=job.get("voice_rate", 0),
                       voice_pitch=job.get("voice_pitch", 0),
                       subs=job.get("subs"),
                       max_speed=job.get("speed_cap") or 1.3,
                       quality=job.get("quality") or "hd",
                       voice_name=job.get("voice_name"),
                       karaoke=bool(job.get("karaoke")))


def _finish(job):
    _timing_close(job)  # build 213: settle the timing span first
    # Build 204 (audit V09): a cancel that landed after the last
    # progress boundary (i.e. during the final phase, with no
    # further progress call to raise JobCancelled) must not flip
    # the job to done. Settle as cancelled instead.
    if job.get("cancel_requested"):
        _cancelled(job)
        return
    # Build 186 (audit fix #1) moved the small copy OFF this path
    # into a background thread; build 198 removes the finish-time
    # copy entirely — it is generated lazily on the first ?v=small
    # request (_small_on_demand), so a job nobody downloads costs
    # no second encode at all. _finish now only flips the job
    # to done. Any small copy left from a
    # previous render of this job is stale for the new output, so
    # its metadata (and any lazy-generation verdict) is dropped
    # here, synchronously; the stale FILE is replaced by the next
    # on-demand generation.
    job.pop("small", None)
    job.pop("small_na", None)
    _out = JOBS_DIR / job["id"] / "output.mp4"
    try:
        if _out.exists():
            job["output_size"] = _out.stat().st_size
    except Exception:
        pass
    job["small_pending"] = False
    # Build 298: charge-on-success for customer (auto-translate)
    # jobs, exactly once. The `charged` flag is persisted with
    # the job, so a review re-render (_worker2 -> _finish again)
    # or a restart-resume can never charge twice. Admin /
    # paste-back / SRT-Dub jobs never carry auto_translate and
    # are never charged. A failed charge (balance raced away
    # between the quote check and here) is logged + recorded on
    # the job — it must not crash _finish or block delivery of
    # a video that already rendered.
    if job.get("auto_translate") and not job.get("charged") \
            and job.get("user_id"):
        quote = int(job.get("quote_credits") or 0)
        owner = accounts.get_user(job["user_id"])
        if owner and owner.get("role") == "admin":
            pass  # admin-owned: never charged
        elif quote > 0 and accounts.charge(job["user_id"], quote,
                                           ref=job["id"]):
            job["charged"] = True
            job["charged_credits"] = quote
        else:
            job["charge_error"] = "insufficient"
            print(f"[job {job['id']}] charge FAILED quote={quote} "
                  f"user={job.get('user_id')}", flush=True)
    job["status"] = "done"
    job["current"] = None
    job["finished_at"] = time.time()
    _schedule_cleanup(job)
    _save(job)
    _tg_deliver_async(job)
    _web_tg_autosend(job)


def _cancelled(job):
    _timing_close(job)  # build 213: settle the timing span first
    job["status"] = "cancelled"
    job["error"] = "ရပ်လိုက်ပြီ — ဖျက်ရန် တောင်းဆိုထားသည်"
    job["finished_at"] = time.time()
    # Build 215: cancelled is a finished state like any other —
    # the same single 24h rule applies (the pre-215 code deleted
    # cancelled jobs after only 20 seconds).
    _schedule_cleanup(job)
    _save(job)


def _quote_for_duration(duration):
    """(started_minutes, quote_credits) for a customer job
    (build 298): ceil minutes, minimum 1, at
    DUB_CREDITS_PER_MIN. The one place the quote math lives."""
    minutes = max(1, math.ceil(float(duration or 0) / 60.0))
    return minutes, minutes * DUB_CREDITS_PER_MIN


def _auto_translate_and_render(job, workdir, progress):
    """Build 298 customer tail of _worker: quote from the real
    duration, balance gate, server translation, then phase 2 +
    _finish in the same worker. Every refusal here (over the
    length cap, balance short, translation unavailable) raises
    BEFORE any charge — _finish is the only place money moves,
    and only after a successful render."""
    from pipeline.common import load_segments, save_segments
    segs_en = load_segments(workdir / "segments_en.json") or []
    duration = max([float(s.get("end") or 0) for s in segs_en]
                   or [0])
    if duration <= 0:
        try:
            duration = float(probe_duration(
                workdir / "source.mp4") or 0)
        except Exception:
            duration = 0
    job["duration"] = round(duration, 2)
    minutes, quote = _quote_for_duration(duration)
    progress("translate", "running")
    if minutes > _max_video_minutes():
        raise Exception(_too_long_msg(minutes))
    job["charged_minutes"] = minutes
    job["quote_credits"] = quote
    _save(job)
    owner = accounts.get_user(job.get("user_id"))
    have = int(owner["credits"]) if owner else 0
    if have < quote:
        raise Exception(
            f"credit မလောက်ပါ — ဒီ video ({minutes} မိနစ်) "
            f"အတွက် {quote} credits လိုပြီး လက်ကျန် {have} "
            "credits ပဲ ရှိပါတယ်။ 👤 အကောင့် စာမျက်နှာမှာ "
            "credit ဖြည့်ပြီး ပြန်စမ်းပါ 🙏")
    # TranslateUnavailable carries a customer-safe Burmese
    # message (no provider name); _fail surfaces it as-is and
    # nothing has been charged.
    texts = gt_mod.translate_segments(segs_en)
    segs_my = pb_mod.segments_to_my(segs_en, texts)
    save_segments(segs_my, workdir / "segments_my.json")
    job["segments"] = len(segs_my)
    progress("translate", "done")
    _run_phase2(job)
    _finish(job)


def _worker(job):
    """Phase 1: download -> transcribe. Admin jobs then park at
    waiting_translation for the admin's manual translation
    (build 297 paste-back, unchanged, uncharged). Customer
    jobs (build 298, auto_translate) continue straight through
    server translation + phase 2 + _finish in this worker —
    including on a restart-resume, which re-queues the job as
    "main" and lands here again (the persisted `charged` flag
    keeps the charge exactly-once)."""
    workdir = JOBS_DIR / job["id"]
    threading.Thread(target=_heartbeat, args=(job,), daemon=True).start()
    with job_context(job["id"]):
        try:
            job["status"] = "running"
            _timing_start(job)  # build 213
            _save(job)
            progress = _progress_fn(job)
            run_job.run_phase1(workdir, job["url"],
                               source_path=job.get("source_path"),
                               progress=progress,
                               quality=job.get("quality") or "hd",
                               force_source=bool(job.get("upload")))
            if job.get("upload"):
                # Build 215: an uploaded source has no download
                # stage at all — the timing says so exactly.
                job.setdefault("timings", {})["download"] = 0
            if job.get("auto_translate"):
                # Build 298: customer job — quote, translate,
                # render, finish (charge-on-success in _finish).
                _auto_translate_and_render(job, workdir, progress)
                return
            # Admin job: park here — the transcript is the
            # input to the admin's own translation (paste-back
            # panel / Telegram review return). No quote, no
            # charge, no translation API anywhere.
            from pipeline.common import load_segments
            segs_en = load_segments(workdir / "segments_en.json") or []
            progress("pasteback", "running")
            prompt = pb_mod.build_prompt(segs_en)
            (workdir / "prompt.txt").write_text(prompt,
                                                encoding="utf-8")
            job["segments"] = len(segs_en)
            job["status"] = "waiting_translation"
            job["current"] = None
            # The human translation wait is not machine time
            # (build 213, same as paste-back).
            _timing_close(job)
            _save(job)
        except _ShutdownInterrupt:
            _shutdown_stop(job)
        except JobCancelled:
            _cancelled(job)
        except Exception as e:
            if job.get("cancel_requested"):
                _cancelled(job)
            else:
                _fail(job, e)  # surface the real error to the UI


def _worker2(job):
    """Re-render phase 2 from the current (possibly edited) segments."""
    threading.Thread(target=_heartbeat, args=(job,), daemon=True).start()
    with job_context(job["id"]):
        try:
            job["status"] = "running"
            _timing_start(job)  # build 213
            _save(job)
            _run_phase2(job)
            _finish(job)
        except _ShutdownInterrupt:
            _shutdown_stop(job)
        except JobCancelled:
            _cancelled(job)
        except Exception as e:
            if job.get("cancel_requested"):
                _cancelled(job)
            else:
                _fail(job, e)


@app.get("/")
def index():
    resp = send_from_directory(ROOT / "static", "index.html")
    # The shell must never come from a browser cache — a stale copy
    # looks exactly like "the update didn't land" (build tag and
    # all), which has burned several debugging rounds.
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/static/<path:filename>")
def static_files(filename):
    # static_folder is disabled above; serve the PWA manifest/icons explicitly.
    return send_from_directory(ROOT / "static", filename)


@app.get("/sw.js")
def service_worker():
    # Served from the root so its scope covers the whole app.
    return send_from_directory(ROOT / "static", "sw.js")


@app.get("/api/version")
def api_version():
    # Build 193: lets an already-open page notice it is running an
    # older build than the server (see the check in index.html).
    resp = jsonify({"build": BUILD_TAG})
    resp.headers["Cache-Control"] = "no-store"
    return resp


# ---- Build 292: LegendEdit link (/api/le/*) -------------------------
# No-login, no-credit endpoints for the LegendEdit static page
# (same host, https://85-155-149-58.sslip.io/studio/). The owner
# sells LegendEdit with auto-captions + AI voice INCLUDED in the
# price, so buyers never log in and nothing is charged — the cost
# lands on the owner's own API usage. Abuse protection is
# therefore the whole gate: a same-origin check plus per-IP
# budgets kept in a small JSON state file (survives restarts;
# no DB table, no account, no ledger entry). Nothing here touches
# /api/jobs, the bot, the admin panel, or existing auth/billing.
#
# Budgets (minutes are fractional: seconds / 60):
#   transcribe per IP: 30 min/day, 10 min/hour, 3 calls/min
#   transcribe global (all IPs): 240 min/day — half the Groq
#     free tier (28,800 audio-sec/day = 480 min/day), so at
#     least the other half stays for LegendDub's own jobs.
#   tts per IP: 20 spoken-min/day, 5 calls/min
#   tts global (all IPs): 300 spoken-min/day
# Groq's free tier is SHARED with the translator's own
# transcription (same model, whisper-large-v3) and there is no
# shared meter — these caps only bound what LegendEdit can take.
# If the tier is exhausted anyway, transcribe fails loudly here
# (no local-whisper fallback on this path, by design) while
# LegendDub's own jobs keep their build-259 local fallback.

_LE_STATE_PATH = ROOT / ".le_limits.json"
_LE_STATE_LOCK = threading.Lock()
_LE_TR_DAY_MIN = 30.0
_LE_TR_HOUR_MIN = 10.0
_LE_TR_CALLS_MIN = 3
_LE_TR_GLOBAL_DAY_MIN = 240.0
_LE_TTS_DAY_MIN = 20.0
_LE_TTS_CALLS_MIN = 5
_LE_TTS_GLOBAL_DAY_MIN = 300.0
_LE_MAX_UPLOAD_BYTES = 500 * 1024 * 1024  # transcribe upload backstop
_LE_TTS_MAX_CHARS = 5000
_LE_TTS_EST_CHARS_PER_MIN = 700.0  # conservative speech-rate estimate
# Video exts mirror UPLOAD_EXTS; audio exts are extra (a voice
# memo / mp3 can be captioned too).
_LE_UPLOAD_EXTS = (".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v",
                   ".mp3", ".wav", ".m4a", ".ogg", ".flac")


def _le_allowed_hosts():
    """Public hosts the /api/le/* endpoints accept an Origin /
    Referer from (env LE_ALLOWED_ORIGINS, comma-separated)."""
    raw = _env_value("LE_ALLOWED_ORIGINS") or "85-155-149-58.sslip.io"
    return {h.strip().lower() for h in raw.split(",") if h.strip()}


def _le_same_origin():
    """True for loopback-internal calls (no proxy in front) and
    for requests whose Origin/Referer host is the app's own
    public host. A proxied request with neither header is NOT
    same-origin — a real browser always sends one on a POST."""
    if _is_loopback_internal():
        return True
    import urllib.parse
    origin = (request.headers.get("Origin")
              or request.headers.get("Referer") or "")
    if not origin:
        return False
    host = (urllib.parse.urlparse(origin).hostname or "").lower()
    return host in _le_allowed_hosts()


def _le_state_load():
    try:
        raw = json.loads(_LE_STATE_PATH.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and isinstance(raw.get("ips"), dict):
            return raw
    except Exception:
        pass
    return {"ips": {}, "global": {"tr": [], "tts": []}}


def _le_state_save(state):
    try:
        tmp = _LE_STATE_PATH.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(state), encoding="utf-8")
        tmp.replace(_LE_STATE_PATH)
    except Exception as e:
        print(f"[le] limits state save failed: {e}", flush=True)


def _le_prune(events, now, window_s=86400.0):
    return [e for e in events if now - e[0] < window_s]


def _le_window_sum(events, now, window_s):
    return sum(m for ts, m in events if now - ts < window_s)


def _le_window_count(events, now, window_s):
    return sum(1 for ts, m in events if now - ts < window_s)


def _le_retry_after(events, now, window_s=86400.0):
    if not events:
        return 0
    oldest = min(ts for ts, _ in events)
    return max(1, int(oldest + window_s - now) + 1)


_LE_DAY_MSG = ("ဒီနေ့ အတွက် သုံးခွင့် ပြည့်သွားပါပြီ — "
               "မနက်ဖြန် ပြန်စမ်းပါ")
_LE_HOUR_MSG = ("တစ်နာရီအတွင်း သုံးခွင့် ပြည့်သွားပါပြီ — "
                "ခဏနေမှ ပြန်စမ်းပါ")
_LE_SOON_MSG = "ခဏလေး စောင့်ပြီး ပြန်စမ်းပါ"


def _le_check(ip, kind, minutes):
    """(ok, retry_after_s, burmese_msg) for one call costing
    `minutes` of `kind` ('tr' or 'tts'). Checks the per-IP
    day/hour/call budgets and the global day budget. Records
    nothing — the caller records only on success."""
    now = time.time()
    if kind == "tr":
        day_cap, hour_cap, calls_cap, glob_cap = (
            _LE_TR_DAY_MIN, _LE_TR_HOUR_MIN, _LE_TR_CALLS_MIN,
            _LE_TR_GLOBAL_DAY_MIN)
    else:
        day_cap, hour_cap, calls_cap, glob_cap = (
            _LE_TTS_DAY_MIN, None, _LE_TTS_CALLS_MIN,
            _LE_TTS_GLOBAL_DAY_MIN)
    with _LE_STATE_LOCK:
        state = _le_state_load()
        ips = state.setdefault("ips", {})
        rec = ips.setdefault(ip, {"tr": [], "tts": []})
        glob = state.setdefault("global", {"tr": [], "tts": []})
        for key in ("tr", "tts"):
            rec[key] = _le_prune(rec.get(key, []), now)
            glob[key] = _le_prune(glob.get(key, []), now)
        _le_state_save(state)
        ev = rec.get(kind, [])
        gev = glob.get(kind, [])
        if _le_window_sum(ev, now, 86400.0) + minutes > day_cap:
            return False, _le_retry_after(ev, now), _LE_DAY_MSG
        if hour_cap is not None and \
                _le_window_sum(ev, now, 3600.0) + minutes > hour_cap:
            return False, _le_retry_after(ev, now, 3600.0), _LE_HOUR_MSG
        if _le_window_count(ev, now, 60.0) >= calls_cap:
            return False, _le_retry_after(ev, now, 60.0), _LE_SOON_MSG
        if _le_window_sum(gev, now, 86400.0) + minutes > glob_cap:
            return False, _le_retry_after(gev, now), _LE_DAY_MSG
    return True, 0, ""


def _le_record(ip, kind, minutes):
    """Record one successful call's minutes against the per-IP
    and global budgets."""
    now = time.time()
    with _LE_STATE_LOCK:
        state = _le_state_load()
        ips = state.setdefault("ips", {})
        rec = ips.setdefault(ip, {"tr": [], "tts": []})
        glob = state.setdefault("global", {"tr": [], "tts": []})
        rec.setdefault(kind, []).append([now, float(minutes)])
        glob.setdefault(kind, []).append([now, float(minutes)])
        _le_state_save(state)


def _le_rate_limited(resp_msg, retry):
    resp = jsonify({"error": resp_msg, "retry_after": retry})
    if retry:
        resp.headers["Retry-After"] = str(retry)
    return resp, 429


@app.post("/api/le/transcribe")
def le_transcribe():
    """Build 292: LegendEdit auto-captions. Multipart `file`
    (audio/video) in, {words, segments, language, duration,
    model} out. No login, no charge. Same-origin + per-IP
    budgets are the gate; Groq is the only engine — a Groq
    failure fails loudly, no local-whisper fallback here."""
    from pipeline import groq_transcribe
    if not _le_same_origin():
        return jsonify({"error": "ဒီ လုပ်ဆောင်ချက် ဒီကနေ မရပါ"}), 403
    ip = _client_ip()
    f = request.files.get("file")
    if f is None or not (f.filename or "").strip():
        return jsonify({"error": "ဖိုင် မပါပါ — audio/video ဖိုင် တင်ပါ"}), 400
    name = (f.filename or "").strip()
    ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in _LE_UPLOAD_EXTS:
        return jsonify({"error": "ဒီ ဖိုင် အမျိုးအစား မရပါ"}), 400
    tmpd = tempfile.TemporaryDirectory(prefix="le-tr-")
    try:
        dest = Path(tmpd.name) / ("upload" + ext)
        total = 0
        try:
            with open(dest, "wb") as out:
                while True:
                    chunk = f.stream.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > _LE_MAX_UPLOAD_BYTES:
                        return jsonify({"error": "ဖိုင် ကြီးလွန်းပါတယ် — အများဆုံး 500 MB ပဲ တင်လို့ရပါတယ်"}), 413
                    out.write(chunk)
        except Exception:
            return jsonify({"error": "ဖိုင် တင်တာ မအောင်မြင်ပါ — ပြန်စမ်းပါ"}), 400
        try:
            dur = probe_duration(dest)
        except Exception:
            dur = 0
        if not dur or dur <= 0:
            return jsonify({"error": "ဖိုင် ကို audio/video အဖြစ် ဖတ်လို့ မရပါ — ဖိုင် အမှန် ပြန်တင်ပါ"}), 400
        minutes = dur / 60.0
        if math.ceil(minutes) > _max_video_minutes():
            return jsonify({"error": _too_long_msg(math.ceil(minutes))}), 400
        ok, retry, msg = _le_check(ip, "tr", minutes)
        if not ok:
            return _le_rate_limited(msg, retry)
        wav = Path(tmpd.name) / "audio16k.wav"
        try:
            sh(["ffmpeg", "-y", "-v", "error", "-i", str(dest),
                "-vn", "-ac", "1", "-ar", "16000", str(wav)])
        except Exception:
            return jsonify({"error": "ဖိုင် ကို audio အဖြစ် ဖတ်လို့ မရပါ — ဖိုင် အမှန် ပြန်တင်ပါ"}), 400
        try:
            got = groq_transcribe.transcribe_audio(wav, Path(tmpd.name))
        except Exception as e:
            kind = getattr(e, "kind", "error")
            print(f"[le] transcribe groq failed kind={kind} {e}",
                  flush=True)
            if kind == "http_429":
                return jsonify({"error": "🙏 တောင်းပန်ပါတယ် — ဒီနေ့ အတွက် အသံ နားထောင်ခွင့် ပြည့်သွားပါပြီ။ မနက်ဖြန် ပြန်စမ်းပါ"}), 503
            return jsonify({"error": "🙏 တောင်းပန်ပါတယ် — အသံ နားထောင်တဲ့ service ခဏ မရ ဖြစ်နေပါတယ်။ ခဏနေမှ ပြန်စမ်းပါ"}), 502
        actual = float(got.get("duration") or dur) / 60.0
        _le_record(ip, "tr", actual)
        return jsonify({"ok": True,
                        "words": got.get("words") or [],
                        "segments": got.get("segments") or [],
                        "language": got.get("language") or "",
                        "duration": got.get("duration") or dur,
                        "model": got.get("model") or ""})
    finally:
        tmpd.cleanup()


@app.post("/api/le/tts")
def le_tts():
    """Build 292: LegendEdit AI voice. JSON {text, voice_style}
    in (voice_style is a built-in style key, default Thiha),
    spoken mp3 bytes out. No login, no charge. Same-origin +
    per-IP budgets are the gate; the voice is the app's existing
    Thiha TTS path (tts.synthesize_text), engine unchanged."""
    if not _le_same_origin():
        return jsonify({"error": "ဒီ လုပ်ဆောင်ချက် ဒီကနေ မရပါ"}), 403
    ip = _client_ip()
    data = request.get_json(force=True, silent=True) or {}
    text = (data.get("text") or "").strip()
    if not text:
        return jsonify({"error": "စာသား မပါပါ — အသံ ထွက်စေချင်တဲ့ စာသား ထည့်ပါ"}), 400
    if len(text) > _LE_TTS_MAX_CHARS:
        return jsonify({"error": f"စာသား ရှည်လွန်းပါတယ် — အများဆုံး {_LE_TTS_MAX_CHARS} စာလုံး ပဲ ရပါတယ်"}), 400
    style = tts.resolve_style(data.get("voice_style"))
    est_min = max(0.25, len(text) / _LE_TTS_EST_CHARS_PER_MIN)
    ok, retry, msg = _le_check(ip, "tts", est_min)
    if not ok:
        return _le_rate_limited(msg, retry)
    tmpd = tempfile.TemporaryDirectory(prefix="le-tts-")
    try:
        out = Path(tmpd.name) / "voice.mp3"
        try:
            provider = tts.synthesize_text(text, style["key"], out)
        except Exception as e:
            print(f"[le] tts failed: {e}", flush=True)
            return jsonify({"error": "🙏 တောင်းပန်ပါတယ် — အသံ ထုတ်တဲ့ service ခဏ မရ ဖြစ်နေပါတယ်။ ခဏနေမှ ပြန်စမ်းပါ"}), 502
        try:
            audio = out.read_bytes()
        except Exception:
            audio = b""
        if not audio:
            return jsonify({"error": "🙏 တောင်းပန်ပါတယ် — အသံ ထုတ်တဲ့ service ခဏ မရ ဖြစ်နေပါတယ်။ ခဏနေမှ ပြန်စမ်းပါ"}), 502
        try:
            dur = probe_duration(out)
        except Exception:
            dur = 0
        actual = (dur / 60.0) if dur else est_min
        _le_record(ip, "tts", actual)
        resp = Response(audio, mimetype="audio/mpeg")
        resp.headers["Content-Disposition"] = 'attachment; filename="voice.mp3"'
        resp.headers["X-LE-Duration"] = str(round(dur, 3))
        resp.headers["X-LE-Voice"] = style["key"]
        resp.headers["X-LE-Provider"] = provider
        return resp
    finally:
        tmpd.cleanup()




@app.get("/api/voices")
@app.get("/api/voices")
def voices():
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    # Build 200: the picker offers voice STYLES from the one
    # shared table in pipeline.tts (the two my-MM voices × three
    # pitch variants) — ids are style keys, resolved to a real
    # voice + pitch at job creation. Static on purpose: the table
    # IS the catalogue, so the picker works even when the live
    # edge-tts voice list cannot be reached.
    # Build 207: every entry also carries the voice-library
    # fields (name / tag / desc / preview) for the library-sheet
    # picker; the built-in previews live at /voice-previews/
    # std-<key>.mp3 and are generated lazily on first request.
    # Build 297: standard voices only — Gemini voices,
    # ElevenLabs registry voices, clones and favourites are
    # gone with those APIs.
    out = [{"id": s["key"], "label": s["label"], "name": s["name"],
            "tag": s["tag"], "desc": s["desc"],
            "roles": s.get("roles") or ["narration"],
            "gender": s.get("gender"),
            "preview": f"/voice-previews/std-{s['key']}.mp3"}
           for s in tts.style_library()]
    return jsonify({"voices": out})




_PREVIEW_DIR = ROOT / "voice_previews"
_SAMPLE_TEXT = "မင်္ဂလာပါ။ ဒါကတော့ ကျွန်တော့်ရဲ့ အသံနမူနာတစ်ခုပါ။"


_STD_PREVIEW_LOCK = threading.Lock()


def _ensure_std_preview(style_key):
    """Lazily synthesize a built-in style's preview clip ONCE
    and cache it in the voice-previews dir (build 207).
    Returns the file path, or None — unknown style, or the
    synthesis failed (the picker row then simply has no working
    preview; the front-end hides the button on audio error)."""
    path = _PREVIEW_DIR / f"std-{style_key}.mp3"
    if path.exists():
        return path
    if style_key not in tts.STYLE_BY_KEY:
        return None
    with _STD_PREVIEW_LOCK:
        if path.exists():
            return path
        tmp = _PREVIEW_DIR / f"std-{style_key}.tmp.mp3"
        try:
            _PREVIEW_DIR.mkdir(parents=True, exist_ok=True)
            tts.synthesize_sample(_SAMPLE_TEXT, style_key, tmp)
            tmp.replace(path)
        except Exception:
            try:
                tmp.unlink(missing_ok=True)
            except Exception:
                pass
            return None
    return path if path.exists() else None










@app.get("/voice-previews/<name>")
@app.get("/voice-previews/<name>")
def voice_preview_file(name):
    """Serve a voice-library preview clip (build 207). Strict
    filename shape — std-<style key>.mp3 only (build 297:
    the el-/gm-/usr- premium/clone previews are gone with
    those voices), no traversal. Built-in clips generate
    lazily on first request."""
    if not re.fullmatch(r"std-[A-Za-z0-9_-]{1,64}\.mp3", name or ""):
        return jsonify({"error": "မရှိပါ"}), 404
    path = _PREVIEW_DIR / name
    if not path.exists():
        _ensure_std_preview(name[4:-4])
    if not path.exists():
        return jsonify({"error": "မရှိပါ"}), 404
    return send_file(path, mimetype="audio/mpeg")


def _public_url_ok(url):
    """SSRF guard: downloads run server-side, so a customer-supplied
    link must resolve to PUBLIC addresses only — no loopback,
    private, link-local, reserved or multicast targets (a hostname
    with ANY bad record is refused whole)."""
    import ipaddress
    import socket
    from urllib.parse import urlparse
    try:
        host = urlparse(url).hostname
        if not host:
            return False
        for info in socket.getaddrinfo(host, None,
                                       proto=socket.IPPROTO_TCP):
            ip = ipaddress.ip_address(info[4][0])
            if ip.is_private or ip.is_loopback or ip.is_link_local \
                    or ip.is_reserved or ip.is_multicast \
                    or ip.is_unspecified:
                return False
        return True
    except Exception:
        return False


def _src_valid(path):
    """A cached preview source is reusable only as a COMPLETE,
    probeable video — a truncated file left by an interrupted
    download must never poison the cache for every later job on
    the same link."""
    try:
        return path.exists() and path.stat().st_size > 50_000 \
            and probe_duration(path) > 0
    except Exception:
        return False


_PREVIEW_HITS = {}


def _preview_allowed():
    """Previews fetch arbitrary URLs on the server's bandwidth:
    cap them per user (or per IP when accounts are off)."""
    me = _current_user()
    key = f"u{me['id']}" if me else f"ip:{_client_ip()}"
    now = time.time()
    hits = [t for t in _PREVIEW_HITS.get(key, []) if now - t < 3600]
    if len(hits) >= 30:
        _PREVIEW_HITS[key] = hits
        return False
    hits.append(now)
    _PREVIEW_HITS[key] = hits
    return True


def _preview_dir(url, quality=None):
    """Preview cache identity (build 203, audit V08).

    With a quality, the pid hashes URL + quality, so an hd entry
    and a 480p entry for the same link are independent cache
    entries that can never evict or overwrite each other (before,
    the URL-only key made alternating-quality requests unlink and
    re-download over one shared file). Without a quality this
    returns the LEGACY pre-203 pid — kept deliberately as the
    read path for entries cached before build 203 and as the
    bot prepare flow's own key (the bot downloads before the
    customer picks a quality, and _preview_quality() on the
    entry's source_info.json still gates job reuse). The "\\n"
    separator cannot appear in a cleaned URL, so a keyed pid can
    never collide with a legacy one."""
    if quality:
        pid = hashlib.sha256(
            f"{url}\n{quality}".encode("utf-8")).hexdigest()[:12]
    else:
        pid = hashlib.sha256(url.encode("utf-8")).hexdigest()[:12]
    return pid, PREVIEWS_DIR / pid


def _preview_dirs_for(url):
    """Every cache dir a URL may own: the legacy entry plus one
    keyed entry per quality (deduped, order-stable)."""
    out, seen = [], set()
    for q in (None, "hd", "720", "480"):
        pid, pdir = _preview_dir(url, q)
        if pid not in seen:
            seen.add(pid)
            out.append((pid, pdir))
    return out


# Per-key preview locks (build 203, audit V08): the same
# lock-dict pattern as pipeline/telegram_send._chat_lock. One
# lock per preview pid serializes that entry's whole
# check -> download -> publish sequence, so two concurrent
# previews of the same URL+quality coalesce onto ONE download
# instead of both unlinking and streaming into the same file.
_PREVIEW_LOCKS = {}
_PREVIEW_LOCKS_G = threading.Lock()


def _preview_lock(pid):
    with _PREVIEW_LOCKS_G:
        lk = _PREVIEW_LOCKS.get(pid)
        if lk is None:
            lk = _PREVIEW_LOCKS[pid] = threading.Lock()
        return lk


def _active_preview_dirs():
    """Preview dirs an ACTIVE (queued/running) job still depends
    on via its source_path. Cleanup and the sweeper must never
    remove these (build 203, audit V08): before, one job's
    cleanup could rmtree the shared preview dir out from under
    another job that had not reached phase 1 yet."""
    out = set()
    for j in list(JOBS.values()):
        if j.get("status") in ("queued", "running"):
            sp = j.get("source_path")
            if sp:
                out.add(str(Path(sp).parent))
    return out


def _preview_quality(pdir):
    """Which download quality a cached preview was fetched at
    (build 167). download() records it in source_info.json; a
    preview cached before build 167 has no record and was fetched
    with the old light (<=720p) selectors, so it counts as "720".
    A job may reuse the cached file ONLY when this matches the
    quality the customer picked — otherwise phase 1 downloads
    fresh at the picked quality."""
    try:
        meta = json.loads((Path(pdir) / "source_info.json")
                          .read_text(encoding="utf-8"))
        q = meta.get("quality")
        if q in ("hd", "720", "480"):
            return q
    except Exception:
        pass
    return "720"


# Build 202 (audit V05): preview work is BOUNDED. A preview used
# to run a full download synchronously inside the request, outside
# the job queue — enough slow previews could occupy all 8 Waitress
# threads and stall logins. Now at most _PREVIEW_MAX_CONCURRENT
# preview downloads run at once (overflow gets an immediate 429),
# each download runs under a hard total deadline, and a source
# longer than _PREVIEW_MAX_DURATION_S is refused as a preview
# (the wizard's skip button still lets the customer submit the
# job directly, where build 247's MAX_VIDEO_MINUTES customer
# cap then applies; build 247 also exempts ADMIN accounts
# from this preview cap — see make_preview). The
# per-user 30/hour admission cap and the login gate are unchanged.
_PREVIEW_SEM = threading.Semaphore(2)
_PREVIEW_DEADLINE_S = 180
_PREVIEW_MAX_DURATION_S = 10800  # 3 hours (build 241: was 60 min —
# ~2-hour dramas are the core content, so the old cap refused the
# main use. The cap bounds only this DOWNLOAD path; uploaded files
# take /api/frame-upload, which never had a duration cap — the
# file is already local and an ffmpeg seek is O(1) in duration)


def _preview_download_bounded(url, pdir, quality):
    """Run one preview download on a worker thread under the
    total deadline. Returns ("ok", None), ("timeout", None) or
    ("error", exception).

    A Python thread cannot be killed, so on timeout the worker
    may run on in the background; the caller passes a STAGING
    dir (build 203), so its writes stay inside that staging dir
    — the caller removes it and releases the slot, and a
    late-finishing worker can only ever write into the staging
    dir (at worst recreating it as garbage the startup sweep
    collects); it can never touch the published cache entry.
    The download itself is bounded by the V04 byte cap plus
    download()'s per-request socket timeouts."""
    box = {}

    def _go():
        try:
            dl_mod.download(url, pdir, quality=quality)
        except Exception as e:  # surfaced by the caller
            box["err"] = e

    t = threading.Thread(target=_go, daemon=True)
    t.start()
    t.join(_PREVIEW_DEADLINE_S)
    if t.is_alive():
        return "timeout", None
    if "err" in box:
        return "error", box["err"]
    return "ok", None


@app.post("/api/preview")
def make_preview():
    """Download (once, cached by URL+quality) and report
    size/duration for the editor."""
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    data = request.get_json(force=True)
    _me = _current_user()  # build 247: the preview cap exempts admins
    url = dl_mod.clean_url(data.get("url") or "")
    if not url.startswith(("http://", "https://")):
        return jsonify({"error": "လင့်ခ် မမှန်ပါ"}), 400
    if not _public_url_ok(url):
        return jsonify({"error": "ဒီ လင့်ခ် ကို သုံးလို့ မရပါ"}), 400
    if not _preview_allowed():
        return jsonify({"error": "ခဏ ခဏ မစမ်းပါနဲ့ — ခဏ စောင့်ပြီး ပြန် စမ်းပါ"}), 429
    # Build 183: the wizard already knows the quality the customer
    # picked on this step — fetch the preview AT that quality so
    # the cached file is exactly the rendition the eventual job
    # will reuse (before, the preview always pulled the hd master
    # and a 720/480 job then downloaded a second time). A cached
    # preview fetched at a DIFFERENT quality is re-fetched at the
    # requested one; the job-side quality check in create_job
    # stays as the guarantee when the two still differ.
    quality = dl_mod.norm_quality(data.get("quality"))
    pid, pdir = _preview_dir(url, quality)
    # Build 203 (audit V08): the whole check -> download ->
    # publish sequence runs under this entry's own lock, so
    # parallel previews of the same URL+quality coalesce onto
    # ONE download (the second caller waits, then hits the
    # fresh entry); different qualities hold different locks
    # and different dirs and never disturb each other.
    with _preview_lock(pid):
        serve_pid, serve_dir = pid, pdir
        src = pdir / "source.mp4"
        try:
            if not _src_valid(src):
                # Deliberate legacy read path: an entry cached
                # before build 203 (or by the bot prepare flow)
                # under the URL-only key still serves when it
                # was fetched at THIS quality. Read-only here —
                # a quality mismatch downloads into the keyed
                # entry and leaves the legacy entry intact for
                # its own quality's callers (no more thrash).
                lpid, ldir = _preview_dir(url)
                if ldir != pdir \
                        and _src_valid(ldir / "source.mp4") \
                        and _preview_quality(ldir) == quality:
                    serve_pid, serve_dir = lpid, ldir
                    src = ldir / "source.mp4"
            if serve_dir == pdir and not _src_valid(src):
                # Build 202 (audit V05): only a couple of preview
                # downloads may run at once — the rest of the web
                # threads stay free for logins and status calls.
                if not _PREVIEW_SEM.acquire(blocking=False):
                    return jsonify({"error": "Preview အလုပ် များနေပါတယ် — "
                                             "ခဏ စောင့်ပြီး ပြန် စမ်းပါ"}), 429
                # Download into a staging sibling dir; the entry
                # at the key is replaced only once a complete
                # download exists (atomic publish below), so a
                # failed or interrupted download never destroys
                # a previously valid entry.
                staging = PREVIEWS_DIR / (
                    pid + ".tmp-" + uuid.uuid4().hex[:8])
                staging.mkdir(parents=True, exist_ok=True)
                try:
                    state, err = _preview_download_bounded(
                        url, staging, quality)
                finally:
                    _PREVIEW_SEM.release()
                if state == "timeout":
                    # The still-running worker writes only into
                    # the staging dir; drop it and report. The
                    # slot is already released.
                    shutil.rmtree(staging, ignore_errors=True)
                    return jsonify({"error": "Preview ဒေါင်းတာ အချိန် "
                                             "ကုန်သွားပါတယ် — ခဏနေပြီး "
                                             "ပြန် စမ်းပါ"}), 504
                if state == "error":
                    shutil.rmtree(staging, ignore_errors=True)
                    raise err
                shutil.rmtree(pdir, ignore_errors=True)
                os.rename(staging, pdir)
                src = pdir / "source.mp4"
            dur = probe_duration(src)
            if dur > _PREVIEW_MAX_DURATION_S and not (
                    _me and _me["role"] == "admin"):
                # A preview exists to pick a blur spot; an overlong
                # source is refused (and not kept cached) — the job
                # itself is unaffected and can be submitted directly.
                # Build 247: ADMIN accounts are exempt — the owner's
                # own long videos preview like any other source.
                src.unlink(missing_ok=True)
                (serve_dir / "source_info.json").unlink(missing_ok=True)
                return jsonify({"error": "ဒီ video က အရမ်း ရှည်နေလို့ "
                                         "preview မရပါ (အများဆုံး "
                                         "၃ နာရီ) — preview မပါဘဲ job "
                                         "တိုက်ရိုက် တင်လို့ ရပါတယ်"}), 400
            w, h = fx_mod.video_size(src)
        except Exception as e:
            # Build 166 (fix F1): polite Burmese category to the
            # customer; the raw error is logged server-side only.
            print(f"[preview] FAILED {url}: {str(e)[:400]}", flush=True)
            return jsonify({"error": dl_mod.polite_error(e, url)}), 502
    title = None
    info_p = serve_dir / "source_info.json"
    if info_p.exists():
        try:
            title = json.loads(info_p.read_text(encoding="utf-8")).get("title")
        except Exception:
            pass
    return jsonify({"preview_id": serve_pid, "duration": round(dur, 2),
                    "width": w, "height": h, "title": title,
                    "quality": quality})


@app.get("/api/preview/<pid>/frame")
def preview_frame(pid):
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    src = PREVIEWS_DIR / pid / "source.mp4"
    if not src.exists():
        return jsonify({"error": "preview မတွေ့ပါ"}), 404
    try:
        t = float(request.args.get("t", "2"))
    except ValueError:
        t = 2.0
    dur = probe_duration(src)
    t = min(max(t, 0.0), max(dur - 0.15, 0.0))
    frame = PREVIEWS_DIR / pid / f"frame_{t:.1f}.jpg"
    if not frame.exists():
        sh(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}", "-i", str(src),
            "-frames:v", "1", "-q:v", "3", str(frame)])
    return send_file(frame, mimetype="image/jpeg")


@app.post("/api/frame-upload")
def frame_upload():
    """Build 226 (audit F-04): ONE frame from an uploaded
    video file, for the editor (the dub wizard)
    when the source is a file instead of a link —
    the link path draws on /api/preview frames, but an upload
    had no frame at all, so blur/logo boxes were placed
    blind. Session-authenticated like every route here (the
    accounts guard covers /api/*), rate-capped like previews;
    the file passes the upload extension whitelist + a real
    probe, serves this one grab (preview_frame's ffmpeg
    verbatim), and is deleted — nothing is kept. Duration and
    dimensions ride in headers for the editor. Build 242: an
    upload_token form field names a finished chunked upload
    instead of the file part — the grab reads the staged
    file in place and keeps it (only a job spends a token)."""
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    if not _preview_allowed():
        print("[frame-upload] FAILED rate cap hit", flush=True)
        return jsonify({"error": "ခဏ ခဏ မစမ်းပါနဲ့ — ခဏ စောင့်ပြီး "
                                 "ပြန် စမ်းပါ"}), 429
    f = request.files.get("file")
    staged = None
    if f is None or not (f.filename or "").strip():
        # Build 242: the file may already be on the server
        # as a finished chunked upload — the token names it
        # and the grab below reads the staged file IN PLACE
        # (no copy, and a frame grab never spends the token;
        # the job that follows is what spends it).
        token = (request.form.get("upload_token") or "").strip()
        if token:
            staged = _upload_for_token(token, _current_user())
            if staged is None:
                print("[frame-upload] FAILED upload token "
                      "unresolvable", flush=True)
                return jsonify({"error": "တင်ထားတဲ့ ဖိုင် "
                                         "မတွေ့တော့ပါ — ဖိုင် "
                                         "ပြန် တင်ပါ"}), 400
        if staged is None:
            print("[frame-upload] FAILED no file in request", flush=True)
            return jsonify({"error": "ဖိုင် မပါပါ"}), 400
    if staged is not None:
        name = staged["name"]
        ext = staged["ext"]
    else:
        name = (f.filename or "").strip()
        ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in UPLOAD_EXTS:
        print(f"[frame-upload] FAILED bad extension {name!r} "
              f"ext={ext!r}", flush=True)
        return jsonify({"error": "ဒီ ဖိုင် အမျိုးအစား မရပါ — mp4, mkv, "
                                 "mov, avi, webm ဖိုင် ပဲ ရပါတယ်"}), 400
    tmp = PREVIEWS_DIR / ("frameup-" + uuid.uuid4().hex[:12])
    tmp.mkdir(parents=True, exist_ok=True)
    try:
        if staged is not None:
            dest = Path(staged["path"])
        else:
            dest = tmp / ("upload" + ext)
            total = 0
            too_big = False
            with open(dest, "wb") as out:
                while True:
                    chunk = f.stream.read(1024 * 1024)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > dl_mod.MAX_DOWNLOAD_BYTES:
                        too_big = True
                        break
                    out.write(chunk)
            if too_big:
                print(f"[frame-upload] FAILED too big {name!r} "
                      f"bytes>{dl_mod.MAX_DOWNLOAD_BYTES}", flush=True)
                return jsonify({"error": "ဖိုင် အရွယ် ကြီးလွန်းပါတယ် — "
                                         "အများဆုံး 2 GB ပဲ ရပါတယ်"}), 400
        probe_err = ""
        try:
            dur = probe_duration(dest)
            w, h = fx_mod.video_size(dest)
        except Exception as e:
            dur, w, h = 0, 0, 0
            probe_err = str(e)[:200]
        if not dur or dur <= 0 or not w:
            # Build 241: log it — this return used to be the only
            # trace of an unreadable upload, and the client could
            # not tell it apart from any other preview failure.
            print(f"[frame-upload] FAILED unreadable {name}: "
                  f"dur={dur} w={w} err={probe_err}", flush=True)
            return jsonify({"error": "ဖိုင် ကို ဗီဒီယို အဖြစ် ဖတ်လို့ "
                                     "မရပါ — ဗီဒီယို ဖိုင် အမှန် "
                                     "ပြန်တင်ပါ"}), 400
        try:
            t = float(request.form.get("t") or 2)
        except (TypeError, ValueError):
            t = 2.0
        t = min(max(t, 0.0), max(dur - 0.15, 0.0))
        frame = tmp / "frame.jpg"
        try:
            sh(["ffmpeg", "-y", "-v", "error", "-ss", f"{t:.2f}",
                "-i", str(dest), "-frames:v", "1", "-q:v", "3",
                str(frame)])
            payload = frame.read_bytes()
        except Exception as e:
            # Build 241: a failed grab used to escape as a bare
            # Flask 500 (an HTML page), which the wizard could
            # only collapse into the generic "preview မရပါ".
            # Log it server-side and answer JSON like every
            # other failure on this route.
            print(f"[frame-upload] FAILED frame grab {name}: "
                  f"{str(e)[:300]}", flush=True)
            return jsonify({"error": "ဒီ ဖိုင်ကနေ preview ပုံ "
                                     "ယူလို့ မရပါ — ဖိုင် ပြန်စစ်ပြီး "
                                     "ပြန် စမ်းပါ"}), 500
        resp = Response(payload, mimetype="image/jpeg")
        resp.headers["X-Video-Duration"] = f"{dur:.2f}"
        resp.headers["X-Video-Width"] = str(w)
        resp.headers["X-Video-Height"] = str(h)
        return resp
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


@app.post("/api/logo")
def upload_logo():
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    f = request.files.get("logo")
    if not f or not f.filename:
        return jsonify({"error": "logo ဖိုင် မပါပါ"}), 400
    ext = Path(f.filename).suffix.lower()
    if ext not in (".png", ".jpg", ".jpeg", ".webp"):
        return jsonify({"error": "PNG/JPG/WebP ပဲ ရပါတယ်"}), 400
    lid = uuid.uuid4().hex[:12]
    f.save(UPLOADS_DIR / f"{lid}{ext}")
    return jsonify({"logo_id": lid})


def _build_fx(data):
    """Normalize the editor payload into the fx dict run_job/pipeline.fx eats."""
    fx_in = data.get("fx") or {}
    fx = {}
    # Build 209: multi-region blur. fx_in["blur_boxes"] (a list,
    # count capped in _new_job) normalizes into fx["blur_boxes"],
    # and fx["blur"] mirrors box #1 — the primary — so the
    # subtitle-placement rule (build 123) and every pre-209
    # reader keep working unchanged. Entries that fail to parse
    # or have no area are dropped. Without a list, the legacy
    # single fx_in["blur"] path below is byte-identical to
    # build 208.
    boxes = []
    if isinstance(fx_in.get("blur_boxes"), list):
        for b in fx_in["blur_boxes"]:
            if not isinstance(b, dict):
                continue
            try:
                box = {"x": float(b["x"]), "y": float(b["y"]),
                       "w": float(b["w"]), "h": float(b["h"]),
                       "strength": float(b.get("strength") or 20)}
            except (KeyError, TypeError, ValueError):
                continue
            if box["w"] <= 0 or box["h"] <= 0:
                continue
            boxes.append(box)
    blur = fx_in.get("blur")
    if boxes:
        fx["blur_boxes"] = boxes
        fx["blur"] = boxes[0]
    elif blur:
        fx["blur"] = {"x": float(blur["x"]), "y": float(blur["y"]),
                      "w": float(blur["w"]), "h": float(blur["h"]),
                      "strength": float(blur.get("strength") or 20)}
    logo_in = fx_in.get("logo") or {}
    logo_id = logo_in.get("logo_id")
    if logo_id:
        matches = list(UPLOADS_DIR.glob(f"{logo_id}.*"))
        if matches:
            fx["logo"] = {"path": str(matches[0]),
                          "pos_x": float(logo_in.get("pos_x", 1.0)),
                          "pos_y": float(logo_in.get("pos_y", 0.0)),
                          "size_pct": float(logo_in.get("size_pct", 18)),
                          "opacity": float(logo_in.get("opacity", 70)),
                          "saturation": float(logo_in.get("saturation", 100))}
    asp_in = fx_in.get("aspect") or {}
    if asp_in.get("ratio") in fx_mod.ASPECT_DIMS:
        style = asp_in.get("style")
        fx["aspect"] = {"ratio": asp_in["ratio"],
                        "style": style if style in fx_mod.ASPECT_STYLES
                        else "blur"}
    return fx


def _karaoke_from_data(data):
    """Build 231: the karaoke tick, one parse for every create
    (web JSON True, form "1"/"true"/"on"/"yes")."""
    v = (data or {}).get("karaoke")
    return v is True or (isinstance(v, str)
                         and v.strip().lower()
                         in ("1", "true", "on", "yes"))




FONT_LABELS = {
    "noto": "Noto Sans Myanmar — ထူ (ရုပ်ရှင်ပုံစံ မူလ)",
    "pyidaungsu": "ပြည်ထောင်စု (Pyidaungsu)",
    "padauk": "ပိတောက် (Padauk Bold)",
}


@app.get("/api/fonts")
def fonts():
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    from pipeline import burn as burn_mod
    return jsonify([{"id": k, "label": FONT_LABELS.get(k, k)}
                    for k in burn_mod.FONT_CHOICES])


# ---------- Off-host backup (build 273) ----------
# Customer credit balances and the app settings exist ONLY on
# this VPS; the same-host _backup_loop cannot help if the box
# itself dies. Once a day this section packs the four money /
# identity sources into one archive, encrypts it, and sends it
# to the FIXED admin Telegram chat as a document — the copy
# lives off-host, in the owner's own Telegram.
#
# The four sources, where each actually lives in the deployed
# layout (all under ROOT = the app dir):
#   * users.db — accounts, the credit ledger, sessions, and
#     the app_meta settings table. Archived through the SQLite
#     backup API, never as a raw copy of the live file (a
#     mid-write copy can tear a page — the build-204/B4
#     lesson the same-host loop already learned).
#   * .env — every Admin-card setting + every API key.
#   * .tg_recipients.json — the Telegram recipients data.
#   * the app settings proper — the app_meta table, exported
#     from that same snapshot as app_meta.json so each of the
#     four sources is individually restorable.
#
# Encryption is openssl symmetric AES-256-CBC with PBKDF2
# (salted, stock defaults) — a stock tool, so the owner can
# decrypt the file anywhere with the standard command the
# Admin card documents, typed exactly as shown. The passphrase the owner sets in the
# card is held ONLY in a dedicated chmod-600 file
# (.backup_pass, next to .env — the same protection class as
# the bot token in .env): unattended daily encryption is
# impossible unless the app can read it, but it is never in
# the database, never in .env, never inside the archive it
# protects, never accepted via chat, and no endpoint ever
# returns it — GET reports only whether one is set. openssl
# reads it via -pass file:, so it never appears in argv.
#
# The scheduler (_offsite_backup_loop, started with the other
# production loops) ticks every _BACKUP_TICK_S and runs when
# the last SUCCESS is over 24 h old AND a passphrase is set;
# with none set, nothing is created and nothing is sent, and
# the card shows that state plainly. Every attempt records
# its outcome in .backup_state.json; a failure is retried at
# the next tick. Nothing in this section can raise into the
# app or block a job.

_BACKUP_TICK_S = 900
_BACKUP_MAX_AGE_S = 24 * 3600
_BACKUP_FILE_PREFIX = "vt-backup-"


def _backup_pass_path():
    return ROOT / ".backup_pass"


def _backup_state_path():
    return ROOT / ".backup_state.json"


def _backup_passphrase():
    """The owner-set backup passphrase (the first line of the
    600 file), or "" when unset. Read live on every call so a
    card save applies without a restart."""
    try:
        lines = _backup_pass_path().read_text(
            encoding="utf-8").splitlines()
        return lines[0].strip() if lines else ""
    except Exception:
        return ""


def _backup_configured():
    return bool(_backup_passphrase())


def _backup_state():
    st = {"last_run": None, "last_ok": None,
          "last_result": None, "last_error": ""}
    try:
        saved = json.loads(
            _backup_state_path().read_text(encoding="utf-8"))
        if isinstance(saved, dict):
            for k in st:
                if k in saved:
                    st[k] = saved[k]
    except Exception:
        pass
    return st


def _backup_save_state(st):
    try:
        p = _backup_state_path()
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(st), encoding="utf-8")
        tmp.replace(p)
    except Exception:
        pass


def _backup_due(now=None, st=None, configured=None):
    """The scheduler's due check, factored pure (like
    _watchdog_tick) so proofs can drive it: due iff a
    passphrase is set AND the last successful backup is more
    than 24 h old (or none ever succeeded)."""
    if configured is None:
        configured = _backup_configured()
    if not configured:
        return False
    if st is None:
        st = _backup_state()
    if now is None:
        now = time.time()
    last_ok = st.get("last_ok")
    return not last_ok or (now - float(last_ok)) > _BACKUP_MAX_AGE_S


class _BackupError(Exception):
    pass


def _backup_collect(stage):
    """Stage the four sources into `stage` (a Path) and return
    their archive names. A missing source raises _BackupError
    naming it — a partial backup must never ship silently."""
    import sqlite3 as _sq
    db_src = ROOT / "users.db"
    if not db_src.exists():
        raise _BackupError("users.db မတွေ့ပါ")
    c1 = _sq.connect(str(db_src))
    try:
        c2 = _sq.connect(str(stage / "users.db"))
        try:
            c1.backup(c2)
            rows = c2.execute(
                "SELECT key, value FROM app_meta "
                "ORDER BY key").fetchall()
        finally:
            c2.close()
    finally:
        c1.close()
    (stage / "app_meta.json").write_text(
        json.dumps(dict(rows), ensure_ascii=False, indent=1,
                   sort_keys=True), encoding="utf-8")
    for name in (".env", ".tg_recipients.json"):
        src = ROOT / name
        if not src.exists():
            raise _BackupError(f"{name} မတွေ့ပါ")
        shutil.copy2(src, stage / name)
    return ["users.db", "app_meta.json", ".env",
            ".tg_recipients.json"]


def _backup_run():
    """One off-host backup attempt; NEVER raises. Returns
    {"ok", "error", "at"} and records the outcome in the
    state file. With no passphrase set it creates nothing,
    sends nothing, and reports the unset state."""
    import subprocess
    import tarfile
    now = time.time()
    res = {"ok": False, "error": None, "at": now}
    if not _backup_configured():
        res["error"] = "backup passphrase မသတ်မှတ်ရသေးပါ"
        return res
    stage = None
    try:
        stage = Path(tempfile.mkdtemp(prefix="vt-backup-"))
        names = _backup_collect(stage)
        date = time.strftime("%Y-%m-%d", time.localtime(now))
        tar_path = stage / f"{_BACKUP_FILE_PREFIX}{date}.tar.gz"
        with tarfile.open(tar_path, "w:gz") as tf:
            for n in names:
                tf.add(stage / n, arcname=n)
        enc_path = Path(str(tar_path) + ".enc")
        proc = subprocess.run(
            ["openssl", "enc", "-aes-256-cbc", "-pbkdf2",
             "-salt",
             "-pass", f"file:{_backup_pass_path()}",
             "-in", str(tar_path), "-out", str(enc_path)],
            capture_output=True, text=True, timeout=120)
        if proc.returncode != 0 or not enc_path.exists():
            raise _BackupError(
                "encrypt လုပ်လို့ မရပါ: "
                + (proc.stderr or "").strip()[:120])
        from pipeline import telegram_send as tg
        tg.send_document(tg.FIXED_ADMIN_CHAT_ID, enc_path,
                         caption=f"{date} · {BUILD_TAG}")
        st = _backup_state()
        st.update({"last_run": now, "last_ok": now,
                   "last_result": "ok", "last_error": ""})
        _backup_save_state(st)
        res["ok"] = True
    except Exception as e:
        res["error"] = (str(e) or type(e).__name__)[:200]
        st = _backup_state()
        st.update({"last_run": now, "last_result": "error",
                   "last_error": res["error"]})
        _backup_save_state(st)
    finally:
        if stage is not None:
            shutil.rmtree(stage, ignore_errors=True)
    return res


def _backup_tick():
    """One scheduler pass: run a backup iff one is due. Can
    never raise (the loop's life depends on it)."""
    try:
        if _backup_due():
            _backup_run()
    except Exception:
        pass


def _offsite_backup_loop():
    while True:
        time.sleep(_BACKUP_TICK_S)
        _backup_tick()


@app.get("/api/settings/backup")
def backup_status():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    st = _backup_state()
    return jsonify({
        "configured": _backup_configured(),
        "last_run": st.get("last_run"),
        "last_ok": st.get("last_ok"),
        "last_result": st.get("last_result"),
        "last_error": st.get("last_error") or "",
        "due": _backup_due(st=st)})


@app.post("/api/settings/backup")
def backup_passphrase_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True) or {}
    pw = (data.get("passphrase") or "").strip()
    if not (8 <= len(pw) <= 200):
        return jsonify({"error": "passphrase က အနည်းဆုံး ၈ လုံး "
                        "ရှိရပါမယ်"}), 400
    p = _backup_pass_path()
    fd = os.open(p, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.write(fd, (pw + "\n").encode("utf-8"))
    finally:
        os.close(fd)
    try:
        os.chmod(p, 0o600)
    except Exception:
        pass
    return jsonify({"ok": True, "configured": True})


@app.delete("/api/settings/backup")
def backup_passphrase_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    try:
        _backup_pass_path().unlink(missing_ok=True)
    except Exception:
        pass
    return jsonify({"ok": True, "configured": False})


@app.post("/api/settings/backup/run")
def backup_run_now():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    if not _backup_configured():
        return jsonify({"error": "backup passphrase အရင် "
                        "သတ်မှတ်ပါ"}), 400
    res = _backup_run()
    return jsonify({"ok": res["ok"], "error": res["error"]})


# ---------- Groq transcription (build 259) ----------
# The Groq key lives in .env exactly like the other keys
# (chmod 600, never in git) and is NEVER returned — only
# whether one is configured, the selected model, and the last
# transcription outcome. Every /api/settings/* route is
# restricted to admins — since build 274 each handler ALSO
# checks _require_admin() itself, because the deployed
# proxy chain makes every request look like a loopback
# internal call to _accounts_guard (which therefore never
# fires in production).

@app.get("/api/settings/groq")
def groq_status():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import groq_transcribe
    return jsonify({"configured": groq_transcribe.key_configured(),
                    "model": groq_transcribe.get_model(),
                    "last": groq_transcribe.last_status()})


@app.post("/api/settings/groq-key")
def groq_key_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True) or {}
    key = (data.get("key") or "").strip()
    ok_format = key.startswith("gsk_") and 20 <= len(key) <= 200 \
        and all(ch.isalnum() or ch in "._-" for ch in key)
    if not ok_format:
        return jsonify({"error": "key မမှန်ပါ — Groq key (gsk_ နဲ့ စတာ) ဖြစ်ရပါမယ်"}), 400
    _env_write("GROQ_API_KEY", key)
    return jsonify({"ok": True, "configured": True})


@app.delete("/api/settings/groq-key")
def groq_key_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    _env_remove("GROQ_API_KEY")
    return jsonify({"ok": True, "configured": False})


@app.post("/api/settings/groq")
def groq_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    # Partial save: each PRESENT field is validated then written;
    # absent fields keep their saved values.
    data = request.get_json(force=True) or {}
    from pipeline import groq_transcribe
    if "model" in data:
        if data["model"] not in groq_transcribe.MODELS:
            return jsonify({"error": "model မမှန်ပါ"}), 400
        _env_write("GROQ_MODEL", data["model"])
    return jsonify({"ok": True,
                    "model": groq_transcribe.get_model()})


# ---------- Telegram delivery ----------
# Finished videos can be sent straight to Telegram users from the
# app. Telegram's rule: a bot may only message people who messaged
# it first, so recipients are people who pressed Start on the bot
# (pipeline.telegram_send polls for them). The bot token is set
# here, stored in .env, never returned.

def _env_write(key, value):
    """Set one .env key via pipeline.envfile (build 192): the
    file is re-read fresh inside an flock, every foreign line
    is preserved byte-for-byte, and the write lands atomically.
    The pre-192 hand-rolled read-modify-write here (and its
    eight inline copies in the key-card handlers) could lose
    OTHER cards' keys when saves overlapped — TG_API_ID /
    TG_API_HASH were lost exactly that way; see
    pipeline/envfile.py."""
    envfile.update(ROOT / ".env", key, value)


def _env_remove(key):
    envfile.update(ROOT / ".env", key, None)


@app.get("/api/settings/telegram")
def telegram_status():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import telegram_send as tg
    info = {"configured": bool(tg.token()), "bot": None,
            "recipients": len(tg.recipients()),
            "poller": tg.poller_status(), "payinfo": _pay_info(),
            "wall_flip": _wall_flip()}
    if info["configured"]:
        try:
            info["bot"] = (tg.get_me() or {}).get("username")
        except Exception:
            info["bot"] = None
    return jsonify(info)


@app.post("/api/settings/telegram")
def telegram_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import telegram_send as tg
    data = request.get_json(force=True) or {}
    tok = (data.get("token") or "").strip()
    if not tg.valid_format(tok):
        return jsonify({"error": "token မမှန်ပါ — BotFather က ရတဲ့ token ပုံစံ မဟုတ်ပါ"}), 400
    try:
        me = tg.get_me(tok)  # a bad token must not be saved
    except Exception as e:
        return jsonify({"error": f"token စစ်လို့ မရပါ: {e}"}), 400
    _env_write("TELEGRAM_BOT_TOKEN", tok)
    tg.start_poller()
    return jsonify({"ok": True, "bot": (me or {}).get("username")})


@app.delete("/api/settings/telegram")
def telegram_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    _env_remove("TELEGRAM_BOT_TOKEN")
    return jsonify({"ok": True, "configured": False})


# ---------- Local Telegram Bot API server (build 184) ----------
# The cloud Bot API caps bot sends at 50 MB. When the owner saves
# a Telegram api_id + api_hash (from my.telegram.org) here, the
# deploy bootstrap installs a self-hosted telegram-bot-api server
# on this VPS and points the bot at it (TG_API_BASE in .env —
# written by the bootstrap, never from this UI), lifting sends to
# 2 GB so big finished videos land in the chat directly. The hash
# is a credential: it is stored in .env (chmod 600) exactly like
# the bot token, and no endpoint ever returns either value — only
# whether each one is set, plus which API the bot is using now.

def _tg_api_id():
    return _env_value("TG_API_ID")


def _tg_api_hash():
    return _env_value("TG_API_HASH")


@app.get("/api/settings/telegram-api")
def telegram_api_status():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import telegram_send as tg
    return jsonify({"api_id_set": bool(_tg_api_id()),
                    "api_hash_set": bool(_tg_api_hash()),
                    "mode": tg.api_mode()})


@app.post("/api/settings/telegram-api")
def telegram_api_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True, silent=True) or {}
    api_id = (data.get("api_id") or "").strip()
    api_hash = (data.get("api_hash") or "").strip().lower()
    if not re.fullmatch(r"\d{5,12}", api_id):
        return jsonify({"error": "api_id မမှန်ပါ — my.telegram.org က ရတဲ့ ဂဏန်း သက်သက် ဖြစ်ရပါမယ်"}), 400
    if not re.fullmatch(r"[0-9a-f]{32}", api_hash):
        return jsonify({"error": "api_hash မမှန်ပါ — my.telegram.org က ရတဲ့ စာလုံး ၃၂ လုံး ဖြစ်ရပါမယ်"}), 400
    _env_write("TG_API_ID", api_id)
    _env_write("TG_API_HASH", api_hash)
    from pipeline import telegram_send as tg
    return jsonify({"ok": True, "api_id_set": True,
                    "api_hash_set": True, "mode": tg.api_mode()})


@app.delete("/api/settings/telegram-api")
def telegram_api_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    _env_remove("TG_API_ID")
    _env_remove("TG_API_HASH")
    # Revert to the cloud API at once. The local server (if the
    # bootstrap installed one) is left running but unused; the
    # bootstrap only re-derives TG_API_BASE while credentials
    # exist, so deleting them here is the whole off-switch.
    _env_remove("TG_API_BASE")
    return jsonify({"ok": True, "api_id_set": False,
                    "api_hash_set": False, "mode": "cloud"})


# ---------- VPN tunnel (build 189; Groq only since build 297) ----------
# Direct Groq is 403-blocked from this VPS, so the tunnel is
# kept for Groq transcription only (owner decision 2026-12-09).
# The owner pastes a node from his own V2Ray subscription here
# (a vless:// or vmess:// share link, or a subscription URL);
# pipeline/tunnel.py parses it at save time into a sing-box
# client config (tun-singbox.json in the app dir, chmod 600;
# builds 189/190 rendered for xray-core, which refuses plain
# vless nodes — build 191 swapped the engine to sing-box),
# and deploy/activate-settings.sh runs sing-box with it: one
# mixed SOCKS/HTTP proxy inbound on 127.0.0.1, used ONLY by
# the Groq client, only after an egress check through the
# proxy has passed (VT_TUNNEL_PROXY + VT_TUNNEL_CONF_SHA in
# .env — written by the bootstrap, never from this UI). The
# pasted link is a credential: it is stored base64'd in .env
# (chmod 600) exactly like the other keys, and no endpoint ever
# returns it or the config — only whether a node is configured,
# its label, whether the tunnel is verified up, and the exit
# country.







# ---------- Bilibili login session (build 236) ----------
# Bilibili's risk control refuses this server in every
# anonymous shape tried (direct IP, impersonated ladder,
# Singapore tunnel — builds 233/235); the one credential
# that passes is a logged-in session (the extractor checks
# for a SESSDATA cookie). The owner logs HIS OWN Bilibili
# account in here — by scanning a passport QR with the
# Bilibili app, or by pasting a cookies.txt export — and
# pipeline/download.py hands the stored cookies to yt-dlp
# for bilibili URLs only. Same rules as the tunnel card:
# admin-only (the handler checks _require_admin() itself,
# build 274 — _accounts_guard alone is not enough in the
# deployed proxy chain), the session lives server-
# side only (bilibili-cookies.txt, chmod 600, never in
# git), and NO endpoint ever returns a cookie value — the
# status surface is {configured, logged_in_as} with the
# account id masked. The QR scan URL is transient (it
# dies with the passport key in ~3 minutes) and is not
# the credential; the cookies are, and they never leave.

@app.get("/api/settings/bilibili")
def bilibili_status():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import bilibili_auth
    return jsonify(bilibili_auth.status())


@app.post("/api/settings/bilibili/qr")
def bilibili_qr_start():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import bilibili_auth
    try:
        return jsonify(bilibili_auth.qr_start())
    except ValueError as e:
        return jsonify({"error": str(e)}), 400


@app.get("/api/settings/bilibili/qr/image")
def bilibili_qr_image():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import bilibili_auth
    try:
        png = bilibili_auth.qr_image_png()
    except ValueError as e:
        return jsonify({"error": str(e)}), 404
    resp = Response(png, mimetype="image/png")
    resp.headers["Cache-Control"] = "no-store"
    return resp


@app.get("/api/settings/bilibili/qr/poll")
def bilibili_qr_poll():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import bilibili_auth
    return jsonify(bilibili_auth.qr_poll())


@app.post("/api/settings/bilibili/cookies")
def bilibili_cookies_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import bilibili_auth
    data = request.get_json(force=True, silent=True) or {}
    try:
        res = bilibili_auth.save_pasted(data.get("cookies") or "")
    except ValueError as e:
        return jsonify({"error": str(e)}), 400
    info = bilibili_auth.status()
    info.update({"ok": True, **res})
    return jsonify(info)


@app.delete("/api/settings/bilibili")
def bilibili_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import bilibili_auth
    bilibili_auth.clear()
    info = bilibili_auth.status()
    info["ok"] = True
    return jsonify(info)


def _own_tg_chats(user, job=None):
    """Telegram chats this user may send videos to: ONLY their own
    (build 159 — a finished video must never land in a stranger's
    Telegram). Own = the account's linked chat; and for the
    owner, the fixed admin chat."""
    from pipeline import telegram_send as tg
    chats = set()
    if user:
        if user.get("tg_chat_id"):
            chats.add(int(user["tg_chat_id"]))
        if user.get("role") == "admin":
            chats.add(int(tg.FIXED_ADMIN_CHAT_ID))
    if job and job.get("tg_chat_id"):
        chats.add(int(job["tg_chat_id"]))
    return chats


@app.get("/api/telegram/recipients")
def telegram_recipients():
    from pipeline import telegram_send as tg
    user = _current_user()
    if user is None:
        if ACCOUNTS_ENFORCED:
            return jsonify({"error": "login အရင် ဝင်ပါ"}), 401
        return jsonify({"recipients": tg.recipients()})
    allr = tg.recipients()
    own = _own_tg_chats(user)
    out = [r for r in allr if r["chat_id"] in own]
    known = {r["chat_id"] for r in out}
    for cid in sorted(own - known):
        out.append({"chat_id": cid, "username": None,
                    "name": "ကိုယ့် Telegram"})
    return jsonify({"recipients": out})


# ------------------------------------------------------------------
# Web accounts (commercial stage). SHADOW MODE by default: accounts
# can be created and used, but nothing is gated on them yet — the
# login wall still guards the site while the owner registers and
# claims the admin account. Setting VT_ACCOUNTS=1 (at the wall-flip
# deploy) turns enforcement on: /api then needs a session, users see
# only their own jobs, settings need the admin role. Loopback calls
# without a forwarded-for header (the serve.py job gate) stay exempt.
ACCOUNTS_ENFORCED = os.environ.get("VT_ACCOUNTS") == "1"
_SESSION_COOKIE = "vt_session"


def _auto_recover_lockout():
    """Startup self-heal (build 161): if admin accounts exist but
    EVERY one is disabled — the legacy self-lockout the owner hit —
    re-enable them as the app starts. It can only fire in a total
    lockout: while any admin works, disabled admins stay untouched,
    and build 157 already refuses to disable an admin at all, so a
    disabled admin can only be a leftover from before that guard.
    Deploying code to this server already implies full server
    control, so this grants nothing new — it just ends the lockout
    with zero owner round-trips. Best-effort: never blocks startup."""
    try:
        total, enabled = accounts.admin_counts()
        if total and not enabled:
            for u in accounts.list_admins():
                if u["disabled"]:
                    accounts.set_disabled(u["id"], False)
    except Exception:
        pass


_auto_recover_lockout()






def _current_user():
    return accounts.user_for_token(request.cookies.get(_SESSION_COOKIE))


def _is_loopback_internal():
    return (request.remote_addr in ("127.0.0.1", "::1")
            and not request.headers.get("X-Forwarded-For"))


@app.before_request
def _accounts_guard():
    if not ACCOUNTS_ENFORCED or _is_loopback_internal():
        return None
    path = request.path
    if not path.startswith("/api/") or path.startswith("/api/auth/"):
        return None
    if path == "/api/plans":
        # Public by design (build 298): the price list carries
        # no account data and the register/top-up screens show
        # it before login.
        return None
    if path == "/api/version":
        # Public by design (build 274): a bare build string —
        # the already-open page polls it to notice a newer
        # deploy, and the deploy watchers poll it with no
        # session at all.
        return None
    if path.startswith("/api/le/"):
        # Build 292: the LegendEdit link endpoints are no-login
        # by design (buyers never hold an account) — they
        # enforce their own same-origin check + per-IP budgets
        # inside the routes, so the session guard must not 401
        # them.
        return None
    user = _current_user()
    if path.startswith("/api/settings/") or path.startswith("/api/admin/"):
        if not user or user["role"] != "admin":
            return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
        return None
    if user is None:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    return None


def _owns(user, job):
    # Build 274: fail closed. This used to treat user=None as
    # "the guard already kept strangers out" — but a request
    # can reach a route with no session even under enforcement
    # (the guard trusts loopback callers, and in the deployed
    # proxy chain EVERY request looks like loopback), so None
    # must mean "owns nothing" whenever accounts are enforced.
    if not ACCOUNTS_ENFORCED:
        return True
    if user is None:
        return False
    return user["role"] == "admin" or job.get("user_id") == user["id"]


def _set_session(resp, token):
    # Behind Caddy the app sees plain HTTP on loopback, so
    # request.is_secure is False even for real HTTPS requests —
    # trust the proxy's X-Forwarded-Proto as well, or the Secure
    # flag never gets set in production (audit C6).
    secure = request.is_secure or \
        request.headers.get("X-Forwarded-Proto", "") == "https"
    resp.set_cookie(_SESSION_COOKIE, token, max_age=30 * 86400,
                    httponly=True, samesite="Lax",
                    secure=secure)
    return resp










def _client_ip():
    """The real client IP for throttles/lockouts. Caddy APPENDS the
    client it received the connection from at the END of
    X-Forwarded-For; everything earlier in the header is supplied by
    the client itself — keying the login lockout on the raw header
    let an attacker rotate it away."""
    xff = request.headers.get("X-Forwarded-For") or ""
    if xff:
        return xff.split(",")[-1].strip()
    return request.remote_addr or ""


@app.post("/api/auth/login")
def auth_login():
    data = request.get_json(force=True, silent=True) or {}
    ip = _client_ip()
    user, err = accounts.authenticate(data.get("username"),
                                      data.get("password"), ip)
    if err:
        return jsonify({"error": err}), 401
    return _set_session(jsonify({"user": user}),
                        accounts.new_session(user["id"]))


@app.post("/api/auth/register")
def auth_register():
    """Build 298: customer registration. Rate-limited per IP
    (10/hour, in-memory like the old _REG_ATTEMPTS); validation
    is accounts.create_user's; success signs the new account
    straight in with the same session cookie login sets."""
    ip = _client_ip()
    now = time.time()
    stamps = [t for t in _REG_ATTEMPTS.get(ip, [])
              if now - t < 3600]
    if len(stamps) >= 10:
        _REG_ATTEMPTS[ip] = stamps
        return jsonify({"error": "account ဖွင့်တာ များနေပါတယ် — "
                                 "၁ နာရီ စောင့်ပြီး ပြန်စမ်းပါ"}), 429
    stamps.append(now)
    _REG_ATTEMPTS[ip] = stamps
    data = request.get_json(force=True, silent=True) or {}
    user, err = accounts.create_user(data.get("username"),
                                     data.get("password"))
    if err:
        return jsonify({"error": err}), 400
    return _set_session(jsonify({"user": user}),
                        accounts.new_session(user["id"]))


@app.post("/api/auth/reset-with-code")
def auth_reset_with_code():
    """Build 251: redeem a one-time password-reset code — issued
    by the bot ONLY to the owner's fixed Telegram chat — and set
    a NEW password. Success consumes the code, revokes every
    session for the account (accounts.set_password) and wipes
    its login lockouts on every IP key, then returns OK: the
    user logs in with the new password (no auto-login here).
    Wrong codes are counted per client IP: after 5 misses the
    IP is refused for 10 minutes — a VALID code presented from
    a refused IP is refused too."""
    ip = _client_ip()
    fails = _RESET_FAILS.get(ip)
    if fails and fails[1] > time.time():
        return jsonify({"error": "code မှား ထည့်တာ များလို့ ၁၀ မိနစ် "
                                 "ပိတ်ထားပါတယ် — ခဏ စောင့်ပြီး ပြန် "
                                 "ကြိုးစားပါ"}), 429
    data = request.get_json(force=True, silent=True) or {}
    code = str(data.get("code") or "").strip()
    entry = _RESET_CODES.get(code)
    if entry and entry[1] <= time.time():
        _RESET_CODES.pop(code, None)
        entry = None
    if not entry:
        count = (fails[0] + 1) if fails else 1
        until = time.time() + 600 if count >= 5 else 0
        _RESET_FAILS[ip] = (count, until)
        return jsonify({"error": "code မမှန်ပါ (သို့) သက်တမ်း "
                                 "ကုန်သွားပါပြီ — bot မှာ code အသစ် "
                                 "ပြန်တောင်းပါ"}), 400
    new_password = data.get("new_password")
    if not isinstance(new_password, str):
        new_password = ""
    if len(new_password) < 6:
        return jsonify({"error": "password အနည်းဆုံး ၆ လုံး ထားပါ"}), 400
    _RESET_CODES.pop(code, None)
    user = accounts.get_user(entry[0])
    if not user or not accounts.set_password(entry[0], new_password):
        return jsonify({"error": "တောင်းပန်ပါတယ် — ပြန်သတ်မှတ်လို့ "
                                 "မရပါ။ bot မှာ code အသစ် ပြန်တောင်းပါ"}), 400
    accounts.clear_login_fails(user["username"])
    _RESET_FAILS.pop(ip, None)
    return jsonify({"ok": True})


@app.post("/api/auth/logout")
def auth_logout():
    accounts.revoke(request.cookies.get(_SESSION_COOKIE))
    resp = jsonify({"ok": True})
    resp.delete_cookie(_SESSION_COOKIE)
    return resp


def _public_origin():
    """The origin browsers actually see — deployment-canonical
    (build 256). Build 255 trusted X-Forwarded-Proto /
    request.is_secure for the scheme, but in the real server
    chain (Caddy + an iptables 80->8611 redirect) that signal
    says http in production, so Google received an http://
    redirect_uri and refused every sign-in with
    redirect_uri_mismatch — only the https URI is registered
    in the console. The origin therefore must NOT depend on
    forwarded headers: an explicit PUBLIC_ORIGIN setting (the
    env-settings mechanism, default empty) wins outright;
    otherwise only the HOST is taken from the request
    (X-Forwarded-Host -> Host) and the scheme is forced to
    https for any non-local host. http survives only for
    localhost / 127.0.0.1 development."""
    origin = _env_value("PUBLIC_ORIGIN").strip().rstrip("/")
    if origin:
        return origin
    host = request.headers.get("X-Forwarded-Host", "")
    host = host.split(",")[0].strip() if host else request.host
    bare = host.split(":")[0].lower()
    scheme = "http" if bare in ("localhost", "127.0.0.1") \
        else "https"
    return scheme + "://" + host


@app.get("/api/auth/google/start")
def auth_google_start():
    """Build 255: Google sign-in WITHOUT Google's GSI
    JavaScript. Build 254 made the GSI button as reliable as
    the library allows, but on the owner's phone the GSI
    machinery itself never completes — so this is a plain
    top-level redirect into Google's OpenID Connect implicit
    flow using only our own code: we bounce the browser to
    accounts.google.com, Google returns it to
    /auth/google-landing with the ID token in the URL
    fragment, and that page POSTs the token to
    /api/auth/google.

    Build 256 mechanics: the flow is bound together by a
    server-side single-use state — _GOOGLE_FLOW maps an
    independent random `state` to the OIDC `nonce`, both
    fresh per attempt, 600 s TTL, expired entries swept on
    each call. Build 255 kept the nonce in a g_nonce cookie
    instead; cookies split across phone browser contexts
    (the webview that starts the flow is not always the
    browser that returns from Google) and a stale cookie
    could refuse a good login, so the cookie is gone
    entirely — nothing is set here."""
    import urllib.parse
    cid = _google_client_id()
    if not cid:
        return jsonify({"error": "Google login မဖွင့်ရသေးပါ"}), 400
    now = time.time()
    for s, (_n, exp) in list(_GOOGLE_FLOW.items()):
        if exp <= now:
            _GOOGLE_FLOW.pop(s, None)
    nonce = secrets.token_urlsafe(24)
    state = secrets.token_urlsafe(24)
    _GOOGLE_FLOW[state] = (nonce, now + 600)
    params = urllib.parse.urlencode({
        "client_id": cid,
        "redirect_uri": _public_origin() + "/auth/google-landing",
        "response_type": "id_token",
        "scope": "openid email profile",
        "nonce": nonce,
        "state": state,
        "prompt": "select_account",
    })
    resp = Response(status=302)
    resp.headers["Location"] = \
        "https://accounts.google.com/o/oauth2/v2/auth?" + params
    return resp


_GOOGLE_LANDING_HTML = """<!DOCTYPE html>
<html lang="my">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Google login</title>
<style>
  body { font-family: "Noto Sans Myanmar", system-ui, sans-serif;
         margin: 0; background: #101013; color: #f2f2f5;
         padding: 24px 16px; }
  .card { max-width: 420px; margin: 12vh auto 0; background: #1a1a20;
          border: 1px solid #2c2c35; border-radius: 12px;
          padding: 20px 16px; text-align: center; }
  p { font-size: 15px; line-height: 1.7; }
  a { color: #8db0ff; }
</style>
</head>
<body>
<div class="card">
  <p id="msg">Google login စစ်ဆေးနေပါတယ်…</p>
  <p><a id="back" href="/" style="display:none">← အစ ပြန်သွားမယ်</a></p>
</div>
<script>
(function () {
  var msg = document.getElementById("msg");
  var back = document.getElementById("back");
  function fail(txt) {
    msg.textContent = txt;
    back.style.display = "";
  }
  var h = new URLSearchParams(location.hash.replace(/^#/, ""));
  var token = h.get("id_token");
  var state = h.get("state");
  var err = h.get("error");
  /* Scrub the fragment (it carries the token) from the
     address bar and history before doing anything else. */
  try { history.replaceState(null, "", location.pathname); } catch (e) {}
  if (!token) {
    fail(err ? ("Google login မအောင်မြင်ပါ (" + err + ") — ပြန်ကြိုးစားပါ")
             : "Google login မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ");
    return;
  }
  fetch("/api/auth/google", {method: "POST",
    headers: {"Content-Type": "application/json"},
    body: JSON.stringify({credential: token, state: state})})
    .then(function (r) {
      return r.json().catch(function () { return {}; })
        .then(function (d) {
          if (r.ok) { location.replace("/"); return; }
          fail(d.error || "Google login မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ");
        });
    })
    .catch(function () {
      fail("ကွန်ရက် အဆင်မပြေပါ — နောက်တစ်ခါ ပြန်ကြိုးစားပါ");
    });
})();
</script>
</body>
</html>
"""


@app.get("/auth/google-landing")
def auth_google_landing():
    """Build 255: the redirect-flow return page. Google sends
    the browser here with the ID token in the URL fragment
    (fragments never reach the server, so the token exists only
    in this page's memory); the inline script POSTs it to
    /api/auth/google and replaces to "/" on success, or shows
    the server's error with a way back. No external scripts —
    this page must work exactly where the GSI library cannot
    load. The token is never rendered or logged."""
    return Response(_GOOGLE_LANDING_HTML, mimetype="text/html")


@app.post("/api/auth/google")
def auth_google():
    """Google one-tap sign-in AND account linking (build 180).

    The browser sends the GSI credential (a Google-signed ID
    token); pipeline.google_auth verifies it with Google and this
    route enforces the rest: the email must be Google-verified
    (an unverified email claim is rejected outright — it is the
    only thing tying a token to an identity we act on), a disabled
    account stays out, and the fixed owner email — and ONLY that
    email — promotes its account to admin.

    With a live session this LINKS Google to the signed-in account
    (refused when the sub belongs to someone else); without one it
    signs in the account for the sub, creating it on first use."""
    from pipeline import google_auth
    data = request.get_json(force=True, silent=True) or {}
    token = data.get("credential") or data.get("id_token") or ""
    cid = _google_client_id()
    if not cid:
        return jsonify({"error": "Google login မဖွင့်ရသေးပါ"}), 400
    info = google_auth.verify_id_token(token, cid)
    if not info:
        return jsonify({"error": "Google အတည်ပြုချက် မအောင်မြင်ပါ — ပြန် ကြိုးစားပေးပါ"}), 401
    # Build 256: the redirect flow proves itself with the
    # server-side single-use `state` issued by
    # /api/auth/google/start. When the body carries a state,
    # it must exist in _GOOGLE_FLOW (unknown or expired ->
    # refused); it is popped BEFORE the nonce comparison so
    # it can never be replayed, and the verified token's
    # nonce claim must equal the nonce the state was issued
    # with. Build 255 bound the flow with a g_nonce cookie
    # instead — that mechanism is removed outright (never
    # read, never cleared here), so a stale cookie from a
    # 255 attempt can never refuse a login again. No state
    # in the body = the GSI flow, whose behaviour stays
    # exactly the pre-255 path.
    flow_state = data.get("state") or ""
    if flow_state:
        entry = _GOOGLE_FLOW.pop(flow_state, None)
        if entry is None or entry[1] <= time.time() \
                or info.get("nonce") != entry[0]:
            return jsonify(
                {"error": "Google login မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ"}), 400
    if not info["email_verified"]:
        return jsonify({"error": "ဒီ Google account ရဲ့ email ကို Google က အတည်မပြုရသေးပါ"}), 401
    me = _current_user()
    if me:
        if not accounts.link_google(me["id"], info["sub"], info["email"]):
            return jsonify({"error": "ဒီ Google account က အခြား account နဲ့ ချိတ်ပြီးသား ဖြစ်နေပါတယ်"}), 409
        user = accounts.get_user(me["id"])
    else:
        user = accounts.user_for_google_sub(info["sub"])
        if user is None:
            user = accounts.create_google_user(info["sub"], info["email"])
        if user["disabled"]:
            return jsonify({"error": "ဒီ account ပိတ်ထားပါတယ် — admin ကို ဆက်သွယ်ပါ"}), 401
    # Fixed owner email (amendment): a verified token for exactly
    # this address makes its account an admin — the ONLY way the
    # Google path can produce or confirm one. Existing accounts
    # and flags are otherwise left exactly as they are.
    if info["email"] == FIXED_ADMIN_EMAIL and user["role"] != "admin":
        accounts.ensure_admin(user["id"])
        user = accounts.get_user(user["id"])
    accounts.touch_login(user["id"])
    if me:
        resp = jsonify({"user": user})
    else:
        resp = _set_session(jsonify({"user": user}),
                            accounts.new_session(user["id"]))
    return resp








@app.get("/api/auth/me")
def auth_me():
    claim_open = False
    try:
        total_admins, enabled_admins = accounts.admin_counts()
        if total_admins == 0:
            claim_open = True
        elif enabled_admins == 0:
            # Lockout recovery (build 157): every admin is disabled —
            # the claim button shows ONLY for the account linked to
            # the owner's fixed Telegram chat.
            me = _current_user()
            try:
                from pipeline import telegram_send as _tgmod
                fixed = _tgmod.FIXED_ADMIN_CHAT_ID
            except Exception:
                fixed = None
            claim_open = bool(me and fixed and
                              str(me.get("tg_chat_id")) == str(fixed))
    except Exception:
        claim_open = True
    fonts = {}
    try:
        from pipeline import burn as _burn
        from pipeline.common import FONTS_DIR as _FD
        fonts = {fam: ((_FD / fn).exists()
                       and (_FD / fn).stat().st_size > 10_000)
                 for fam, fn in _burn._FONT_FILES.items()}
    except Exception:
        fonts = {}
    i18n = {}
    return jsonify({"user": _current_user(),
                    "admin_claim_open": claim_open,
                    "enforced": ACCOUNTS_ENFORCED,
                    "google_client_id": _google_client_id() or None,
                    "fonts": fonts,
                    "i18n": i18n})


@app.post("/api/auth/change-password")
def auth_change_password():
    user = _current_user()
    if not user:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    data = request.get_json(force=True, silent=True) or {}
    ok = accounts.set_password(user["id"], data.get("password"))
    if not ok:
        return jsonify({"error": "password အနည်းဆုံး ၆ လုံး ထားပါ"}), 400
    # set_password revoked every session (including this one);
    # mint a fresh one so THIS device stays signed in.
    resp = jsonify({"ok": True})
    return _set_session(resp, accounts.new_session(user["id"]))






@app.post("/api/auth/setup")
def auth_setup():
    """Build 187: complete the one-time username+password setup
    for a Google-born account. Idempotent by design — an account
    that never needed setup, or already finished it, gets a clean
    already-response and can NOT be renamed through here. The
    session is deliberately untouched: completing setup must not
    log the user out of the device they are setting up on."""
    user = _current_user()
    if not user:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    data = request.get_json(force=True, silent=True) or {}
    res = accounts.complete_setup(user["id"], data.get("username"),
                                  data.get("password"))
    if res["error"]:
        return jsonify({"error": res["error"]}), 400
    if res["already"]:
        return jsonify({"user": res["user"], "already": True})
    return jsonify({"user": res["user"]})


@app.post("/api/admin/claim")
def admin_claim():
    """One-shot bootstrap: the signed-in account becomes admin, but
    only while no admin exists yet (behind the owner's wall)."""
    user = _current_user()
    if not user:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    fixed = None
    try:
        from pipeline import telegram_send as _tg
        fixed = _tg.FIXED_ADMIN_CHAT_ID
    except Exception:
        pass
    if not accounts.claim_admin(user["username"], recovery_tg_id=fixed):
        return jsonify({"error": "admin ရှိပြီးသား ဖြစ်နေပါတယ်"}), 409
    return jsonify({"user": _current_user()})


def _require_admin():
    user = _current_user()
    if not user or user["role"] != "admin":
        return None
    return user


@app.post("/api/auth/link-code")
def auth_link_code():
    """One-time 10-minute code the user types into the bot to link
    this web account to their Telegram chat (no password ever
    travels through Telegram)."""
    user = _current_user()
    if not user:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    code = str(secrets.randbelow(900000) + 100000)
    _LINK_CODES[code] = (user["id"], time.time() + 600)
    return jsonify({"code": code})






@app.get("/api/admin/timing-stats")
def admin_timing_stats():
    """Per-stage average seconds over the last 50 finished
    jobs (build 213) — the owner's hardware-decision board:
    which stage eats the time, on real production jobs.
    Admin-only, like the usage board above. Each stage is
    averaged over the jobs that HAVE that stage (a subs job
    has no tts; a studio job has only tts), and counts ride
    along so a thin average is visible as thin."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    keys = ("download", "transcribe", "translate", "script",
            "tts", "render", "queue_s", "total_s")
    fin = [j for j in _all_jobs()
           if j.get("status") in ("done", "error")
           and j.get("finished_at")]
    fin.sort(key=lambda j: j.get("finished_at") or 0,
             reverse=True)
    fin = fin[:50]
    sums, counts = {}, {}
    for j in fin:
        t = _timings_of(j)
        for k in keys:
            v = t.get(k)
            if isinstance(v, (int, float)):
                sums[k] = sums.get(k, 0.0) + float(v)
                counts[k] = counts.get(k, 0) + 1
    avg = {k: round(sums[k] / counts[k], 1) for k in counts}
    return jsonify({"jobs": len(fin), "avg": avg,
                    "counts": counts})


@app.get("/api/admin/golden-check")
def admin_golden_check():
    """Golden Sample regression status + last report (build
    230) — the fixed reference-clip set that catches silent
    engine/TTS quality drift before customers do. Admin-only,
    like the boards above; state lives in
    pipeline/golden_check.py."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import golden_check
    return jsonify(golden_check.status())


@app.post("/api/admin/golden-check")
def admin_golden_check_run():
    """Start a Golden Sample regression run in the background
    (build 230). A full run takes minutes (Whisper + translate
    over 5 clips), so the request only starts it — poll the
    GET for the report."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import golden_check
    if not golden_check.start("check"):
        return jsonify({"error": "စစ်ဆေးမှု လုပ်နေဆဲ ဖြစ်ပါတယ်"}), 409
    return jsonify({"ok": True, "started": True})


@app.post("/api/admin/golden-check/capture")
def admin_golden_check_capture():
    """Re-capture the Golden baselines from CURRENT code and
    engines (build 230) — once on a new server so its baselines
    match its engines, and after any intentional engine or
    prompt change."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    from pipeline import golden_check
    if not golden_check.start("capture"):
        return jsonify({"error": "စစ်ဆေးမှု လုပ်နေဆဲ ဖြစ်ပါတယ်"}), 409
    return jsonify({"ok": True, "started": True})
















@app.post("/api/settings/payinfo")
def payinfo_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True, silent=True) or {}
    _env_write("PAY_INFO", (data.get("text") or "").strip()[:300])
    return jsonify({"ok": True})


def _wall_flip():
    p = ROOT / ".env"
    if p.exists():
        for ln in p.read_text(encoding="utf-8").splitlines():
            if ln.startswith("VT_FLIP="):
                return ln.split("=", 1)[1].strip() == "1"
    return False


@app.post("/api/settings/wallflip")
def wallflip_save():
    """Arm/disarm the wall flip. The flag is read by the deploy
    bootstrap: on the next deploy run the Caddy basic-auth wall
    comes down (and accounts enforcement switches on), or the wall
    is restored. Nothing changes until that run — by design, so the
    operator chooses the moment."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True, silent=True) or {}
    _env_write("VT_FLIP", "1" if data.get("flip") else "0")
    return jsonify({"ok": True, "wall_flip": _wall_flip()})




# ---------- Google sign-in settings (build 180) ----------
# The client ID is configured by the admin here and stored in .env
# like the API keys; this settings endpoint only ever reports
# WHETHER one is set, never the value (same rule as the keys). The
# browser still needs the id itself to render the Google button —
# a client ID is a public identifier by design (it ships in every
# page that offers Google sign-in), so /api/auth/me exposes just
# the id for the login view. There is no client SECRET in this
# flow at all, so nothing secret exists to leak.

@app.get("/api/settings/google")
def google_settings_status():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    return jsonify({"configured": bool(_google_client_id())})


@app.post("/api/settings/google")
def google_settings_save():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True, silent=True) or {}
    cid = (data.get("client_id") or "").strip()
    ok_format = cid.endswith(".apps.googleusercontent.com") \
        and 20 <= len(cid) <= 120 \
        and all(ch.isalnum() or ch in "-." for ch in cid)
    if not ok_format:
        return jsonify({"error": "Client ID မမှန်ပါ — …apps.googleusercontent.com နဲ့ ဆုံးတဲ့ Google Client ID ဖြစ်ရပါမယ်"}), 400
    _env_write("GOOGLE_CLIENT_ID", cid)
    return jsonify({"ok": True, "configured": True})


@app.delete("/api/settings/google")
def google_settings_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    _env_remove("GOOGLE_CLIENT_ID")
    return jsonify({"ok": True, "configured": False})


@app.post("/api/settings/payqr")
def payqr_save():
    """Admin uploads the payment QR image customers scan to top
    up. Stored as payqr.png in the app dir (survives deploys)."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    f = request.files.get("qr")
    if not f or not f.filename:
        return jsonify({"error": "QR ပုံ မပါပါ"}), 400
    tmp = ROOT / "payqr.tmp"
    f.save(tmp)
    try:
        from PIL import Image
        with Image.open(tmp) as im:
            im.verify()
        with Image.open(tmp) as im:
            im.convert("RGB").save(ROOT / "payqr.png")
    except Exception:
        tmp.unlink(missing_ok=True)
        return jsonify({"error": "ပုံ မဟုတ်ပါ"}), 400
    tmp.unlink(missing_ok=True)
    return jsonify({"ok": True, "qr": True})


@app.delete("/api/settings/payqr")
def payqr_delete():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    (ROOT / "payqr.png").unlink(missing_ok=True)
    return jsonify({"ok": True, "qr": False})


@app.get("/pay-qr.png")
def payqr_file():
    # A payment QR is meant to be shown — public by design.
    p = ROOT / "payqr.png"
    if not p.exists():
        return jsonify({"error": "QR မရှိပါ"}), 404
    return send_file(p, mimetype="image/png")


@app.get("/api/pay-info")
def pay_info_public():
    """What customers see when topping up: the address text + QR."""
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    return jsonify({"text": _pay_info(),
                    "qr": (ROOT / "payqr.png").exists()})


# ---------- build 298: plans + top-ups ----------

def _tg_notify(chat_id, text):
    """Best-effort Telegram text (top-up submitted / decided).
    Fire-and-forget on a thread: a slow or unconfigured bot
    must never stall or fail the web request."""
    if not chat_id:
        return
    def go():
        try:
            from pipeline import telegram_send as tg
            tg.send_message(chat_id, text)
        except Exception:
            pass
    threading.Thread(target=go, daemon=True).start()


def _notify_admins_topup(user, package_kyat, credits):
    chats = set()
    try:
        from pipeline import telegram_send as tg
        chats.add(tg.FIXED_ADMIN_CHAT_ID)
    except Exception:
        pass
    try:
        for a in accounts.list_admins():
            if a.get("tg_chat_id"):
                chats.add(a["tg_chat_id"])
    except Exception:
        pass
    text = (f"💰 Credit ဖြည့် တောင်းဆိုမှု အသစ်\n"
            f"👤 {user['username']}\n"
            f"📦 {package_kyat:,} ကျပ် → {credits:,} credits\n"
            "web app ရဲ့ Admin card မှာ proof စစ်ပြီး "
            "အတည်ပြုပေးပါ 🙏")
    for c in chats:
        _tg_notify(c, text)


@app.get("/api/plans")
def plans():
    """Build 298 price list. No provider names, no account
    data — public (the guard exempts it)."""
    return jsonify({"packages": TOPUP_PACKAGES,
                    "dub_credits_per_min": DUB_CREDITS_PER_MIN,
                    "credit_kyat": CREDIT_KYAT})


_PROOF_EXTS = {".jpg": "image/jpeg", ".jpeg": "image/jpeg",
               ".png": "image/png", ".webp": "image/webp",
               ".gif": "image/gif"}
_PROOF_MAX_BYTES = 10 * 1024 * 1024


def _proof_magic_ok(ext, data):
    """Loose image sniff (build 298): the stored proof is only
    ever served back to an admin as an image, so extension +
    magic bytes is the right weight of check."""
    if ext in (".jpg", ".jpeg"):
        return data[:3] == b"\xff\xd8\xff"
    if ext == ".png":
        return data[:8] == b"\x89PNG\r\n\x1a\n"
    if ext == ".gif":
        return data[:6] in (b"GIF87a", b"GIF89a")
    if ext == ".webp":
        return data[:4] == b"RIFF" and data[8:12] == b"WEBP"
    return False


@app.post("/api/topup")
def topup_create():
    """Build 298: a customer submits a package + payment-proof
    screenshot (multipart `proof` file, or JSON proof_base64).
    The row lands pending; an admin approves it in the Admin
    card and only then do credits move (decide_topup)."""
    user = _current_user()
    if not user:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    import base64 as _b64
    package_kyat = None
    proof_data, ext = None, ".jpg"
    f = request.files.get("proof") if request.files else None
    if f is not None and (f.filename or "").strip():
        package_kyat = request.form.get("package_kyat")
        name = f.filename.strip()
        ext = ("." + name.rsplit(".", 1)[-1].lower()
               if "." in name else "")
        proof_data = f.stream.read(_PROOF_MAX_BYTES + 1)
    else:
        data = request.get_json(force=True, silent=True) or {}
        package_kyat = data.get("package_kyat")
        raw = data.get("proof_base64") or ""
        if isinstance(raw, str) and raw.startswith("data:"):
            head, _, raw = raw.partition(",")
            mime = head[5:].split(";")[0].strip().lower()
            ext = {v: k for k, v in _PROOF_EXTS.items()}.get(
                mime, ".jpg")
        if raw:
            try:
                proof_data = _b64.b64decode(raw, validate=True)
            except Exception:
                proof_data = None
    try:
        package_kyat = int(package_kyat)
    except (TypeError, ValueError):
        package_kyat = None
    pkg = next((p for p in TOPUP_PACKAGES
                if p["kyat"] == package_kyat), None)
    if pkg is None:
        return jsonify({"error": "package ရွေးပေးပါ"}), 400
    if not proof_data:
        return jsonify({"error": "ငွေလွှဲ screenshot (proof) "
                                 "တင်ပေးပါ"}), 400
    if len(proof_data) > _PROOF_MAX_BYTES:
        return jsonify({"error": "ပုံ အရွယ် ကြီးလွန်းပါတယ် — "
                                 "အများဆုံး 10 MB ပဲ ရပါတယ်"}), 400
    if ext not in _PROOF_EXTS or not _proof_magic_ok(ext,
                                                     proof_data):
        return jsonify({"error": "ဒီ ဖိုင် ပုံ မဟုတ်ပါ — "
                                 "screenshot ပုံ တင်ပေးပါ"}), 400
    topup_id = accounts.create_topup(user["id"], pkg["credits"],
                                     "", pkg["kyat"])
    fname = f"{topup_id}{ext}"
    try:
        (TOPUPS_DIR / fname).write_bytes(proof_data)
    except Exception:
        return jsonify({"error": "သိမ်းလို့ မရပါ — "
                                 "ပြန်စမ်းပါ"}), 500
    accounts.set_topup_proof(topup_id, fname)
    _notify_admins_topup(user, pkg["kyat"], pkg["credits"])
    return jsonify({"ok": True, "id": topup_id,
                    "status": "pending",
                    "package_kyat": pkg["kyat"],
                    "credits": pkg["credits"]})


@app.get("/api/topup/mine")
def topup_mine():
    user = _current_user()
    if not user:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    return jsonify({"topups": accounts.topups_for(user["id"])})


@app.get("/api/admin/topups")
def admin_topups():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    out = []
    for t in accounts.pending_topups():
        out.append({
            "id": t["id"], "user_id": t["user_id"],
            "username": t.get("username"),
            "package_kyat": t.get("package_kyat"),
            "credits": t["credits"], "status": t["status"],
            "created_at": t["created_at"],
            "proof_url": (f"/api/admin/topups/{t['id']}/proof"
                          if (t.get("proof") or "").strip()
                          else None)})
    return jsonify({"topups": out})


@app.get("/api/admin/topups/<int:tid>/proof")
def admin_topup_proof(tid):
    """Serve one stored proof screenshot to an admin. The
    stored value is a bare filename; basename + a parent check
    keep it inside TOPUPS_DIR whatever the row holds."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    t = accounts.get_topup(tid)
    fname = Path((t or {}).get("proof") or "").name
    if not fname:
        return jsonify({"error": "proof မရှိပါ"}), 404
    path = (TOPUPS_DIR / fname).resolve()
    if path.parent != TOPUPS_DIR.resolve() or not path.exists():
        return jsonify({"error": "proof မရှိပါ"}), 404
    ext = path.suffix.lower()
    return send_file(path, mimetype=_PROOF_EXTS.get(
        ext, "application/octet-stream"))


@app.post("/api/admin/topups/<int:tid>/decide")
def admin_topup_decide(tid):
    """Build 298: approve/reject one pending top-up.
    accounts.decide_topup is exactly-once (status guard) and
    refuses approval without a proof on file; a second decide
    lands here as a clean 409, never a double credit."""
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True, silent=True) or {}
    if "ok" not in data:
        return jsonify({"error": "ok ထည့်ပေးပါ"}), 400
    ok = bool(data["ok"])
    res = accounts.decide_topup(tid, ok)
    if res is None:
        return jsonify({"error": "ဆုံးဖြတ်ပြီးသား ဖြစ်နေပါတယ် "
                                 "(သို့) proof မရှိလို့ အတည်"
                                 "ပြုလို့ မရပါ"}), 409
    if res.get("tg_chat_id"):
        _tg_notify(
            res["tg_chat_id"],
            (f"✅ Credit ဖြည့်ပြီးပါပြီ — {res['credits']:,} "
             "credits ဝင်လာပါပြီ 🙏" if ok else
             "❌ Credit ဖြည့် တောင်းဆိုမှု အတည်မပြုပါ — "
             "ငွေလွှဲ screenshot မှန်မမှန် စစ်ပြီး ပြန်တင်ပေးပါ 🙏"))
    owner = accounts.get_user(res["user_id"])
    return jsonify({"ok": True, "approved": ok,
                    "credits": res["credits"],
                    "balance": owner["credits"] if owner else None})


@app.get("/api/admin/users")
def admin_users():
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    return jsonify({"users": accounts.search_users(
        request.args.get("q", ""))})


@app.delete("/api/admin/users/<int:uid>")
def admin_user_delete(uid):
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    me = _current_user()
    if me and me["id"] == uid:
        return jsonify({"error": "ကိုယ့် account ကိုယ် ဖျက်မရပါ"}), 400
    if not accounts.delete_user(uid):
        return jsonify({"error": "ဖျက်မရပါ (admin account ဖြစ် နေ)"}), 400
    return jsonify({"ok": True})


@app.get("/api/admin/users/<int:uid>")
def admin_user_detail(uid):
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    user = accounts.get_user(uid)
    if not user:
        return jsonify({"error": "user မတွေ့ပါ"}), 404
    jobs = [j for j in _all_jobs() if j.get("user_id") == uid]
    slim = [{"id": j["id"], "status": j.get("status"),
             "url": j.get("url"), "mode": j.get("mode"),
             "created_at": j.get("created_at"),
             "charged_minutes": j.get("charged_minutes")}
            for j in jobs[:10]]
    return jsonify({"user": user, "job_count": len(jobs),
                    "jobs": slim,
                    "ledger": accounts.ledger_for(uid, 10)})


@app.post("/api/admin/users/<int:uid>")
def admin_user_update(uid):
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    data = request.get_json(force=True, silent=True) or {}
    user = accounts.get_user(uid)
    if not user:
        return jsonify({"error": "user မတွေ့ပါ"}), 404
    if "disabled" in data:
        if not accounts.set_disabled(uid, bool(data["disabled"])):
            return jsonify({"error": "admin account ကို ပိတ်လို့ မရပါ — "
                                     "admin ပျောက်သွားနိုင်ပါတယ်"}), 400
    if data.get("credits_delta"):
        if accounts.adjust_credits(uid, int(data["credits_delta"])) is None:
            return jsonify({"error": "credit မလုံလောက်ပါ — အဲဒီလောက် လျှော့လို့ မရပါ"}), 400
    if data.get("new_password"):
        if not accounts.set_password(uid, data["new_password"]):
            return jsonify({"error": "password အနည်းဆုံး ၆ လုံး ထားပါ"}), 400
    if data.get("tg_chat_id"):
        if not accounts.link_tg(uid, int(data["tg_chat_id"])):
            return jsonify({"error": "အဲ့ဒီ Telegram က အခြား account နဲ့ "
                                     "ချိတ်ထားပြီးသား ဖြစ်နေပါတယ်"}), 400
    return jsonify({"user": accounts.get_user(uid)})


def _tg_worker(job, chat_id, out_path):
    from pipeline import telegram_send as tg
    try:
        caption = "🎬 မြန်မာ ဘာသာပြန် ဗီဒီယို\n" + (job.get("url") or "") + "\n🙏 ကျေးဇူးတင်ပါတယ်"
        tg.send_video(chat_id, out_path, caption=caption)
        job["tg"] = {**(job.get("tg") or {}), "state": "sent"}
    except Exception as e:
        job["tg"] = {**(job.get("tg") or {}), "state": "failed",
                     "error": str(e)[:200]}
    job["updated_at"] = time.time()
    _save(job)


@app.post("/api/jobs/<jid>/send-telegram")
def send_telegram(jid):
    from pipeline import telegram_send as tg
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    out = JOBS_DIR / jid / "output.mp4"
    if not out.exists():
        return jsonify({"error": "ဗီဒီယို မပြီးသေးပါ"}), 400
    data = request.get_json(force=True) or {}
    user = _current_user()
    if user is None and not ACCOUNTS_ENFORCED:
        allowed = {r["chat_id"] for r in tg.recipients()}
    else:
        allowed = _own_tg_chats(user, job)
    try:
        chat_id = int(data.get("chat_id"))
    except (TypeError, ValueError):
        chat_id = None
    if chat_id is None or chat_id not in allowed:
        return jsonify({"error": "ကိုယ့် Telegram ကိုပဲ ပို့လို့ရပါတယ် — "
                                 "သူများ Telegram ကို ပို့ခွင့် မရှိပါ"}), 403
    size = out.stat().st_size
    if size > tg.send_cap():
        cap_mb = tg.send_cap() // 1_000_000
        return jsonify({"error": f"ဖိုင် {size / 1e6:.0f}MB ရှိနေတယ် — Telegram bot က {cap_mb}MB အထိပဲ ပို့လို့ရပါတယ်"}), 400
    user = next((r for r in tg.recipients()
                 if r["chat_id"] == int(chat_id)), {})
    job["tg"] = {"state": "sending",
                 "to": user.get("username") or user.get("name") or str(chat_id)}
    _save(job)
    threading.Thread(target=_tg_worker, args=(job, int(chat_id), out),
                     daemon=True).start()
    return jsonify({"ok": True, "state": "sending"})


def _clamp_num(v, lo, hi, default):
    try:
        v = float(v)
    except (TypeError, ValueError):
        return default
    return max(lo, min(hi, v))


def _build_subs(data):
    """Subtitle layout params, clamped server-side; absent = previous look
    (burn.SUBS_DEFAULTS: size 100, width 95, bottom 10, bottom-aligned).
    size_pct clamps to 10–120 since build 172 (owner order 2026-11-13),
    matching the wizard slider and burn._SUBS_RANGES."""
    s = data.get("subs") or {}
    return {
        "size_pct": _clamp_num(s.get("size_pct"), 10, 120, 100),
        "width_pct": _clamp_num(s.get("width_pct"), 50, 100, 95),
        "bottom_pct": _clamp_num(s.get("bottom_pct"), 2, 25, 10),
        "align": "top" if s.get("align") == "top" else "bottom",
        "color": s.get("color") if s.get("color") in
                 ("white", "yellow", "blue", "green", "red", "black")
                 else "white",
        "placement": s.get("placement") if s.get("placement") in
                     ("box", "bottom", "top") else "box",
    }






# ---------- chunked upload (build 242) ----------
# A single POST of a very large file can be refused by an
# intermediary the app does not control: on 2026-11-21 the
# owner's ~865 MB upload was answered HTTP 413 by a proxy
# on HIS network path, while the server provably accepted
# a 996 MB POST from a clean network (no MAX_CONTENT_LENGTH
# in the app, no body limit in the Caddy block; the app's
# own ceiling is the download chain's 2 GiB, with its own
# Burmese error). Per-request size caps on consumer ISP
# proxies are outside our control, so large files now
# travel in slices: start declares the file (extension
# whitelist + the same 2 GiB ceiling), chunk posts land
# at their index offsets (a retried chunk rewrites the
# same bytes — idempotent), finish verifies the assembly
# exactly (every chunk present at its exact length, the
# total equal to the declaration) plus the same ffprobe
# readability check the direct path runs, and hands back
# an unguessable upload_token. The file-consuming routes
# then accept the token INSTEAD of the file part and
# proceed exactly as if the file had been posted: a job
# spends the token (the staged file is dropped once
# _accept_upload has copied it into the job dir), while
# frame-upload only reads it in place and never spends
# it. Records are memory-only, bound to the account that
# started them; a sweeper reaps anything untouched for
# _UPLOAD_TTL, and staging dirs orphaned by a restart are
# reaped by mtime.
CHUNKED_DIR = UPLOADS_DIR / "chunked"
CHUNKED_DIR.mkdir(exist_ok=True)
_UPLOAD_TTL = 2 * 3600
_UPLOAD_CHUNK_MAX = 16 * 1024 * 1024
_UPLOAD_CHUNK_DEFAULT = 8 * 1024 * 1024
_UPLOAD_CHUNK_MIN = 64 * 1024
_UPLOADS = {}        # upload_id -> record
_UPLOAD_TOKENS = {}  # upload_token -> upload_id
_UPLOADS_LOCK = threading.Lock()
_UPLOAD_ADMIT = {}   # admission key -> [post timestamps]


def _upload_admit(kind):
    """Per-user admission for the chunked-upload posts, in
    the _preview_allowed shape: starts are capped like
    previews (30/hour); chunk posts get a far higher cap
    (a 2 GiB file at the 8 MiB default is 256 posts, and
    two concurrent uploads plus retries must fit) — the
    hard bounds stay the per-chunk ceiling, the 2 GiB
    total, and the concurrent-upload cap in upload_start."""
    me = _current_user()
    key = f"u{me['id']}" if me else f"ip:{_client_ip()}"
    cap = 30 if kind == "start" else 2000
    now = time.time()
    hits = [t for t in _UPLOAD_ADMIT.get(key, [])
            if now - t < 3600]
    if len(hits) >= cap:
        _UPLOAD_ADMIT[key] = hits
        return False
    hits.append(now)
    _UPLOAD_ADMIT[key] = hits
    return True


def _upload_owner_ok(rec, user):
    """A record belongs to the account that started it.
    With accounts off there is no caller identity (user
    is None) and the unguessable id/token is itself the
    capability, as everywhere else in this app. Build 274:
    under enforcement a missing identity owns nothing (the
    same fail-closed rule as _owns)."""
    if user is None:
        return not ACCOUNTS_ENFORCED
    return rec.get("owner") == user.get("id")


def _upload_for_token(token, user):
    """Resolve a finished upload_token to its record for
    consumption, or None (unknown, unfinished, not the
    caller's, or the staged file already gone)."""
    if not token:
        return None
    with _UPLOADS_LOCK:
        uid = _UPLOAD_TOKENS.get(token)
        rec = _UPLOADS.get(uid) if uid else None
    if rec is None or rec.get("state") != "ready":
        return None
    if not _upload_owner_ok(rec, user):
        return None
    if not Path(rec["path"]).exists():
        return None
    return rec


def _drop_upload(rec):
    with _UPLOADS_LOCK:
        _UPLOADS.pop(rec["id"], None)
        if rec.get("token"):
            _UPLOAD_TOKENS.pop(rec["token"], None)
    shutil.rmtree(rec["dir"], ignore_errors=True)


def _spend_upload(rec):
    """A job consumed the token: _accept_upload has already
    copied the bytes into the job dir, so the staged file
    and the record go away — the token can never be
    spent twice."""
    _drop_upload(rec)


def _expire_uploads():
    now = time.time()
    with _UPLOADS_LOCK:
        dead = [r for r in _UPLOADS.values()
                if now - r.get("touched", 0) > _UPLOAD_TTL]
        for r in dead:
            _UPLOADS.pop(r["id"], None)
            if r.get("token"):
                _UPLOAD_TOKENS.pop(r["token"], None)
    for r in dead:
        shutil.rmtree(r["dir"], ignore_errors=True)


def _upload_sweeper():
    """Reap expired uploads, plus staging dirs orphaned by
    a restart (records are memory-only, so a restart
    orphans every staged file; mtime is the only clock
    they have left)."""
    time.sleep(120)
    while True:
        try:
            _expire_uploads()
        except Exception:
            pass
        try:
            live = set(_UPLOADS)
            for d in list(CHUNKED_DIR.iterdir()):
                try:
                    if d.is_dir() and d.name not in live \
                            and time.time() - d.stat().st_mtime \
                            > _UPLOAD_TTL:
                        shutil.rmtree(d, ignore_errors=True)
                except Exception:
                    pass
        except Exception:
            pass
        time.sleep(600)


@app.post("/api/upload/start")
def upload_start():
    """Declare a chunked upload: {filename, size,
    chunk_size?} -> {upload_id}. Session-authenticated by
    the accounts guard like every /api route; the record
    is bound to the caller and at most two uploads may be
    open (still receiving) per account at once."""
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    if not _upload_admit("start"):
        return jsonify({"error": "ခဏ ခဏ မစမ်းပါနဲ့ — ခဏ စောင့်ပြီး "
                                 "ပြန် စမ်းပါ"}), 429
    me = _current_user()
    data = request.get_json(force=True, silent=True) or {}
    name = (data.get("filename") or "").strip()
    ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in UPLOAD_EXTS:
        return jsonify({"error": "ဒီ ဖိုင် အမျိုးအစား မရပါ — mp4, mkv, "
                                 "mov, avi, webm ဖိုင် ပဲ ရပါတယ်"}), 400
    try:
        size = int(data.get("size"))
    except (TypeError, ValueError):
        size = 0
    if size <= 0:
        return jsonify({"error": "ဖိုင် အရွယ် မမှန်ပါ"}), 400
    if size > dl_mod.MAX_DOWNLOAD_BYTES:
        return jsonify({"error": "ဖိုင် အရွယ် ကြီးလွန်းပါတယ် — "
                                 "အများဆုံး 2 GB ပဲ ရပါတယ်"}), 400
    try:
        chunk_size = int(data.get("chunk_size")
                         or _UPLOAD_CHUNK_DEFAULT)
    except (TypeError, ValueError):
        chunk_size = 0
    if not (_UPLOAD_CHUNK_MIN <= chunk_size
            <= _UPLOAD_CHUNK_MAX):
        return jsonify({"error": "chunk အရွယ် မမှန်ပါ"}), 400
    owner = me["id"] if me else None
    with _UPLOADS_LOCK:
        open_n = sum(1 for r in _UPLOADS.values()
                     if r.get("owner") == owner
                     and r.get("state") == "open")
        if open_n >= 2:
            return jsonify({"error": "upload နှစ်ခု တပြိုင်တည်း "
                                     "တင်နေပါတယ် — တစ်ခု ပြီးမှ "
                                     "နောက်တစ်ခု စပါ"}), 429
        uid = uuid.uuid4().hex
        sdir = CHUNKED_DIR / uid
        sdir.mkdir(parents=True, exist_ok=True)
        path = sdir / ("data" + ext)
        path.touch()
        _UPLOADS[uid] = {
            "id": uid, "owner": owner, "name": name[:120],
            "ext": ext, "size": size, "chunk_size": chunk_size,
            "dir": sdir, "path": path, "state": "open",
            "lens": {}, "created": time.time(),
            "touched": time.time(), "token": None,
        }
    return jsonify({"upload_id": uid})


@app.post("/api/upload/chunk")
def upload_chunk():
    """One slice: multipart {upload_id, index, chunk}. The
    bytes land at index * chunk_size, so a retried chunk
    rewrites the same bytes; per-chunk ceiling 16 MB, and
    a chunk may never reach past the declared total."""
    if not _upload_admit("chunk"):
        return jsonify({"error": "ခဏ ခဏ မစမ်းပါနဲ့ — ခဏ စောင့်ပြီး "
                                 "ပြန် စမ်းပါ"}), 429
    me = _current_user()
    uid = (request.form.get("upload_id") or "").strip()
    try:
        index = int(request.form.get("index"))
    except (TypeError, ValueError):
        index = -1
    f = request.files.get("chunk")
    with _UPLOADS_LOCK:
        rec = _UPLOADS.get(uid)
    if rec is None or rec.get("state") != "open":
        return jsonify({"error": "upload မတွေ့ပါ — အစက ပြန် "
                                 "တင်ပါ"}), 400
    if not _upload_owner_ok(rec, me):
        return jsonify({"error": "ဒီ upload က သင့်ဟာ "
                                 "မဟုတ်ပါ"}), 403
    n = -(-rec["size"] // rec["chunk_size"])
    if index < 0 or index >= n or f is None:
        return jsonify({"error": "chunk မမှန်ပါ"}), 400
    data = f.stream.read(_UPLOAD_CHUNK_MAX + 1)
    if len(data) > _UPLOAD_CHUNK_MAX:
        return jsonify({"error": "chunk ကြီးလွန်းပါတယ် — အများဆုံး "
                                 "16 MB ပဲ ရပါတယ်"}), 400
    if len(data) > rec["chunk_size"]:
        return jsonify({"error": "chunk မမှန်ပါ"}), 400
    offset = index * rec["chunk_size"]
    if offset + len(data) > rec["size"]:
        return jsonify({"error": "chunk မမှန်ပါ — ဖိုင် အရွယ် "
                                 "ကျော်နေပါတယ်"}), 400
    with _UPLOADS_LOCK:
        if _UPLOADS.get(uid) is not rec:
            return jsonify({"error": "upload မတွေ့ပါ — အစက ပြန် "
                                     "တင်ပါ"}), 400
        with open(rec["path"], "r+b") as out:
            out.seek(offset)
            out.write(data)
        rec["lens"][index] = len(data)
        rec["touched"] = time.time()
        got = sum(rec["lens"].values())
    return jsonify({"ok": True, "received": got})


@app.post("/api/upload/finish")
def upload_finish():
    """Close an upload: the assembly must be exact (every
    chunk present at its exact length, the file's size
    equal to the declaration — a short middle chunk leaves
    a hole the bare size could not catch) and readable by
    the same ffprobe gate the direct path runs. Success
    returns the unguessable {upload_token} the consuming
    posts carry instead of the file part."""
    me = _current_user()
    data = request.get_json(force=True, silent=True) or {}
    uid = (data.get("upload_id") or "").strip()
    with _UPLOADS_LOCK:
        rec = _UPLOADS.get(uid)
    if rec is None:
        return jsonify({"error": "upload မတွေ့ပါ — အစက ပြန် "
                                 "တင်ပါ"}), 400
    if not _upload_owner_ok(rec, me):
        return jsonify({"error": "ဒီ upload က သင့်ဟာ "
                                 "မဟုတ်ပါ"}), 403
    if rec.get("state") == "ready" and rec.get("token"):
        return jsonify({"upload_token": rec["token"]})
    size, cs = rec["size"], rec["chunk_size"]
    n = -(-size // cs)
    lens = rec["lens"]
    complete = len(lens) == n and all(
        lens.get(i) == cs for i in range(n - 1)) \
        and lens.get(n - 1) == size - (n - 1) * cs
    actual = rec["path"].stat().st_size \
        if Path(rec["path"]).exists() else -1
    if not complete or actual != size:
        return jsonify({"error": "ဖိုင် မပြည့်စုံပါ — ပြန် "
                                 "တင်ပါ"}), 400
    from pipeline.common import probe_streams
    try:
        dur = probe_duration(rec["path"])
        streams = probe_streams(rec["path"])
        has_video = any(st.get("codec_type") == "video"
                        for st in streams)
    except Exception:
        dur, has_video = 0, False
    if not dur or dur <= 0 or not has_video:
        return jsonify({"error": "ဖိုင် ကို ဗီဒီယို အဖြစ် ဖတ်လို့ "
                                 "မရပါ — ဗီဒီယို ဖိုင် အမှန် "
                                 "ပြန်တင်ပါ"}), 400
    token = uuid.uuid4().hex
    with _UPLOADS_LOCK:
        rec["token"] = token
        rec["state"] = "ready"
        rec["touched"] = time.time()
        _UPLOAD_TOKENS[token] = rec["id"]
    return jsonify({"upload_token": token})


@app.get("/api/upload/<uid>/status")
def upload_status(uid):
    """Build 243: which chunks of an in-progress upload
    the server already holds, so a client whose page was
    refreshed (or whose tab Android killed mid-upload)
    can resume instead of starting from zero. The answer
    comes straight from the record's per-chunk length
    map — the same source of truth upload_finish verifies
    against. Ownership is judged exactly like chunk and
    finish; asking also counts as activity, so a resume
    in progress is never reaped mid-flight."""
    me = _current_user()
    with _UPLOADS_LOCK:
        rec = _UPLOADS.get(uid)
        if rec is None:
            return jsonify({"error": "upload မတွေ့ပါ — အစက ပြန် "
                                     "တင်ပါ"}), 400
        if not _upload_owner_ok(rec, me):
            return jsonify({"error": "ဒီ upload က သင့်ဟာ "
                                     "မဟုတ်ပါ"}), 403
        rec["touched"] = time.time()
        return jsonify({
            "received": sorted(rec["lens"].keys()),
            "chunk_size": rec["chunk_size"],
            "size": rec["size"],
            "state": rec["state"],
        })


class _TokenUpload:
    """Marker _request_upload returns when the file arrived
    via chunked upload: it carries only the token. Nothing
    reads .filename/.stream before _accept_upload resolves
    it into a _StagedUpload — resolution lives there
    because that is where the caller's account is in hand
    for the ownership check."""

    def __init__(self, token):
        self._upload_token = token
        self.filename = ""


class _StagedUpload:
    """FileStorage-shaped adapter over a finished chunked
    upload, so _accept_upload consumes it exactly like a
    posted file (same stream copy, same probe, same quote
    check). _chunked_record marks it for spending once the
    copy into the job dir has succeeded."""

    def __init__(self, rec):
        self.filename = rec["name"]
        self.stream = open(rec["path"], "rb")
        self._chunked_record = rec


# ---------- web video-file upload (build 215, item 7) ----------
# The dub wizard accepts a video
# FILE as the source, not only a link. The
# route saves the upload into the job's own directory under a
# FIXED safe name (never the client filename; extension
# whitelist), probes it, and only then registers the job with
# source_path pointing at the saved file, so phase 1 copies it
# and the download stage is skipped entirely (timings.download
# is stamped 0). Admission mirrors a link job exactly: login via
# the normal guard, the quote/balance check happens BEFORE any
# processing (duration from ffprobe on the saved file), and any
# refusal deletes the uploaded file. The 2 GiB ceiling is the
# download chain's own MAX_DOWNLOAD_BYTES. Because the file
# lives in the job dir, the single 24h retention rule (item 3)
# deletes it with everything else.
UPLOAD_EXTS = (".mp4", ".mkv", ".mov", ".avi", ".webm", ".m4v")


def _form_data():
    """Parse a multipart form into the request-style dict the
    JSON routes eat: fx/subs arrive as JSON strings, the numeric
    knobs as plain strings."""
    data = {}
    for k in request.form:
        v = request.form.get(k)
        if k in ("fx", "subs"):
            try:
                data[k] = json.loads(v)
            except Exception:
                data[k] = {}
        elif k in ("voice_rate", "voice_pitch"):
            try:
                data[k] = int(v)
            except (TypeError, ValueError):
                data[k] = 0
        elif k == "speed_cap":
            try:
                data[k] = float(v)
            except (TypeError, ValueError):
                data[k] = 1.3
        else:
            data[k] = v
    return data


def _request_upload():
    """(data, file_storage|None): multipart requests carry the
    job fields as form fields plus the video in the "file" part;
    anything else keeps the historical JSON body."""
    if request.files:
        f = request.files.get("file")
        if f is not None and (f.filename or "").strip():
            data = _form_data()
            data["upload"] = True
            return data, f
    # Build 242: a chunked upload posts the same form fields
    # with an upload_token instead of the file part. The
    # marker resolves inside _accept_upload (ownership is
    # judged there, with the caller's account in hand).
    if request.form:
        token = (request.form.get("upload_token") or "").strip()
        if token:
            data = _form_data()
            data["upload"] = True
            return data, _TokenUpload(token)
    return (request.get_json(force=True, silent=True) or {}), None


def _accept_upload(job, file_storage, user):
    """Save + validate one uploaded video for a
    not-yet-registered job. Returns None on success (the job's
    source_path / upload fields are set) or a polite Burmese
    error string; on ANY refusal the job dir — file included —
    is deleted and nothing is registered."""
    from pipeline.common import probe_streams
    token = getattr(file_storage, "_upload_token", None)
    if token is not None:
        # Build 242: resolve the chunked-upload token into
        # the staged file (ownership + readiness judged
        # here); from this line on the staged file is
        # consumed exactly like a posted one.
        rec = _upload_for_token(token, user)
        if rec is None:
            return ("တင်ထားတဲ့ ဖိုင် မတွေ့တော့ပါ — ဖိုင် "
                    "ပြန် တင်ပါ")
        file_storage = _StagedUpload(rec)
    name = (file_storage.filename or "").strip()
    ext = "." + name.rsplit(".", 1)[-1].lower() if "." in name else ""
    if ext not in UPLOAD_EXTS:
        return ("ဒီ ဖိုင် အမျိုးအစား မရပါ — mp4, mkv, mov, avi, "
                "webm ဖိုင် ပဲ တင်လို့ရပါတယ်")
    workdir = JOBS_DIR / job["id"]
    workdir.mkdir(parents=True, exist_ok=True)
    dest = workdir / ("upload" + ext)
    cap = dl_mod.MAX_DOWNLOAD_BYTES
    total = 0
    too_big = False
    try:
        with open(dest, "wb") as out:
            stream = file_storage.stream
            while True:
                chunk = stream.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > cap:
                    too_big = True
                    break
                out.write(chunk)
    except Exception:
        shutil.rmtree(workdir, ignore_errors=True)
        return "ဖိုင် တင်တာ မအောင်မြင်ပါ — ပြန်စမ်းပါ"
    if too_big:
        shutil.rmtree(workdir, ignore_errors=True)
        return ("ဖိုင် အရွယ် ကြီးလွန်းပါတယ် — အများဆုံး 2 GB "
                "ပဲ တင်လို့ရပါတယ်")
    try:
        dur = probe_duration(dest)
        streams = probe_streams(dest)
        has_video = any(st.get("codec_type") == "video"
                        for st in streams)
    except Exception:
        dur, has_video = 0, False
    if not dur or dur <= 0 or not has_video:
        shutil.rmtree(workdir, ignore_errors=True)
        return ("ဖိုင် ကို ဗီဒီယို အဖြစ် ဖတ်လို့ မရပါ — "
                "ဗီဒီယို ဖိုင် အမှန် ပြန်တင်ပါ")
    job["source_path"] = str(dest)
    job["upload"] = True
    job["upload_name"] = name[:120]
    rec = getattr(file_storage, "_chunked_record", None)
    if rec is not None:
        # Build 242: the job now owns its copy in the job
        # dir — spend the token and drop the staged
        # original, so a token can never create two jobs.
        try:
            file_storage.stream.close()
        except Exception:
            pass
        _spend_upload(rec)
    return None


def _new_job(data, user=None):
    """Build a job record from request-style data, or (None, error).
    Called by the web form only (build 297: the Telegram bot no
    longer submits jobs). The caller registers it in JOBS and
    decides when its worker starts. `user` is the caller's
    account, kept for the call sites; the voice is always a
    standard edge-tts style now (premium voices are gone)."""
    url = (data.get("url") or "").strip()
    mode = data.get("mode") or "both"
    font = data.get("font") or "noto"
    subs = _build_subs(data)
    # Voice tuning: percent speed (-50..+100) and Hz pitch (-50..+50);
    # clamped again in pipeline.tts; defaults 0 keep prior behaviour.
    try:
        voice_rate = max(-50, min(100, int(data.get("voice_rate") or 0)))
    except (TypeError, ValueError):
        voice_rate = 0
    try:
        voice_pitch = max(-50, min(50, int(data.get("voice_pitch") or 0)))
    except (TypeError, ValueError):
        voice_pitch = 0
    # Voice style (build 200): the job carries a STYLE key
    # (voice_style, or the voice field holding a key) resolved
    # through the one shared table in pipeline.tts — six styles:
    # the two my-MM voices × မူလ/±8Hz pitch variants. A chosen
    # style's preset pitch/rate are authoritative (both surfaces
    # send the tuning knobs as 0). A legacy plain voice id still
    # works: it means that voice's မူလ variant and the explicit
    # tuning knobs above keep applying, exactly as before. An
    # unknown value fails safe to the product default style
    # (Thiha မူလ). No voice at all keeps the historical default
    # (tts.DEFAULT_VOICE, မူလ variant, knobs applying).
    style_in = data.get("voice_style") or data.get("voice")
    if style_in and str(style_in).strip() in tts.STYLE_BY_KEY:
        style = tts.resolve_style(style_in)
        voice = style["voice"]
        voice_style = style["key"]
        voice_rate, voice_pitch = style["rate"], style["pitch"]
    elif style_in:
        style = tts.resolve_style(style_in)
        voice = style["voice"]
        voice_style = style["key"]
    else:
        voice = tts.DEFAULT_VOICE
        voice_style = tts.resolve_style(voice)["key"]
    # Dub speed cap: how far the retime step may speed speech up to
    # fit its window before it must freeze the frame instead
    # (owner's control, 1.0 = never speed up, up to 4.0).
    try:
        speed_cap = max(1.0, min(4.0, float(data.get("speed_cap") or 1.3)))
    except (TypeError, ValueError):
        speed_cap = 1.3
    # Download quality (build 167): "hd" = original/best rendition
    # (the default — the owner's standing wish), "720"/"480" cap the
    # source height. Anything else falls back to "hd".
    quality = data.get("quality") if data.get("quality") in \
        ("hd", "720", "480") else "hd"
    karaoke = _karaoke_from_data(data)
    if font not in FONT_LABELS:
        return None, "font မမှန်ပါ"
    if data.get("upload"):
        # Build 215 (item 7): upload-sourced — there is no link
        # to validate; the route validates the FILE itself
        # (extension, size, ffprobe) in _accept_upload.
        url = ""
    elif not url.startswith(("http://", "https://")):
        return None, "လင့်ခ် မမှန်ပါ"
    elif not _public_url_ok(url):
        return None, "ဒီ လင့်ခ် ကို သုံးလို့ မရပါ"
    if mode not in ("subs", "dub", "both"):
        return None, "mode မမှန်ပါ"
    # Build 209: at most MAX_BLUR_BOXES blur regions per job —
    # refused here, before the job exists, in
    # the same style as the validations above.
    _boxes_in = (data.get("fx") or {}).get("blur_boxes")
    if isinstance(_boxes_in, list) \
            and len(_boxes_in) > fx_mod.MAX_BLUR_BOXES:
        return None, ("ဝါးမည့် အကွက် အများဆုံး ၅ ခု ပဲ ရပါတယ်"
                      " — အကွက် လျှော့ပြီး ပြန်စမ်းပါ")
    job = {
        "id": uuid.uuid4().hex[:12], "url": url, "mode": mode,
        "voice": voice, "voice_style": voice_style,
        "font": font, "subs": subs, "karaoke": karaoke,
        "voice_rate": voice_rate, "voice_pitch": voice_pitch,
        "speed_cap": speed_cap, "quality": quality,
        "fx": _build_fx(data), "source_path": None,
        "status": "queued", "current": None, "error": None,
        "created_at": time.time(), "updated_at": time.time(),
        "finished_at": None,
        "steps": [{"key": k, "label": STEP_LABELS[k], "state": "pending"}
                  for k in run_job.steps_for_mode(mode)],
    }
    if data.get("upload"):
        job["upload"] = True
    return job, None


@app.post("/api/jobs")
def create_job():
    # Build 298: any logged-in account may create a job. Admin
    # jobs are unchanged (paste-back park, no charge); customer
    # jobs auto-translate server-side and charge on success.
    me = _current_user()
    if not me:
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    # Build 215 (item 7): a multipart body means the source is an
    # uploaded file; JSON keeps the historical link behaviour.
    data, upload_file = _request_upload()
    job, err = _new_job(data, user=me)
    if err:
        return jsonify({"error": err}), 400
    if me["role"] != "admin":
        gate = _setup_gate_message(me)
        if gate:
            return jsonify({"error": gate}), 400
        # Pre-check only (the real quote needs the duration,
        # known after transcribe): at least one minute's worth
        # of credit must be on the account to start.
        fresh = accounts.get_user(me["id"]) or me
        have = int(fresh.get("credits") or 0)
        if have < DUB_CREDITS_PER_MIN:
            return jsonify({"error":
                f"credit မလောက်ပါ — လက်ကျန် {have} credits "
                f"ပဲ ရှိပါတယ် (၁ မိနစ် = {DUB_CREDITS_PER_MIN} "
                "credits)။ 👤 အကောင့် စာမျက်နှာမှာ credit "
                "ဖြည့်ပြီး ပြန်စမ်းပါ 🙏"}), 400
        job["auto_translate"] = True
        # The customer's step list swaps the admin paste-back
        # wait for the server translate step.
        job["steps"] = [
            {"key": ("translate" if s["key"] == "pasteback"
                     else s["key"]),
             "label": STEP_LABELS["translate"
                                  if s["key"] == "pasteback"
                                  else s["key"]],
             "state": "pending"}
            for s in job["steps"]]
    job["user_id"] = me["id"]
    accounts.mark_has_job(me["id"])
    preview_id = data.get("preview_id")
    if preview_id:
        # A preview may be reused ONLY for the very link it was taken
        # from (its id is a hash of that link). A stale id left over
        # from a previous video must never substitute the old video
        # for the new link's job. Build 203 (audit V08): the id may
        # be the URL+quality keyed pid for THIS job's quality, or
        # the legacy URL-only pid — a legacy entry still has to
        # pass the _src_valid + _preview_quality gate below.
        expected_pid, _ = _preview_dir(job["url"], job["quality"])
        legacy_pid, _ = _preview_dir(job["url"])
        if str(preview_id) not in (expected_pid, legacy_pid):
            preview_id = None
    if preview_id:
        cand = PREVIEWS_DIR / str(preview_id) / "source.mp4"
        # Build 167: reuse the cached preview only when it was
        # fetched at the quality this job picked — a 720p preview
        # must not silently cap an "hd" job (the blur complaint).
        # Build 183: also require the file to be a COMPLETE,
        # probeable video (_src_valid, not mere existence) — a
        # truncated cache file must fall back to a fresh download
        # in phase 1, never poison the job.
        if _src_valid(cand) \
                and _preview_quality(cand.parent) == job["quality"]:
            job["source_path"] = str(cand)
    if upload_file is not None:
        # Save + probe the file BEFORE the job is registered or
        # queued; a refusal deletes the file and no job ever exists.
        uerr = _accept_upload(job, upload_file, me)
        if uerr:
            return jsonify({"error": uerr}), 400
    JOBS[job["id"]] = job
    _save(job)
    # Build 180: queue for a worker slot instead of starting inline —
    # two jobs run at once, the rest wait their turn (never refused).
    _enqueue_job(job)
    return jsonify(job)


def _part_failures(jid):
    """Build 266: the job's recorded part-failure notes —
    pipeline.parts appends one structured note per failed part
    attempt to part_failures.json in the job dir (the durable
    store that survives restarts). Admin surface only: the
    notes carry internal error text, so they are attached to a
    view solely when the requester is an admin (or accounts
    are not enforced, the single-user mode); a customer view
    never carries them."""
    try:
        p = JOBS_DIR / str(jid) / "part_failures.json"
        notes = json.loads(p.read_text(encoding="utf-8"))
        return notes if isinstance(notes, list) else []
    except Exception:
        return []


def _job_view(job, admin=False):
    view = {k: job.get(k) for k in
            ("id", "url", "mode", "status", "current", "error", "tg",
             "created_at", "updated_at", "finished_at", "cleanup_at",
             # Build 275: the retention split's flag — the card
             # labels a record whose media already went at 24 h.
             "media_gone",
             # Build 210: studio (Text-to-Voice) jobs shared this
             # listing — the keys below are legacy, carried so old
             # job records still render; new jobs leave them empty.
             "type", "voice_label", "duration", "story_topic",
             "title_tags",
             # Build 298: the owner sees their quote + charge.
             "auto_translate", "quote_credits",
             "charged_credits", "charged_minutes")}
    # Build 213: per-stage timings ride the view (owner/admin
    # only ever see them — _owns gates every caller).
    view["timings"] = _timings_of(job)
    if admin:
        # Build 266: part-failure notes for the admin's eye.
        notes = _part_failures(job.get("id"))
        if notes:
            view["part_failures"] = notes
    view["upload"] = bool(job.get("upload"))  # build 215
    if job.get("status") == "queued":
        # 1-based place among waiting jobs, so the UI/bot can SAY
        # "you are in the queue" instead of looking stuck (build 180).
        waiting = [qid for qid, _kind in _JOB_QUEUE]
        if job["id"] in waiting:
            view["queue_pos"] = waiting.index(job["id"]) + 1
    return view


def _all_jobs():
    """Every job this process knows, newest first.

    Build 204 (audit V11): the in-memory JOBS index is
    authoritative for reads. The pre-204 version globbed and
    parsed EVERY job.json on disk on every call — list views,
    the latest-job poll, the daily-count admission check, the
    done-cap enforcement — and the "read" mutated: it healed
    disk-only jobs, re-armed their cleanup timers and deleted
    expired ones inline. That recovery work now lives in
    _scan_disk_jobs(), which runs once at startup and again from
    the daily backup loop; this function is a pure memory read
    (owner filtering, ordering and queue_pos are computed by the
    callers/_job_view exactly as before)."""
    res = list(JOBS.values())
    res.sort(key=lambda j: j.get("created_at") or 0, reverse=True)
    return res


# ---------- build 246: restart resume ----------
# A restart must never kill a job. Jobs found on disk in an
# active state are RESUMED — re-queued under their persisted
# worker kind — and each worker's stage gates (pipeline.run_job)
# skip the stages whose artifacts already landed, so only the
# first incomplete stage runs again. Jobs are zero-charge now,
# so a resume can never charge twice. A job may be auto-resumed
# at most RESUME_MAX times (persisted
# as resume_count); beyond that — or when the artifacts its next
# stage needs are gone — it fails honestly with the same
# Burmese restart message the pre-246 heal used.
RESUME_MAX = 3
_PHASE2_KINDS = ("rerun",)
_PHASE1_KINDS = ("main", "pasteback1")


def _infer_worker_kind(j):
    """Worker kind for a job persisted before build 246 stamped
    worker_kind at enqueue (or if the stamp was lost). Returns
    None when no worker can own the job — including jobs of the
    removed product types (recap/story/commentary/captions/
    download/tts), which fail honestly at resume instead of
    being mis-run as dub jobs."""
    t = j.get("type")
    if t in ("recap", "story", "commentary", "captions",
             "download", "tts"):
        return None
    if t == "pasteback":
        # Build 294: a pasted translation parks the job at
        # waiting_review, and the review confirm stamps
        # edited_count — from there the generic phase-2
        # worker ("rerun") owns it; before the paste, phase 1
        # ("pasteback1") owns it.
        return "rerun" if "edited_count" in j else "pasteback1"
    if t == "srtdub":
        # Build 296: the SRT is parsed into segments at
        # creation, so the generic phase-2 worker ("rerun")
        # owns the job from the start — there is no phase 1.
        return "rerun"
    return "rerun" if "edited_count" in j else "main"


def _resume_blocker(j, kind):
    """A plain-language reason the job cannot resume, or None.
    Only checks the artifacts the NEXT stage cannot recreate:
    phase-2 workers need the downloaded source; an upload-fed
    phase-1 job needs its source file to still exist somewhere."""
    wd = JOBS_DIR / str(j.get("id") or "")
    if kind in _PHASE2_KINDS:
        if not (wd / "source.mp4").exists():
            return "source gone"
    elif kind in _PHASE1_KINDS and j.get("upload"):
        sp = j.get("source_path")
        if not (wd / "source.mp4").exists() \
                and not (sp and Path(str(sp)).exists()):
            return "source gone"
    return None


def _resume_job(j):
    """Re-queue a disk-found active job for its worker. Returns
    True when resumed; False refuses (the caller then applies
    the honest-failure heal). 'queued' jobs never started, so
    re-queueing them costs no resume attempt; 'running' jobs
    consume one, capped at RESUME_MAX."""
    kind = j.get("worker_kind") or _infer_worker_kind(j)
    if not kind:
        return False
    if j.get("status") == "running":
        if int(j.get("resume_count") or 0) >= RESUME_MAX:
            return False
        if _resume_blocker(j, kind):
            return False
        j["resume_count"] = int(j.get("resume_count") or 0) + 1
    j.pop("_run_t0", None)  # a dead process's monotonic stamp
    j["status"] = "queued"
    j["worker_started"] = False
    j["error"] = None
    JOBS[j["id"]] = j
    _save(j)
    _enqueue_job(j, kind)
    if j.get("tg_chat_id") and not j.get("cancel_requested"):
        _tg_resume_note_async(j)
    return True


def _scan_disk_jobs():
    """Recovery pass over jobs/ — the disk half of the pre-204
    _all_jobs, run at startup and from the periodic backup loop
    instead of on every list request.

    A job that exists only on disk cannot be running (the process
    that ran it is gone). Build 246: instead of healing a
    disk-only 'active' status to error, the job is RESUMED from
    its first incomplete stage (see _resume_job) — only a job
    that cannot resume (resume cap reached, source artifacts
    gone, no owning worker) is healed to error with the restart
    message, exactly as before. Finished disk-only jobs are
    loaded and whatever is left of their retention window is
    re-armed (cleanup timers are in-memory, so a restart would
    otherwise strand them); one whose window already passed is
    deleted at once. Jobs already in memory are this process's
    own and are skipped — in a single-process app, disk-only
    jobs can only appear across a restart."""
    for p in sorted(JOBS_DIR.glob("*/job.json")):
        try:
            j = json.loads(p.read_text(encoding="utf-8"))
        except Exception:
            continue
        jid = j.get("id")
        if not jid or jid in JOBS or _tombstoned(jid):
            continue
        if j.get("status") in ("queued", "running"):
            if _resume_job(j):
                continue
            j["status"] = "error"
            j["error"] = "server ပြန်စ၍ ရပ်သွား"
            j["finished_at"] = j.get("finished_at") or time.time()
            JOBS[jid] = j
            _save(j)
            _schedule_cleanup(j)
            if j.get("tg_chat_id"):
                # A bot job that could not resume died with the
                # restart — the customer must be TOLD, not left
                # waiting forever.
                _tg_error_async(j)
        elif j.get("status") in ("done", "error", "cancelled"):
            JOBS[jid] = j
            if jid not in CLEANUP_TIMERS:
                fin = j.get("finished_at") or j.get("created_at") or time.time()
                # Build 275: past the 30-day RECORD window the
                # job is purged at once (the pre-275 shape, one
                # window later); inside it, _arm_retention arms
                # whichever event is next — the 24 h media
                # strip or the 30-day purge.
                if time.time() - float(fin) \
                        > _job_record_retention(j):
                    _cleanup_job(jid)
                    continue
                _arm_retention(j)
        else:
            # waiting_review / waiting_script / anything else:
            # parked, not finished — load as-is, no timer (the
            # pre-204 read did the same). Build 215: cancelled
            # moved into the finished branch above.
            JOBS[jid] = j


@app.get("/api/jobs")
def list_jobs():
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    user = _current_user()
    mine = [j for j in _all_jobs() if _owns(user, j)]
    admin = not ACCOUNTS_ENFORCED \
        or bool(user and user["role"] == "admin")
    return jsonify({"jobs": [_job_view(j, admin=admin)
                             for j in mine[:10]]})


@app.get("/api/jobs/latest")
def latest_job():
    if ACCOUNTS_ENFORCED and not _current_user():
        return jsonify({"error": "အရင် login ဝင်ပါ"}), 401
    user = _current_user()
    admin = not ACCOUNTS_ENFORCED \
        or bool(user and user["role"] == "admin")
    for j in _all_jobs():
        if not _owns(user, j):
            continue
        if j.get("status") in ("queued", "running", "waiting_review"):
            return jsonify({"job": _job_view(j, admin=admin)})
        age = time.time() - (j.get("finished_at") or j.get("created_at") or 0)
        if age < 20 * 60:
            return jsonify({"job": _job_view(j, admin=admin)})
        break
    return jsonify({"job": None})


@app.get("/api/jobs/<jid>")
def get_job(jid):
    job = _load_job(jid)
    user = _current_user()
    if not job or not _owns(user, job):
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    if job.get("status") == "queued":
        waiting = [q for q, _kind in _JOB_QUEUE]
        if jid in waiting:
            job = dict(job, queue_pos=waiting.index(jid) + 1)
    if not ACCOUNTS_ENFORCED or (user and user["role"] == "admin"):
        # Build 266: part-failure notes ride the detail payload
        # for admins only, on a copy — the stored job record
        # itself never gains the key.
        notes = _part_failures(jid)
        if notes:
            job = dict(job)
            job["part_failures"] = notes
    return jsonify(job)


def _load_job(jid):
    job = JOBS.get(jid)
    if not job:
        if _tombstoned(jid):
            # Build 204: deleted jobs stay deleted — never reload
            # a directory cleanup already removed (or is removing).
            return None
        p = JOBS_DIR / jid / "job.json"
        if not p.exists():
            return None
        job = json.loads(p.read_text(encoding="utf-8"))
        JOBS[jid] = job
    return job


@app.get("/api/jobs/<jid>/segments")
def job_segments(jid):
    """Segments for the review/edit step (after phase 1)."""
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    seg_path = JOBS_DIR / jid / "segments_my.json"
    if not seg_path.exists():
        return jsonify({"error": "အပိုင်းတွေ မရသေးပါ"}), 409
    from pipeline.common import load_segments
    segs = load_segments(seg_path)
    # Build 283 (launch cleanup): the per-segment "provider"
    # field no longer ships in this payload — the stored
    # segments keep the field on disk; only this payload
    # drops it.
    return jsonify({"status": job["status"], "segments": [
        {"idx": i, "start": s.get("start"), "end": s.get("end"),
         "text": s.get("text"), "text_my": s.get("text_my"),
         "edited": bool(s.get("edited"))}
        for i, s in enumerate(segs)]})


def _resume_review_job(job, changed, kind):
    """The shared review-resume tail: the web job_review and
    the Telegram review return (build 244) both finish a
    review park exactly this way — record the edit count,
    drop any pending auto-cleanup of the old result, and
    queue the phase-2 worker (build 180: a re-render queues
    for a worker slot like any other job; it used to jump
    the queue with its own thread). `kind` is the worker
    kind ("rerun" for the dub / paste-back phase 2)."""
    job["edited_count"] = changed
    old_timer = CLEANUP_TIMERS.pop(job["id"], None)
    if old_timer:
        old_timer.cancel()
    job.pop("cleanup_at", None)
    job["status"] = "queued"
    _save(job)
    _enqueue_job(job, kind=kind)


@app.post("/api/jobs/<jid>/review")
def job_review(jid):
    """Submit edits (or none) and (re-)run phase 2.

    Body: {"edits": [{"idx": 0, "text_my": "..."}, ...]} — segments not
    listed keep their translated text. Allowed on a finished job (the
    normal flow renders straight through; this is the optional
    edit-and-rerun path) and on a legacy waiting_review job.
    """
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    if job["status"] not in ("waiting_review", "done"):
        return jsonify({"error": "ဒီ job က ပြင်ဆင်ရန် အဆင့် မဟုတ်ပါ"}), 409
    data = request.get_json(force=True) or {}
    edits = {int(e["idx"]): str(e["text_my"]) for e in data.get("edits", [])
             if "idx" in e and "text_my" in e}
    from pipeline import cue_timing
    from pipeline.common import load_segments, save_segments
    seg_path = JOBS_DIR / jid / "segments_my.json"
    segs = load_segments(seg_path)
    changed = 0
    for idx, new_text in edits.items():
        if 0 <= idx < len(segs) and new_text.strip() \
                and new_text.strip() != (segs[idx].get("text_my") or "").strip():
            segs[idx]["text_my"] = new_text.strip()
            segs[idx]["edited"] = True
            changed += 1
    save_segments(segs, seg_path)
    # Build 271: written from the word-corrected cues when
    # the job has them (pipeline.cue_timing) — keep the
    # subs-mode SRT in sync.
    cue_timing.write_subs_srt(JOBS_DIR / jid, segs,
                              JOBS_DIR / jid / "subs_my.srt")
    # A re-render supersedes the pending auto-cleanup of the old result.
    _resume_review_job(job, changed, "rerun")
    return jsonify({"ok": True, "edited_count": changed})


def _job_output_path(jid):
    """Which file a download/stream serves (build 179): ?v=small
    serves the compact copy when the job has one; anything else —
    including no parameter, which is what older clients and the
    Telegram 'full quality on the web' pointer rely on — serves
    the full master. Build 198: the copy is LAZY — a ?v=small
    request for a job that has none yet generates it on the spot
    (seconds; _small_on_demand never raises), and only a failed
    or pointless generation falls back to the full master, so
    the main download always delivers a video."""
    jdir = JOBS_DIR / jid
    # Build 210 (legacy): an old Text-to-Voice studio job's output
    # is audio — output.mp3 with no output.mp4 beside it. Serve it
    # under the same download/stream routes (and the same
    # ownership check). No new job produces an mp3 output.
    mp3 = jdir / "output.mp3"
    if mp3.exists() and not (jdir / "output.mp4").exists():
        return mp3, f"myanmar-{jid}.mp3"
    if request.args.get("v") == "small":
        small = jdir / "output_small.mp4"
        if not small.exists():
            _small_on_demand(jid)
        if small.exists():
            return small, f"myanmar-{jid}-small.mp4"
    return jdir / "output.mp4", f"myanmar-{jid}.mp4"


@app.get("/api/jobs/<jid>/download")
def download_job(jid):
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "မပြီးသေးပါ"}), 404
    out, name = _job_output_path(jid)
    if not out.exists():
        return jsonify({"error": "မပြီးသေးပါ"}), 404
    # conditional=True (build 159): Range requests get 206 partial
    # content — downloads can resume instead of restarting, and
    # download managers / the phone browser can pull in parallel.
    return send_file(out, as_attachment=True,
                     download_name=name,
                     conditional=True)


@app.get("/api/jobs/<jid>/stream")
def stream_job(jid):
    """Inline playback for the result preview (the download route's
    attachment header prevents some phone browsers from playing it).
    Defaults to the full master; ?v=small previews the compact copy."""
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "မပြီးသေးပါ"}), 404
    out, _name = _job_output_path(jid)
    if not out.exists():
        return jsonify({"error": "မပြီးသေးပါ"}), 404
    return send_file(out, as_attachment=False, conditional=True)


def _stop_and_cleanup(job):
    """Build 204 (audit V09) — the active half of a cancel, run on
    its own thread so the DELETE request returns at once:
    terminate the job's registered process groups (SIGTERM, grace,
    SIGKILL — see pipeline.common.terminate_job_processes), wait
    — bounded — for the worker thread to actually exit, and only
    then remove the files. If the worker somehow never exits (a
    long in-process step with no subprocess to kill), the files
    are LEFT for delete_job's 300 s failsafe rather than deleted
    under a live writer; the tombstone in _cleanup_job plus the
    cancel guards in _worker/_finish keep the state stable
    either way."""
    jid = job["id"]
    try:
        terminate_job_processes(jid, grace=5.0)
    except Exception:
        pass
    wt = _WORKER_THREADS.get(jid)
    if wt is not None and wt is not threading.current_thread():
        wt.join(timeout=30)
        # A step that spawned its process just as the first sweep
        # passed gets the same treatment before files are touched.
        try:
            terminate_job_processes(jid, grace=2.0)
        except Exception:
            pass
        wt.join(timeout=10)
        if wt.is_alive():
            return
    _cleanup_job(jid)


@app.delete("/api/jobs/<jid>")
def delete_job(jid):
    """Delete a job and all its files right now (the user asked for no
    leftovers; otherwise the 24-hour auto-cleanup does it)."""
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    if job["status"] in ("queued", "running"):
        # Stop it instead of refusing. Build 204 (audit V09): the
        # cancel no longer waits for the next step boundary — the
        # job's running processes are terminated immediately and
        # the files are removed once the worker has exited. The
        # 300 s timer remains as a failsafe if a step never
        # returns at all.
        job["cancel_requested"] = True
        _save(job)
        threading.Thread(target=_stop_and_cleanup, args=(job,),
                         daemon=True).start()
        t = threading.Timer(300, _cleanup_job, args=(jid,))
        t.daemon = True
        t.start()
        return jsonify({"ok": True, "cancelling": True})
    old_timer = CLEANUP_TIMERS.pop(jid, None)
    if old_timer:
        old_timer.cancel()
    _cleanup_job(jid)
    return jsonify({"ok": True})


# ---------- Admin-only paste-back mode (build 294) ----------
# Owner order 2026-12-03: a version WITHOUT translation — the
# admin translates himself in an AI chat and pastes the
# Burmese back; everything else runs on the VPS. Admin-only
# end to end: the UI card renders only for admins, and every
# route lives under /api/admin/pasteback, so the session
# guard (_accounts_guard) 403s a non-admin with "admin ပဲ
# ရပါတယ်" before any handler runs. NO translation API call
# happens anywhere in this mode (no translation API call
# at all, no translation cost), and there is no
# charge path any more, so this mode is zero-charge.
# Flow: upload file OR paste link -> transcribe through the
# server's EXISTING Groq stage (run_phase1: download +
# transcribe, no translate; the build-293 transcript guard
# still fails garbage loudly) -> the numbered prompt is
# written and the job parks at "waiting_translation" -> the
# admin pastes back (or uploads a .srt, mapped by time
# overlap) -> segments_my.json is written and the job parks
# at "waiting_review" -> the EXISTING review UI does the
# side-by-side check + per-line edit -> confirm queues the
# generic phase-2 worker ("rerun": Thiha edge-tts dub +
# retime + cinematic burn, mode "both") -> the normal
# _finish delivers the video (web download + Telegram
# auto-send when the admin's account is linked).
# The prompt builder + parsers are pipeline.pasteback,
# ported from the local version's proven localdub/
# translate_io.py.


def _pasteback_worker(job):
    """Phase 1: download -> transcribe -> write the numbered
    prompt -> park at waiting_translation. No translation, no
    quote, no charge — the admin pastes the Burmese next."""
    workdir = JOBS_DIR / job["id"]
    threading.Thread(target=_heartbeat, args=(job,),
                     daemon=True).start()
    with job_context(job["id"]):
        try:
            job["status"] = "running"
            _timing_start(job)  # build 213
            _save(job)
            progress = _progress_fn(job)
            run_job.run_phase1(
                workdir, job["url"], progress=progress,
                quality=job.get("quality") or "hd",
                source_path=job.get("source_path"))
            if job.get("upload"):
                # An uploaded source has no download stage
                # (build 215, same as the dub worker).
                job.setdefault("timings", {})["download"] = 0
            # Build 246 resume: a previous attempt's prompt
            # already landed — the transcribe gate above
            # skipped re-transcribing, so just re-park.
            from pipeline.common import load_segments
            segs_en = load_segments(workdir / "segments_en.json") or []
            progress("pasteback", "running")
            prompt = pb_mod.build_prompt(segs_en)
            (workdir / "prompt.txt").write_text(prompt,
                                                encoding="utf-8")
            job["segments"] = len(segs_en)
            job["status"] = "waiting_translation"
            job["current"] = None
            # The human translation wait is not machine time
            # (build 213, same as recap).
            _timing_close(job)
            _save(job)
        except _ShutdownInterrupt:
            _shutdown_stop(job)
        except JobCancelled:
            _cancelled(job)
        except Exception as e:
            if job.get("cancel_requested"):
                _cancelled(job)
            else:
                _fail(job, e)


def _pasteback_view(job):
    view = {k: job.get(k) for k in
            ("id", "type", "mode", "url", "status", "current", "error",
             "voice", "voice_style", "voice_label", "quote_minutes",
             "quote_credits", "charged_minutes",
             "created_at", "finished_at")}
    view["timings"] = _timings_of(job)  # build 213
    view["upload"] = bool(job.get("upload"))  # build 215
    view["steps"] = job.get("steps") or []
    if job.get("status") == "queued":
        waiting = [q for q, _k in _JOB_QUEUE]
        if job["id"] in waiting:
            view["queue_pos"] = waiting.index(job["id"]) + 1
    return view


def _pasteback_job_or_404(jid):
    job = _load_job(jid)
    if not job or job.get("type") not in ("pasteback", None) \
            or not _owns(_current_user(), job):
        return None
    return job


@app.post("/api/admin/pasteback")
def create_pasteback():
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    # Admin gate: _accounts_guard 403s any non-admin on
    # /api/admin/* before this runs. Voice is fixed to Thiha
    # (the local version's dub voice) — the admin picks no
    # translation engine because there is none.
    me = _current_user()
    data, upload_file = _request_upload()
    url = (data.get("url") or "").strip()
    if upload_file is not None:
        url = ""
    elif not url.startswith(("http://", "https://")):
        return jsonify({"error": "လင့်ခ် မမှန်ပါ"}), 400
    elif not _public_url_ok(url):
        return jsonify({"error": "ဒီ လင့်ခ် ကို သုံးလို့ မရပါ"}), 400
    quality = data.get("quality") if data.get("quality") in \
        ("hd", "720", "480") else "hd"
    style = tts.resolve_style("thiha")
    now = time.time()
    job = {"id": uuid.uuid4().hex[:12], "type": "pasteback",
           "url": url, "mode": "both",
           "voice": style["voice"], "voice_style": style["key"],
           "font": "noto", "subs": None, "karaoke": False,
           "voice_rate": style["rate"],
           "voice_pitch": style["pitch"],
           "speed_cap": 1.3, "quality": quality,
           "fx": None, "source_path": None,
           "status": "queued", "current": None, "error": None,
           "created_at": now, "updated_at": now,
           "finished_at": None,
           "steps": [{"key": k, "label": STEP_LABELS[k],
                      "state": "pending"} for k in PASTEBACK_STEPS]}
    if me:
        # Same admission gate as the other products — the
        # one-time setup gate, exempt for admins.
        setup_msg = _setup_gate_message(me)
        if setup_msg:
            return jsonify({"error": setup_msg}), 400
        job["user_id"] = me["id"]
        accounts.mark_has_job(me["id"])
    if upload_file is not None:
        uerr = _accept_upload(job, upload_file, me)
        if uerr:
            return jsonify({"error": uerr}), 400
    JOBS[job["id"]] = job
    _save(job)
    _enqueue_job(job, kind="pasteback1")
    return jsonify(_pasteback_view(job))


@app.get("/api/admin/pasteback/<jid>")
def get_pasteback(jid):
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    job = _pasteback_job_or_404(jid)
    if not job:
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    return jsonify(_pasteback_view(job))


@app.get("/api/admin/pasteback/<jid>/segments-en")
def pasteback_segments_en(jid):
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    """Numbered English segments for the paste-back panel —
    the source side the admin translates from."""
    job = _pasteback_job_or_404(jid)
    if not job:
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    from pipeline.common import load_segments
    # The worker records the segment count when phase 1 lands;
    # before that there is no transcript file to read at all.
    if not job.get("segments"):
        return jsonify({"error":
                        "စာသား မရသေးပါ — စာသားထုတ်နေဆဲ "
                        "ဖြစ်နိုင်ပါတယ်"}), 409
    segs = load_segments(JOBS_DIR / jid / "segments_en.json")
    if not segs:
        return jsonify({"error":
                        "စာသား မရသေးပါ — စာသားထုတ်နေဆဲ "
                        "ဖြစ်နိုင်ပါတယ်"}), 409
    return jsonify({"status": job["status"], "segments": [
        {"idx": i, "start": s.get("start"), "end": s.get("end"),
         "text": s.get("text")} for i, s in enumerate(segs)]})


@app.get("/api/admin/pasteback/<jid>/prompt.txt")
def pasteback_prompt_txt(jid):
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    job = _pasteback_job_or_404(jid)
    if not job:
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    p = JOBS_DIR / jid / "prompt.txt"
    if not p.exists():
        return jsonify({"error": "prompt မရသေးပါ"}), 409
    return send_file(p, as_attachment=True,
                     download_name="translate-prompt.txt")


@app.post("/api/admin/pasteback/<jid>/paste")
def pasteback_paste(jid):
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    """The paste-back itself: pasted Burmese text (JSON
    {"text"}) or an uploaded .srt file (multipart "srtfile",
    mapped by time overlap). Writes segments_my.json + the
    subs SRT, parks the job at waiting_review for the
    side-by-side check in the existing review UI, and marks
    the pasteback step done. Only a job parked at
    waiting_translation can be pasted into — a second paste
    would overwrite the review edits."""
    job = _pasteback_job_or_404(jid)
    if not job:
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    if job["status"] != "waiting_translation":
        return jsonify({"error":
                        "ဒီ job က ဘာသာပြန် စောင့်နေတဲ့ အဆင့် "
                        "မဟုတ်ပါ"}), 409
    from pipeline.common import load_segments, save_segments
    from pipeline import cue_timing
    segs_en = load_segments(JOBS_DIR / jid / "segments_en.json")
    if not segs_en:
        return jsonify({"error": "စာသား မရသေးပါ"}), 409
    srt_file = request.files.get("srtfile")
    if srt_file and srt_file.filename:
        text = srt_file.read().decode("utf-8", errors="replace")
        texts, warnings = pb_mod.parse_srt(text, segs_en)
        source = "srt"
    else:
        data = request.get_json(force=True, silent=True) or {}
        texts, warnings = pb_mod.parse_pasteback(
            data.get("text") or "", len(segs_en))
        source = "paste"
    segs_my = pb_mod.segments_to_my(segs_en, texts)
    save_segments(segs_my, JOBS_DIR / jid / "segments_my.json")
    cue_timing.write_subs_srt(JOBS_DIR / jid, segs_my,
                              JOBS_DIR / jid / "subs_my.srt")
    for s in job.get("steps") or []:
        if s.get("key") == "pasteback":
            s["state"] = "done"
    job["status"] = "waiting_review"
    job["current"] = None
    job["pasteback_source"] = source
    _save(job)
    # Build 297: the Telegram review return's trigger — the
    # admin gets the src/my TXT files and can send an edited
    # TXT back from the chat.
    _tg_review_notify_async(job)
    missing = [i + 1 for i, t in enumerate(texts)
               if not (t or "").strip()]
    return jsonify({"ok": True, "source": source,
                    "warnings": warnings,
                    "translated": len(texts) - len(missing),
                    "total": len(texts), "missing": missing})


# ---------- Admin-only SRT direct dub (build 296) ----------
# Owner order 2026-12-04: video + Myanmar .srt in, timing-
# aligned Thiha dub + render out, with NO transcription step.
# The paste-back mode (build 294) forces a Groq transcription
# first — slow for a 2-hour video, eats the hourly Groq quota,
# and risks language mis-detection (build 293's guard exists
# because Whisper mis-detected a Chinese drama as Burmese).
# This mode skips it entirely: the SRT's own cues ARE the
# segments, parsed at creation (pipeline.srtdub), and the job
# goes straight to the EXISTING generic phase-2 worker
# ("rerun": Thiha edge-tts dub + retime + cinematic burn,
# mode "both") — the same worker paste-back confirm uses.
# Admin-only end to end: the sidebar entry renders only for
# admins, and every route lives under /api/admin/srtdub, so
# the session guard (_accounts_guard) 403s a non-admin with
# "admin ပဲ ရပါတယ်" before any handler runs. NO transcription
# call and NO translation API call happen anywhere in this
# mode, and there is no charge path any more, so
# this mode is zero-charge. The video is an upload only (the
# owner already has the file); _accept_upload enforces the
# 2 GB ceiling and the MAX_VIDEO_MINUTES customer cap — which
# exempts admins, so a 129-minute video passes. The job is a
# normal job (type "srtdub"), so the queue, the jobs listing,
# the stream/download/Telegram routes, the review UI (edit +
# re-render) and the single 24h retention rule all serve it
# unchanged — _finish delivers the video (web download +
# Telegram auto-send when the admin's account is linked).


def _srtdub_view(job):
    view = {k: job.get(k) for k in
            ("id", "type", "mode", "url", "status", "current", "error",
             "voice", "voice_style", "voice_label", "quote_minutes",
             "quote_credits", "charged_minutes",
             "created_at", "finished_at")}
    view["timings"] = _timings_of(job)  # build 213
    view["upload"] = bool(job.get("upload"))  # build 215
    view["steps"] = job.get("steps") or []
    view["segments"] = job.get("segments") or 0
    view["srtdub_skipped"] = job.get("srtdub_skipped") or 0
    if job.get("status") == "queued":
        waiting = [q for q, _k in _JOB_QUEUE]
        if job["id"] in waiting:
            view["queue_pos"] = waiting.index(job["id"]) + 1
    return view


def _srtdub_job_or_404(jid):
    job = _load_job(jid)
    if not job or job.get("type") != "srtdub" \
            or not _owns(_current_user(), job):
        return None
    return job


@app.post("/api/admin/srtdub")
def create_srtdub():
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    # Admin gate: _accounts_guard 403s any non-admin on
    # /api/admin/* before this runs. Voice is fixed to Thiha
    # — the admin picks no translation engine because there
    # is none, and no transcription runs either.
    me = _current_user()
    data, upload_file = _request_upload()
    srt_file = request.files.get("srtfile")
    if upload_file is None:
        return jsonify({"error": "ဗီဒီယို ဖိုင် ပေးပါ"}), 400
    if not srt_file or not (srt_file.filename or "").strip():
        return jsonify({"error": "မြန်မာ .srt ဖိုင် ပေးပါ"}), 400
    # The SRT is parsed BEFORE any file lands on disk: an
    # unparseable SRT refuses with a polite error and creates
    # no job at all. utf-8-sig strips a BOM (Bilibili exports
    # carry one) that would otherwise eat the first cue.
    try:
        raw = srt_file.read()
    except Exception:
        return jsonify({"error": "SRT ဖိုင် ဖတ်လို့ မရပါ"}), 400
    if len(raw) > sd_mod.MAX_SRT_BYTES:
        return jsonify({"error": "SRT ဖိုင် ကြီးလွန်းပါတယ်"}), 400
    try:
        srt_text = raw.decode("utf-8-sig", errors="replace")
    except Exception:
        return jsonify({"error": "SRT ဖိုင် ဖတ်လို့ မရပါ"}), 400
    segments, skipped, serr = sd_mod.srt_to_segments(srt_text)
    if serr:
        return jsonify({"error": serr}), 400
    style = tts.resolve_style("thiha")
    now = time.time()
    job = {"id": uuid.uuid4().hex[:12], "type": "srtdub",
           "url": "", "mode": "both",
           "voice": style["voice"], "voice_style": style["key"],
           "font": "noto", "subs": None, "karaoke": False,
           "voice_rate": style["rate"],
           "voice_pitch": style["pitch"],
           "speed_cap": 1.3, "quality": "hd",
           "fx": None, "source_path": None,
           "status": "queued", "current": None, "error": None,
           "created_at": now, "updated_at": now,
           "finished_at": None,
           "steps": [{"key": k, "label": STEP_LABELS[k],
                      "state": "pending"} for k in SRTDUB_STEPS]}
    if me:
        # Same admission gate as the other products — the
        # one-time setup gate, exempt for admins.
        setup_msg = _setup_gate_message(me)
        if setup_msg:
            return jsonify({"error": setup_msg}), 400
        job["user_id"] = me["id"]
        accounts.mark_has_job(me["id"])
    uerr = _accept_upload(job, upload_file, me)
    if uerr:
        return jsonify({"error": uerr}), 400
    # Phase 1 is skipped, so the upload -> source.mp4
    # promotion phase 1 performs (run_job.run_phase1) happens
    # here: the phase-2 worker reads workdir/source.mp4, and
    # the restart-resume blocker for a "rerun" job requires
    # it to exist too.
    workdir = JOBS_DIR / job["id"]
    try:
        shutil.copyfile(job["source_path"], workdir / "source.mp4")
    except Exception:
        shutil.rmtree(workdir, ignore_errors=True)
        return jsonify({"error":
                        "ဗီဒီယို ဖိုင် ပြင်ဆင်လို့ မရပါ — "
                        "ပြန်တင်ပါ"}), 400
    sd_mod.write_srtdub_files(workdir, segments)
    job["segments"] = len(segments)
    job["srtdub_skipped"] = skipped
    job["srtdub_source"] = "srt"
    for s in job["steps"]:
        if s.get("key") == "srtdub":
            s["state"] = "done"
    JOBS[job["id"]] = job
    _save(job)
    _enqueue_job(job, kind="rerun")
    return jsonify(_srtdub_view(job))


@app.get("/api/admin/srtdub/<jid>")
def get_srtdub(jid):
    # Build 298: explicit admin gate — _accounts_guard trusts
    # loopback callers and the Caddy proxy chain makes every
    # request look loopback, so the guard alone does not hold
    # now that public registration is open.
    if not _require_admin():
        return jsonify({"error": "admin ပဲ ရပါတယ်"}), 403
    job = _srtdub_job_or_404(jid)
    if not job:
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    return jsonify(_srtdub_view(job))


# ---------- text-only export + bulk text input ----------
# Both read/write the SAME store the review API uses (segments_my.json),
# so exports always reflect the user's saved edits, and bulk-pasted text
# is exactly what phase 2 dubs (TTS) and burns (subtitles) in mode "both".

def _segments_or_error(jid):
    """(job, segments, error_response) — segments None when error is set."""
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return None, None, (jsonify({"error": "job မတွေ့ပါ"}), 404)
    seg_path = JOBS_DIR / jid / "segments_my.json"
    if not seg_path.exists():
        return job, None, (jsonify({"error": "စာသားတွေ မရသေးပါ"}), 404)
    from pipeline.common import load_segments
    return job, load_segments(seg_path), None


def _export_lang():
    """(text_key, lang) or None for a bad ?lang= value."""
    lang = request.args.get("lang", "my")
    if lang not in ("my", "src"):
        return None
    return ("text_my" if lang == "my" else "text"), lang


def _export_txt_body(segs, key):
    """The TXT export body: one segment per paragraph, a blank
    line between paragraphs, a trailing newline. Shared by the
    web download route and the Telegram review flow (build
    244) so both hand the user the identical file."""
    paras = [(s.get(key) or "").strip() for s in segs]
    return "\n\n".join(p for p in paras if p) + "\n"


@app.get("/api/jobs/<jid>/export/txt")
def export_txt(jid):
    """Plain text of a job's segments — one segment per paragraph.
    Default: edited Myanmar (text_my); ?lang=src for the source text.
    Works as soon as segments exist; no video render needed."""
    job, segs, err = _segments_or_error(jid)
    if err:
        return err
    got = _export_lang()
    if not got:
        return jsonify({"error": "lang မမှန်ပါ"}), 400
    key, lang = got
    body = _export_txt_body(segs, key)
    return Response(body, mimetype="text/plain; charset=utf-8", headers={
        "Content-Disposition": f'attachment; filename="{jid}_{lang}.txt"'})


@app.get("/api/jobs/<jid>/export/srt")
def export_srt(jid):
    """Proper SRT from the segments with their timings (sequential indices,
    segments with empty text are skipped and numbering stays sequential)."""
    job, segs, err = _segments_or_error(jid)
    if err:
        return err
    got = _export_lang()
    if not got:
        return jsonify({"error": "lang မမှန်ပါ"}), 400
    key, lang = got
    if key == "text_my":
        # Build 271: the Myanmar export carries the same
        # word-corrected cue timings the burn uses — the
        # job's persisted cues, validated against these very
        # segments first. A job without word data (or with
        # stale cues) exports from the segments, exactly as
        # before.
        from pipeline import cue_timing
        cues = cue_timing.validated_cues(JOBS_DIR / jid, segs)
        if cues:
            segs = cues
    from pipeline.common import fmt_ts
    lines, n = [], 0
    for s in segs:
        text = (s.get(key) or "").strip()
        if not text:
            continue
        n += 1
        lines += [str(n), f"{fmt_ts(s['start'])} --> {fmt_ts(s['end'])}",
                  text, ""]
    return Response("\n".join(lines), mimetype="text/plain; charset=utf-8",
                    headers={"Content-Disposition":
                             f'attachment; filename="{jid}_{lang}.srt"'})


def _split_bulk_units(text, n_segments):
    """Split pasted text into units to distribute over segments.

    Rule: (1) split by line breaks (non-empty lines); if that count does
    not equal the segment count, (2) re-split the whole text into
    sentences on the enders ။ and '.' and use those instead. Either list
    is then assigned sequentially (see job_review_bulk for over/underflow).
    """
    lines = [ln.strip() for ln in text.splitlines() if ln.strip()]
    if len(lines) == n_segments:
        return lines
    flat = " ".join(lines)
    sents = [p.strip() for p in re.split(r"(?<=[။.])\s*", flat) if p.strip()]
    return sents or lines


def _bulk_assign(units, n_segments):
    """Distribute split units over the segments, in order (the
    assignment half of the web bulk-paste; see _split_bulk_units
    for how units are made): extra units beyond the segment
    count are joined into the LAST segment; fewer units leave
    the remaining segments with their current text."""
    assign = {}
    if len(units) >= n_segments:
        for i in range(n_segments - 1):
            assign[i] = units[i]
        assign[n_segments - 1] = " ".join(units[n_segments - 1:])
    else:
        for i, u in enumerate(units):
            assign[i] = u
    return assign


def _apply_bulk_assign(job, segs, assign):
    """Write an assignment into the segments as review edits
    (edited=True), save segments_my.json and keep subs_my.srt
    in sync; returns how many segments changed. Shared by the
    web bulk-paste route and the Telegram review return
    (build 244) so both apply text identically."""
    from pipeline import cue_timing
    from pipeline.common import save_segments
    changed = 0
    for i, new_text in assign.items():
        if new_text and new_text != (segs[i].get("text_my") or ""):
            segs[i]["text_my"] = new_text
            segs[i]["edited"] = True
            changed += 1
    seg_path = JOBS_DIR / job["id"] / "segments_my.json"
    save_segments(segs, seg_path)
    cue_timing.write_subs_srt(JOBS_DIR / job["id"], segs,
                              JOBS_DIR / job["id"] / "subs_my.srt")
    return changed


@app.post("/api/jobs/<jid>/review/bulk")
def job_review_bulk(jid):
    """Paste a whole translated text at once; it is distributed over the
    segments and saved as review edits (edited=True) WITHOUT starting
    phase 2 — the user can still tweak per-segment boxes, then continue
    with the normal review submit.

    Distribution: units (lines, or sentences — see _split_bulk_units) are
    assigned to segments in order. Extra units beyond the segment count
    are joined into the LAST segment; if there are fewer units than
    segments, the remaining segments keep their current text.
    """
    job = _load_job(jid)
    if not job or not _owns(_current_user(), job):
        return jsonify({"error": "job မတွေ့ပါ"}), 404
    if job["status"] not in ("waiting_review", "done"):
        return jsonify({"error": "ဒီ job က ပြင်ဆင်ရန် အဆင့် မဟုတ်ပါ"}), 409
    data = request.get_json(force=True) or {}
    text = (data.get("text") or "").strip()
    if not text:
        return jsonify({"error": "စာသား ထည့်ပါ"}), 400
    job, segs, err = _segments_or_error(jid)
    if err:
        return err
    if not segs:
        return jsonify({"error": "အပိုင်းတွေ မရှိပါ"}), 409
    units = _split_bulk_units(text, len(segs))
    changed = _apply_bulk_assign(job, segs,
                                 _bulk_assign(units, len(segs)))
    return jsonify({"ok": True, "changed": changed, "segments": [
        {"idx": i, "text_my": s.get("text_my")} for i, s in enumerate(segs)]})


def _startup_sweep():
    """Remove leftovers from before a restart — honouring the
    retention windows (build 215's 24h rule, split by build 275
    into the 24h MEDIA window and the 30-day RECORD window; the
    old flat 1-hour sweep broke the 24h promise on every
    restart). Queued/running leftovers are left for the heal
    in _scan_disk_jobs (build 204)."""
    now = time.time()
    # Build 203 (audit V08): preview dirs an active job still
    # references survive the sweep, exactly as in _cleanup_job.
    keep = _active_preview_dirs()
    for d in list(JOBS_DIR.iterdir()):
        if not d.is_dir():
            continue
        meta = None
        try:
            meta = json.loads((d / "job.json").read_text(encoding="utf-8"))
        except Exception:
            meta = None
        if meta and meta.get("status") in ("done", "error",
                                           "cancelled"):
            ref = meta.get("finished_at") or meta.get("created_at") or 0
            age = now - float(ref)
            if age > _job_record_retention(meta):
                shutil.rmtree(d, ignore_errors=True)
                url = meta.get("url")
                if url:
                    for _pid, pdir in _preview_dirs_for(url):
                        if str(pdir) not in keep:
                            shutil.rmtree(pdir, ignore_errors=True)
            elif age > _job_retention(meta) \
                    and not meta.get("media_gone"):
                # Build 275: past the media window but inside
                # the record window — strip the media in place
                # and keep job.json as the record (the disk
                # scan that runs after this sweep loads it and
                # arms the 30-day purge), previews included.
                try:
                    for child in list(d.iterdir()):
                        if child.name == "job.json":
                            continue
                        if child.is_dir() \
                                and not child.is_symlink():
                            shutil.rmtree(child, ignore_errors=True)
                        else:
                            try:
                                child.unlink()
                            except Exception:
                                pass
                except Exception:
                    pass
                meta["media_gone"] = True
                meta["media_deleted_at"] = now
                try:
                    (d / "job.json").write_text(
                        json.dumps(meta, ensure_ascii=False,
                                   indent=2), encoding="utf-8")
                except Exception:
                    pass
                url = meta.get("url")
                if url:
                    for _pid, pdir in _preview_dirs_for(url):
                        if str(pdir) not in keep:
                            shutil.rmtree(pdir, ignore_errors=True)
            continue
        if meta:
            continue
        try:
            if now - d.stat().st_mtime > 3600:
                shutil.rmtree(d, ignore_errors=True)
        except Exception:
            pass
    for d in list(PREVIEWS_DIR.iterdir()):
        try:
            if d.is_dir() and str(d) not in keep \
                    and now - d.stat().st_mtime > 3600:
                shutil.rmtree(d, ignore_errors=True)
        except Exception:
            pass


# ---------- build 246: bot watchdog + admin alerts ----------
# A silent bot death (the 2026-11-21 incident) must reach the
# owner within minutes, not via a customer's complaint. Every
# _WATCHDOG_TICK_S the tick checks the poller's health and
# whether a queue reconciliation (build 245) fired; a NEW anomaly
# sends ONE plain-Burmese alert to the fixed admin chat (via
# tg.send_alert, which falls back to the cloud API when the
# local base is the thing that died). The same anomaly re-alerts
# at most once an hour; when health returns after an alert, one
# short recovery note is sent. While everything is healthy the
# watchdog sends nothing, and it can never raise into the app.
_WATCHDOG_TICK_S = 300
_WATCHDOG_ALERT_GAP_S = 3600
_WATCHDOG_STALE_S = 600


def _watchdog_tick(st):
    """One watchdog pass over the shared state dict `st`
    ({"alerted": {key: ts}, "reconcile_seen": int,
    "unhealthy": bool, "alert_sent": bool}). Factored out of the
    loop so proofs can drive ticks directly."""
    try:
        from pipeline import telegram_send as tg
        if not tg.token():
            return
        now = time.time()
        anomalies = []
        ps = tg.poller_status()
        if not ps.get("alive"):
            anomalies.append((
                "poller_dead",
                "⚠️ Bot poller ရပ်သွားပါတယ် — message အသစ်တွေ "
                "ဝင်မှာ မဟုတ်ပါ။ ဆာဗာ စစ်ကြည့်ပေးပါ 🙏"))
        ago = ps.get("last_poll_ago")
        if ago is None or ago > _WATCHDOG_STALE_S:
            anomalies.append((
                "poll_stale",
                "⚠️ Bot poller က ၁၀ မိနစ်ကျော် မလည်တော့ပါ — "
                "message တွေ နောက်ကျနေနိုင်ပါတယ်။ ဆာဗာ "
                "စစ်ကြည့်ပေးပါ 🙏"))
        rc = tg.reconcile_status()
        if rc.get("count", 0) > st["reconcile_seen"]:
            st["reconcile_seen"] = rc["count"]
            anomalies.append((
                "queue_reset",
                "ℹ️ Bot message queue လွဲသွားလို့ အလိုအလျောက် "
                "ပြန်ညှိလိုက်ပါတယ် (self-heal) — အလုပ် "
                "ဆက်လုပ်နေပါတယ်။"))
        for key, text in anomalies:
            last = st["alerted"].get(key, 0)
            if now - last < _WATCHDOG_ALERT_GAP_S:
                continue
            if tg.send_alert(text):
                st["alerted"][key] = now
                st["alert_sent"] = True
                if key != "queue_reset":
                    st["unhealthy"] = True
        if not anomalies:
            if st["alert_sent"] and st["unhealthy"]:
                if tg.send_alert(
                        "✅ Bot ပြန် ကောင်းသွားပါပြီ — message "
                        "တွေ ပုံမှန် ပြန်ဝင်နေပါပြီ။"):
                    st["alert_sent"] = False
                    st["unhealthy"] = False
            elif st["alert_sent"]:
                st["alert_sent"] = False
    except Exception:
        pass


def _watchdog_loop():
    st = {"alerted": {}, "reconcile_seen": 0,
          "unhealthy": False, "alert_sent": False}
    try:
        from pipeline import telegram_send as tg
        st["reconcile_seen"] = tg.reconcile_status().get("count", 0)
    except Exception:
        pass
    while True:
        time.sleep(_WATCHDOG_TICK_S)
        _watchdog_tick(st)


# ---------- build 275: silent-death alarms (disk) ----------
# The watchdog above covers the BOT dying. This loop covers
# the ground dying quietly underneath healthy-looking jobs:
# the disk filling toward the build-266 floor that starts
# failing parts. Every _ALARM_TICK_S the
# tick computes the active incidents; a NEW incident sends
# ONE plain-Burmese alert to the fixed admin chat (via
# tg.send_alert — the watchdog's path, cloud fallback
# included), an escalation (disk warn -> critical) sends one
# more, a persisting incident sends NOTHING, and a recovered
# incident sends ONE recovery note. Incident state persists
# in .alarm_state.json (the .backup_state.json pattern), so
# a restart mid-incident does not re-alert. State moves only
# on a CONFIRMED send — a dead Telegram path retries next
# tick instead of swallowing the alert — and no path in this
# section can raise into the app.
_ALARM_TICK_S = 900
# Disk thresholds (bytes free on the app volume): WARN sits
# well above the build-266 job floor (pipeline.parts
# DISK_FLOOR_BYTES = 3 GB) so the owner hears BEFORE jobs
# start dying; CRITICAL is the last call before that floor.
ALARM_DISK_WARN_BYTES = 8 * 1024 * 1024 * 1024
ALARM_DISK_CRIT_BYTES = 4 * 1024 * 1024 * 1024
# Tunnel expiry: warn this many days ahead — when a date is
# readable at all (see _tunnel_expiry_ts).

_ALARM_RECOVERY = {
    "disk": "✅ Disk ပြန် အဆင်ပြေသွားပါပြီ — နေရာ ပြန်ရပါပြီ။",
    "gemini": "✅ Gemini ပြန် ဆက်သွယ်လို့ ရပါပြီ။",
    "tunnel_expiry": "✅ Tunnel (VPN subscription) သက်တမ်း "
                     "ကိစ္စ ပြန် အဆင်ပြေသွားပါပြီ။",
}


def _alarm_state_path():
    return ROOT / ".alarm_state.json"


def _alarm_state():
    st = {"incidents": {}}
    try:
        saved = json.loads(
            _alarm_state_path().read_text(encoding="utf-8"))
        if isinstance(saved, dict) \
                and isinstance(saved.get("incidents"), dict):
            st["incidents"] = saved["incidents"]
    except Exception:
        pass
    return st


def _alarm_save_state(st):
    try:
        p = _alarm_state_path()
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(st), encoding="utf-8")
        tmp.replace(p)
    except Exception:
        pass


def _disk_free_bytes():
    """Free bytes on the app volume — a seam (the parts.py
    _free_bytes pattern) so proofs can stub the disk."""
    return shutil.disk_usage(ROOT).free






def _alarm_incidents(now=None):
    """The currently-active incidents as {key: (level, text)}
    — factored out of the tick (the _watchdog_tick pattern)
    so proofs can stub the seams and read the verdict. The
    level orders severity within a key (disk: 1 = warn,
    2 = critical); other keys sit at 1."""
    if now is None:
        now = time.time()
    out = {}
    try:
        free = _disk_free_bytes()
    except Exception:
        free = None
    if free is not None:
        gb = free / float(1024 ** 3)
        if free < ALARM_DISK_CRIT_BYTES:
            out["disk"] = (2,
                           "🆘 Disk ပြည့်လုနီးပါပြီ — "
                           f"{gb:.1f} GB ပဲ ကျန်ပါတယ်။ job တွေ "
                           "ပျက်တော့မှာမို့ အမြန် ရှင်းပေးပါ 🙏")
        elif free < ALARM_DISK_WARN_BYTES:
            out["disk"] = (1,
                           "⚠️ Disk နည်းလာပါတယ် — "
                           f"{gb:.1f} GB ပဲ ကျန်ပါတယ်။ "
                           "ဆက်နည်းရင် job တွေ ပျက်နိုင်ပါတယ်။")
    return out


def _alarm_tick():
    """One alarm pass; NEVER raises (the loop's life depends
    on it, exactly like _backup_tick)."""
    try:
        from pipeline import telegram_send as tg
        if not tg.token():
            return
        st = _alarm_state()
        recorded = st["incidents"]
        active = _alarm_incidents()
        changed = False
        for key, (level, text) in active.items():
            cur = recorded.get(key)
            if cur is None or int(cur.get("level") or 0) < level:
                if tg.send_alert(text):
                    recorded[key] = {
                        "level": level,
                        "since": (cur or {}).get("since")
                                 or time.time()}
                    changed = True
        for key in list(recorded):
            if key not in active:
                if tg.send_alert(_ALARM_RECOVERY.get(
                        key, "✅ ပြန် အဆင်ပြေသွားပါပြီ။")):
                    recorded.pop(key, None)
                    changed = True
        # Silent de-escalation (critical -> warn): lower the
        # recorded level without a message, so a later
        # re-escalation alerts again.
        for key, (level, _text) in active.items():
            cur = recorded.get(key)
            if cur is not None \
                    and int(cur.get("level") or 0) > level:
                cur["level"] = level
                changed = True
        if changed:
            _alarm_save_state(st)
    except Exception:
        pass


def _health_alarm_loop():
    while True:
        time.sleep(_ALARM_TICK_S)
        _alarm_tick()


try:
    _startup_sweep()
except Exception:
    pass

try:
    # Build 204 (audit V11): the one startup recovery pass over
    # disk jobs (heal / re-arm / expire) that _all_jobs used to
    # redo on every list request.
    _scan_disk_jobs()
except Exception:
    pass

try:
    from pipeline import telegram_send as _tg
    _tg.MESSAGE_HANDLER = _on_tg_message
    _tg.CALLBACK_HANDLER = _on_tg_callback
    _tg.start_poller()
except Exception:
    pass

# Each background loop gets its own guard: one failure must never
# silently take the others down with it.
for _target in (_backup_loop, _job_dispatcher, _upload_sweeper):
    try:
        threading.Thread(target=_target, daemon=True).start()
    except Exception:
        pass

# Build 246: production-only loops (the bot watchdog;
# build 273 adds the off-host backup scheduler; build 275 adds
# the silent-death alarm loop) and the SIGTERM grace hook.
# Gated on the same production signal as the shutdown hook so
# proof harnesses — which import this module — never grow real
# timers or signal handlers; they drive _watchdog_tick /
# _backup_tick / _alarm_tick directly.
if os.environ.get("TRANSLATOR_APP_DIR") or __name__ == "__main__":
    for _target in (_watchdog_loop,
                    _offsite_backup_loop, _health_alarm_loop):
        try:
            threading.Thread(target=_target, daemon=True).start()
        except Exception:
            pass
    _install_shutdown_hook()


if __name__ == "__main__":
    port = int(os.environ.get("PORT", "8611"))
    # Build 193: serve through waitress (production WSGI server),
    # matching deploy/serve.py; fall back to the Werkzeug dev
    # server only where waitress is not installed (bare dev runs).
    try:
        from waitress import serve
        serve(app, host="0.0.0.0", port=port, threads=8)
    except ImportError:
        app.run(host="0.0.0.0", port=port, threaded=True)
