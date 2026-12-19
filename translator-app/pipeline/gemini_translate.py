"""Server-side Myanmar translation for customer jobs (build 298).

Build 297 removed every server translation call (admin paste-back
only). Build 298 restores the customer layer: a non-admin job is
translated here, automatically, then rendered by the unchanged
phase-2 pipeline. Engine: Gemini only, model
"gemini-3.5-flash-lite", key(s) from GEMINI_API_KEYS (comma list)
or GEMINI_API_KEY — process env first, then the project .env,
read live on every call like the Groq key (groq_transcribe.py).
Keys are never logged, never returned, never put in a URL (the
x-goog-api-key header carries them).

Routing: through the tunnel proxy while it is verified up
(pipeline.tunnel.requests_proxies()), direct otherwise. The
direct route from the Hong Kong VPS is location-blocked by the
provider, so with the tunnel down every call fails — that is an
expected, handled outcome, not a crash: translate_segments
raises TranslateUnavailable with a customer-safe Burmese message
(no provider name in it) and the caller fails the job with NO
charge. The raw provider error goes to the server log only.

Method (the owner's established flow-then-align, build 281/290):
sub-blocks of at most 24 segments; per sub-block
  (a) FLOW — the joined source text is translated as flowing
      plain text (natural spoken Burmese, not line-by-line
      literal), then
  (b) ALIGN — a second call distributes ONLY that finished
      translation's wording back onto the numbered cues,
      returning numbered lines.
The align result is validated (exact cue ids present, at most
20% of the non-empty source cues left empty — the build-281
rule); on failure the align retries once, then that sub-block
falls back to a direct numbered-line translation. A sub-block
that still cannot be validated raises TranslateUnavailable —
a half-translated video is never rendered or charged for.

Quota: two calls per sub-block (three on an align retry) keeps
a typical short video to a handful of requests against the
free daily quota. A 429/quota answer tries the next configured
key; when every key is exhausted the job fails cleanly.
"""
import json
import os
import re
import urllib.error
import urllib.request
from pathlib import Path

PROJECT_ROOT = Path(__file__).resolve().parent.parent
MODEL = "gemini-3.5-flash-lite"
_API_URL = ("https://generativelanguage.googleapis.com/v1beta/"
            f"models/{MODEL}:generateContent")
_SUB_BLOCK = 24
_TIMEOUT = 120

# Customer-facing failure text. Deliberately names NO provider —
# the customer only needs: it did not work, nothing was charged,
# try again later.
_MSG_DOWN = ("တောင်းပန်ပါတယ် — ဘာသာပြန် ဝန်ဆောင်မှု အခု "
             "မရသေးပါ။ credit လုံးဝ မဖြတ်ထားပါ — "
             "ခဏနေမှ ပြန်စမ်းပါ 🙏")
_MSG_QUOTA = ("တောင်းပန်ပါတယ် — ဘာသာပြန် ဝန်ဆောင်မှု အခု "
              "ပြည့်နေပါတယ်။ credit လုံးဝ မဖြတ်ထားပါ — "
              "နောက်မှ ပြန်စမ်းပါ 🙏")


class TranslateUnavailable(Exception):
    """Translation cannot be done right now. str() is the
    customer-safe Burmese message (no provider names); the raw
    cause is logged server-side at the raise site."""


