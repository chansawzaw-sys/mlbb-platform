# FFL Incident Response Playbook

**Fight for Legendary — what to do in the first hour after a confirmed intrusion.**
Rehearse once with the owner. Keep this file in the repo so it ships with
every deploy. Owner + admin only — do not publish.

## 0–10 min — Freeze (stop money + access)

1. **Maintenance mode on** — Admin setting `maintenance=1` + `emergency=1`
   (via the app action, never by editing the DB directly). New play stops.
2. **Revoke owner sessions** — `logoutAll` for the owner account, and for
   every admin account you suspect. (App: Profile → sessions.)
3. **Revoke the Telegram bot token** — BotFather → `/revoke` for
   `@Mlbbking226_bot`. This kills the poller. Set the new token in the
   Admin card afterwards.
4. **Stop the LegendDub auto-update timer** — poisoned repo must not
   re-infect the box:
   `systemctl stop translator-autoupdate.timer`

## 10–30 min — Evidence (snapshot BEFORE touching anything)

5. **Snapshot live DB + logs + container logs:**
   ```bash
   cp /srv/mlbb/data/app.db /root/incident-$(date -u +%F-%H%M).db
   tar -czf /root/incident-logs-$(date -u +%F-%H%M).tgz \
     /var/log/auth.log /var/log/fail2ban.log /var/log/caddy/ \
     /root/translator-autoupdate.log /var/log/audit/audit.log \
     /var/log/ffl-honeypot/hits.log /var/log/ffl-alert.log
   docker logs mlbb > /root/incident-mlbb-logs-$(date -u +%F-%H%M).txt 2>&1
   ```
6. **Check what was hit:**
   - `activity_log` — staff grants, `set_role`, `adjust_coins`,
     `backupAction export/restore`, TOTP disable.
   - `sessions` table — new owner sessions.
   - `git -C /opt/mlbb-platform log --oneline -10` + `git status` —
     backdoor commit?
   - FIM: `aide --check` (baseline `/var/lib/aide/aide.db`) and
     `ausearch -k caddy-config -k systemd-units -k secrets --start recent`.
   - Honeypot log `/var/log/ffl-honeypot/hits.log` — attacker IP/paths.
7. **Balance reconciliation** — replay `transactions` and compare with
   `players.balance`. Note every affected player/match on a mismatch.

## 30–60 min — Contain + Rotate (in this order)

8. **Block** — suspect IP in Caddy/fail2ban; whole range via UFW if needed.
9. **Rotate keys/tokens, in order:**
   1. Sessions (`logoutAll` — done above)
   2. Telegram bot token (BotFather → new → Admin card)
   3. Google client secret/ID (Google Cloud console)
   4. VAPID key (new push config)
   5. TURN REST secret (`turn.env` + DB setting — at the same time)
   6. Provider API keys (Groq/Gemini/OpenAI — Admin card)
   7. FFL backup encryption key (`/root/backup.age.key` — re-encrypt
      backups; keep an off-site copy of the NEW key with the owner)
10. **Remove poisoned code** — find the suspect file from the FIM diff /
    `git log`, restore the clean file from GitHub main. Do NOT restart
    the auto-update timer until the commit signature is verified.
11. **Restore only if needed** — use `deploy-tools/restore-guard.ts`.
    Snapshot first (step 5). **Money is NEVER restored** — existing
    players keep their live balance.

## 1 hour+ — Verify + Reopen

12. **Verify clean state** — code byte-identical to GitHub main
    (`md5sum` compare), balance reconciliation 0 mismatches, no suspect
    rows in `activity_log`, FIM baseline clean (re-run `aide --init`
    only AFTER verifying the change is legitimate).
13. **Re-run the live security probe suite** against the live API
    (standing rule after every deploy).
14. **Maintenance mode off** (`maintenance=0` + `emergency=0`), notify
    the owner via Telegram.
15. **Post-incident** — write what happened, how they got in, and what
    was fixed into this file. Close the FIM/auditd/alerting gaps the
    incident exposed.

## Detection that already exists (Batch 46)

- **AIDE (FIM)** — watches `/etc/caddy`, `/etc/systemd/system`,
  `/usr/local/bin`, cron dirs, `/etc/ssh`, `/etc/sudoers.d`,
  translator `.env` + `deploy/` + `app.py`, `/srv/mlbb/turn`.
  Daily check 04:00 UTC (`/usr/local/bin/ffl-fim-check.sh`) — Telegram
  alert on unexpected changes. After any verified legit deploy/config
  change, re-baseline: `aide --init && cp /var/lib/aide/aide.db.new
  /var/lib/aide/aide.db`
- **auditd** — watches reads/writes of secrets, DB, SSH keys, Caddy and
  systemd config, cron, sudoers, plus root `execve`. Check with
  `ausearch -k <key> --start recent` (keys: `secrets`, `ffl-db-attr`,
  `ssh-keys`, `caddy-config`, `systemd-units`, `cron`, `root-exec`).
- **Honeypot** — decoy routes (`/wp-admin`, `/wp-login.php`, `/.env`,
  `/backup.zip`, `/.git/config`, `/phpmyadmin`, `/admin/login`,
  `/.aws/credentials`, `/api/admin`) on fightforlegendary.com answer
  slowly with fake content only. Hits: `/var/log/ffl-honeypot/hits.log`,
  Telegram alert per hit. Service: `ffl-honeypot` (127.0.0.1:18099).
- **Alerts** — `/usr/local/bin/ffl-alert-telegram.sh "message"` (Telegram,
  rate-limited 20/hour). FFL bot token is invalid since 2026-12-05 —
  alerts currently go via the translator bot; rotate the FFL token in
  BotFather + Admin card to restore the primary path.
- **Backups** — daily 03:00 UTC `/usr/local/bin/ffl-backup-snapshot.sh`,
  plaintext + age-encrypted (`.db.age`) copies, 7-day retention.
  Decrypt: `age -d -i /root/backup.age.key <file>.db.age > /tmp/restore.db`
  then `sqlite3 /tmp/restore.db "PRAGMA integrity_check;"`.
  Restore drill: restore to a TEMP copy only, verify, discard — never
  overwrite the live DB.
- **Kill-switch** — `/root/no-autoupdate` (create the file to freeze
  translator pulls without editing systemd units).

## Contacts / accounts (no secrets in this file)

- Owner Gmail: `nnominalhuman@gmail.com` (fixed admin identity)
- FFL: https://fightforlegendary.com — VPS 85.155.149.58
- Repo: `chansawzaw-sys/mlbb-platform` (public; branch protection pending)
