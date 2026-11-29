"""Hard quota / billing walls (build 275): one classifier for
every provider the jobs call, so a HARD wall fails the job at
once with a clear Burmese reason instead of being retried
until a timeout.

The distinction this module exists to draw:

  * TRANSIENT rate limits (Gemini per-minute 429, a plain
    provider 429 with no quota signature) recover on their
    own — the existing retry / key-rotation behaviour stays
    exactly as it was, and this module returns None for them.
  * HARD walls do not recover inside a job's lifetime: the
    Gemini FREE-TIER DAILY quota (a 429 whose body names a
    per-day quota), a Gemini prepay balance at $0 (HTTP 402),
    ElevenLabs' paid-plan gate (HTTP 402 /
    paid_plan_required) or exhausted character quota
    (quota_exceeded), and OpenAI's insufficient_quota (the
    prepaid balance is gone). Retrying those only multiplies
    the wait — the 2026-11-19 dub that burned minutes walking
    dead Gemini keys at the voice stage is the incident this
    build answers.

`wall_message(provider, status, body_text)` returns the
Burmese customer-facing message when the response is a hard
wall, else None. Callers raise QuotaWallError with that
message; pipeline.parts treats the class as never-retry (like
the owner's own stop signals), and the app's _fail surfaces
the message verbatim with the usual zero-charge refund.

Build 283 (launch cleanup): the customer-facing messages no
longer name the provider, the quota or the admin's billing —
a paying customer learns only that the voice / translation
service is briefly unavailable and that no credit was
charged. The provider detail (which provider, which status)
goes to the server log only, printed here at the moment a
wall is classified, so the owner can still diagnose from
the journal while customers see the generic wording.
"""
import re


class QuotaWallError(RuntimeError):
    """A hard provider quota / billing wall. The message IS
    the customer-facing Burmese error (it names the cause and
    states that no credit was charged)."""


# The daily-quota signature inside a Gemini 429 body: the
# quotaId / quota_metric strings name the window
# ("GenerateRequestsPerDayPerProjectPerModel-FreeTier",
# "...PerDay...", "per day"). A per-minute wall says PerMinute
# instead and must NOT match — those stay transient.
_DAY_QUOTA_RE = re.compile(r"per[\s_\-]?day|requestsperday",
                           re.IGNORECASE)


def _is_day_quota(body_text):
    return bool(_DAY_QUOTA_RE.search(str(body_text or "")))


# Build 283: the generic customer wordings — no provider
# name, no quota, no admin billing. The voice wording serves
# the voice-stage walls (ElevenLabs, the Gemini voice 402);
# the translation wording serves the translation-stage wall
# (OpenAI); the Gemini daily wall keeps its own honest shape
# (done for today — come back tomorrow or pick another
# voice) without naming whose limit it is.
_VOICE_WALL_MSG = ("🙏 တောင်းပန်ပါတယ် — အသံ ထုတ်တဲ့ service "
                   "ခဏ မရ ဖြစ်နေပါတယ်။ ခဏနေမှ ပြန်စမ်းပါ "
                   "(credit လုံးဝ မဖြတ်ပါ)")
_TRANSLATE_WALL_MSG = ("🙏 တောင်းပန်ပါတယ် — ဘာသာပြန် service "
                       "ခဏ မရ ဖြစ်နေပါတယ်။ ခဏနေမှ ပြန်စမ်းပါ "
                       "(credit လုံးဝ မဖြတ်ပါ)")
_DAY_WALL_MSG = ("🙏 တောင်းပန်ပါတယ် — ဒီနေ့ အတွက် သုံးခွင့် "
                 "ပြည့်သွားပါပြီ။ မနက်ဖြန် ပြန်စမ်းပါ၊ "
                 "ဒါမှမဟုတ် တခြား အသံ ရွေးပါ "
                 "(credit လုံးဝ မဖြတ်ပါ)")


def wall_message(provider, status, body_text):
    """The Burmese fast-fail message when (status, body) is a
    hard quota/billing wall for `provider`, else None. The
    message is generic (build 283); the provider detail is
    printed to the server log at classification time."""
    body = str(body_text or "")
    low = body.lower()
    msg = None
    if provider == "gemini":
        if status == 402:
            msg = _VOICE_WALL_MSG
        elif status == 429 and _is_day_quota(body):
            msg = _DAY_WALL_MSG
    elif provider == "elevenlabs":
        if status == 402 or "paid_plan_required" in low \
                or "quota_exceeded" in low:
            msg = _VOICE_WALL_MSG
    elif provider == "openai":
        if "insufficient_quota" in low:
            msg = _TRANSLATE_WALL_MSG
    if msg is not None:
        # Server log only: which provider walled, and why —
        # the detail the customer message deliberately omits.
        print(f"[quota] hard wall: provider={provider} "
              f"status={status} body={body[:200]!r}",
              flush=True)
    return msg
