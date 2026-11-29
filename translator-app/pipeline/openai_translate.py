"""OpenAI translator — FIRST choice when a key is configured.

The owner already holds OpenAI API credit (bought earlier, unused —
seen 2026-11-10), so this engine needs no new purchase: a mini-class
model translates a whole video for roughly $0.002. Same contract as
pipeline/gemini_translate.py: ONE request for ALL segments, the same
mode-aware style prompts (imported, one source), strict validation;
ANY failure raises and the caller falls back (Gemini, then the free
chain).

Key handling (security): read ONLY from env OPENAI_API_KEY or the
git-ignored `.env` in the project root; saved via the app's settings
endpoint behind the admin login; never returned, never logged.

Build 276: the Admin card can head the TRANSLATION walk with
GPT-6 Luna (TRANSLATE_MODEL=luna — see the choice gate below).
The default stays the pre-276 walk byte for byte, and a Luna
404 falls through to gpt-4o-mini like any missing model, so
the choice can never fail a job by itself. Script generation
(generate_text) does NOT follow the choice.

Build 279: two more choices join the same gate — "sol" heads
the walk with GPT-6.1 Sol (same fallthrough + strip-retry
rules as Luna), and "gemini" steers the walk AWAY from this
module entirely: translate_segments routes chunks + rescue
through pipeline.gemini_translate instead (this module's
walk is simply never called under that choice).

Build 281: two sibling entry points join translate_all —
translate_text (the flow step's plain-text translation over
the TRANSLATION walk, unlike generate_text's default walk)
and align_json (the align step's JSON distribution over the
DEFAULT walk only, validated leniently — pieces may be
empty). Both share translate_all's/generate_text's loops,
extracted as _walk_json/_walk_text with their pre-281
behaviour preserved verbatim. See
pipeline/translate_segments.py's build-281 section.
"""
import json
import os
import re
import time
from pathlib import Path

from . import quota, tunnel
from .common import PROJECT_ROOT
from .gemini_translate import (_build_prompt, _extract_json_array,
                               _prompt_for, _validated_align_result,
                               _validated_result)

_API_URL = "https://api.openai.com/v1/chat/completions"


def _models():
    """Configured model first, then the known mini-class names —
    a 404 (model not on this account) moves to the next one."""
    env = (os.environ.get("OPENAI_MODEL") or "").strip()
    out = []
    for m in [env, "gpt-4o-mini", "gpt-4.1-mini"]:
        if m and m not in out:
            out.append(m)
    return out


# --- Build 276: the translation-model choice ----------------
# TRANSLATE_MODEL, read ONCE at import from the process env,
# falling back to the project .env — the exact pattern of
# translate_segments' TRANSLATE_CHAIN gate, so a flip (Admin
# -> the OpenAI card, /api/settings/translate-model) takes
# effect on the next app start, never mid-job. "luna" heads
# the TRANSLATION walk with GPT-6 Luna; anything else (or
# unset) is "current", the pre-276 walk byte for byte.
# generate_text (Recap/Story/Commentary script generation,
# build 269) does NOT follow this choice — it keeps
# _models() exactly; this gate steers translation only.
# Build 279: "sol" (GPT-6.1 Sol head, Luna's rules) and
# "gemini" (translate_segments routes to the Gemini builder;
# see _read_model_choice) join the same gate.

LUNA_MODEL = "gpt-6-luna"
SOL_MODEL = "gpt-6.1-sol"


def _read_model_choice():
    v = (os.environ.get("TRANSLATE_MODEL") or "").strip().lower()
    if not v:
        try:
            env_file = PROJECT_ROOT / ".env"
            if env_file.exists():
                for line in env_file.read_text(
                        encoding="utf-8").splitlines():
                    line = line.strip()
                    if line.startswith("TRANSLATE_MODEL="):
                        v = line.split("=", 1)[1].strip() \
                            .strip('"').strip("'").lower()
                        break
        except Exception:
            v = ""
    return v if v in ("luna", "sol", "gemini") else "current"


_MODEL_CHOICE = _read_model_choice()


def model_choice():
    """The translation-model choice this process booted
    with: "current", "luna", "sol" or "gemini" (surfaced by
    /api/settings/translate-model so the Admin card can
    show what is actually live versus what is saved)."""
    return _MODEL_CHOICE


