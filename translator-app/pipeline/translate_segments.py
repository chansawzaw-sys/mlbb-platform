"""Step 3: translate each segment to Myanmar (Burmese).

Build 264 (owner decision 2026-11-26): translation is
OpenAI-ONLY. The owner's words: OpenAI in front; Gemini no
longer translates — it stays for voice only, left in place
so it can be switched back on conveniently later. Both the
batch/chunk walk and the per-segment rescue now call ONLY
pipeline/openai_translate (its own model walk —
gpt-4o-mini -> gpt-4.1-mini, tunnel-routed — unchanged).
Gemini / OpenRouter / xKiro leave the walk; their modules,
keys, settings cards and the probe machinery stay in the
tree, dormant, and Gemini TTS is untouched (Gemini leaves
TRANSLATION only). The build-232 admin-vs-user order
difference is gone — one walk for everyone. If OpenAI
fails a chunk/segment after its model walk, the segments
stay untranslated and the build-124 guard in run_job fails
the job loudly (Burmese error, zero charge) — no engine is
silently substituted.

RE-ENABLE GATE: the pre-264 walk described below is
preserved verbatim as _walk_batch_legacy plus the legacy
branch of _Rescue._attempts. Setting TRANSLATE_CHAIN=legacy
in the project env (.env or process env — also flippable
from Admin -> the OpenAI card, via
/api/settings/translate-chain) restores it exactly: probe
rules, admin variant and all. The gate is read ONCE at
import into the module constant _CHAIN, so a flip takes
effect on the next app start. Any other value (or unset)
means "openai", the default.

Provider walk (LEGACY gate only) — LLM engines only (build 231 removed the
literal free chain on the owner's order: its word-for-word
output was the quality floor he rejected, so a job whose LLM
engines all fail now fails LOUDLY with zero charge instead of
shipping source-language subtitles):
  0-lead. Gemini Flash FIRST, but only while the app probe's
     fresh verdict says it works (build 189): through the
     owner's VPN tunnel (pipeline/tunnel.py) the location
     block is gone, and Gemini is the quality target — free
     on the owner's key. A red or stale verdict removes this
     slot and the order below is exactly the pre-189 one.
  0. OpenRouter (build 147 module, when configured): ONE
     request for ALL segments, natural spoken Burmese. Any
     failure -> xKiro (build 155 module) -> Gemini Flash
     (build 136 module, when a key is configured) -> OpenAI
     (build 134 module, when configured) -> the per-segment
     LLM rescue (the _Rescue below) for whatever the batch
     slots could not carry.
     Build 168 (owner order 2026-11-13): FREE-FIRST — no
     paid credit purchase for now, so the best free models
     lead each gateway walk (ERNIE/Gemma on OpenRouter,
     Aya/Command A+/Mistral on xKiro), paid models sit at
     the back of their walks, and the region-blocked direct
     engines stop burning time ahead of the working
     gateways; the probe skip (build 186) removes a
     region-blocked engine while its verdict stays fresh.
  Build 232 (owner order 2026-11-20): ADMIN jobs walk a
     different order — Gemini FIRST (the probe's region-block
     skip still applies), OpenAI SECOND, then the order above
     as further fallback; the per-segment rescue follows the
     same preference. The owner runs his own jobs on the admin
     account and wants Gemini quality first on them, with his
     prepaid OpenAI balance as the second route. Non-admin
     jobs keep the order above byte for byte. The flag is the
     job account's role — the same lookup that exempts admin
     jobs from charging — threaded app.py -> run_phase1 ->
     here; every other caller keeps the default.
  Build 248 (owner complaint 2026-11-22/23: translation
     "makes no sense" on long videos, and 1-3 h jobs failed):
     the walk above used to receive ALL segments in ONE
     request — ~800-2,500 segments for a long video — and
     models truncated, lost the story thread, or the request
     failed outright, after which the guard failed the whole
     job. The segment list is now split into consecutive
     chunks of roughly 10 minutes of audio (segment end
     times; a 120-segment ceiling bounds the request when
     captions are dense, and timing-less segments fall back
     to the ceiling alone). Each chunk runs the SAME walk
     (the refactored _walk_batch below — same order, same
     probe rules, same admin variant), sequentially, and
     every chunk after the first receives a carry-over
     context: the story so far (the most recent translated
     lines, source -> Burmese) plus a glossary of the names
     established so far, threaded into the engines' shared
     prompt builder so names and story stay consistent
     across chunk boundaries. Segment count
     and order never change: each chunk's output is
     validated for exact count/order against its input
     before acceptance, a failed chunk falls back exactly
     as the pre-248 walk did (down the engine order, then
     the per-segment rescue), and the run_job guard still
     fails the job loudly when a majority stays
     untranslated. A job that fits in ONE chunk is the
     pre-248 behaviour byte for byte (context is None, the
     prompts are identical, the report shape is identical
     plus the new "chunks" list). translate_report.json
     records per chunk: index, segment range, the winning
     provider, and the chunk's own walk report (errors,
     fill, rescue, second wind) — so a bad job's report
     shows WHERE it degraded.

  Build 252 (owner decision 2026-11-25, REVERSING the
     builds 153-154 rule): names are no longer kept in
     Latin letters — every personal/place/brand name is
     written in Burmese script, transliterated by SOUND
     (a Chinese name by its pinyin sound, e.g. Lin Feng
     -> လင်ဖုန်း), in ONE fixed form per name, never
     translated by meaning. The shared prompt source
     (pipeline/gemini_translate.py PROMPT_SUBS/PROMPT_DUB,
     imported by the OpenAI/OpenRouter/xKiro builders)
     carries the new rule, as do the Recap/Commentary/
     Story prose prompts. The build-248 glossary follows
     the same flip: it no longer pins Latin forms — it
     pins the CHOSEN BURMESE FORMS, recovered from the
     completed output by elimination (see
     _established_name_entries), rendered as
     source-name -> Burmese-form pairs alongside the
     story-so-far lines, which already show each recent
     name's rendering in place.

  Build 265 (owner complaint 2026-11-27: on a 2 h job the
     translate stage took 51:49 — 12 chunks walked strictly
     one after another at ~4:19 each, now the largest stage
     since Groq fixed transcription in build 263): chunked
     jobs translate their chunks with BOUNDED CONCURRENCY —
     TRANSLATE_CHUNK_PARALLEL chunks in flight (default 3,
     hard cap 4, read once at import like the chain gate;
     1 restores the pre-265 serial walk byte for byte, and
     a single-chunk job is always the old path). Chunk 0
     still runs first and alone (context-free, exactly as
     before) to seed the glossary. Each later chunk, when
     it STARTS, snapshots its completed predecessors (in
     index order) and builds the same carry-over context
     the serial walk would have used over that subset —
     story-so-far pairs plus established-names pins; when
     its immediate predecessor has not finished, the
     predecessor's SOURCE-side tail is appended (labelled
     source-only) so the story thread is never missing.
     The coherence trade-off is honest: a chunk cannot see
     predecessors that are still in flight, so a name first
     rendered by two parallel chunks could diverge before
     either pins it. The invariant — one source name, one
     Burmese form, in EVERY chunk — is therefore enforced
     after the merge by _glossary_consistency_pass: the
     build-252 elimination run job-wide finds every form a
     name is actually rendered in; the earliest chunk's
     form wins and losing forms are replaced whole-token,
     only inside segments whose source contains the name.
     The pass is recorded in translate_report.json
     ("glossary_pass"), as is each chunk's wall time and
     the predecessors its context came from ("ctx_from").
     One chunk's failure never stalls or cancels the
     others: the walk's own rescue/fallback shapes stay
     inside the chunk, an unexpected worker error degrades
     that chunk alone to the rescue rebuild (then to
     fallback-source entries), and run_job's guard judges
     the merged result exactly as before. Per-chunk calls
     stay sequential inside a chunk (batch, then fill, then
     rescue), so in-flight OpenAI calls never exceed the
     chunk bound — no retry storm. The per-segment rescue
     is deliberately NOT batched: on the success path the
     batch call carries the chunk and rescue only fills
     gaps, and the rescue tail is shared verbatim with the
     legacy gate, whose behaviour build 264 froze.

  Build 278 (owner decision 2026-11-28, made after a plain
     warning that the old problems could return): ALL
     instruction rules in the translation prompts are
     stripped and replaced with ONE rule — translate into
     Myanmar, output only the translation, explain nothing,
     add nothing in brackets or parentheses (the prompts
     themselves live in pipeline/gemini_translate.py). The
     build-248 carry-over context no longer injects the
     established-names glossary: the story-so-far lines are
     the only background a later chunk receives. The guard
     is adjusted to match: _seg_untranslated no longer
     counts a segment against the job for Latin-script
     names/words — a reply containing Burmese passes however
     its names are written, and a name-only segment may come
     back in Latin unchanged; a reply with NO Burmese still
     counts when it echoes the source (exactly or nearly)
     or is dominated by the source language's script (e.g.
     CJK), and the majority-untranslated failure at zero
     charge is unchanged. The build-265 consistency pass is
     NOT changed: its candidates are Myanmar-script tokens
     only, so it never rewrote a Latin name — it only ever
     harmonised Burmese forms the model itself produced.

  Build 280 (owner decision 2026-11-29): the shared
     prompts now carry the owner's UNIVERSAL translation
     prompt — the full professional rule set he supplied
     verbatim (pipeline/gemini_translate.py) — superseding
     build 278's single stripped rule. Nothing else in
     this module changes: the chunking (the builds 248/265
     constants and behaviour), the carry-over context, the
     consistency pass and the build-278 guard are exactly
     as they were.

  Build 281 (owner-approved 2026-11-29): flow-then-align.
     Chat translates whole flowing text; the per-segment
     JSON path cannot — the model fills one slot per timed
     cue and may not write across cue boundaries. Each
     chunk block (same _split_chunks boundaries) now tries
     TWO steps first: FLOW translates the block's joined
     source as one plain-text document on the selected
     engine (universal prompt + target line + the previous
     block's tail as a story preamble), then ALIGN
     distributes the finished translation back onto the
     numbered segments with one cheap call (OpenAI's
     default mini walk when an OpenAI key exists, else the
     selected engine), validated by exact ids, an
     empty-piece cap and a >=0.90 whitespace-stripped
     coverage ratio against the flow text, with one retry.
     Any failure falls back per block to the build-280
     per-segment walk below, unchanged; quota walls
     propagate instead of falling back (build 275). Blocks
     under _FLOW_MIN_SEGS non-empty segments and the
     legacy chain keep the old path exactly. The chunk
     entries record "via" per block and the report a
     "flow" aggregate; the guard, the consistency pass
     and the rescue run on the final segments as before.
     See the build-281 section at _flow_block.

  Build 282 (owner-reported live failure 2026-11-29): a
     story-video translation shipped with severe repetition
     loops — one Burmese phrase repeated consecutively
     dozens of times. The build-278 guard only catches
     untranslated / source-echo / CJK output, so a Burmese
     loop sailed through it, and build 281's align coverage
     check passes too when the FLOW text itself is the
     looped one (the pieces DO concatenate to it). Build
     282 adds a deterministic repetition-loop detector
     (_seg_looped, below): the flow step checks its own
     output (one retry, then the block falls back, marked
     "loop_fallback" in its flow record), and every final
     segment is checked before the guard — a looped segment
     counts exactly like an untranslated one in
     _seg_untranslated, so the existing rescue retries it
     per-segment and the existing majority guard fails the
     job loudly at zero charge when loops dominate. The
     detector's constants are tuned conservatively: a
     faithful refrain the source itself repeats is never
     flagged (see _seg_looped).

CLI: python -m pipeline.translate_segments <workdir>
Reads segments_en.json, writes segments_my.json + subs_my.srt.
Build 271: the SRT is written through pipeline.cue_timing —
from the word-corrected cues when the job has word
timestamps, from the segments (original timings) when not.
"""
import json
import os
import re
import sys
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from . import cue_timing, quota
from .common import (PROJECT_ROOT, ensure_system_ca, load_segments,
                     save_segments)


