"""Step 2: transcribe speech to timestamped segments.

Engine order (build 259): Groq cloud (whisper-large-v3) FIRST
when a Groq key is configured — ~200x real-time and far more
accurate than the local base model, especially on Chinese.
ANY Groq failure falls back to the local faster-whisper path
(CPU int8; model size from WHISPER_MODEL env, default base)
and the fallback + its error class are recorded in
<workdir>/transcribe_report.json. No key -> local exactly as
before. The Groq path also persists word-level timestamps to
<workdir>/words.json for a later subtitle-timing build.
Fast path: --captions uses a .vtt caption file already fetched by download.py.

Build 293 (transcript guard): every Whisper transcript —
Groq AND the local fallback — is assessed by
pipeline/transcript_guard.assess_transcript(). A garbage
transcript earns ONE retry with an explicit language guessed
from its dominant script (usually 'zh': Groq auto-detected
a Chinese drama as Burmese in job d671e7a290dd and the
forced-zh retry returned coherent Chinese). A transcript
still garbage after the retry fails LOUDLY with
TranscriptGarbageError (polite Burmese, zero charge — the
job ends in "error" before _finish, exactly like the
build-278 translation guard). The report records the garbage
flag + reasons, the retry language and the final language.
The captions path is untouched (real captions, not Whisper).

CLI: python -m pipeline.transcribe <source.mp4> <workdir> [--captions]
Writes <workdir>/segments_en.json  [{start, end, text}]
"""
import json
import os
import re
import sys
import threading
from pathlib import Path

from . import groq_transcribe, transcript_guard
from .common import run, save_segments
from .transcript_guard import TranscriptGarbageError

MIN_DUR = 0.4  # drop ultra-short noise segments


def _parse_vtt(vtt_path: Path):
    text = Path(vtt_path).read_text(encoding="utf-8", errors="ignore")
    segs, cur = [], None
    ts_re = re.compile(r"(\d+):(\d+):(\d+)[.,](\d+)\s+-->\s+(\d+):(\d+):(\d+)[.,](\d+)")

    def to_sec(m, a, b, c, d):
        return int(m[a]) * 3600 + int(m[b]) * 60 + int(m[c]) + int(m[d]) / 1000.0

    for line in text.splitlines():
        m = ts_re.search(line)
        if m:
            if cur and cur["text"].strip():
                segs.append(cur)
            cur = {"start": to_sec(m, 1, 2, 3, 4), "end": to_sec(m, 5, 6, 7, 8), "text": ""}
        elif cur is not None and line.strip() and not line.startswith(("WEBVTT", "Kind:", "Language:")):
            clean = re.sub(r"<[^>]+>", "", line).strip()
            if clean and clean not in cur["text"]:
                cur["text"] = (cur["text"] + " " + clean).strip()
    if cur and cur["text"].strip():
        segs.append(cur)
    # merge duplicates from rolling auto-captions: keep ones with unique start
    out, seen = [], set()
    for s in segs:
        key = round(s["start"], 1)
        if key in seen or s["end"] - s["start"] < 0.2:
            continue
        seen.add(key)
        out.append(s)
    return out


_MODEL_CACHE = {}
_MODEL_LOCK = threading.Lock()