def translate_models():
    """The model walk for TRANSLATION — translate_all,
    which the batch/chunk walk and the per-segment rescue
    share, so both follow the choice together. "current":
    _models() verbatim (pre-276 behaviour). "luna":
    gpt-6-luna first, then gpt-4o-mini, then gpt-4.1-mini —
    a 404 (model not on this account) falls through to
    gpt-4o-mini exactly like any missing model in the
    existing walk, so a wrong or unavailable Luna id can
    never fail a job by itself. "sol" (build 279): the
    same shape with gpt-6.1-sol at the head. "gemini":
    translate_segments never calls this walk — it routes
    to the Gemini builder — so _models() is returned
    unused, exactly like "current"."""
    if _MODEL_CHOICE in ("luna", "sol"):
        head = LUNA_MODEL if _MODEL_CHOICE == "luna" \
            else SOL_MODEL
        out = []
        for m in [head, "gpt-4o-mini", "gpt-4.1-mini"]:
            if m not in out:
                out.append(m)
        return out
    return _models()


def _unsupported_param(text):
    """Build 276: the request parameter an OpenAI 400 blames
    as unsupported, or None. Narrow by design — only an
    explicit unsupported-parameter complaint counts (the
    error's code or message says so); the name comes from
    error.param, else from the quoted name in the standard
    message shape ("Unsupported parameter: 'temperature'
    is not supported with this model."). Any other 400 is
    an ordinary failure and earns no retry."""
    try:
        err = (json.loads(text or "{}") or {}).get("error") or {}
    except Exception:
        return None
    if not isinstance(err, dict):
        return None
    msg = err.get("message") or ""
    code = (err.get("code") or "").strip()
    if code != "unsupported_parameter" \
            and "unsupported parameter" not in msg.lower():
        return None
    param = (err.get("param") or "").strip()
    if param:
        return param
    m = re.search(r"'([A-Za-z0-9_.]+)'", msg)
    return m.group(1) if m else None


def get_api_key():
    key = (os.environ.get("OPENAI_API_KEY") or "").strip()
    if key:
        return key
    env_file = PROJECT_ROOT / ".env"
    if env_file.exists():
        for line in env_file.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if line.startswith("OPENAI_API_KEY="):
                return line.split("=", 1)[1].strip().strip('"').strip("'")
    return ""


def key_configured():
    return bool(get_api_key())


def _note_error(msg):
    try:
        (PROJECT_ROOT / ".openai_last_error").write_text(
            f"{int(time.time())} {msg}"[:400], encoding="utf-8")
    except Exception:
        pass


def _walk_json(prompt, segments, models, validator):
    """ONE prompt over a model walk, JSON-array replies
    validated by `validator(text_out, segments, "OpenAI")`
    inside the walk (build 163 semantics, shared since build
    281 by translate_all and align_json — the loop below is
    translate_all's pre-281 body verbatim, parameterised):
    a bad-shape reply costs that model only; a 400 naming an
    unsupported parameter earns a GPT-6 head ONE stripped
    retry; a quota wall raises at once (build 275); 401/403
    stop the walk. Raises RuntimeError when no model
    produces a valid reply."""
    import requests

    key = get_api_key()
    if not key:
        raise RuntimeError("no OPENAI_API_KEY configured")
    # Build 189: direct OpenAI is territory-blocked from this
    # server, so when the owner's VPN tunnel is verified up the
    # calls leave through it (per-call `proxies`, nothing global;
    # None — requests' default — whenever the tunnel is down).
    # Build 196: kwargs from the one shared helper, like every
    # Gemini/OpenAI call site.
    body = {"messages": [{"role": "user", "content": prompt}]}
    attempts = []
    last_body = ""

    def _call(payload):
        return requests.post(
            _API_URL, **tunnel.request_kwargs(
                json=payload, timeout=120,
                headers={"Authorization": f"Bearer {key}",
                         "Content-Type": "application/json"}))

    for mdl in models:
        payload = {**body, "model": mdl}
        try:
            resp = _call(payload)
        except Exception as e:  # network-level: next model shape
            attempts.append(f"{mdl}=net:{e}"[:60])
            continue
        if resp.status_code == 400 \
                and mdl in (LUNA_MODEL, SOL_MODEL):
            # Build 276: GPT-6 models are reasoning models and
            # may reject a request parameter outright. On a 400
            # that NAMES the parameter (and only then), retry
            # this model ONCE with that parameter removed —
            # never a blind retry, and never for the mini
            # models, whose path is unchanged. Build 279: the
            # same cover for the Sol head of the walk.
            bad = _unsupported_param(resp.text)
            if bad:
                payload = {k: v for k, v in payload.items()
                           if k != bad}
                try:
                    resp = _call(payload)
                except Exception as e:
                    attempts.append(f"{mdl}=net:{e}"[:60])
                    continue
        if resp.status_code == 200:
            # Build 163: validate inside the walk — a bad-shape
            # reply costs this model only, the next one still runs.
            try:
                text_out = resp.json()["choices"][0][
                    "message"]["content"]
                return validator(text_out, segments, "OpenAI")
            except Exception as e:
                attempts.append(f"{mdl}=badformat:{e}"[:70])
                continue
        # Build 275 (quota fast-fail): insufficient_quota is a
        # hard billing wall — the prepaid balance is gone and
        # no other model on this account will answer either.
        # Raise the wall at once instead of walking the rest.
        wall = quota.wall_message("openai", resp.status_code,
                                  resp.text)
        if wall:
            _note_error("OpenAI quota wall: " + wall)
            raise quota.QuotaWallError(wall)
        attempts.append(f"{mdl}={resp.status_code}")
        last_body = resp.text[:200]
        if resp.status_code in (401, 403):
            break  # bad key / no access — other models won't help
        # 404 (model missing) or anything else: try the next model.
    msg = ("OpenAI failed: " + "; ".join(attempts)
           + f" | last: {last_body}")
    _note_error(msg)
    raise RuntimeError(msg)


