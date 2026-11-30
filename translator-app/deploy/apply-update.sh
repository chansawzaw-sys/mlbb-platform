#!/usr/bin/env bash
# apply-update.sh — one-shot server updater for the video translator.
#
# Manual use (as root on the VPS):
#   wget raw.githubusercontent.com/chansawzaw-sys/mlbb-platform/main/translator-app/deploy/apply-update.sh
#   bash apply-update.sh
#
# It pulls the latest code from the local repo clone; if (and only if)
# something changed, it syntax-checks the Python, syncs the code into
# /opt/video-translator, optionally sets a new basic-auth password
# (typed interactively — never stored in this repo), and re-runs the
# full bootstrap (which restarts the app + Caddy and health-checks).
#
# With --auto it runs unattended (installed as a systemd timer by the
# bootstrap): no password prompt, no-op when nothing changed, and a
# lock so runs never overlap.

# Build 192 — SELF-OVERWRITE GUARD. This script is normally run
# FROM $APP/deploy/apply-update.sh (the timer and the owner's
# manual runs both do), and the update below copies the new tree
# over $APP — including this very file, in place, while bash is
# still reading it. Bash reads a script incrementally from a file
# offset; replacing the bytes under that offset shifts the text
# it parses next. Seen live in the build-191 deploy: the ONLY
# 190->191 change to this file was one comment word at byte 3640
# (tun-xray -> tun-singbox, +3 bytes), so after the `cp -r` the
# parser resumed 3 bytes early, the quoting of the line-123
# password prompt broke, and its "(just press Enter...)" paren
# surfaced as a bare token: "apply-update.sh: line 124: syntax
# error near unexpected token `('". The run died before the
# bootstrap call (a later, no-change run then worked — the file
# was already replaced by then). Fix: before doing anything,
# copy this script to a private temp file and re-exec THAT —
# the running bytes are then never the copy target. The temp
# copy removes itself on exit.
if [ -z "${APPLY_UPDATE_STABLE:-}" ]; then
  _au_src="${BASH_SOURCE[0]:-$0}"
  _au_tmp="$(mktemp /tmp/.apply-update.XXXXXXXXXX 2>/dev/null || true)"
  if [ -n "$_au_tmp" ] && [ -n "$_au_src" ] \
     && cp "$_au_src" "$_au_tmp" 2>/dev/null; then
    APPLY_UPDATE_STABLE=1 exec bash "$_au_tmp" "$@"
  fi
  # No temp copy available: fall through and run in place (the
  # pre-192 behaviour) rather than not updating at all.
fi
if [ -n "${APPLY_UPDATE_STABLE:-}" ]; then
  case "${BASH_SOURCE[0]:-}" in
    /tmp/.apply-update.*) trap 'rm -f "${BASH_SOURCE[0]:-}"' EXIT ;;
  esac
fi

set -euo pipefail

# APPLY_UPDATE_* overrides exist for the proof harnesses; the
# production defaults are the historical paths.
REPO="${APPLY_UPDATE_REPO:-/opt/mlbb-platform}"
APP="${APPLY_UPDATE_APP:-/opt/video-translator}"
AUTH_FILE="${APPLY_UPDATE_AUTH_FILE:-/root/translator-auth.txt}"
# Build 286: the last commit SUCCESSFULLY applied to $APP. The
# update decision compares HEAD against this marker, not against
# the pull delta (see the note at the pull below). Written only
# after the bootstrap succeeds; survives the cp -r sync because
# cp merges into $APP and never deletes files.
APPLIED_MARKER="$APP/.applied-sha"
AUTO=0
if [ "${1:-}" = "--auto" ]; then
  AUTO=1
  exec 9>/run/translator-autoupdate.lock
  flock -n 9 || exit 0
fi

# Heartbeat: every auto tick leaves a line in the update log, so a
# skipped/silent timer is VISIBLE afterwards instead of a mystery
# (ticks were repeatedly lost during 2026-11-08/09 with no trace).
log_tick() {
  [ "$AUTO" -eq 1 ] || return 0
  local line
  line="$(date '+%Y-%m-%d %H:%M:%S') $1"
  echo "$line" >> "$APP/.update-log" 2>/dev/null || true
  if [ "$(wc -l < "$APP/.update-log" 2>/dev/null || echo 0)" -gt 500 ]; then
    tail -n 200 "$APP/.update-log" > "$APP/.update-log.tmp" 2>/dev/null \
      && mv "$APP/.update-log.tmp" "$APP/.update-log" || true
  fi
}