def _get_model(model_ref):
    """Load the whisper model ONCE per process and reuse it across jobs.

    Loading took seconds (plus a hub metadata round-trip) on every job;
    the app is a long-lived process, so a cached model removes that
    fixed cost entirely. Jobs are NOT serialized — up to four worker
    threads transcribe concurrently (build 180) — so initialization
    is serialized with double-checked locking (build 203, audit
    V07): without it, N simultaneous cold calls each constructed
    their own full ctranslate2 model. Only construction holds the
    lock; inference stays unlocked. The cache is published ONLY
    after a successful construction, so a failed load leaves the
    cache empty and a later call retries."""
    m = _MODEL_CACHE.get(model_ref)
    if m is not None:
        return m
    with _MODEL_LOCK:
        m = _MODEL_CACHE.get(model_ref)
        if m is not None:
            return m
        from faster_whisper import WhisperModel
        # Build 186 (speed audit fix #2): num_workers=2 —
        # ctranslate2's inter_threads follows num_workers, and at
        # the default 1 the ONE shared model instance executed
        # essentially one inference at a time, so concurrent jobs'
        # transcribe() calls queued inside the model (measured:
        # 2 concurrent jobs stretched ~2x each for ~1.3x total
        # throughput). Two workers let two transcriptions truly
        # overlap; model, compute type and every decode setting
        # are unchanged, so a lone job's segments are identical.
        try:
            # Cache-only first: zero network, no hub metadata round-trip.
            m = WhisperModel(model_ref, device="cpu", compute_type="int8",
                             num_workers=2, local_files_only=True)
        except Exception:
            # Fresh server: download once, later loads hit the branch above.
            m = WhisperModel(model_ref, device="cpu", compute_type="int8",
                             num_workers=2)
        _MODEL_CACHE[model_ref] = m
        return m