# --- Build 264: the translation-chain gate --------------------
# "openai" (default): the walk and the rescue call ONLY
# pipeline/openai_translate. "legacy": the pre-264 walk,
# preserved verbatim below. Read ONCE at import from the
# process env, falling back to the project .env — the same
# two sources, in the same order, as
# openai_translate.get_api_key. A flip therefore takes
# effect on the next app start, never mid-job.
# Build 279: the Admin translation-MODEL choice
# (openai_translate.model_choice(), TRANSLATE_MODEL) can
# steer the walk to a THIRD engine set: "gemini" routes the
# batch walk AND the rescue through pipeline.gemini_translate
# only — the dormant Gemini machinery below (the same
# _gemini_attempt the legacy walk uses), with NO silent
# fallback to OpenAI, so the owner A/B-ing engines always
# knows which engine actually translated. The gemini choice
# wins over TRANSLATE_CHAIN when both are set; "current",
# "luna" and "sol" leave this gate exactly as build 264
# left it.

def _read_chain_gate():
    v = (os.environ.get("TRANSLATE_CHAIN") or "").strip().lower()
    if not v:
        try:
            env_file = PROJECT_ROOT / ".env"
            if env_file.exists():
                for line in env_file.read_text(
                        encoding="utf-8").splitlines():
                    line = line.strip()
                    if line.startswith("TRANSLATE_CHAIN="):
                        v = line.split("=", 1)[1].strip() \
                            .strip('"').strip("'").lower()
                        break
        except Exception:
            v = ""
    return "legacy" if v == "legacy" else "openai"


_CHAIN = _read_chain_gate()


def chain_mode():
    """The chain this process booted with: "openai" or
    "legacy" (surfaced by /api/settings/translate-chain so
    the Admin card can show what is actually live versus
    what is saved for the next start)."""
    return _CHAIN


def _model_choice():
    """Build 279: the Admin translation-model choice this
    process booted with, read through openai_translate (the
    choice's owner — TRANSLATE_MODEL, read once at ITS
    import). Lazy import, this module's established pattern
    for engine modules; openai_translate never imports this
    module, so there is no cycle. Any failure reads as
    "current" — the pre-279 behaviour."""
    try:
        from . import openai_translate
        return openai_translate.model_choice()
    except Exception:
        return "current"


# --- Build 265: the chunk-concurrency knob -------------------
# TRANSLATE_CHUNK_PARALLEL — how many chunks of a chunked
# job may be in flight at once. Read ONCE at import from
# the process env, falling back to the project .env — the
# same two sources, in the same order, as the chain gate
# above — so a change takes effect on the next app start,
# never mid-job. Default 3, hard cap 4: enough to collapse
# the serial wall time (the 51:49 of the 2026-11-27 2 h
# job), small enough that OpenAI rate-limit pressure and
# the tunnel stay calm. 1 = the pre-265 serial walk.
# Junk values fall back to the default rather than failing
# a job over a config typo.

def _read_chunk_parallel():
    raw = (os.environ.get("TRANSLATE_CHUNK_PARALLEL")
           or "").strip()
    if not raw:
        try:
            env_file = PROJECT_ROOT / ".env"
            if env_file.exists():
                for line in env_file.read_text(
                        encoding="utf-8").splitlines():
                    line = line.strip()
                    if line.startswith(
                            "TRANSLATE_CHUNK_PARALLEL="):
                        raw = line.split("=", 1)[1].strip() \
                            .strip('"').strip("'")
                        break
        except Exception:
            raw = ""
    try:
        n = int(raw)
    except (TypeError, ValueError):
        n = 3
    return max(1, min(4, n))


_CHUNK_PARALLEL = _read_chunk_parallel()


def chunk_parallel():
    """The chunk concurrency this process booted with
    (1..4; diagnostics/proofs, like chain_mode)."""
    return _CHUNK_PARALLEL


# --- The per-segment LLM rescue (build 231) -------------------
# The literal free chain that used to live here — direct web
# machine-translation endpoints, their batched requests, and
# the cross-job "which provider worked" memory file — is
# GONE, on the owner's order: its word-for-word output was
# the quality floor he rejected. What replaces it retries
# single segments through the SAME LLM walk the batch slots
# use, so every route a job can take is an LLM route, and a
# total failure surfaces as untranslated segments for
# run_job's guard to reject loudly (zero charge) instead of
# a finished video wearing source-language subtitles.


def _engine_translate(mod, segs, style, context):
    """One engine call (build 248): the chunk carry-over
    context is passed ONLY when there is one. A context-free
    call keeps the exact pre-248 call shape
    (translate_all(segs, style=style)), so single-chunk jobs
    — and anything written against the old signature — see
    no difference at all."""
    if context:
        return mod.translate_all(segs, style=style,
                                  context=context)
    return mod.translate_all(segs, style=style)


class _Rescue:
    """Per-segment rescue through the LLM engines, with the
    old chain's memory discipline: an engine that fails
    twice is skipped for the rest of the pass, and every
    call's outcome is recorded in self.report for the job's
    translate_report.json. Gemini's lead rules are
    preserved (configured + the probe's fresh region-block
    skip); OpenAI keeps the same skip. Build 232: an admin
    job's rescue follows the admin batch preference —
    Gemini, then OpenAI, then the remaining engines in
    their usual relative order. Build 248: a chunk's
    carry-over context (when the rescue runs for a later
    chunk) rides along on every per-segment call, so a
    rescued line still lands in the established names and
    story voice. Build 264: under the default gate the
    rescue is OpenAI-only (see _attempts_openai); the
    multi-engine behaviour described above is the legacy
    gate's, preserved verbatim in _attempts_legacy."""

    def __init__(self, style="subs", admin=False, context=None):
        self.style = style
        self.admin = admin
        self.context = context
        self.fails = {}
        self.report = {}

    def _note(self, name, ok, err=None):
        r = self.report.setdefault(
            name, {"ok": 0, "fail": 0, "last": ""})
        if ok:
            r["ok"] += 1
        else:
            r["fail"] += 1
            if err is not None:
                r["last"] = str(err)[:80]

    def _attempts(self):
        """(engine, fn) pairs in walk order — the gate
        decides which walk (build 264): OpenAI-only by
        default, the pre-264 multi-engine walk under
        TRANSLATE_CHAIN=legacy. Build 279: the "gemini"
        model choice is checked FIRST and wins over the
        chain gate — Gemini-only, no silent substitution."""
        if _model_choice() == "gemini":
            return self._attempts_gemini()
        if _CHAIN == "legacy":
            return self._attempts_legacy()
        return self._attempts_openai()

    def _attempts_gemini(self):
        """Build 279: Gemini is the ONLY rescue engine under
        the "gemini" model choice — the mirror of
        _attempts_openai. No probe skip (same reasoning: the
        only chosen engine is never skipped on a stale
        verdict). Unconfigured -> no attempts -> one()
        returns the source under fallback-source, the
        loud-failure shape the guard expects (the batch walk
        fails even louder and earlier — see
        _walk_batch_gemini's no-key wall). A quota wall
        raised inside the engine propagates out of one()
        untouched (build 275)."""
        found = {}
        ctx = self.context
        try:
            from . import gemini_translate
            if gemini_translate.key_configured():
                found["gemini"] = lambda seg: \
                    (_engine_translate(
                        gemini_translate, [seg], self.style,
                        ctx)[0],
                     "gemini")
        except Exception:
            pass
        return [(name, found[name]) for name in ("gemini",)
                if name in found]

    def _attempts_openai(self):
        """Build 264: OpenAI is the ONLY rescue engine. No
        probe skip — the probe machinery serves the legacy
        walk, and skipping the only engine on a stale
        verdict would fail every segment without an attempt.
        Unconfigured -> no attempts -> one() returns the
        source under fallback-source, exactly the loud-
        failure shape the guard expects."""
        found = {}
        ctx = self.context
        try:
            from . import openai_translate
            if openai_translate.key_configured():
                found["openai"] = lambda seg: \
                    (_engine_translate(
                        openai_translate, [seg], self.style,
                        ctx)[0],
                     "openai")
        except Exception:
            pass
        return [(name, found[name]) for name in ("openai",)
                if name in found]

    def _attempts_legacy(self):
        """(engine, fn) pairs in walk order; fn(seg) returns
        (text, provider_label). Unconfigured or
        probe-skipped engines are simply absent. Build 232:
        the availability probes below are order-free — the
        walk order is applied at the end, so an admin pass
        promotes OpenAI to second while the remaining
        engines keep their relative order."""
        found = {}
        ctx = self.context
        try:
            from . import gemini_translate
            if gemini_translate.key_configured() \
                    and not _probe_blocked("gemini"):
                found["gemini"] = lambda seg: \
                    (_engine_translate(
                        gemini_translate, [seg], self.style,
                        ctx)[0],
                     "gemini")
        except Exception:
            pass
        try:
            from . import openrouter_translate
            if openrouter_translate.key_configured():
                def _or(seg, _m=openrouter_translate):
                    by = _engine_translate(
                        _m, [seg], self.style, ctx)
                    return by[0], _m.last_label()
                found["openrouter"] = _or
        except Exception:
            pass
        try:
            from . import xkiro_translate
            if xkiro_translate.key_configured():
                def _xk(seg, _m=xkiro_translate):
                    by = _engine_translate(
                        _m, [seg], self.style, ctx)
                    return by[0], _m.last_label()
                found["xkiro"] = _xk
        except Exception:
            pass
        try:
            from . import openai_translate
            if openai_translate.key_configured() \
                    and not _probe_blocked("openai"):
                found["openai"] = lambda seg: \
                    (_engine_translate(
                        openai_translate, [seg], self.style,
                        ctx)[0],
                     "openai")
        except Exception:
            pass
        order = ("gemini", "openai", "openrouter", "xkiro") \
            if self.admin else \
            ("gemini", "openrouter", "xkiro", "openai")
        return [(name, found[name]) for name in order
                if name in found]

    def one(self, seg):
        """(myanmar_text, provider) for ONE segment; on
        total failure the source text under a
        fallback-source label, which translation_stats
        counts as untranslated."""
        text = (seg.get("text") or "").strip()
        last_err = None
        for name, fn in self._attempts():
            if self.fails.get(name, 0) >= 2:
                continue
            try:
                out, prov = fn(seg)
                out = (out or "").strip()
                if out and not _seg_untranslated(
                        {"text": text, "text_my": out,
                         "provider": prov}):
                    self._note(name, True)
                    return out, prov
                if out:
                    # The engine ECHOED the source — that
                    # is not a translation; count the
                    # failure and move on. Build 282: a
                    # repetition-loop reply lands here too
                    # (_seg_untranslated counts it); note it
                    # distinctly so the report says garbled,
                    # not echoed.
                    if _seg_looped(text, out):
                        last_err = RuntimeError(
                            f"{name} looped reply")
                    else:
                        last_err = RuntimeError(
                            f"{name} echoed source")
                else:
                    last_err = RuntimeError("empty reply")
                self.fails[name] = self.fails.get(name, 0) + 1
                self._note(name, False, last_err)
            except quota.QuotaWallError:
                # Build 275: a hard quota/billing wall is not
                # a per-segment failure to route around — the
                # whole job fails fast with the wall's message.
                raise
            except Exception as e:
                last_err = e
                self.fails[name] = self.fails.get(name, 0) + 1
                self._note(name, False, e)
        return text, f"fallback-source ({last_err})"


# How long a translate probe verdict stays trustworthy (seconds) —
# the same 6 h the app itself uses before it re-checks
# (app.py _translate_probe_maybe).
_PROBE_FRESH_S = 21600


def _probe_blocked(engine):
    """Build 186 (audit fix #4): True when the app's most recent
    translate probe (.translate_probe.json, refreshed by app.py
    at most every 6 h) found this engine REGION-BLOCKED from this
    server and the verdict is still fresh.

    Direct Gemini is location-blocked and direct OpenAI is
    territory-blocked from the VPS (builds 164/168). Their
    failures are fast today, but on a hanging day the Gemini walk
    alone could stack 6 model/version shapes x 120 s ahead of
    the working gateways. While the probe's region-block verdict
    is fresh, jobs skip the attempt entirely; the probe itself
    calls the engines directly (not through here), so the day
    the region changes the probe notices and the skip lifts on
    its own. Only a region-block SIGNATURE skips — a plain
    failure (quota, catalog, network) never does, and a stale or
    missing probe never does."""
    try:
        data = json.loads((PROJECT_ROOT / ".translate_probe.json")
                          .read_text(encoding="utf-8"))
    except Exception:
        return False
    ts = float(data.get("ts") or 0)
    if not ts or time.time() - ts > _PROBE_FRESH_S:
        return False
    if engine == "gemini":
        if data.get("gemini_ok"):
            return False
        blob = ((data.get("gemini_err") or "") + " "
                + (data.get("gemini_models_err") or ""))
        return "not supported" in blob or "FAILED_PRECONDITION" in blob
    if engine == "openai":
        if data.get("openai_ok"):
            return False
        blob = data.get("openai_err") or ""
        return ("unsupported_country_region_territory" in blob
                or "territory not supported" in blob)
    return False


