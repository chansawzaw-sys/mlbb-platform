#!/usr/bin/env bash
# ShopBot (Project 3) — one-shot VPS deployment.
#
# Target: Ubuntu 24.04, root shell. Run from the repo clone on the VPS:
#
#   bash /opt/mlbb-platform/shop-automation/deploy/bootstrap.sh
#
# Idempotent — safe to re-run: it refreshes the code in /opt/shopbot and
# restarts the service, but NEVER overwrites an existing /opt/shopbot/.env
# (bot token lives there, saved from the app's admin UI) or the data/ dir.
# There is no auto-updater for ShopBot; re-running this script IS the update.
#
# Success ends with SHOPBOT_DONE.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive

SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
APP_DIR='/opt/shopbot'
SERVICE_NAME='shopbot'

echo "=== ShopBot bootstrap (source: $SRC_DIR) ==="

# 1. Python + venv support.
if ! python3 -m venv --help >/dev/null 2>&1; then
  apt-get update
  apt-get install -y python3 python3-venv
fi

# 2. App dir + code copy (.env and data/ are preserved).
mkdir -p "$APP_DIR/data"
for f in app.py requirements.txt run.sh README.md .env.example; do
  install -m 644 "$SRC_DIR/$f" "$APP_DIR/$f"
done
chmod +x "$APP_DIR/run.sh" || true

# 3. Virtualenv + dependencies.
if [ ! -x "$APP_DIR/.venv/bin/python" ]; then
  python3 -m venv "$APP_DIR/.venv"
fi
"$APP_DIR/.venv/bin/pip" install -q -r "$APP_DIR/requirements.txt"

# 4. .env — create EMPTY (chmod 600) only if missing; never overwrite.
#    The bot token is set later from the app's Admin -> Bot settings page,
#    which writes it back into this file itself.
if [ ! -f "$APP_DIR/.env" ]; then
  install -m 600 /dev/null "$APP_DIR/.env"
fi
chmod 600 "$APP_DIR/.env"

# 5. systemd unit (app listens on 0.0.0.0:8612).
cat > "/etc/systemd/system/${SERVICE_NAME}.service" <<EOF
[Unit]
Description=ShopBot (Project 3 — shop automation service)
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=-$APP_DIR/.env
Environment=SHOPBOT_HOST=0.0.0.0
ExecStart=$APP_DIR/.venv/bin/python $APP_DIR/app.py
Restart=on-failure
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable "$SERVICE_NAME"
systemctl restart "$SERVICE_NAME"
sleep 1
systemctl is-active "$SERVICE_NAME"

# 6. Firewall — the host INPUT chain is default-drop with per-port allows;
#    open the app port (idempotent). Runtime rule: re-running this bootstrap
#    after a reboot restores it.
if ! iptables -C INPUT -p tcp --dport 8612 -j ACCEPT 2>/dev/null; then
  iptables -I INPUT -p tcp --dport 8612 -j ACCEPT
fi

echo "SHOPBOT_DONE"