def _write_report(workdir, report):
    """transcribe_report.json — the transcribe stage's engine
    record (build 259), following translate_report.json's
    convention: which engine produced the transcript, and when
    Groq failed, the fallback + the error class that caused it.
    run_job reads the engine back for the job's timings note.
    Best-effort — a report failure never breaks a job."""
    try:
        (Path(workdir) / "transcribe_report.json").write_text(
            json.dumps(report, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def read_report(workdir):
    """The transcribe_report.json in a workdir ({} when absent
    or unreadable — captions path, pre-259 workdirs)."""
    try:
        return json.loads((Path(workdir) / "transcribe_report.json")
                          .read_text(encoding="utf-8"))
    except Exception:
        return {}


def _transcribe_local(wav, workdir, language=None):
    """The pre-259 local faster-whisper path, verbatim: decode
    the extracted 16k mono wav, apply the segment hygiene, save
    segments_en.json, return the segments. Raises RuntimeError
    when no speech is found — exactly as before. Build 293:
    `language` (a Whisper code, or None for auto-detect) is
    passed straight to the model — the guard's forced-language
    retry for the local path; None keeps the old behaviour
    byte-for-byte."""
    # Prefer the project-local model (models/faster-whisper-small) when present
    # so the app is self-contained and never re-downloads; else use the
    # WHISPER_MODEL name (default "small") from the HF hub.
    from .common import PROJECT_ROOT
    local = PROJECT_ROOT / "models" / "faster-whisper-small"
    if (local / "model.bin").exists() and not os.environ.get("WHISPER_MODEL"):
        model_ref = str(local)
    else:
        # Default "base" (user, 2026-11-08: everything fast) — roughly
        # 2x faster decode than "small" at a small accuracy cost;
        # WHISPER_MODEL=small restores the old behaviour.
        model_ref = os.environ.get("WHISPER_MODEL", "base")
    model = _get_model(model_ref)
    # condition_on_previous_text=False: decoding no longer waits on the
    # previous window's text — measurably faster on CPU, and it also
    # stops the repeat-loop hallucinations the conditioning can cause.
    segments, _info = model.transcribe(str(wav), beam_size=1, vad_filter=True,
                                       condition_on_previous_text=False,
                                       language=language)
    segs = []
    words = []
    for s in segments:
        t = (s.text or "").strip()
        if not t or (s.end - s.start) < 0.2:
            continue
        segs.append({"start": round(float(s.start), 3),
                     "end": round(float(s.end), 3), "text": t})
        # Build 271: keep any word timestamps the local
        # engine yields, in the Groq path's words.json shape.
        # faster-whisper only produces them when asked
        # (word_timestamps=True), which this path does not
        # request — so today this collects nothing, local
        # jobs keep segment timing, and the decode above is
        # unchanged; if words ever do arrive, cue_timing
        # picks them up with no further change here.
        for w in getattr(s, "words", None) or []:
            wt = (getattr(w, "word", "") or "").strip()
            if wt:
                words.append({"start": round(float(w.start), 3),
                              "end": round(float(w.end), 3),
                              "word": wt})
    if not segs:
        raise RuntimeError("no speech segments found by whisper")
    save_segments(segs, workdir / "segments_en.json")
    if words:
        save_segments(words, workdir / "words.json")
    return segs


def _drop_transcript(workdir):
    """Build 293: remove a garbage transcript's files so a
    resumed job (build 246) re-transcribes instead of reusing
    the garbage segments_en.json as a completed stage."""
    for name in ("segments_en.json", "words.json"):
        try:
            (Path(workdir) / name).unlink()
        except Exception:
            pass


def _guard_fail(workdir, base, extra):
    """Build 293: record a garbage-transcript loud fail in
    transcribe_report.json (base engine fields + guard
    fields), log the diagnosis for the server journal, and
    raise the customer-facing error. The job ends in "error"
    via app._fail; _finish never runs, so zero credits are
    charged. The customer message deliberately names no
    provider or technical detail (build 283)."""
    _write_report(workdir, {**base, **extra})
    print(f"[transcribe] garbage transcript: "
          f"reasons={extra.get('garbage_reasons')} "
          f"retry={extra.get('retry_language')!r} "
          f"retry_garbage={extra.get('retry_garbage')}",
          flush=True)
    raise TranscriptGarbageError()


def _groq_with_guard(wav, workdir):
    """Groq path with the build-293 transcript guard. Returns
    (result, extra) where extra carries the report fields
    (garbage flag + reasons, retry language, final language).
    A garbage first attempt earns ONE retry with an explicit
    language guessed from its dominant script; a clean retry
    is used. Raises GroqError on transport failure — the
    caller falls back to local exactly as before — or
    TranscriptGarbageError when the transcript is garbage
    even after the retry (report written, loud fail)."""
    got = groq_transcribe.transcribe_audio(wav, workdir)
    first = transcript_guard.assess_transcript(
        got["segments"], got.get("words"))
    extra = {"garbage": bool(first["garbage"]),
             "garbage_reasons": first["reasons"],
             "retry_language": "",
             "retry_garbage": False,
             "final_language": got.get("language") or ""}
    if not first["garbage"]:
        return got, extra
    lang = transcript_guard.guess_language(
        got["segments"], got.get("words"))
    if lang:
        extra["retry_language"] = lang
        got2 = groq_transcribe.transcribe_audio(
            wav, workdir, language=lang)
        second = transcript_guard.assess_transcript(
            got2["segments"], got2.get("words"))
        if not second["garbage"]:
            extra["final_language"] = got2.get("language") or lang
            return got2, extra
        extra["retry_garbage"] = True
        extra["retry_reasons"] = second["reasons"]
    _guard_fail(workdir, {
        "engine": "groq", "model": got["model"],
        "chunks": got["chunks"],
        "language": got.get("language") or "",
        "duration": got.get("duration") or 0,
        "route": got.get("route") or ""}, extra)


def _local_with_guard(wav, workdir, engine_label, groq_error=None):
    """Local faster-whisper path with the build-293 guard.
    Returns (segs, extra) like _groq_with_guard. A garbage
    transcript earns ONE retry with the guessed language
    (the local decode is CPU-slow, but a mis-detected
    language is the known local failure too — build 259's
    docstring — so the retry is worth it when Groq is
    unavailable). Still garbage after the retry: the
    transcript files are dropped (see _drop_transcript) and
    the job fails loudly with the report written."""
    segs = _transcribe_local(wav, workdir)
    first = transcript_guard.assess_transcript(segs)
    extra = {"garbage": bool(first["garbage"]),
             "garbage_reasons": first["reasons"],
             "retry_language": "",
             "retry_garbage": False,
             "final_language": ""}
    if not first["garbage"]:
        return segs, extra
    lang = transcript_guard.guess_language(segs)
    if lang:
        extra["retry_language"] = lang
        segs2 = _transcribe_local(wav, workdir, language=lang)
        second = transcript_guard.assess_transcript(segs2)
        if not second["garbage"]:
            extra["final_language"] = lang
            return segs2, extra
        extra["retry_garbage"] = True
        extra["retry_reasons"] = second["reasons"]
    _drop_transcript(workdir)
    base = {"engine": engine_label}
    if groq_error is not None:
        base.update({"groq_error": groq_error["kind"],
                     "groq_error_detail": groq_error["detail"],
                     "route": groq_error["route"]})
    _guard_fail(workdir, base, extra)


def transcribe(video_path, workdir, use_captions=False):
    workdir = Path(workdir)
    workdir.mkdir(parents=True, exist_ok=True)

    if use_captions:
        vtts = sorted(workdir.glob("source.*.vtt"))
        if vtts:
            segs = _parse_vtt(vtts[0])
            if segs:
                save_segments(segs, workdir / "segments_en.json")
                return segs
        # fall through to whisper if captions unusable

    # extract 16k mono wav (the local path decodes it; the Groq
    # path cuts its upload chunks from it)
    wav = workdir / "audio16k.wav"
    run(["ffmpeg", "-y", "-v", "error", "-i", str(video_path),
         "-vn", "-ac", "1", "-ar", "16000", str(wav)])

    # Build 259: Groq FIRST when a key is configured. ANY Groq
    # failure (network, HTTP error, quota, malformed or empty
    # result) falls back to the local path, and the fallback is
    # recorded with the Groq error class. No key -> local only,
    # byte-for-byte the pre-259 behaviour. Build 293: a
    # garbage transcript is NOT a Groq failure — the guard
    # retries once with a forced language and then fails loudly
    # (TranscriptGarbageError propagates, never falls back).
    groq_error = None
    if groq_transcribe.key_configured():
        try:
            got, extra = _groq_with_guard(wav, workdir)
        except TranscriptGarbageError:
            raise
        except Exception as e:  # GroqError or anything unexpected
            groq_error = {"kind": getattr(e, "kind", "error"),
                          "detail": str(e)[:200],
                          "route": getattr(e, "route", "")}
        else:
            segs = got["segments"]
            save_segments(segs, workdir / "segments_en.json")
            if got.get("words"):
                # Word-level timestamps for a later
                # subtitle-timing build; no consumer reads
                # this yet, so segments_en.json keeps its
                # exact pre-259 shape.
                save_segments(got["words"], workdir / "words.json")
            _write_report(workdir, {
                "engine": "groq", "model": got["model"],
                "chunks": got["chunks"],
                "language": extra["final_language"]
                or got.get("language") or "",
                "duration": got.get("duration") or 0,
                "route": got.get("route") or "",
                "garbage": extra["garbage"],
                "garbage_reasons": extra["garbage_reasons"],
                "retry_language": extra["retry_language"],
                "final_language": extra["final_language"]
                or got.get("language") or ""})
            return segs

    segs, extra = _local_with_guard(
        wav, workdir,
        "local-fallback" if groq_error is not None else "local",
        groq_error)
    report = {
        "engine": "local-fallback" if groq_error is not None
        else "local",
        "garbage": extra["garbage"],
        "garbage_reasons": extra["garbage_reasons"],
        "retry_language": extra["retry_language"],
        "final_language": extra["final_language"]}
    if groq_error is not None:
        report.update({
            "groq_error": groq_error["kind"],
            "groq_error_detail": groq_error["detail"],
            "route": groq_error["route"]})
    _write_report(workdir, report)
    return segs


if __name__ == "__main__":
    use_cap = "--captions" in sys.argv
    res = transcribe(sys.argv[1], Path(sys.argv[2]), use_captions=use_cap)
    print(f"{len(res)} segments")