def _probe_engine_ok(engine):
    """Build 189: True when the app's most recent translate probe
    found this engine WORKING and the verdict is still fresh
    (same 6 h freshness as _probe_blocked above).

    The probe (app.py _run_translate_probe) calls the engines
    through the exact client code jobs use — including the VPN
    tunnel (build 189) whenever it is verified up — so a green
    verdict here means the engine can carry a real job right
    now. It is the gate for the chain's one dynamic move: while
    Gemini's verdict is green, Gemini LEADS the chain (it is
    the owner's quality target and costs nothing on his key);
    the moment the verdict is red or stale, the order is the
    build-168 free-first order again, byte for byte."""
    try:
        data = json.loads((PROJECT_ROOT / ".translate_probe.json")
                          .read_text(encoding="utf-8"))
    except Exception:
        return False
    ts = float(data.get("ts") or 0)
    if not ts or time.time() - ts > _PROBE_FRESH_S:
        return False
    return data.get(f"{engine}_ok") is True


def _gemini_attempt(segs, style, report, admin=False,
                    context=None, probe_skip=True):
    """ONE Gemini attempt with the chain's usual report
    semantics; the translated segment list, or None when the
    engine is unconfigured / probe-skipped / failed (the error
    lands in report["gemini_err"]). Called from the build-189
    lead slot and from Gemini's historical fallback slot — the
    caller guarantees it runs at most once per chunk. Build
    232: `admin` only steers the fill rescue's walk order.
    Build 248: `context` is the chunk carry-over, threaded
    into the attempt and its fill rescue. Build 279:
    `probe_skip` mirrors _openai_attempt's — honoured by the
    legacy callers (the default); the Gemini-choice walk
    passes probe_skip=False, because skipping the ONLY chosen
    engine on a stale probe verdict would fail every chunk
    without an attempt."""
    try:
        from . import gemini_translate
        if gemini_translate.key_configured() \
                and not (probe_skip and _probe_blocked("gemini")):
            by_idx = _engine_translate(gemini_translate, segs,
                                       style, context)
            out = [{**seg, "text_my": by_idx[i], "provider": "gemini"}
                   for i, seg in enumerate(segs)]
            return _fill_missing(out, report, style=style,
                                 admin=admin, context=context)
    except Exception as e:
        report["gemini_err"] = str(e)[:120]
    return None


def _openai_attempt(segs, style, report, admin=False,
                    context=None, probe_skip=True):
    """ONE OpenAI attempt; same contract as _gemini_attempt.
    Build 264: `probe_skip` is honoured only by the legacy
    walk — the OpenAI-only walk passes probe_skip=False,
    because skipping the ONLY engine on a probe verdict
    would fail the chunk without an attempt (the probe
    machinery stays in the tree for the legacy gate)."""
    try:
        from . import openai_translate
        if openai_translate.key_configured() \
                and not (probe_skip and _probe_blocked("openai")):
            by_idx = _engine_translate(openai_translate, segs,
                                       style, context)
            out = [{**seg, "text_my": by_idx[i], "provider": "openai"}
                   for i, seg in enumerate(segs)]
            return _fill_missing(out, report, style=style,
                                 admin=admin, context=context)
    except Exception as e:
        report["openai_err"] = str(e)[:120]
    return None


def _fill_missing(out, report=None, style="subs", admin=False,
                  context=None):
    """No silent gaps (owner complaint 2026-11-09: subtitle lines
    missing from the finished video). Batch endpoints — Gemini
    included — sometimes return an EMPTY string for a segment, and
    write_srt/TTS then skip it, leaving a hole. Retry each empty
    segment once per-segment; the rescue's own last resort is
    the source text, so a line is never dropped silently.

    D1 (2026-11-10): ECHOED segments (batch returned the source text
    unchanged) are rescued the same way — a minority of echoes used
    to ship silently as foreign-language subtitles because only the
    empty case was retried.

    D2 (2026-11-10): fallback-source segments (the main chain gave
    up on them) are rescued too — earlier they were skipped here,
    which made every fill pass blind to exactly the segments a
    throttled job produces most. A fresh rescue has fresh fail
    counters, and by fill time (let alone the second wind's) the
    engine may well have recovered.

    Build 282: LOOPED segments (repetition loops, _seg_looped)
    are rescued through the same echoed branch —
    _seg_untranslated counts them — and the pass records how
    many it saw in the report's "looped_segments"."""
    rescue = None
    looped = 0
    for seg in out:
        if not (seg.get("text") or "").strip():
            continue
        if _seg_looped(seg.get("text"), seg.get("text_my")):
            # Build 282: a looped segment joins the rescue
            # set below via _seg_untranslated (which counts
            # it exactly like an echo); counted here so the
            # walk report records how many segments arrived
            # looped, rescued or not.
            looped += 1
        empty = not (seg.get("text_my") or "").strip()
        echoed = not empty and _seg_untranslated(seg) \
            and not (seg.get("provider") or "").startswith("fallback-source")
        failed = (seg.get("provider") or "").startswith("fallback-source")
        if empty or echoed or failed:
            if rescue is None:
                rescue = _Rescue(style, admin=admin,
                                 context=context)
            new_my, new_prov = rescue.one(seg)
            # Keep whichever result is actually translated.
            if not _seg_untranslated({**seg, "text_my": new_my,
                                       "provider": new_prov}):
                seg["text_my"], seg["provider"] = new_my, new_prov
            elif empty:
                seg["text_my"], seg["provider"] = new_my, new_prov
    if report is not None and rescue is not None:
        report["fill"] = rescue.report
    if report is not None and looped:
        report["looped_segments"] = looped
    return out


def _name_only(text):
    """Build 278: True when a source segment is nothing but a
    Latin-script proper name (or a short run of them): every
    Latin word in it is Capitalised or ALLCAPS, none is a
    common sentence word (the glossary stoplist below), and
    there are at most four. Since build 278 a name may
    legitimately come back in Latin, so an unchanged
    name-only segment is a translation, not an echo."""
    toks = re.findall(r"[A-Za-z][A-Za-z'’-]*", text or "")
    if not toks or len(toks) > 4:
        return False
    for t in toks:
        if t in _NAME_STOP:
            return False
        if len(t) >= 2 and t.isupper():
            continue
        if t[:1].isupper() and t[1:].islower():
            continue
        return False
    return True


def _echo_key(text):
    """Comparison key for echo detection: whitespace and
    punctuation removed, case folded — a reply that differs
    from the source only in spacing, punctuation or case is
    still the source."""
    return re.sub(r"[\s\W_]+", "", text or "").lower()


def _cjk_dominated(text):
    """True when at least half of a text's letters are CJK —
    the shape of a reply that came back in the source
    language's script instead of Burmese."""
    letters = [ch for ch in (text or "") if ch.isalpha()]
    if not letters:
        return False
    cjk = sum(1 for ch in letters
              if "\u3400" <= ch <= "\u9fff")
    return cjk * 2 >= len(letters)


# --- Build 282: repetition-loop detection -------------------
# Owner-reported live failure (2026-11-29): a story video
# shipped with one Burmese phrase repeated consecutively
# dozens of times (a ×40 run was pasted into chat). Neither
# the build-278 guard (untranslated / echo / CJK only) nor
# build 281's align coverage (the pieces concatenate to a
# looped flow text just as faithfully) can see that shape.
# The detector below is purely structural: it tokenises on
# whitespace and finds the longest back-to-back repetition
# run — for unit widths 1..6 tokens, the most times any one
# unit repeats consecutively. Source and target are
# different languages, so the comparison is structural too:
# the source's own maximum run is the baseline for what
# THIS text legitimately repeats (a chant, a chorus, a
# name called again and again).
#
# Constants, tuned conservatively — a false positive on a
# faithful refrain costs a good segment a rescue round-trip
# or worse, while a mild loop is a quality blemish, not a
# shipping disaster:
#   _LOOP_RUN_MIN = 4 — below four back-to-back repeats
#     nothing is ever flagged: refrains, hooks and
#     emphasis live at 2-3.
#   _LOOP_RUN_MARGIN = 3 — the target's run must exceed
#     the source's own run by 3 before the comparative
#     rule fires, so a target that merely mirrors (or
#     mildly inflates) the source's repetition is safe.
#   _LOOP_RUN_HARD = 8 — at eight or more back-to-back
#     repeats the text is garbled whatever the source did;
#     no faithful narration repeats one phrase eight times
#     in a row. This rule fires regardless of the source.
#   Coverage rule — a run of >= _LOOP_RUN_MIN that covers
#     more than _LOOP_COVER_SHARE of a LONG target (>=
#     _LOOP_COVER_MIN_TOKENS tokens) while exceeding the
#     source's run at all is a loop that ate the segment:
#     the ×40 failure was one phrase standing in for whole
#     sentences. The length floor keeps short segments —
#     where a 4-run is most of the line by arithmetic —
#     to the comparative and hard rules alone.
_LOOP_RUN_MIN = 4
_LOOP_RUN_HARD = 8
_LOOP_RUN_MARGIN = 3
_LOOP_COVER_SHARE = 0.60
_LOOP_COVER_MIN_TOKENS = 24
_LOOP_MAX_UNIT = 6


def _loop_profile(text):
    """(run, unit_tokens, total_tokens) for one text: the
    longest back-to-back repetition run over unit widths
    1.._LOOP_MAX_UNIT (run = how many times the unit
    repeats consecutively), the token width of the unit
    that achieved it, and the text's whitespace-token
    count. (0, 0, n) when nothing repeats at all."""
    toks = (text or "").split()
    n = len(toks)
    best_k = 0
    best_w = 0
    for w in range(1, _LOOP_MAX_UNIT + 1):
        if w > n:
            break
        i = 0
        while i + w <= n:
            unit = toks[i:i + w]
            k = 1
            j = i + w
            while j + w <= n and toks[j:j + w] == unit:
                k += 1
                j += w
            if k > best_k:
                best_k = k
                best_w = w
            i = j if k > 1 else i + 1
    return best_k, best_w, n


def _seg_looped(src_text, my_text):
    """True when `my_text` is a repetition loop relative to
    its source (build 282): the hard rule (a run of
    _LOOP_RUN_HARD+), the comparative rule (a run of
    _LOOP_RUN_MIN+ exceeding the source's own maximum run
    by _LOOP_RUN_MARGIN), or the coverage rule (such a run
    covering more than _LOOP_COVER_SHARE of a long target
    while exceeding the source's run at all). Deterministic
    and offline — it runs on the flow step's whole-block
    text and on every final segment alike."""
    tk, tw, tn = _loop_profile(my_text)
    if tk < _LOOP_RUN_MIN:
        return False
    if tk >= _LOOP_RUN_HARD:
        return True
    sk, _sw, _sn = _loop_profile(src_text)
    if tk >= sk + _LOOP_RUN_MARGIN:
        return True
    if tn >= _LOOP_COVER_MIN_TOKENS and tk > sk \
            and tk * tw > _LOOP_COVER_SHARE * tn:
        return True
    return False


