"""SRT direct dub — the Admin-only no-transcription mode (build 296).

Owner order 2026-12-04: video + Myanmar .srt in, timing-aligned
Thiha dub + render out, with NO transcription step. The existing
paste-back mode (build 294) forces a Groq transcription first —
slow for a 2-hour video, eats the hourly Groq quota, and risks
language mis-detection (build 293's guard exists because Whisper
mis-detected a Chinese drama as Burmese). This mode skips it:
the SRT's own cues ARE the segments.

1. srt_to_segments(): the .srt text parsed (reusing the proven
   pasteback.parse_srt_cues) into segments_my.json-shaped
   segments — one segment per usable cue, text in "text" AND
   "text_my" (there is no source language here; the SRT is
   already the Myanmar translation). Cues with end <= start
   and cues with no text are skipped and counted; an SRT with
   zero usable cues is an error, never a job.
2. write_srtdub_files(): segments_my.json + cues_my.json (one
   cue per segment, so retime's validated_cues keeps the SRT's
   own windows — the dub for a segment starts at its SRT cue
   start) + subs_my.srt (written from the segments, since
   there is no words.json; cue_timing.write_subs_srt falls
   back to exactly that).

No transcription call and no translation API call anywhere in
this flow — the phase-2 worker (TTS -> retime -> burn) reads
only these files, exactly as it does for a reviewed paste-back
job. Admin jobs are never charged, so this mode is zero-charge.
"""
from pathlib import Path

from pipeline import cue_timing
from pipeline import pasteback as pb_mod
from pipeline.common import load_segments, save_segments

MAX_SRT_BYTES = 5 * 1024 * 1024


def srt_to_segments(text):
    """Parse .srt text into segments_my-shaped segments.

    Returns (segments, skipped, error): segments is a list of
    {"start", "end", "text", "text_my"}; skipped counts the
    cues dropped (end <= start, or empty text); error is a
    polite Burmese string when nothing usable was found, else
    None."""
    cues = pb_mod.parse_srt_cues(text or "")
    if not cues:
        return [], 0, "SRT ဖိုင်ထဲမှာ စာသား မတွေ့ပါ — .srt ဖိုင် အမှန် ပြန်တင်ပါ။"
    segments = []
    skipped = 0
    for start, end, body in cues:
        body = (body or "").strip()
        if not body or end <= start:
            skipped += 1
            continue
        segments.append({"start": float(start), "end": float(end),
                         "text": body, "text_my": body})
    if not segments:
        return [], skipped, ("SRT ထဲက စာကြောင်းတွေ သုံးလို့ မရပါ — "
                             "အချိန် မှားနေတဲ့ စာကြောင်းတွေပဲ ပါပါတယ်။")
    return segments, skipped, None


def write_srtdub_files(workdir, segments):
    """segments_my.json + cues_my.json + subs_my.srt for a
    direct-dub job. The cues carry each segment's index under
    "seg" (the shape cue_timing.load_cues expects) so retime
    validates them and plans the dub on the SRT's own windows."""
    workdir = Path(workdir)
    save_segments(segments, workdir / "segments_my.json")
    cues = [{"start": s["start"], "end": s["end"],
             "text_my": s["text_my"], "seg": i}
            for i, s in enumerate(segments)]
    save_segments(cues, workdir / "cues_my.json")
    cue_timing.write_subs_srt(workdir, segments,
                              workdir / "subs_my.srt")
    return len(segments)


def load_srtdub_segments(workdir):
    """The persisted segments, or None."""
    return load_segments(Path(workdir) / "segments_my.json")