def translate_all(segments, style="subs", context=None):
    """segments: list of dicts with 'text'. Returns {index: burmese}.

    context (build 248): optional chunk carry-over block,
    threaded into the shared prompt builder; None keeps the
    pre-248 prompt byte for byte.

    Raises on ANY problem so the caller can fall back."""
    prompt = _build_prompt(style, segments, context)
    return _walk_json(prompt, segments, translate_models(),
                      _validated_result)


def align_json(segments, prompt):
    """Build 281: the ALIGN step's entry — the caller's align
    prompt (numbered source segments + the finished flowing
    translation) over the DEFAULT model walk (_models():
    gpt-4o-mini first — NEVER Luna/Sol, whatever the Admin
    translation choice; alignment is a mechanical
    distribution, paid for at mini rates), replies validated
    by _validated_align_result (exact id set; pieces may be
    empty). Returns {index: piece}. Raises on ANY problem so
    the caller can retry or fall back."""
    return _walk_json(prompt, segments, _models(),
                      _validated_align_result)


def _walk_text(prompt, models, what):
    """ONE prompt over a model walk, plain-prose replies
    (generate_text's pre-281 loop verbatim, parameterised in
    build 281): a 200 with an empty body is a bad-format
    reply and costs that model only; a quota wall raises at
    once (build 275); 401/403 stop the walk. Returns the
    model's raw text. Raises RuntimeError when no model
    answers."""
    import requests

    key = get_api_key()
    if not key:
        raise RuntimeError("no OPENAI_API_KEY configured")
    body = {"messages": [{"role": "user", "content": prompt}]}
    attempts = []
    last_body = ""
    for mdl in models:
        try:
            resp = requests.post(
                _API_URL, **tunnel.request_kwargs(
                    json={**body, "model": mdl}, timeout=120,
                    headers={"Authorization": f"Bearer {key}",
                             "Content-Type": "application/json"}))
        except Exception as e:  # network-level: next model shape
            attempts.append(f"{mdl}=net:{e}"[:60])
            continue
        if resp.status_code == 200:
            try:
                text_out = resp.json()["choices"][0][
                    "message"]["content"]
                if not (text_out or "").strip():
                    raise ValueError("empty generation")
            except Exception as e:
                attempts.append(f"{mdl}=badformat:{e}"[:70])
                continue
            return text_out
        wall = quota.wall_message("openai", resp.status_code,
                                  resp.text)
        if wall:
            _note_error("OpenAI quota wall: " + wall)
            raise quota.QuotaWallError(wall)
        attempts.append(f"{mdl}={resp.status_code}")
        last_body = resp.text[:200]
        if resp.status_code in (401, 403):
            break  # bad key / no access — other models won't help
    msg = (f"OpenAI {what} failed: " + "; ".join(attempts)
           + f" | last: {last_body}")
    _note_error(msg)
    raise RuntimeError(msg)


def generate_text(prompt):
    """Free-form text generation (build 211, for the Recap
    script): ONE chat request with the caller's prompt over the
    SAME model walk + tunnel kwargs as translate_all. Returns
    the model's raw text (prose — no JSON validation). Raises
    on ANY problem so the caller can fall back. Build 281:
    the loop lives in _walk_text now; this entry keeps the
    DEFAULT walk (_models()) exactly — script generation
    does NOT follow the translation-model choice."""
    return _walk_text(prompt, _models(), "generation")


def translate_text(prompt):
    """Build 281: PLAIN-TEXT translation — the flow step's
    entry point. ONE chat request with the caller's
    fully-built prompt (the universal prompt + target line +
    the block's joined source text) over the TRANSLATION
    model walk (translate_models() — Luna/Sol head it when
    chosen; generate_text deliberately keeps _models()
    instead). Returns the model's reply, stripped. Raises
    on ANY problem so the caller can fall back to the
    per-segment path."""
    return _walk_text(prompt, translate_models(),
                      "translation").strip()


if __name__ == "__main__":
    print("openai key configured:", key_configured(),
          "| models:", _models(),
          "| translate walk:", translate_models())