def _seg_untranslated(seg):
    """True when a segment effectively stayed in the source
    language: the chain's last-resort fallback fired, or the
    reply carries no Burmese at all and is the source echoed
    back (exactly or near-identically), or it is dominated
    by the source language's script (e.g. CJK).
    (Owner report 2026-11-09: a finished job whose TXT export was
    entirely Chinese — every provider had failed and the source
    text silently stood in as the 'translation'.)

    Build 278 (owner decision 2026-11-28): the prompt no
    longer orders names into Burmese script, so Latin-script
    names/words no longer count against a segment — a reply
    containing Burmese passes however its names are written,
    and a segment that is only a name may come back in Latin
    unchanged. What still counts is a reply with NO Burmese
    that echoes the source or stays in the source's script;
    every other behaviour (the fallback-source label, the
    Myanmar-source exemption, pure numbers staying unchanged)
    is as before.

    Build 282: a reply that IS Burmese but is a repetition
    loop (_seg_looped) also counts — garbled output is not
    a translation, and before this build it passed every
    check above precisely because it was Burmese."""
    src = (seg.get("text") or "").strip()
    my = (seg.get("text_my") or "").strip()
    if not src or not my:
        return False
    if any("\u1000" <= ch <= "\u109f" for ch in src):
        return False  # source already Myanmar: identical is fine
    if (seg.get("provider") or "").startswith("fallback-source"):
        return True
    if _seg_looped(src, my):
        # Build 282: a repetition loop is garbled output,
        # not a translation — it counts exactly like an
        # echo here, so the rescue retries the segment and
        # the majority guard fails the job when loops
        # dominate. Checked before the Burmese-present pass
        # below: a looped reply IS Burmese, which is exactly
        # why it used to sail through.
        return True
    if any("\u1000" <= ch <= "\u109f" for ch in my):
        return False  # Burmese present: translated — its
        # Latin-script names/words are acceptable (build 278)
    if _name_only(src):
        return False  # a lone name may stay in Latin (build 278)
    # Identical or near-identical output counts as untranslated
    # when the source has any letters (CJK included) — short
    # drama lines are often 2-3 chars, while pure numbers
    # legitimately stay unchanged.
    if any(ch.isalpha() for ch in src) \
            and _echo_key(my) == _echo_key(src):
        return True
    return _cjk_dominated(src) and _cjk_dominated(my)


def translation_stats(out):
    total = sum(1 for s in out if (s.get("text") or "").strip())
    un = sum(1 for s in out if _seg_untranslated(s))
    return {"total": total, "untranslated": un}


def _write_report(workdir, report):
    try:
        import json
        (workdir / "translate_report.json").write_text(
            json.dumps(report, ensure_ascii=False), encoding="utf-8")
    except Exception:
        pass


def _rescue_tail(segs, style, report, admin=False,
                 context=None):
    """The shared end of every walk (extracted verbatim from
    the pre-264 _walk_batch tail in build 264): whatever the
    batch slots could not carry is retried per-segment
    through the rescue (gate-aware — OpenAI-only by default,
    the legacy engine set under TRANSLATE_CHAIN=legacy), and
    whatever still fails keeps its source text under a
    fallback-source label for run_job's guard to reject
    loudly. Ends with the D2 "second wind": when real
    progress was made but a remainder is left, wait out the
    throttle window ONCE and run one more fill pass with a
    fresh rescue before giving up."""
    rescue = _Rescue(style, admin=admin, context=context)
    out = []
    for seg in segs:
        if not (seg.get("text") or "").strip():
            out.append({**seg, "text_my": "",
                        "provider": "empty"})
        else:
            _my, _prov = rescue.one(seg)
            out.append({**seg, "text_my": _my,
                        "provider": _prov})
    report["rescue"] = rescue.report
    out = _fill_missing(out, report, style=style, admin=admin,
                        context=context)
    # D2 "second wind": the 21:19 job died with 24 of ~50
    # segments translated — the working route was throttled
    # mid-job and the first fill pass ran while it was still
    # cooling down. When real progress was made but a
    # remainder is left, wait out the throttle window ONCE
    # and run one more fill pass with a fresh rescue before
    # giving up. Costs under a minute; rescues exactly the
    # near-miss jobs that used to fail whole.
    stats = translation_stats(out)
    if stats["untranslated"] > 0 \
            and stats["total"] - stats["untranslated"] > 0:
        pause = 40.0 if stats["untranslated"] >= 5 else 6.0
        report["second_wind"] = {
            "remaining_before": stats["untranslated"],
            "pause_s": pause}
        time.sleep(pause)
        tmp = {}
        out = _fill_missing(out, tmp, style=style, admin=admin,
                            context=context)
        report["fill2"] = tmp.get("fill", {})
        report["second_wind"]["remaining_after"] = \
            translation_stats(out)["untranslated"]
    return out, report


def _walk_batch_openai(segs, style, admin=False, context=None):
    """Build 264: the OpenAI-only walk over ONE batch of
    segments (build 248: one chunk). Same (out, report)
    contract as the legacy walk: out always has exactly
    len(segs) entries in input order, and the final fallback
    is the per-segment rescue (OpenAI-only under this gate).
    `admin` is accepted for signature parity and changes
    nothing — one walk for everyone. OpenAI's own model walk
    (gpt-4o-mini -> gpt-4.1-mini, tunnel-routed) runs inside
    openai_translate; if it fails the batch, the error lands
    in report["openai_err"] and the rescue tail takes over —
    no other engine is substituted, ever."""
    report = {"rescue": {}, "fill": {}}
    if segs:
        out = _openai_attempt(segs, style, report, admin=admin,
                              context=context, probe_skip=False)
        if out is not None:
            return out, report
    return _rescue_tail(segs, style, report, admin=admin,
                        context=context)


_GEMINI_NO_KEY_MSG = (
    "Gemini ဘာသာပြန် engine ရွေးထားပေမယ့် Gemini key "
    "မထည့်ရသေးပါ — admin က Gemini key အရင် ထည့်ပါ၊ "
    "ဒါမှမဟုတ် တခြား engine ပြောင်းပါ "
    "(credit လုံးဝ မဖြတ်ပါ)")


def _walk_batch_gemini(segs, style, admin=False, context=None):
    """Build 279: the Gemini-only walk over ONE batch of
    segments, selected by TRANSLATE_MODEL=gemini — the
    mirror of _walk_batch_openai on the dormant Gemini
    machinery: the same _gemini_attempt the legacy walk
    uses (the shared prompts via
    gemini_translate._build_prompt — build 280: the
    owner's universal translation prompt — tunnel routing,
    the build-229 key pool), then the shared rescue tail,
    whose
    rescue is Gemini-only under this choice too. NO silent
    fallback, ever: no other engine is substituted, and
    when no Gemini key is configured the walk raises the
    quota-wall error below at once — the job fails loudly
    at zero charge with a message that names the actual
    problem, because the owner A/B-ing engines must know
    which engine really translated."""
    report = {"rescue": {}, "fill": {}}
    if segs:
        from . import gemini_translate
        if not gemini_translate.key_configured():
            raise quota.QuotaWallError(_GEMINI_NO_KEY_MSG)
        out = _gemini_attempt(segs, style, report, admin=admin,
                              context=context, probe_skip=False)
        if out is not None:
            return out, report
    return _rescue_tail(segs, style, report, admin=admin,
                        context=context)


def _walk_batch(segs, style, admin=False, context=None):
    """Walk selection (build 264): the gate read at import
    decides — OpenAI-only by default, the pre-264 walk under
    TRANSLATE_CHAIN=legacy. Build 279: the "gemini" model
    choice is checked FIRST and wins over the chain gate."""
    if _model_choice() == "gemini":
        return _walk_batch_gemini(segs, style, admin=admin,
                                  context=context)
    if _CHAIN == "legacy":
        return _walk_batch_legacy(segs, style, admin=admin,
                                  context=context)
    return _walk_batch_openai(segs, style, admin=admin,
                              context=context)


# --- Build 281: flow-then-align translation ------------------
# The owner's standing complaint: chat translates better
# than the app. The structural reason is the per-segment
# JSON path itself — the model must fill one slot per timed
# cue, so it cannot write flowing Burmese across cue
# boundaries. Build 281 gives each chunk block TWO steps
# first, with the build-280 path kept whole as the fallback:
#
#   FLOW — the block's source segments joined into plain
#     text and translated as ONE flowing document on the
#     Admin-selected engine (the universal prompt + target
#     line + "return only the translated text"), with the
#     previous block's tail (source + its translation) as a
#     story preamble. This is the quality step: it is what
#     chat does.
#   ALIGN — the finished translation is distributed back
#     onto the block's numbered segments by ONE cheap call
#     (OpenAI's default mini walk whenever an OpenAI key is
#     configured — never Luna/Sol; the selected engine's
#     JSON path when there is no OpenAI key), instructed to
#     distribute ONLY the translation's wording, in order,
#     never to re-translate. The reply is validated hard:
#     exact id set (the builders enforce it), at most
#     _FLOW_EMPTY_SHARE empty pieces, and COVERAGE — the
#     pieces concatenated must BE the flow translation
#     (whitespace-stripped difflib ratio >=
#     _FLOW_COVERAGE_MIN). One retry, then the block falls
#     back.
#
# A block whose flow or align step fails (after the align
# retry) is translated by the EXISTING per-segment walk,
# exactly as build 280 did it — same prompts, same rescue,
# same guard afterwards. A quota wall from either step is
# NOT a fallback trigger: walls propagate and fail the job
# fast (build 275), exactly as the walks treat them today.
#
# Two deliberate scope limits:
#   * Blocks with fewer than _FLOW_MIN_SEGS non-empty
#     segments keep the per-segment path exactly — the
#     build-248 precedent (a job fitting one chunk kept the
#     pre-248 behaviour byte for byte): at that size the
#     batch prompt already presents the whole block at
#     once, the coherence gain is nil, and flow+align
#     would only add two calls.
#   * The legacy chain gate keeps the pre-281 walk exactly
#     (build 264 froze it); flow runs under the OpenAI and
#     Gemini dispatches only.
#
# Build 290 (the c04cce38f7f4 fix): build 281 aligned a
# whole chunk in ONE call, and at 120 segments that call
# cannot fill its slots — the flow path never shipped on
# a real video. A chunk is now partitioned into
# sub-blocks of at most _FLOW_ALIGN_MAX non-empty
# segments; each sub-block runs the two steps on its own
# (flow with the previous sub-block's tail as preamble,
# then align), so the validation above stays exact and
# local. A sub-block whose align fails both attempts is
# SPLIT in half and each half gets one align retry
# against the same flow text (portion-anchored prompts);
# the combined pieces must pass the same validation
# before the sub-block — and only that sub-block — falls
# back to the per-segment walk. If EVERY sub-block
# fails, _flow_block returns None exactly as build 281
# did and the whole chunk walks. The chunk's flow record
# gains "subs" (one diagnostics record per sub-block:
# the flow text itself, align verdicts with numeric
# empty counts, the split outcome, which path carried
# it) and "flow_texts", so the next failure is
# diagnosable from translate_report.json alone.
#
# Bookkeeping: every chunk entry in translate_report.json
# gains "via": "flow" | "segments" and, for flow-attempted
# blocks, a "flow" record (step times, the align verdicts,
# the fill report); the top-level report gains a "flow"
# aggregate {blocks, flow, fallback}. Segment provider
# labels stay the serving engine's name ("openai" /
# "gemini") — the align step never translates, so it never
# takes the label. The build-278 guard, the consistency
# pass and the rescue all run on the final segments
# exactly as before.
_FLOW_MIN_SEGS = 8
_FLOW_EMPTY_SHARE = 0.20
_FLOW_COVERAGE_MIN = 0.90
# Build 290: no align call may carry more than this many
# non-empty segments. The live failure that forced it
# (job c04cce38f7f4): a ~5-minute video formed ONE flow
# block of 120 segments — the flow translation finished
# in 10.6 s, but the single 120-segment align returned
# 85, then 82, EMPTY pieces against the 20% cap, and the
# whole block fell back to the per-segment walk (report:
# blocks 2, flow 0, fallback 2). At 120 slots the align
# model simply does not fill them; at ~24 it does (every
# proof since build 281 aligns blocks of 8–10 cleanly).
# _flow_block therefore partitions a chunk into
# sub-blocks of at most _FLOW_ALIGN_MAX live segments,
# each with its OWN flow translation (carry-over preamble
# from the previous sub-block — the build-248 pattern one
# level down) and its own align, so every validation
# stays local and exact; a sub-block whose align still
# fails is split in half for one align retry per half
# before only that sub-block falls back. See _flow_block.
_FLOW_ALIGN_MAX = 24


def _prev_pairs(segs_with_my, n=2):
    """The last n (source, translation) pairs of a segment
    list, non-empty sources only — the flow preamble's raw
    material. None when there is nothing to carry."""
    pairs = [((s.get("text") or "").strip(),
              (s.get("text_my") or "").strip())
             for s in segs_with_my
             if (s.get("text") or "").strip()]
    return pairs[-n:] if pairs else None


