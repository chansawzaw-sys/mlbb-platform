"""Paste-back translation I/O — the Admin-only manual mode (build 294).

Ported from the local version's proven localdub/translate_io.py
(the Burma Cat workflow): the server transcribes, the admin
translates in an AI chat, and pastes the Burmese back here.
NO translation API call happens anywhere in this mode.

1. build_prompt(): the transcribed segments as a numbered-block
   prompt the admin copies into ChatGPT / Gemini / Muse and gets
   Burmese back from.
2. parse_pasteback(): the pasted Burmese mapped back onto the
   segments by number. Tolerates "1. text", "1) text", "1: text",
   "1 - text" and bare lines in order. Blank lines are ignored.
3. parse_srt(): a .srt file's cues mapped onto segments by maximum
   time overlap (falls back to order when times do not overlap).
4. segments_to_my(): the parsed texts joined onto the source
   segments as the segments_my.json the dub phase 2 renders.

Warnings are Burmese: they ride the admin paste-back panel.
"""
import re

NUM_RE = re.compile(r"^\s*(\d+)\s*[.\)\:\-–—]\s*(.*)$")
SRT_TIME_RE = re.compile(
    r"(\d+):(\d+):(\d+)[,\.](\d+)\s*-->\s*"
    r"(\d+):(\d+):(\d+)[,\.](\d+)")


def build_prompt(segments):
    """Numbered-block prompt for the chat app."""
    lines = [
        "Translate each numbered line below from English into "
        "Myanmar (Burmese).",
        "Rules: keep the SAME numbers and the SAME number of lines, "
        "one translation per line. Do not merge or split lines. "
        "Do not add explanations, titles or extra lines. "
        "Output ONLY the numbered translations.",
        "",
    ]
    for i, s in enumerate(segments, 1):
        lines.append(f"{i}. {(s.get('text') or '').strip()}")
    return "\n".join(lines) + "\n"


def parse_pasteback(text, n_segments):
    """Map pasted Burmese back onto `n_segments` segments.

    Returns (texts, warnings): texts is a list of n strings
    ("" where a segment got no translation)."""
    texts = [""] * n_segments
    warnings = []
    seen = set()
    next_free = 0
    for raw in (text or "").splitlines():
        line = raw.strip()
        if not line:
            continue
        m = NUM_RE.match(line)
        if m:
            idx = int(m.group(1)) - 1
            body = m.group(2).strip()
            if 0 <= idx < n_segments:
                if idx in seen:
                    warnings.append(f"အပိုင်း {idx + 1} နှစ်ခါ "
                                    f"ပါလာတယ် — နောက်ဆုံးဟာပဲ "
                                    f"ယူထားတယ်။")
                seen.add(idx)
                texts[idx] = body
            else:
                warnings.append(f"အပိုင်း {idx + 1} က 1–"
                                f"{n_segments} အပြင်မှာ ရှိတယ် — "
                                f"ချန်ထားတယ်။")
            continue
        # Bare line: assign to the next segment without a translation.
        while next_free < n_segments and texts[next_free]:
            next_free += 1
        if next_free < n_segments:
            texts[next_free] = line
            seen.add(next_free)
            next_free += 1
        else:
            warnings.append("နံပါတ်မပါတဲ့ အပိုစာကြောင်း "
                            f"ချန်ထားတယ်: {line[:40]}")
    missing = [i + 1 for i, t in enumerate(texts) if not t]
    if missing:
        warnings.append("ဘာသာပြန် မရသေးတဲ့ အပိုင်း: "
                        + ", ".join(map(str, missing)) + "။")
    return texts, warnings


def _srt_seconds(h, m, s, ms):
    return int(h) * 3600 + int(m) * 60 + int(s) + int(ms) / 1000.0


def parse_srt_cues(text):
    """Parse .srt text into [(start, end, text)] cues."""
    cues = []
    blocks = re.split(r"\n\s*\n", (text or "").strip())
    for block in blocks:
        lines = [ln.strip() for ln in block.strip().splitlines()
                 if ln.strip()]
        if not lines:
            continue
        ti = 0
        if lines and lines[0].isdigit():
            ti = 1
        if len(lines) <= ti:
            continue
        m = SRT_TIME_RE.match(lines[ti])
        if not m:
            continue
        start = _srt_seconds(*m.groups()[:4])
        end = _srt_seconds(*m.groups()[4:])
        body = " ".join(lines[ti + 1:])
        cues.append((start, end, body))
    return cues


def parse_srt(text, segments):
    """Map .srt cues onto segments by maximum time overlap.

    Returns (texts, warnings) in the same shape as parse_pasteback."""
    n = len(segments)
    texts = [""] * n
    warnings = []
    cues = parse_srt_cues(text)
    if not cues:
        return texts, [".srt ဖိုင်ထဲမှာ စာသား မတွေ့ပါ။"]
    for i, seg in enumerate(segments):
        s, e = float(seg["start"]), float(seg["end"])
        best, best_ov = None, 0.0
        for cs, ce, body in cues:
            ov = min(e, ce) - max(s, cs)
            if ov > best_ov:
                best, best_ov = body, ov
        if best is not None and best_ov > 0:
            texts[i] = best
        else:
            # No overlapping cue: fall back to order.
            if i < len(cues):
                texts[i] = cues[i][2]
    missing = [i + 1 for i, t in enumerate(texts) if not t]
    if missing:
        warnings.append("ဘာသာပြန် မရသေးတဲ့ အပိုင်း: "
                        + ", ".join(map(str, missing)) + "။")
    return texts, warnings


def segments_to_my(segments_en, texts):
    """Join parsed Burmese texts onto the source segments as the
    segments_my.json the dub phase 2 renders (text + text_my)."""
    out = []
    for seg, text_my in zip(segments_en, texts):
        out.append({"start": seg.get("start"), "end": seg.get("end"),
                    "text": seg.get("text", ""),
                    "text_my": (text_my or "").strip()})
    return out
