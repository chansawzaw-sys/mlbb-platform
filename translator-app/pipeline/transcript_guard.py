"""Transcript-quality guard — build 293.

The incident (job d671e7a290dd, 2026-12-02): Groq's
whisper-large-v3 auto-detected the language of a CHINESE
drama as "Burmese", and the transcript came back as garbage —
romanized junk ("Nhaa Dweep Pannwee Tewwee Laa Dian Bilaa"),
Latin + CJK + Thai fragments mixed in one transcript, the same
phrases repeated. Commentary/Story/Recap modes have no
transcript guard, so the script generator wrote fluent-but-
meaningless Burmese commentary from that garbage and the job
finished "done" (charged). The fix has two halves, both in
pipeline/transcribe.py:

  1. ASSESS every Whisper transcript (Groq AND the local
     faster-whisper fallback) with assess_transcript() below.
  2. RETRY once with an explicit language guessed from the
     dominant script (guess_language()); if the retry is clean,
     use it. If still garbage, fail LOUDLY with
     TranscriptGarbageError — the same pattern as
     quota.QuotaWallError: the message IS the polite Burmese
     customer error, _fail surfaces it verbatim, _finish (the
     only charge point) never runs, so zero credits are
     charged. Forcing the language was PROVEN on the incident
     audio: the same file re-transcribed with language='zh'
     returned 76 segments of coherent Chinese.

Signals (each worth 1 point; garbage at >= 2 points, or >= 1
when no word timestamps exist — see below):

  * latin_single_words: >= 10% of word-timestamp words are a
    single ASCII letter. Real speech almost never does this
    ("a" + "I" are ~3% of English words; Chinese words are
    CJK, not Latin letters). Incident fixture: 23%.
  * romanized_fragments: >= 60% of words are <= 2 characters
    long AND Latin letters are >= 50% of all letter
    characters. Catches Whisper spelling foreign speech out
    in Latin fragments. The Latin-share half is load-bearing:
    clean Chinese transcripts are 96% <= 2-char words too —
    but their letters are CJK, so they do NOT fire.
  * script_mix: >= 3 letter scripts each >= 3% of letter
    characters. A real transcript is 1 script (2 at most,
    e.g. Chinese + a few English words). Incident fixture:
    Latin 82% + Thai 8% + CJK 6%. Punctuation/digits are NOT
    counted as a script.
  * empty_segments: >= 20% of segments are near-empty (< 2
    characters). Catches degenerate transcripts.

Why the repeat signal is NOT scored: the spec asked for a
repeated-phrase rate, and it was measured — then REJECTED on
evidence. The incident's garbage transcript repeats a phrase
at most 3x (dup rate 5.4%), while the CLEAN forced-zh
re-transcription of the SAME video repeats a phrase 5x (dup
rate 14.5%): real drama dialogue repeats legitimately, so
repeats cannot tell garbage from clean here. The rate is
still recorded in stats (repeat_dup_frac / repeat_max) for
diagnosis, but it never contributes to the score.

Word timestamps: signals 1-2 need them (Groq always returns
them; the local path usually does not). Without words only
the segment-level signals run, so the bar drops to 1 point —
a 3-script mix alone is strong enough evidence on its own,
and a clean transcript scores 0 either way.

Thresholds were set from the real fixtures, not guessed:
incident garbage (garbage-transcript-fixture/), clean Chinese
(clean-zh-fixture/, the forced-zh re-transcription of the
same audio), clean English (engine-ab 765b8fa3a545, 47
segments), synthetic clean Burmese. See proof293.
"""
import re
from collections import Counter

# --- thresholds (see the module docstring for the evidence) ---
_LATIN_SINGLE_MIN_WORDS = 20   # need enough words for a rate
_LATIN_SINGLE_MAX = 0.10       # >= 10% single ASCII-letter words
_ROMANIZED_SHORT_MAX = 0.60    # >= 60% of words <= 2 chars long
_ROMANIZED_LATIN_MIN = 0.50    # ... and Latin >= 50% of letters
_SCRIPT_MIX_MIN = 3            # >= 3 letter scripts ...
_SCRIPT_SHARE_MIN = 0.03       # ... each >= 3% of letters
_EMPTY_MAX = 0.20              # >= 20% near-empty segments
_SCORE_MIN_WITH_WORDS = 2
_SCORE_MIN_WITHOUT_WORDS = 1

_TRANSCRIPT_GARBAGE_MSG = (
    "🙏 တောင်းပန်ပါတယ် — ဗီဒီယိုထဲက အသံကို သေချာ နားမလည်လိုက်ပါဘူး။ "
    "အသံ မရှင်းတာ၊ သီချင်းသံ များတာ ဒါမှမဟုတ် ဘာသာစကား ရောနေတာကြောင့် "
    "ဖြစ်နိုင်ပါတယ်။ တခြား ဗီဒီယို စမ်းကြည့်ပါ (credit လုံးဝ မဖြတ်ပါ)")


class TranscriptGarbageError(RuntimeError):
    """The transcript is unusable garbage (build 293). The
    message IS the customer-facing Burmese error — the same
    convention as quota.QuotaWallError: app._fail surfaces
    str(e) verbatim, the job ends in "error", and _finish (the
    only charge point) never runs, so the failure costs zero
    credits. No provider or technical detail reaches the
    customer; the diagnosis goes to transcribe_report.json
    and the server log."""

    def __init__(self, message=None):
        super().__init__(message or _TRANSCRIPT_GARBAGE_MSG)