def _build_flow_prompt(chunk, prev_pairs):
    """The flow step's ONE plain-text request: the owner's
    universal prompt verbatim (gemini_translate's constant
    head — no JSON scaffolding), the target-language line,
    the output line, the previous part's tail as a labelled
    preamble (when there is one), and the block's source
    text joined with single spaces. NO segment array, NO
    ids — the model sees a document, not slots."""
    from .gemini_translate import universal_text
    joined = " ".join((s.get("text") or "").strip()
                      for s in chunk
                      if (s.get("text") or "").strip())
    parts = [universal_text(),
             "Target language: Myanmar (Burmese).",
             "Return only the translated text, nothing else."]
    if prev_pairs:
        parts.append(
            "Previous part (source): "
            + " ".join(src for src, _my in prev_pairs)
            + "\nPrevious part (translation): "
            + " ".join(my for _src, my in prev_pairs)
            + "\n(Background only, for story flow: do not "
              "translate that part again and do not include "
              "any of it in your output.)")
    parts.append("Text:\n" + joined)
    return "\n\n".join(parts)


def _flow_engine_text(prompt):
    """The flow step's plain-text call on the Admin-selected
    engine: Gemini (build 279's choice machinery — no key
    raises the same no-key wall the batch walk raises) or
    the OpenAI translation walk (current/Luna/Sol head it).
    Raises on ANY failure; a quota wall propagates as
    itself."""
    if _model_choice() == "gemini":
        from . import gemini_translate
        if not gemini_translate.key_configured():
            raise quota.QuotaWallError(_GEMINI_NO_KEY_MSG)
        return gemini_translate.translate_text(prompt)
    from . import openai_translate
    return openai_translate.translate_text(prompt)


_ALIGN_INSTRUCTION = (
    "You are aligning an existing translation to subtitle "
    "segments. Do NOT re-translate.\n\n"
    "Below is a finished Myanmar (Burmese) translation of "
    "the numbered source segments that follow it. Distribute "
    "ONLY the wording of that translation into the numbered "
    "segments, in order: the first segment takes the first "
    "part of the translation, the next segment the next "
    "part, and so on. Do not re-translate, do not add words "
    "that are not in the translation, and do not omit any "
    "part of it. A segment's piece may be empty only when "
    "the translation genuinely has nothing for it.")


def _build_align_prompt(live, flow_my, portion=None):
    """The align step's ONE request: the instruction, the
    finished translation, then the block's numbered source
    segments in the builders' usual JSON shape (local ids —
    positions within the block's non-empty segments).
    Build 290: `portion` ("first" / "second") marks a
    split-retry call carrying one half of a sub-block
    against the sub-block's whole flow text — the note
    anchors the half to its portion of the translation.
    With portion=None the prompt is byte-identical to
    build 281's."""
    payload_in = [{"id": i, "text": (s.get("text") or "").strip()}
                  for i, s in enumerate(live)]
    head = _ALIGN_INSTRUCTION
    if portion == "first":
        head += ("\n\nNote: these segments are the FIRST "
                 "half of a larger block. Their pieces are "
                 "the FIRST portion of the translation "
                 "above, in order — do not use wording from "
                 "later in the translation.")
    elif portion == "second":
        head += ("\n\nNote: these segments are the SECOND "
                 "half of a larger block. Their pieces are "
                 "the REMAINING portion of the translation "
                 "above, in order — the earlier portion "
                 "belongs to the block's first segments and "
                 "must not be repeated here.")
    return (head
            + "\n\nTranslation:\n" + flow_my
            + "\n\nInput is a JSON array of {\"id\": <int>, "
              "\"text\": \"<source segment>\"}.\n"
              "Output MUST be only a JSON array of "
              "{\"id\": <same int>, \"my\": \"<the part of the "
              "translation belonging to this segment>\"} with "
              "exactly the same ids, in the same order. No "
              "markdown fences, no commentary.\n\nSegments:\n"
            + json.dumps(payload_in, ensure_ascii=False))


def _align_engine_json(live, prompt):
    """The align step's JSON call. Engine: OpenAI's DEFAULT
    mini walk (align_json — gpt-4o-mini first, never
    Luna/Sol) whenever an OpenAI key is configured; with no
    OpenAI key, the selected engine's own JSON path (the
    Gemini builder under the gemini choice — no key there
    raises the no-key wall; an OpenAI-family choice without
    a key raises align_json's no-key error, which the
    caller treats as an align failure)."""
    from . import openai_translate
    if openai_translate.key_configured():
        return openai_translate.align_json(live, prompt)
    if _model_choice() == "gemini":
        from . import gemini_translate
        if not gemini_translate.key_configured():
            raise quota.QuotaWallError(_GEMINI_NO_KEY_MSG)
        return gemini_translate.align_json(live, prompt)
    return openai_translate.align_json(live, prompt)


def _cov_norm(text):
    """Coverage comparison form: ALL whitespace removed —
    an alignment split point legitimately eats the space
    between two pieces, so spacing can never be the
    difference between a faithful distribution and a
    rewrite."""
    return re.sub(r"\s+", "", text or "")


def _alignment_problem(live, by_idx, flow_my):
    """None when an alignment is acceptable, else a short
    reason. `live` is the block's non-empty segments and
    by_idx their local-index pieces (the builders already
    enforced the exact id set; it is re-checked here so
    this policy stands alone). Coverage is a difflib
    SequenceMatcher ratio over the whitespace-stripped
    concatenation of the pieces versus the flow
    translation: a faithful distribution reproduces the
    translation (ratio ~1.0); a re-translation, a summary
    or a dropped tail cannot reach the threshold."""
    import difflib
    n = len(live)
    if set(by_idx) != set(range(n)):
        return "id set mismatch"
    empties = sum(1 for i in range(n)
                  if not (by_idx.get(i) or "").strip())
    if n and empties / n > _FLOW_EMPTY_SHARE:
        return f"empty pieces {empties}/{n} over the cap"
    joined = _cov_norm("".join(by_idx.get(i, "")
                               for i in range(n)))
    want = _cov_norm(flow_my)
    if not want:
        return "empty flow text"
    ratio = difflib.SequenceMatcher(None, joined, want).ratio()
    if ratio < _FLOW_COVERAGE_MIN:
        return f"coverage {ratio:.2f} under {_FLOW_COVERAGE_MIN}"
    return None


def _note_empty_count(srep, key, problem):
    """Record the numeric empty-piece count of an
    empty-cap verdict ("empty pieces 85/120 over the
    cap") under `key` in a diagnostics record, so a
    report reader need not parse the sentence
    (build 290)."""
    if problem and problem.startswith("empty pieces "):
        try:
            srep[key] = int(problem.split()[2].split("/")[0])
        except (IndexError, ValueError):
            pass


def _flow_sub_blocks(chunk):
    """Build 290: partition a chunk into sub-blocks of at
    most _FLOW_ALIGN_MAX non-empty segments each, in
    input order; empty segments ride with the sub-block
    they fall in. A chunk that fits returns [chunk]
    itself, so a small block keeps build 281's exact
    one-flow/one-align shape."""
    subs = []
    cur = []
    live = 0
    for seg in chunk:
        if (seg.get("text") or "").strip():
            if live >= _FLOW_ALIGN_MAX:
                subs.append(cur)
                cur = []
                live = 0
            live += 1
        cur.append(seg)
    if cur:
        subs.append(cur)
    return subs


def _align_attempts(live, flow_my, srep):
    """The align step's two validated attempts against
    ONE flow text (build 281's loop; verdicts recorded
    into srep under the build-281 key names, plus the
    numeric empty counts). Returns the accepted
    {local index: piece} or None. A quota wall
    propagates — never a fallback trigger."""
    prompt = _build_align_prompt(live, flow_my)
    for attempt in (1, 2):
        try:
            got = _align_engine_json(live, prompt)
        except quota.QuotaWallError:
            raise
        except Exception as e:
            srep[f"align_err_{attempt}"] = str(e)[:120]
            continue
        problem = _alignment_problem(live, got, flow_my)
        if problem is None:
            return got
        srep[f"align_bad_{attempt}"] = problem
        _note_empty_count(srep, f"align_empty_{attempt}",
                          problem)
    return None


