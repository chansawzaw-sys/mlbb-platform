"""Hard provider quota / billing walls (build 275).

Build 297: only the exception class survives. The per-provider
classifier for the removed translation / TTS engines was
deleted with them — it had no callers left, and the kept
engines (Groq transcription, standard TTS) do not route
their walls through it.

`QuotaWallError` is the never-retry signal: pipeline.parts
treats it like the owner's own stop signals (never retried,
never recorded as a part failure), and the app's _fail surfaces
its message verbatim. A caller raises it when a provider wall
is hit, so the job fails at once with a clear Burmese reason
instead of being retried until a timeout.
"""


class QuotaWallError(RuntimeError):
    """A hard provider quota / billing wall. The message IS
    the customer-facing Burmese error (it names the cause)."""