job_active() {
  # Build 246: the check lives in deploy/job_gate.py (a standalone,
  # directly testable helper reading the app's real on-disk job
  # state — jobs/*/job.json under $APP). The first 246 deploy still
  # has the pre-246 tree in $APP, and the legacy single-file wget
  # flow has no helper at all, so fall back to the original inline
  # check (identical semantics) when the helper is absent.
  if [ -f "$APP/deploy/job_gate.py" ]; then
    python3 "$APP/deploy/job_gate.py" "$APP" >/dev/null 2>&1
    return $?
  fi
  python3 - "$APP" <<'PYEOF'
import json
import sys
import time
from pathlib import Path

app = Path(sys.argv[1])
for p in app.glob("jobs/*/job.json"):
    try:
        j = json.loads(p.read_text())
    except Exception:
        continue
    age = time.time() - p.stat().st_mtime
    # Running jobs heartbeat their file, so 25 min of freshness is a
    # live job; a QUEUED job has no heartbeat, so give the queue a
    # longer window before an update may restart over it.
    if j.get("status") == "running" and age < 25 * 60:
        sys.exit(0)  # an active job exists
    if j.get("status") == "queued" and age < 120 * 60:
        sys.exit(0)  # a queued job is waiting
sys.exit(1)
PYEOF
}

# Build 246: NEVER change files or restart while a job is active —
# in EITHER mode. A restart mid-job used to kill the job outright;
# jobs are resumable now, but a deploy still waits for a quiet
# moment instead of interrupting a customer. Deferring changes
# NOTHING (no pull, no writes) and exits successfully; the next
# timer tick retries. A manual run that truly cannot wait may set
# APPLY_UPDATE_FORCE=1 — the job then stops cleanly at its next
# stage boundary and resumes after the restart.
if job_active; then
  if [ "${APPLY_UPDATE_FORCE:-}" = "1" ]; then
    echo "WARNING: a job is running; APPLY_UPDATE_FORCE=1 — updating anyway (the job resumes after the restart)."
  elif [ "$AUTO" -eq 1 ]; then
    echo "deferred: job running — update skipped this tick, will retry next tick."
    log_tick "deferred (job running)"
    exit 0
  else
    echo "deferred: job running — nothing was changed. Re-run when the job finishes, or set APPLY_UPDATE_FORCE=1 to update anyway."
    exit 0
  fi
fi

cd "$REPO"
BEFORE="$(git rev-parse HEAD)"
git pull
TARGET="$(git rev-parse HEAD)"
# Build 286 — marker-based detection. The old rule ("apply iff
# this run's pull moved HEAD") stranded updates: $REPO is shared
# with the FFL platform's bootstrap, whose own git pull can
# advance HEAD past a pending translator update while this
# script's job gate above is deferring (a job was running) —
# after which BEFORE==AFTER on every tick, "Already up to date"
# printed forever, and the update was never applied (build 285,
# live 2026-11-30). A post-pull failure (compile/bootstrap)
# stranded an update the same way. Now: apply iff the last
# SUCCESSFULLY applied commit (the marker) differs from HEAD,
# and write the marker only after the bootstrap succeeds, so
# any failure is retried on the next tick. Transition: with no
# marker yet, fall back to the pre-pull HEAD (the old behaviour
# for one run); the marker regime starts at the first apply
# under this script.
if [ -f "$APPLIED_MARKER" ]; then
  LAST_APPLIED="$(cat "$APPLIED_MARKER")"
else
  LAST_APPLIED="$BEFORE"
fi
if [ "$LAST_APPLIED" = "$TARGET" ]; then
  echo "Already up to date ($TARGET)."
  # Build 190: an Admin card save (Telegram API credentials, VPN
  # node) must take effect WITHOUT waiting for a code deploy —
  # before this, the no-change exit below skipped the bootstrap
  # entirely, so saved settings stayed inert until an unrelated
  # code push happened. The activation script is marker-gated
  # (a fast no-op when no card save is pending), fail-safe, and
  # restarts only its own units (tg-bot-api / tun-singbox), never
  # the translator app.
  if [ -f "$APP/deploy/activate-settings.sh" ]; then
    APP_DIR="$APP" bash "$APP/deploy/activate-settings.sh" || true
  fi
  log_tick "tick ok (no change)"
  exit 0
fi
echo "Updating $LAST_APPLIED -> $TARGET"

# Safety gate: never sync Python that does not compile.
if ! python3 -m py_compile translator-app/app.py translator-app/pipeline/*.py; then
  echo "ERROR: new code does not compile; staying on the old version."
  log_tick "FAILED (new code does not compile)"
  exit 1
fi

cp -r translator-app/. "$APP/"
echo "Code updated from GitHub."

if [ "$AUTO" -eq 0 ]; then
  echo "New translator password (just press Enter to keep the current one):"
  read -r NEWPW
  if [ -n "$NEWPW" ]; then
    printf 'password: %s\n' "$NEWPW" > "$AUTH_FILE"
    chmod 600 "$AUTH_FILE"
    echo "Password updated."
  fi
fi

timeout --kill-after=10 600 bash "$APP/deploy/translator-bootstrap.sh" || { echo "BOOTSTRAP FAILED OR TIMED OUT"; log_tick "FAILED (bootstrap)"; exit 1; }
# Build 286: record the applied commit ONLY now that the sync
# and the bootstrap have both succeeded — on any failure above
# the marker stays behind HEAD and the next tick retries.
printf '%s\n' "$TARGET" > "$APPLIED_MARKER"
log_tick "updated -> $TARGET"
echo "APPLY_UPDATE_DONE"