def _split_sub(sub):
    """Split a sub-block into two halves by its non-empty
    segments: the first half ends with the live segment
    at the midpoint; empty segments stay with the half
    they fall in. Returns (first, second) segment lists
    whose live sets partition the sub-block's."""
    live_idx = [i for i, s in enumerate(sub)
                if (s.get("text") or "").strip()]
    cut = live_idx[len(live_idx) // 2 - 1]
    return sub[:cut + 1], sub[cut + 1:]


def _align_split(sub, flow_my, srep):
    """Build 290 split-and-retry: ONE align call per half
    of a sub-block whose full align failed validation
    twice, against the SAME flow text, portion-anchored
    (the first half takes the translation's first
    portion, the second the remainder). The combined
    pieces are validated with the unchanged rules over
    the whole sub-block (exact ids, empty cap, coverage
    against the sub-block's flow text). Returns the
    combined {live position: piece} or None; the
    per-half outcomes ride in srep["split"]. A quota
    wall propagates."""
    halves = []
    combined = {}
    offset = 0
    complete = True
    for hi, half in enumerate(_split_sub(sub)):
        live = [s for s in half
                if (s.get("text") or "").strip()]
        hrep = {"n": len(live), "ok": False}
        if live:
            prompt = _build_align_prompt(
                live, flow_my,
                portion="first" if hi == 0 else "second")
            try:
                got = _align_engine_json(live, prompt)
            except quota.QuotaWallError:
                raise
            except Exception as e:
                hrep["err"] = str(e)[:120]
                complete = False
            else:
                for li, piece in got.items():
                    combined[offset + li] = piece
                hrep["ok"] = True
        else:
            hrep["ok"] = True
        halves.append(hrep)
        offset += len(live)
    srep["split"] = halves
    if not complete:
        return None
    live_all = [s for s in sub
                if (s.get("text") or "").strip()]
    problem = _alignment_problem(live_all, combined,
                                 flow_my)
    if problem is not None:
        srep["split_bad"] = problem
        _note_empty_count(srep, "split_empty", problem)
        return None
    return combined


def _flow_sub_block(sub, style, admin=False, context=None,
                    prev_pairs=None):
    """ONE sub-block (at most _FLOW_ALIGN_MAX non-empty
    segments) through flow-then-align: build 281's two
    steps at build 290's size, plus the split-and-retry.
    Returns (out, srep): out is the sub-block's
    translated segment list (input order, input fields
    carried) on success, or None when this sub-block
    alone must fall back to the per-segment walk. srep
    is the sub-block's diagnostics record for
    translate_report.json: {"n", "ok", "via":
    "flow" | "split" | "walk" | None, the step times,
    the flow text itself, the align verdicts with
    empty counts, the split outcome}. A quota wall
    from any step propagates (build 275). Build 282:
    the flow text passes the repetition-loop detector
    before align (one retry, then this sub-block
    falls back, marked "loop_fallback")."""
    live = [s for s in sub if (s.get("text") or "").strip()]
    srep = {"n": len(live), "ok": False, "via": None}
    t0 = time.time()
    try:
        flow_my = _flow_engine_text(
            _build_flow_prompt(sub, prev_pairs))
    except quota.QuotaWallError:
        raise
    except Exception as e:
        srep["flow_err"] = str(e)[:120]
        srep["secs"] = round(time.time() - t0, 3)
        return None, srep
    srep["flow_s"] = round(time.time() - t0, 3)
    flow_my = (flow_my or "").strip()
    if not flow_my:
        srep["flow_err"] = "empty flow reply"
        srep["secs"] = round(time.time() - t0, 3)
        return None, srep
    srep["flow_chars"] = len(flow_my)
    srep["flow_text"] = flow_my
    # Build 282: the loop detector runs on the flow text
    # itself, BEFORE align — a looped flow text would
    # pass the coverage check below (the pieces
    # concatenate to it faithfully), so this is the
    # only gate that can see it. One retry (a loop is a
    # sampling degeneration; a fresh roll usually lands
    # clean), then the sub-block falls back to the
    # per-segment walk like any other flow failure,
    # marked as a loop fallback in this record.
    joined_src = " ".join((s.get("text") or "").strip()
                          for s in live)
    if _seg_looped(joined_src, flow_my):
        srep["flow_looped"] = 1
        t2 = time.time()
        try:
            retry_my = (_flow_engine_text(
                _build_flow_prompt(sub, prev_pairs))
                or "").strip()
        except quota.QuotaWallError:
            raise
        except Exception as e:
            srep["flow_loop_retry_err"] = str(e)[:120]
            retry_my = ""
        srep["flow_retry_s"] = round(time.time() - t2, 3)
        if retry_my and not _seg_looped(joined_src,
                                        retry_my):
            flow_my = retry_my
            srep["flow_chars"] = len(flow_my)
            srep["flow_text"] = flow_my
        else:
            if retry_my:
                srep["flow_looped"] = 2
            srep["loop_fallback"] = True
            srep["secs"] = round(time.time() - t0, 3)
            return None, srep
    t1 = time.time()
    by_idx = _align_attempts(live, flow_my, srep)
    if by_idx is None:
        by_idx = _align_split(sub, flow_my, srep)
        if by_idx is not None:
            srep["via"] = "split"
    srep["align_s"] = round(time.time() - t1, 3)
    srep["secs"] = round(time.time() - t0, 3)
    if by_idx is None:
        return None, srep
    if srep["via"] is None:
        srep["via"] = "flow"
    label = "gemini" if _model_choice() == "gemini" \
        else "openai"
    out = []
    li = 0
    for seg in sub:
        if not (seg.get("text") or "").strip():
            out.append({**seg, "text_my": "",
                        "provider": "empty"})
        else:
            out.append({**seg, "text_my": by_idx[li],
                        "provider": label})
            li += 1
    srep["ok"] = True
    return out, srep


def _flow_totals_record(frep, results, t0):
    """Fold the sub-block records into the chunk flow
    record's build-281-shaped totals (build 290): step
    times and flow_chars summed, the flow texts
    collected in order, build 282's loop markers
    mirrored (the highest loop count, the summed retry
    time, any loop fallback), and the per-path
    sub-block counts."""
    sreps = [r for _s, _o, r in results]
    frep["flow_texts"] = [r["flow_text"] for r in sreps
                          if r.get("flow_text")]
    if any("flow_s" in r for r in sreps):
        frep["flow_s"] = round(
            sum(r.get("flow_s", 0) for r in sreps), 3)
    if any("align_s" in r for r in sreps):
        frep["align_s"] = round(
            sum(r.get("align_s", 0) for r in sreps), 3)
    if any("flow_chars" in r for r in sreps):
        frep["flow_chars"] = sum(
            r.get("flow_chars", 0) for r in sreps)
    looped = [r["flow_looped"] for r in sreps
              if r.get("flow_looped")]
    if looped:
        frep["flow_looped"] = max(looped)
    if any("flow_retry_s" in r for r in sreps):
        frep["flow_retry_s"] = round(
            sum(r.get("flow_retry_s", 0)
                for r in sreps), 3)
    if any(r.get("loop_fallback") for r in sreps):
        frep["loop_fallback"] = True
    frep["subs_flow"] = sum(
        1 for r in sreps if r.get("via") == "flow")
    frep["subs_split"] = sum(
        1 for r in sreps if r.get("via") == "split")
    frep["subs_fallback"] = sum(
        1 for r in sreps if r.get("via") == "walk")
    frep["secs"] = round(time.time() - t0, 3)


def _flow_block(chunk, style, admin=False, context=None,
                prev_pairs=None):
    """ONE chunk through flow-then-align (build 281;
    build 290's sub-block partition — see the section
    comment). Returns (out, frep): out is the chunk's
    translated segment list when at least one
    sub-block was carried by flow (sub-blocks that
    still failed were walked in place, so the list is
    always complete), or None when EVERY sub-block
    failed and the caller must walk the whole chunk
    exactly as build 281 did. frep is the chunk's flow
    record for translate_report.json either way (see
    _flow_totals_record for its shape). frep["ok"] is
    True only when every sub-block was carried by
    flow, directly or via the split retry — the
    chunk's "via" keeps build 281's meaning. A quota
    wall from any step propagates — never a fallback
    trigger (build 275)."""
    frep = {"ok": False, "subs": [], "flow_texts": []}
    subs = _flow_sub_blocks(chunk)
    t0 = time.time()
    results = []
    pairs = prev_pairs
    for sub in subs:
        out, srep = _flow_sub_block(
            sub, style, admin=admin, context=context,
            prev_pairs=pairs)
        results.append((sub, out, srep))
        if out is not None:
            pairs = _prev_pairs(out) or pairs
    frep["subs"] = [r for _s, _o, r in results]
    if all(o is None for _s, o, _r in results):
        # Total failure: build 281's contract exactly —
        # the caller walks the whole chunk; the sub
        # records still ride in the report so the
        # failure is diagnosable per sub-block.
        _flow_totals_record(frep, results, t0)
        return None, frep
    out_all = []
    fallback_walk = {}
    for sub, out, srep in results:
        if out is None:
            out, wrep = _walk_batch(
                sub, style, admin=admin, context=context)
            srep["via"] = "walk"
            for sec in ("rescue", "fill", "fill2"):
                if wrep.get(sec):
                    _merge_counts(
                        fallback_walk.setdefault(sec, {}),
                        wrep[sec])
        out_all.extend(out)
    if fallback_walk:
        frep["fallback_walk"] = fallback_walk
    # No silent gaps, exactly as the batch attempts do
    # (build 248's _fill_missing contract): an empty or
    # echoed piece is retried per-segment before the
    # block is accepted.
    out_all = _fill_missing(out_all, frep, style=style,
                            admin=admin, context=context)
    frep["ok"] = all(r.get("via") in ("flow", "split")
                     for r in frep["subs"])
    _flow_totals_record(frep, results, t0)
    return out_all, frep


def _walk_batch_legacy(segs, style, admin=False, context=None):
    """The pre-248 walk, unchanged, over ONE batch of segments
    (build 248: one chunk — for a single-chunk job this is the
    whole job, called exactly as before). Returns (out,
    report): out always has exactly len(segs) entries in input
    order — every success path returns its batch result, and
    the final fallback is the per-segment rescue, whose last
    resort is the source text under a fallback-source label.
    report is this batch's own walk report (the caller files
    it under the chunk's entry in translate_report.json).
    `context` is the chunk carry-over (None for chunk 1 and
    for single-chunk jobs), threaded into every engine call,
    fill and rescue below. Build 264: reachable only under
    TRANSLATE_CHAIN=legacy — preserved verbatim as the
    re-enable path."""
    report = {"rescue": {}, "fill": {}}
    # 0-lead. Gemini FIRST while its probe verdict is green
    # (build 189): direct Gemini is location-blocked from this
    # VPS, but through the owner's VPN tunnel (sing-box on loopback,
    # used ONLY by the Gemini/OpenAI clients) it answers — and
    # the app probe, which exercises the same tunneled client,
    # proves it before any job trusts it. Green probe -> Gemini
    # leads: it is the owner's quality target and free on his
    # key. Red/stale probe -> this block simply does not run
    # and the build-168 free-first order below is untouched.
    # The attempt is remembered so Gemini's historical slot
    # further down never retries it within the same batch.
    gemini_tried = False
    openai_tried = False
    if segs and _probe_engine_ok("gemini"):
        gemini_tried = True
        out = _gemini_attempt(segs, style, report, admin=admin,
                              context=context)
        if out is not None:
            return out, report
    # Build 232: ADMIN jobs lead with Gemini, then OpenAI —
    # ahead of the gateways below. Probe rules still bind: a
    # fresh region-block verdict skips Gemini here exactly
    # like its historical slot does, and an unconfigured
    # engine is simply absent (the attempt returns None and
    # the walk moves on). Both attempts are remembered, so
    # the historical slots below never retry them within the
    # batch; whatever they cannot carry falls through to the
    # existing gateway order untouched.
    if admin and segs:
        if not gemini_tried:
            if _probe_blocked("gemini"):
                report["gemini_skipped"] = \
                    "region-blocked (fresh probe)"
            gemini_tried = True
            out = _gemini_attempt(segs, style, report, admin=True,
                                  context=context)
            if out is not None:
                return out, report
        if _probe_blocked("openai"):
            report["openai_skipped"] = \
                "region-blocked (fresh probe)"
        openai_tried = True
        out = _openai_attempt(segs, style, report, admin=True,
                              context=context)
        if out is not None:
            return out, report
    # 0. OpenRouter batch — the FIRST gateway (build 147; build
    # 168 free-first reorder, owner order 2026-11-13): the owner
    # deferred the paid credit purchase, so the best FREE models
    # lead every walk and paid models sit at the back; the
    # region-blocked direct engines (Gemini/OpenAI) moved behind
    # the working gateways so they stop failing first on every
    # job. OpenRouter is a US aggregator (not region-blocked from
    # the VPS); its walk is ERNIE free -> Gemma 4 free pair ->
    # DeepSeek paid last; story-style prompts apply. Any failure
    # falls through to xKiro.
    if segs:
        try:
            from . import openrouter_translate
            if openrouter_translate.key_configured():
                by_idx = _engine_translate(
                    openrouter_translate, segs, style, context)
                label = openrouter_translate.last_label()
                out = [{**seg, "text_my": by_idx[i],
                        "provider": label}
                       for i, seg in enumerate(segs)]
                out = _fill_missing(out, report, style=style,
                                    admin=admin, context=context)
                return out, report
        except Exception as e:
            report["openrouter_err"] = str(e)[:120]
    # 0b. xKiro batch — second gateway (build 155, owner chose
    # it 2026-11-11): a young OpenAI-compatible gateway whose
    # free tier (Aya / Command A+ / Mistral — leading its walk
    # since the build-168 free-first reorder) plus $5
    # Telegram-verification credit reach DeepSeek V4 Flash
    # cheaper than OpenRouter, DeepSeek pair last in the walk.
    # Any failure falls through to Gemini.
    if segs:
        try:
            from . import xkiro_translate
            if xkiro_translate.key_configured():
                by_idx = _engine_translate(
                    xkiro_translate, segs, style, context)
                label = xkiro_translate.last_label()
                out = [{**seg, "text_my": by_idx[i],
                        "provider": label}
                       for i, seg in enumerate(segs)]
                out = _fill_missing(out, report, style=style,
                                    admin=admin, context=context)
                return out, report
        except Exception as e:
            report["xkiro_err"] = str(e)[:120]
    # 0c. Gemini batch — third (build 136 engine). Direct Gemini
    # is LOCATION-blocked from this VPS (proven build 164), so
    # since build 168 it sits behind the working gateways instead
    # of failing first on every job; the block stays for the day
    # the server region changes. Any failure falls through to
    # OpenAI, with the error kept in the report for diagnosis.
    # Build 186: while the app probe's region-block verdict is
    # fresh, the attempt is skipped outright (see _probe_blocked).
    # Build 189: when the lead slot above already ran the
    # attempt (green probe), this slot is skipped entirely —
    # one attempt per batch, whichever slot it came from.
    if segs and _probe_blocked("gemini") and not gemini_tried:
        report["gemini_skipped"] = "region-blocked (fresh probe)"
    if segs and not gemini_tried:
        out = _gemini_attempt(segs, style, report, admin=admin,
                              context=context)
        if out is not None:
            return out, report
    # 0d. OpenAI batch — fourth engine, when a key is configured.
    # Direct OpenAI is region-blocked from the VPS (403
    # unsupported territory), so since build 168 it sits behind
    # the working gateways like Gemini. Any failure falls
    # through to the per-segment rescue below. Build 186:
    # skipped while the probe's region-block verdict is
    # fresh, like Gemini above.
    # Build 189: OpenAI keeps exactly this slot — after Gemini,
    # never promoted above it; through the tunnel it answers
    # here on the days Gemini itself is down.
    # Build 232: for ADMIN jobs the pre-walk above already ran
    # this attempt in second place; openai_tried keeps it to
    # one attempt per batch, whichever slot it came from.
    if segs and _probe_blocked("openai") and not openai_tried:
        report["openai_skipped"] = "region-blocked (fresh probe)"
    if segs and not openai_tried:
        out = _openai_attempt(segs, style, report, admin=admin,
                              context=context)
        if out is not None:
            return out, report
    # Build 231: the Apps Script slot that used to sit
    # here is removed with the rest of the literal routes —
    # it was literal machine translation through the
    # owner's Google account, and he declined that setup
    # back in 2026-11. The module and its settings
    # endpoints stay on disk, inert.
    # Build 231: the batch slots above are the whole
    # story now — the literal chain (batched web requests
    # + the per-segment web chain) is removed, so whatever
    # reaches here is retried per-segment through the LLM
    # rescue itself, and whatever still fails keeps its
    # source text under a fallback-source label for
    # run_job's guard to reject loudly. Build 264: that
    # tail now lives in _rescue_tail, shared verbatim with
    # the OpenAI-only walk.
    return _rescue_tail(segs, style, report, admin=admin,
                        context=context)


# --- Build 248: chunked translation ----------------------------
# Primary split rule: a chunk spans at most _CHUNK_SPAN_S of
# audio, measured from the first segment's start to the last
# segment's end. Secondary safety: _CHUNK_MAX_SEGS bounds the
# request when captions are dense (and is the only rule when
# segments carry no timings). A single segment longer than
# the span still forms its own chunk — a chunk is never
# split mid-segment, and chunks are consecutive and complete:
# concatenating them reproduces the input exactly.
_CHUNK_SPAN_S = 600.0
_CHUNK_MAX_SEGS = 120


def _split_chunks(segs):
    """Split `segs` into consecutive chunks per the rules
    above. Returns a list of non-empty segment lists whose
    concatenation is `segs` itself (same dicts, same order)."""
    chunks = []
    cur = []
    t0 = None
    for seg in segs:
        end = seg.get("end")
        if cur and t0 is not None and end is not None \
                and end - t0 > _CHUNK_SPAN_S:
            chunks.append(cur)
            cur = []
            t0 = None
        if cur and len(cur) >= _CHUNK_MAX_SEGS:
            chunks.append(cur)
            cur = []
            t0 = None
        if not cur:
            start = seg.get("start")
            t0 = start if start is not None else end
        cur.append(seg)
    if cur:
        chunks.append(cur)
    return chunks


# Glossary extraction (build 248; flipped by build 252):
# the names established so far are identified by the
# capitalised Latin runs in the SOURCE text — since build
# 252 the output writes every name in Burmese script, so
# the source side is where a name's identity is visible.
# Build 278: the extracted entries are no longer injected
# into any prompt (the glossary pinning instruction was
# stripped with the other prompt rules); the extraction
# now serves only the build-265 consistency pass, whose
# candidates are source-side name occurrences.
# Single capitalised words are filtered against common
# sentence-start words; multi-word capitalised sequences
# and ALLCAPS tokens are almost always names or brands.
# The CHOSEN BURMESE FORM for each name is recovered from
# the completed output by elimination (see
# _established_name_entries below), never from the source.
_NAME_MULTI = re.compile(r"[A-Z][A-Za-z'’-]*(?:\s+[A-Z][A-Za-z'’-]*)+")
_NAME_SINGLE = re.compile(r"[A-Z][a-z]{2,}")
_NAME_CAPS = re.compile(r"\b[A-Z]{2,}\b")
_NAME_STOP = {
    "The", "And", "But", "Then", "Now", "This", "That",
    "There", "Here", "What", "Why", "How", "When", "Where",
    "Who", "Yes", "Well", "Just", "Have", "Has", "Had",
    "Will", "Would", "Can", "Could", "Should", "Must",
    "They", "Their", "Them", "Your", "Yours", "His", "Her",
    "Hers", "Our", "Ours", "She", "Him", "You", "Not", "All",
    "One", "Two", "After", "Before", "When", "While", "If",
    "In", "On", "At", "To", "Of", "For", "With", "As", "By",
    "It", "Its", "He", "We", "Me", "My", "Do", "Did", "Was",
    "Were", "Are", "Been", "Being", "From", "Into", "Over",
    "Under", "About", "Again", "Once", "Very", "Too", "So",
    "Oh", "Ah", "No",
}
_GLOSSARY_MAX = 48
_CONTEXT_TAIL = 6
_CONTEXT_MAX_CHARS = 2400


def _glossary_add(found, text):
    """Collect name candidates from one text into `found`
    (an ordered dict used as an ordered set)."""
    if not text:
        return
    for m in _NAME_MULTI.finditer(text):
        found.setdefault(m.group(0).strip(), True)
    for m in _NAME_CAPS.finditer(text):
        found.setdefault(m.group(0), True)
    for m in _NAME_SINGLE.finditer(text):
        w = m.group(0)
        if w not in _NAME_STOP:
            found.setdefault(w, True)


def _name_candidates(text):
    """The set of name candidates in ONE source text (the
    same extraction _glossary_add accumulates job-wide)."""
    found = {}
    _glossary_add(found, text)
    return set(found)


# Build 252: recovering the chosen Burmese form of a name
# from completed output. Burmese tokens are the maximal
# Myanmar-script runs of a rendering; grammatical tokens
# that can never be a transliterated name are stoplisted,
# and the pairing itself is by elimination (see
# _established_name_entries).
_MY_TOKEN = re.compile(r"[\u1000-\u109f]+")
_NAME_FORM_STOP = {
    "သည်", "တယ်", "ပါ", "ကို", "မှာ", "နှင့်", "တဲ့",
    "ရဲ့", "တွေ", "များ", "ဖြစ်", "ရှိ", "သူ", "သူ့",
    "ဒီ", "အဲ", "ဟို", "လို့", "ပြီး", "နေ", "ခဲ့",
    "မယ်", "သော", "တို့", "လည်း", "ပဲ", "မှ",
    "ရင်", "တော့", "ဘူး", "မ", "ခြင်း", "စွာ",
}


def _burmese_tokens(text):
    """The Myanmar-script tokens of one translated line,
    in order (runs of at least two codepoints — a lone
    consonant is a fragment, never a name form)."""
    return [t for t in _MY_TOKEN.findall(text or "")
            if len(t) >= 2]


def _established_name_entries(history, src_names):
    """The names list the next chunk's context used to
    carry (build 252; build 278 removed the injection —
    the function is kept as inert mechanics and nothing
    calls it into a prompt any more): one entry per
    established source name, in the
    order the names first appeared — "Source Name ->
    Burmese form" when the form can be determined, the
    bare source name when it cannot (the story-so-far
    lines and the context instruction then carry it: keep
    the Burmese form already used for it).

    `history` is one (names-in-segment, Burmese tokens of
    its rendering) record per completed segment. A name's
    form is determined by elimination: the tokens present
    in EVERY rendering of a segment containing the name,
    minus every token that appears in a rendering whose
    source does NOT contain the name (ordinary vocabulary
    and other names' forms live there), minus the
    grammatical stoplist, minus forms already claimed by
    an earlier name. Exactly one survivor is a confident
    pair; zero or several survivors stay unpaired rather
    than guess."""
    per_seg = [(names, set(toks)) for names, toks in history]
    entries = []
    claimed = set()
    for name in src_names:
        occ = [toks for names, toks in per_seg if name in names]
        if not occ:
            continue
        cand = set.intersection(*occ) if len(occ) > 1 \
            else set(occ[0])
        for names, toks in per_seg:
            if name not in names:
                cand -= toks
        cand -= _NAME_FORM_STOP
        cand -= claimed
        if len(cand) == 1:
            form = next(iter(cand))
            claimed.add(form)
            entries.append(f"{name} → {form}")
        else:
            entries.append(name)
    return entries


def _chunk_context(done_out):
    """The carry-over block for the next chunk (build 248):
    the story so far as the most recent translated lines
    (source -> the Burmese rendering used). Returns None
    when there is nothing to carry (every prior segment
    empty) — the next chunk then runs context-free, exactly
    like chunk 1.

    Build 278: the established-names list the block used to
    carry (build 252: source name -> the chosen Burmese
    form, with the instruction to reuse that exact form) is
    NO LONGER injected — glossary pinning was one of the
    prompt instructions the owner stripped. The story-so-far
    lines are background data only; the block's header is
    the mechanical guard that keeps the model from
    translating the block itself."""
    tail = [s for s in done_out
            if (s.get("text") or "").strip()][-_CONTEXT_TAIL:]
    if not tail:
        return None
    lines = ["CONTEXT — this video's earlier parts "
             "(background ONLY: do not translate this block "
             "and do not include any of it in your output; "
             "the segments to translate follow it):"]
    lines.append("Story so far — the most recent lines, "
                 "source then the Burmese rendering used:")
    for s in tail:
        lines.append("- " + (s.get("text") or "").strip()
                     + " → "
                     + (s.get("text_my") or "").strip())
    return "\n".join(lines)[:_CONTEXT_MAX_CHARS]


def _merge_counts(dst, src):
    """Merge one chunk's rescue/fill report ({engine: {ok,
    fail, last}}) into the job-level aggregate run_job's
    guard reads for its failure detail."""
    for name, r in (src or {}).items():
        d = dst.setdefault(name, {"ok": 0, "fail": 0, "last": ""})
        d["ok"] = d.get("ok", 0) + (r.get("ok") or 0)
        d["fail"] = d.get("fail", 0) + (r.get("fail") or 0)
        if r.get("last"):
            d["last"] = r["last"]


def _run_one_chunk(chunk, style, admin=False, context=None,
                   prev_pairs=None):
    """ONE chunk's walk + integrity rebuild (build 248,
    extracted verbatim in build 265 so the serial loop and
    the parallel workers share it): returns (out, crep)
    with exactly len(chunk) entries in input order —
    segment integrity is absolute, so if the walk's output
    ever breaks exact count/order against its input, the
    chunk is rebuilt per-segment through the rescue (exact
    by construction) instead of accepting a shifted list,
    and the rebuild is recorded as crep["chunk_rescue"].
    Build 281: before the walk, a block at or over
    _FLOW_MIN_SEGS non-empty segments tries flow-then-align
    first (see the build-281 section above); its record
    rides in crep["flow"] either way, and a failed attempt
    leaves the walk below exactly as build 280 ran it.
    Build 290: the flow attempt works in sub-blocks — a
    chunk only reaches the walk below whole when EVERY
    sub-block failed; a partially carried chunk arrives
    complete with its fallen sub-blocks already walked
    in place (their reports merged from the flow record).
    `prev_pairs` is the previous block's (source,
    translation) tail for the flow preamble — computed by
    the caller from already-completed output, the same
    material the carry-over context comes from."""
    out = None
    crep = {}
    frep = None
    if _CHAIN != "legacy" \
            and sum(1 for s in chunk
                    if (s.get("text") or "").strip()) \
            >= _FLOW_MIN_SEGS:
        out, frep = _flow_block(chunk, style, admin=admin,
                                context=context,
                                prev_pairs=prev_pairs)
    if out is None:
        out, crep = _walk_batch(chunk, style, admin=admin,
                                context=context)
    if frep is not None:
        crep["flow"] = frep
        # Build 290: a partially carried chunk's fallen
        # sub-blocks were walked inside _flow_block;
        # their walk reports ride in the flow record and
        # merge into this chunk's report exactly as a
        # whole-chunk walk's would.
        for sec in ("rescue", "fill", "fill2"):
            fw = (frep.get("fallback_walk")
                  or {}).get(sec)
            if fw:
                _merge_counts(crep.setdefault(sec, {}),
                              fw)
    if len(out) != len(chunk) or any(
            (o.get("text") or "") != (c.get("text") or "")
            or o.get("start") != c.get("start")
            or o.get("end") != c.get("end")
            for o, c in zip(out, chunk)):
        rescue = _Rescue(style, admin=admin, context=context)
        fixed = []
        for seg in chunk:
            if not (seg.get("text") or "").strip():
                fixed.append({**seg, "text_my": "",
                              "provider": "empty"})
            else:
                _my, _prov = rescue.one(seg)
                fixed.append({**seg, "text_my": _my,
                              "provider": _prov})
        crep["chunk_rescue"] = rescue.report
        out = fixed
    return out, crep


def _chunk_entry(ci, offset, chunk, out, crep, context,
                 extra=None):
    """One chunk's translate_report.json entry (build 248
    shape; build 265: `extra` carries the parallel path's
    additive fields — the serial path passes none, so its
    entries keep the old shape exactly)."""
    providers = {}
    for o in out:
        if (o.get("text") or "").strip():
            p = o.get("provider") or ""
            providers[p] = providers.get(p, 0) + 1
    winner = max(providers, key=providers.get) \
        if providers else ""
    entry = {
        "index": ci,
        "seg_from": offset,
        "seg_to": offset + len(chunk),
        "count": len(chunk),
        "start_s": chunk[0].get("start"),
        "end_s": chunk[-1].get("end"),
        "context": bool(context),
        "winner": winner,
        "providers": providers,
        # Build 281: which path produced this block — the
        # flow-then-align steps or the per-segment walk.
        "via": "flow" if (crep.get("flow") or {}).get("ok")
               else "segments",
        "walk": crep,
    }
    if extra:
        entry.update(extra)
    return entry


# --- Build 265: the parallel chunk machinery -----------------

def _parallel_context(ci, chunks, preds, results):
    """The carry-over context for a parallel chunk: the
    serial walk's context (_chunk_context: story-so-far
    pairs — build 278 removed the established-names pins
    it also used to carry) computed over the chunk's
    COMPLETED predecessors only — `preds` is their index
    list in order, `results` maps index -> (out, crep,
    meta) for them; stored outputs are never mutated
    before the merge, so this reads them lock-free. When
    the immediate predecessor (ci - 1) is NOT among them,
    its SOURCE-side tail is appended as a clearly labelled
    source-only block, so the story thread is present even
    while that chunk is still in flight. Returns None when
    there is nothing to carry at all."""
    done_out = []
    for i in preds:
        done_out.extend(results[i][0])
    parts = []
    base = _chunk_context(done_out)
    if base:
        parts.append(base)
    if ci - 1 not in preds:
        tail = [s for s in chunks[ci - 1]
                if (s.get("text") or "").strip()][-_CONTEXT_TAIL:]
        if tail:
            lines = ["Previous lines in the original — the "
                     "part immediately before yours, not yet "
                     "translated when this request was made "
                     "(background ONLY for story flow: do "
                     "not translate this block and do not "
                     "include any of it in your output):"]
            for s in tail:
                lines.append("- " + (s.get("text") or "").strip())
            parts.append("\n".join(lines))
    if not parts:
        return None
    return "\n".join(parts)[:_CONTEXT_MAX_CHARS]


def _glossary_consistency_pass(pairs):
    """Post-merge glossary consistency (build 265) — the
    parallel scheme's guarantee that ONE source name ends
    up in ONE Burmese form in EVERY chunk. `pairs` is the
    full (source_seg, out_seg) list in segment order; the
    out_segs are mutated in place where a form is replaced.

    For each established name (first-appearance order,
    capped at _GLOSSARY_MAX like the context glossary), the
    candidate forms come from the build-252 elimination
    run job-wide: Burmese tokens that appear in a rendering
    of a segment containing the name and in NO rendering of
    a segment without it, minus the grammatical stoplist
    and minus forms already claimed as an earlier name's
    winner (the build-252 claimed-forms rule). Zero or
    one candidate = nothing to reconcile (already
    consistent, or the form cannot be isolated — left
    alone rather than guessed at). A name appearing in
    EVERY segment is skipped outright: with no contrast
    set the elimination cannot isolate its form at all.
    Two or more = parallel chunks rendered the name
    differently before either could pin it: the form used
    by the EARLIEST segment in chunk order wins (the same
    first-wins rule the serial glossary applies), and
    every losing candidate token is replaced by the
    winner — whole-token only, and only inside segments
    whose source contains the name.
    Returns (pins, replaced) for the report.

    Build 278 finding (checked against the owner's prompt
    strip): the candidates here come ONLY from
    _burmese_tokens — maximal Myanmar-script runs — so a
    name the model left in Latin letters is never a
    candidate and is never rewritten by this pass; it only
    harmonises Burmese forms the model itself produced.
    That does not contradict the translation prompt:
    build 280's universal prompt asks for consistent
    names, and this pass only ever harmonises forms the
    model itself produced — it never imposes a form the
    model did not choose — so the pass is unchanged."""
    glossary_found = {}
    for c, _o in pairs:
        _glossary_add(glossary_found, c.get("text"))
    names = list(glossary_found)[:_GLOSSARY_MAX]
    src_names = [_name_candidates(c.get("text"))
                 for c, _o in pairs]
    pins = {}
    replaced = {}
    claimed = set()
    for name in names:
        with_idx = [i for i, ns in enumerate(src_names)
                    if name in ns]
        if not with_idx or len(with_idx) == len(pairs):
            continue
        a = set()
        for i in with_idx:
            a.update(_burmese_tokens(pairs[i][1].get("text_my")))
        b = set()
        for i, ns in enumerate(src_names):
            if name not in ns:
                b.update(_burmese_tokens(pairs[i][1].get("text_my")))
        cand = a - b - _NAME_FORM_STOP - claimed
        if len(cand) < 2:
            continue
        winner = None
        for i in with_idx:
            for t in _burmese_tokens(pairs[i][1].get("text_my")):
                if t in cand:
                    winner = t
                    break
            if winner:
                break
        if winner is None:
            continue
        pins[name] = winner
        claimed.add(winner)
        for loser in sorted(cand - {winner}):
            n = 0
            for i in with_idx:
                o = pairs[i][1]
                if loser in _burmese_tokens(o.get("text_my")):
                    o["text_my"] = _MY_TOKEN.sub(
                        lambda m: winner
                        if m.group(0) == loser else m.group(0),
                        o.get("text_my") or "")
                    n += 1
            if n:
                replaced[loser] = replaced.get(loser, 0) + n
    return pins, replaced


def _run_chunks_parallel(chunks, style, admin=False):
    """Translate every chunk of a multi-chunk job with
    _CHUNK_PARALLEL chunks in flight (build 265). Returns
    (results, pass_info): results maps chunk index ->
    (out, crep, meta) with meta {"secs", "ctx_from",
    "context"}; pass_info is the consistency pass's
    {"pins", "replaced"} record. Chunk 0 runs first, alone
    and context-free — the serial seed. A worker NEVER
    raises: the walk's own failure shapes stay inside its
    chunk, and an unexpected error degrades that chunk
    alone to the rescue rebuild, then to fallback-source
    entries — the merged list is always complete and in
    order, and run_job's guard judges it as before."""
    lock = threading.Lock()
    done = set()
    results = {}

    def run_chunk(ci, context, prev_pairs=None):
        t0 = time.time()
        try:
            out, crep = _run_one_chunk(
                chunks[ci], style, admin=admin, context=context,
                prev_pairs=prev_pairs)
        except quota.QuotaWallError:
            # Build 275: the never-raise contract below exists
            # so one chunk's ordinary failure cannot sink the
            # others — a hard quota wall is job-fatal by
            # definition, so it breaks the contract on purpose
            # and fails the whole job fast with its message.
            raise
        except Exception as e:
            crep = {"parallel_error": str(e)[:120]}
            try:
                rescue = _Rescue(style, admin=admin,
                                 context=context)
                out = []
                for seg in chunks[ci]:
                    if not (seg.get("text") or "").strip():
                        out.append({**seg, "text_my": "",
                                    "provider": "empty"})
                    else:
                        _my, _prov = rescue.one(seg)
                        out.append({**seg, "text_my": _my,
                                    "provider": _prov})
                crep["chunk_rescue"] = rescue.report
            except quota.QuotaWallError:
                raise
            except Exception as e2:
                crep["parallel_error2"] = str(e2)[:120]
                out = []
                for seg in chunks[ci]:
                    if (seg.get("text") or "").strip():
                        out.append({
                            **seg, "text_my": seg.get("text") or "",
                            "provider": "fallback-source "
                                        "(parallel worker failed)"})
                    else:
                        out.append({**seg, "text_my": "",
                                    "provider": "empty"})
        return out, crep, round(time.time() - t0, 3)

    out0, crep0, secs0 = run_chunk(0, None)
    results[0] = (out0, crep0, {"secs": secs0, "ctx_from": [],
                                "context": False})
    done.add(0)

    def worker(ci):
        with lock:
            preds = sorted(i for i in done if i < ci)
            snap = {i: results[i] for i in preds}
        try:
            context = _parallel_context(ci, chunks, preds, snap)
        except Exception:
            context = None
        # Build 281: the flow preamble's previous-part tail
        # comes from the same completed-predecessor snapshot
        # as the context — chunk 0 always completes before
        # any worker starts, so a later chunk's immediate
        # predecessor output is what it usually reads.
        prev_pairs = None
        try:
            done_out = []
            for i in preds:
                done_out.extend(snap[i][0])
            prev_pairs = _prev_pairs(done_out)
        except Exception:
            prev_pairs = None
        out, crep, secs = run_chunk(ci, context,
                                    prev_pairs=prev_pairs)
        with lock:
            results[ci] = (out, crep, {"secs": secs,
                                       "ctx_from": preds,
                                       "context": bool(context)})
            done.add(ci)

    if len(chunks) > 1:
        with ThreadPoolExecutor(
                max_workers=_CHUNK_PARALLEL) as ex:
            list(ex.map(worker, range(1, len(chunks))))
    pairs = []
    for ci, chunk in enumerate(chunks):
        pairs.extend(zip(chunk, results[ci][0]))
    pins, replaced = _glossary_consistency_pass(pairs)
    return results, {"pins": pins, "replaced": replaced}


def _flow_totals(chunk_entries):
    """Build 281: the report's flow aggregate — how many of
    the job's blocks the flow-then-align path carried
    versus how many fell back to the per-segment walk (or
    never qualified for flow). Read from the chunk entries'
    "via" so serial, parallel and single-chunk jobs all
    report the same shape."""
    flow = sum(1 for e in chunk_entries if e.get("via") == "flow")
    return {"blocks": len(chunk_entries), "flow": flow,
            "fallback": len(chunk_entries) - flow}


def translate_segments(workdir, style="subs", admin=False):
    ensure_system_ca()
    workdir = Path(workdir)
    segs = load_segments(workdir / "segments_en.json")
    chunks = _split_chunks(segs)
    single = len(chunks) <= 1
    report = {"rescue": {}, "fill": {}}
    chunk_entries = []
    out_all = []
    offset = 0
    if not single and _CHUNK_PARALLEL > 1:
        # Build 265: bounded-concurrency chunk translation.
        # Assembly is in chunk order and the report merging
        # matches the serial multi-chunk branch exactly; the
        # parallel path only adds its additive fields.
        results, pass_info = _run_chunks_parallel(
            chunks, style, admin=admin)
        report["parallel"] = {"workers": _CHUNK_PARALLEL,
                              "chunks": len(chunks)}
        report["glossary_pass"] = pass_info
        for ci, chunk in enumerate(chunks):
            out, crep, meta = results[ci]
            chunk_entries.append(_chunk_entry(
                ci, offset, chunk, out, crep, meta["context"],
                extra={"secs": meta["secs"], "parallel": True,
                       "ctx_from": meta["ctx_from"]}))
            for sec in ("rescue", "fill", "fill2"):
                if crep.get(sec):
                    _merge_counts(report.setdefault(sec, {}),
                                  crep[sec])
            out_all.extend(out)
            offset += len(chunk)
        report["chunked"] = True
        report["chunks"] = chunk_entries
        report["flow"] = _flow_totals(chunk_entries)
        _write_report(workdir, report)
        save_segments(out_all, workdir / "segments_my.json")
        cue_timing.write_subs_srt(workdir, out_all,
                                  workdir / "subs_my.srt")
        return out_all
    for ci, chunk in enumerate(chunks):
        context = None if ci == 0 else _chunk_context(out_all)
        out, crep = _run_one_chunk(
            chunk, style, admin=admin, context=context,
            prev_pairs=None if ci == 0 else _prev_pairs(out_all))
        chunk_entries.append(_chunk_entry(
            ci, offset, chunk, out, crep, context))
        if single:
            # One chunk = the pre-248 job: the top-level
            # report is exactly the walk's report, as before.
            report.update(crep)
        else:
            for sec in ("rescue", "fill", "fill2"):
                if crep.get(sec):
                    _merge_counts(report.setdefault(sec, {}),
                                  crep[sec])
        out_all.extend(out)
        offset += len(chunk)
    if not single:
        report["chunked"] = True
    report["chunks"] = chunk_entries
    report["flow"] = _flow_totals(chunk_entries)
    _write_report(workdir, report)
    save_segments(out_all, workdir / "segments_my.json")
    cue_timing.write_subs_srt(workdir, out_all,
                              workdir / "subs_my.srt")
    return out_all


if __name__ == "__main__":
    res = translate_segments(Path(sys.argv[1]))
    provs = {}
    for r in res:
        provs[r["provider"]] = provs.get(r["provider"], 0) + 1
    print(f"{len(res)} segments translated, providers: {provs}")