def _script_of(ch):
    """The letter script of one character, or None for digits,
    punctuation and spaces (those are not a script)."""
    o = ord(ch)
    if 0x4E00 <= o <= 0x9FFF or 0x3400 <= o <= 0x4DBF:
        return "CJK"
    if 0x0E00 <= o <= 0x0E7F:
        return "Thai"
    if 0x1000 <= o <= 0x109F:
        return "Myanmar"
    if 0xAC00 <= o <= 0xD7AF or 0x1100 <= o <= 0x11FF:
        return "Hangul"
    if 0x0400 <= o <= 0x04FF:
        return "Cyrillic"
    if ch.isascii() and ch.isalpha():
        return "Latin"
    return None


def _letter_script_counts(segments):
    """(Counter of letter scripts, total letter chars) over
    all segment texts."""
    counts = Counter()
    total = 0
    for s in segments or []:
        for ch in (s.get("text") or ""):
            sc = _script_of(ch)
            if sc:
                counts[sc] += 1
                total += 1
    return counts, total


def _norm_text(text):
    return re.sub(r"\s+", " ", (text or "").strip().lower()
                  ).strip(".,!?-–—")


def assess_transcript(segments, words=None):
    """Score a Whisper transcript for garbage.

    segments: [{start, end, text}]; words: [{start, end,
    word}] or None (the local path usually has no word
    timestamps — the word-level signals are then skipped and
    the bar drops to 1 point). Returns {"garbage": bool,
    "score": int, "reasons": [str], "stats": {...}} — pure,
    no I/O, safe to call on any transcript shape (missing /
    empty inputs score 0, never raise)."""
    segments = list(segments or [])
    words = list(words or [])
    reasons = []
    stats = {"segments": len(segments), "words": len(words)}
    score = 0
    word_signals = False

    # --- word-level signals (need word timestamps) ---
    if len(words) >= _LATIN_SINGLE_MIN_WORDS:
        toks = [(w.get("word") or "").strip() for w in words]
        toks = [t for t in toks if t]
        if toks:
            word_signals = True
            latin_single = sum(
                1 for t in toks
                if len(t) == 1 and t.isascii() and t.isalpha()
            ) / len(toks)
            stats["latin_single_frac"] = round(latin_single, 3)
            if latin_single >= _LATIN_SINGLE_MAX:
                score += 1
                reasons.append(
                    f"latin_single_words {latin_single:.0%}")
            short_frac = sum(1 for t in toks if len(t) <= 2) \
                / len(toks)
            stats["short_word_frac"] = round(short_frac, 3)
            counts, total = _letter_script_counts(segments)
            latin_share = counts.get("Latin", 0) / total \
                if total else 0.0
            stats["latin_share"] = round(latin_share, 3)
            if short_frac >= _ROMANIZED_SHORT_MAX \
                    and latin_share >= _ROMANIZED_LATIN_MIN:
                score += 1
                reasons.append(
                    f"romanized_fragments short={short_frac:.0%} "
                    f"latin={latin_share:.0%}")

    # --- segment-level signals (always available) ---
    counts, total = _letter_script_counts(segments)
    stats["scripts"] = dict(counts)
    if total:
        mixed = [sc for sc, n in counts.items()
                 if n / total >= _SCRIPT_SHARE_MIN]
        stats["scripts_over_3pct"] = sorted(mixed)
        if len(mixed) >= _SCRIPT_MIX_MIN:
            score += 1
            reasons.append(
                f"script_mix {','.join(sorted(mixed))}")
    if segments:
        empty = sum(1 for s in segments
                    if len((s.get("text") or "").strip()) < 2)
        stats["empty_frac"] = round(empty / len(segments), 3)
        if empty / len(segments) >= _EMPTY_MAX:
            score += 1
            reasons.append(
                f"empty_segments {empty / len(segments):.0%}")

    # --- repeat rate: measured for diagnosis, NEVER scored ---
    # (see the module docstring: clean drama dialogue repeats
    # more than the incident garbage does).
    texts = [_norm_text(s.get("text")) for s in segments]
    texts = [t for t in texts if len(t) >= 4]
    if texts:
        c = Counter(texts)
        dup_extra = sum(v - 1 for v in c.values() if v > 1)
        stats["repeat_dup_frac"] = round(
            dup_extra / max(len(segments), 1), 3)
        stats["repeat_max"] = max(c.values())

    bar = _SCORE_MIN_WITH_WORDS if word_signals \
        else _SCORE_MIN_WITHOUT_WORDS
    return {"garbage": score >= bar, "score": score,
            "reasons": reasons, "stats": stats}


def guess_language(segments, words=None):
    """Guess the transcript's real language from its dominant
    script, for the one forced-language retry. CJK present in
    any substance (>= 30 chars or >= 20% of letters) means
    Chinese even when romanized junk dominates the text — the
    incident transcript is 82% Latin but still carries 108
    CJK characters, and forcing 'zh' fixed it. Returns a
    Whisper language code ('zh' / 'ko' / 'my' / 'ru' / 'en')
    or "" when nothing can be guessed."""
    counts, total = _letter_script_counts(segments)
    if total == 0:
        return ""
    for script, code in (("CJK", "zh"), ("Hangul", "ko"),
                         ("Myanmar", "my"), ("Cyrillic", "ru")):
        n = counts.get(script, 0)
        if n >= 30 or (total and n / total >= 0.20):
            return code
    if counts.get("Latin", 0) / total >= 0.50:
        return "en"
    return ""