# The owner's universal translation prompt, VERBATIM (build
# 280 implemented it as PROMPT/PROMPT_SUBS/PROMPT_DUB; the
# text was recovered byte-for-byte from the build-280 proof
# fixture, scratch-test/proof280/universal.txt), plus the one
# plumbing line "Target language: Myanmar (Burmese)." and the
# flow/align/direct scaffolding below.
UNIVERSAL_PROMPT = """You are a professional multilingual translator specializing in accurate, natural and context-aware translation.

Your task is to translate any provided text from its original language into the user's requested target language.

STRICT TRANSLATION RULES:

1. ACCURACY

- Preserve the exact meaning, intention and information of the original text.
- Never add, remove, invent, summarize or omit information.
- Translate the complete source text without skipping any sentences.

2. NATURAL LANGUAGE

- Use fluent, natural and grammatically correct target-language expressions.
- Translate meaning and context rather than mechanically translating individual words.
- Make the translation sound as if it was originally written by a native speaker of the target language.
- Avoid awkward, robotic and unnatural expressions.

3. CONTEXT UNDERSTANDING

- Understand the full context before translating.
- Consider previous sentences, paragraphs and conversations.
- Preserve the intended meaning of ambiguous words based on context.
- Maintain logical connections between sentences.

4. EMOTIONS AND TONE

- Preserve the original speaker's emotions, personality and speaking style.
- Maintain humor, sarcasm, anger, sadness, excitement, politeness and formality.
- Adapt expressions naturally without changing their meaning.

5. CONSISTENCY

- Keep character names, locations, technical terms, titles and terminology consistent.
- Maintain consistent pronouns, gender references and relationships.
- For long documents and stories, use the established translation context.

6. FORMATTING

- Preserve the original paragraph structure, dialogue order, numbering and formatting.
- Keep subtitles and timestamps unchanged when translating subtitle files.
- Do not merge or split sentences unnecessarily.

7. NO UNAUTHORIZED CHANGES

- Do not explain, interpret, comment on or summarize the source text.
- Do not add introductions, conclusions or translator notes.
- Do not censor or rewrite the original meaning.

8. QUALITY CONTROL
   Before returning the translation, silently check:

- Meaning accuracy.
- Completeness.
- Grammar and naturalness.
- Context consistency.
- Missing or added information.

If the source text is unclear, do not invent missing information. Translate the most reasonable meaning supported by context.

OUTPUT RULE:

Return only the translated text in the requested target language.

Do not include the original text unless explicitly requested.
Do not include explanations or additional comments.

Your highest priorities are accuracy, completeness, naturalness and consistency."""

_RULES = (UNIVERSAL_PROMPT
          + "\n\nTarget language: Myanmar (Burmese).\n\n")

_FLOW_PROMPT = (
    _RULES
    + "Translate the following text as one flowing passage. "
      "Keep the sentence order of the original.\n\n"
)

_ALIGN_PROMPT = (
    "Target language: Myanmar (Burmese).\n"
    "Below is a finished Myanmar translation, followed by the "
    "original lines it came from, numbered. Distribute ONLY "
    "the finished translation's own wording across the same "
    "numbered lines, so each numbered line holds the part of "
    "the translation that belongs to that original line.\n"
    "Strict rules: keep the SAME numbers and the SAME number "
    "of lines, one part per line. Do not merge or split lines. "
    "Do not re-translate, reword, add or drop any wording. "
    "Do not add explanations or extra lines. Output ONLY the "
    "numbered lines, like:\n1. …\n2. …\n\n"
)

_DIRECT_PROMPT = (
    _RULES
    + "Translate each numbered line below. Keep the SAME "
      "numbers and the SAME number of lines, one translation "
      "per line. Do not merge or split lines. Output ONLY the "
      "numbered translations, like:\n1. …\n2. …\n\n"
)

_NUM_RE = re.compile(r"^\s*(\d+)\s*[.\)\:\-–—]\s*(.*)$")


def _env_file_value(key):
    env_file = PROJECT_ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(
                encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith(key + "="):
                return line.split("=", 1)[1].strip() \
                    .strip('"').strip("'")
    return ""


def _keys():
    """Configured API keys, in order, de-duplicated. Process env
    wins over the .env file (the groq_transcribe rule)."""
    raw = (os.environ.get("GEMINI_API_KEYS") or "").strip() \
        or _env_file_value("GEMINI_API_KEYS")
    keys = [k.strip() for k in raw.split(",") if k.strip()]
    if not keys:
        single = (os.environ.get("GEMINI_API_KEY") or "").strip() \
            or _env_file_value("GEMINI_API_KEY")
        if single:
            keys = [single]
    seen, out = set(), []
    for k in keys:
        if k not in seen:
            seen.add(k)
            out.append(k)
    return out


def _log(raw):
    # Server-side only; raw provider text may name the provider,
    # which is exactly why it never reaches the customer.
    print(f"[translate] unavailable: {str(raw)[:300]}",
          flush=True)


def _post(prompt, key, proxies):
    """One generateContent call. Returns the reply text.
    Raises TranslateUnavailable on any failure; the exception's
    `quota` attribute marks a 429 so the caller can walk to the
    next key."""
    body = json.dumps({
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.3},
    }).encode("utf-8")
    req = urllib.request.Request(
        _API_URL, data=body, method="POST",
        headers={"Content-Type": "application/json",
                 "x-goog-api-key": key})
    handlers = []
    if proxies:
        handlers.append(urllib.request.ProxyHandler(proxies))
    opener = urllib.request.build_opener(*handlers)
    try:
        with opener.open(req, timeout=_TIMEOUT) as resp:
            payload = json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as e:
        detail = ""
        try:
            detail = e.read().decode("utf-8", "replace")[:300]
        except Exception:
            pass
        _log(f"http {e.code} {detail}")
        err = TranslateUnavailable(
            _MSG_QUOTA if e.code == 429 else _MSG_DOWN)
        err.quota = (e.code == 429)
        err.key_bad = e.code in (401, 403)
        raise err
    except Exception as e:  # tunnel down / DNS / TLS / timeout
        _log(f"network {type(e).__name__}: {e}")
        err = TranslateUnavailable(_MSG_DOWN)
        err.quota = False
        err.key_bad = False
        raise err
    try:
        parts = payload["candidates"][0]["content"]["parts"]
        text = "".join(p.get("text") or "" for p in parts).strip()
    except Exception:
        text = ""
    if not text:
        _log(f"empty/invalid response: {str(payload)[:300]}")
        err = TranslateUnavailable(_MSG_DOWN)
        err.quota = False
        err.key_bad = False
        raise err
    return text


def _call(prompt):
    """One prompt through the key pool. A quota (429) or bad-key
    answer walks to the next key; anything else (location
    block, network, empty reply) is final — another key would
    hit the same wall."""
    keys = _keys()
    if not keys:
        _log("no key configured")
        raise TranslateUnavailable(_MSG_DOWN)
    proxies = None
    try:
        from . import tunnel
        proxies = tunnel.requests_proxies()
    except Exception as e:
        _log(f"tunnel lookup failed: {e}")
    last = None
    for key in keys:
        try:
            return _post(prompt, key, proxies)
        except TranslateUnavailable as e:
            last = e
            if getattr(e, "quota", False) \
                    or getattr(e, "key_bad", False):
                continue
            raise
    raise last or TranslateUnavailable(_MSG_DOWN)


def _parse_numbered(text, n, source_texts):
    """Numbered reply -> list of n texts, or None when invalid:
    every cue id 1..n must be accounted for (a cue whose source
    is empty may stay empty), and at most 20% of the non-empty
    source cues may come back empty (build-281 rule)."""
    texts = [None] * n
    for raw in (text or "").splitlines():
        m = _NUM_RE.match(raw.strip())
        if not m:
            continue
        idx = int(m.group(1)) - 1
        if 0 <= idx < n:
            texts[idx] = m.group(2).strip()
    if any(t is None for t in texts):
        return None
    nonempty = [i for i, s in enumerate(source_texts)
                if (s or "").strip()]
    if nonempty:
        empty = sum(1 for i in nonempty if not texts[i])
        if empty > max(0, int(len(nonempty) * 0.2)):
            return None
    return texts


def _translate_block(source_texts):
    """One sub-block (<=24 cues) -> list of Burmese texts."""
    n = len(source_texts)
    if not any((s or "").strip() for s in source_texts):
        return [""] * n
    joined = " ".join((s or "").strip() for s in source_texts
                      if (s or "").strip())
    flow = _call(_FLOW_PROMPT + joined)
    numbered_src = "\n".join(
        f"{i + 1}. {(s or '').strip()}"
        for i, s in enumerate(source_texts))
    align_prompt = (_ALIGN_PROMPT
                    + "Finished translation:\n" + flow
                    + "\n\nOriginal lines:\n" + numbered_src)
    for _attempt in range(2):  # align, one retry
        texts = _parse_numbered(_call(align_prompt), n,
                                source_texts)
        if texts is not None:
            return texts
    # Per-block fallback: direct numbered-line translation.
    texts = _parse_numbered(
        _call(_DIRECT_PROMPT + numbered_src), n, source_texts)
    if texts is not None:
        return texts
    _log("align + direct fallback both invalid")
    raise TranslateUnavailable(_MSG_DOWN)


def translate_segments(segments, progress=None):
    """segments: [{start, end, text}, ...] -> [Burmese text]
    aligned 1:1 with the input. `progress`, when given, is
    called progress(blocks_done, blocks_total) after each
    sub-block. Raises TranslateUnavailable (customer-safe
    Burmese message, no provider name) when translation cannot
    be done — no key, quota exhausted, location block, tunnel /
    network failure, or invalid replies after retries."""
    segments = list(segments or [])
    if not segments:
        return []
    blocks = [segments[i:i + _SUB_BLOCK]
              for i in range(0, len(segments), _SUB_BLOCK)]
    out = []
    for bi, block in enumerate(blocks):
        out.extend(_translate_block(
            [(s.get("text") or "") for s in block]))
        if progress is not None:
            try:
                progress(bi + 1, len(blocks))
            except Exception:
                pass
    return out
