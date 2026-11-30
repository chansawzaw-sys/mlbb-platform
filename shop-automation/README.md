# ShopBot — Project 3: Shop Automation Service

A multi-tenant automation service for small shops in Myanmar, sold by the
platform owner as a subscription. One shared Telegram bot serves every
shop; each shop gets a web dashboard.

## What it does

- **Platform admin** (first registered account claims admin, one-shot,
  only while no admin exists) creates/activates/deactivates shop
  accounts and sets each shop's subscription expiry date. Expired or
  deactivated shops' bots stop taking orders with a polite notice.
- **Shop owners** manage: shop profile (name, phone, address, hours,
  delivery info, payment text shown to customers), products (with photo
  upload), FAQ auto-reply rules (keyword → reply), and orders
  (new → confirmed → delivered / cancelled, with a timestamped history).
- **Customers** use the shop's deep link
  `https://t.me/<bot>?start=shop_<shopcode>`:
  browse products → pick quantity → checkout (name/phone/address) →
  confirm. The customer gets a confirmation with the order id and the
  shop's payment text; the shop owner's linked Telegram chat gets an
  instant order alert. Built-in FAQ buttons cover the price list
  (generated from active products), delivery, address/hours and payment
  info; free-text questions are matched against the shop's keyword rules,
  and unmatched questions are forwarded to the owner's chat.
- **Owner Telegram linking**: the dashboard issues a one-time 10-minute
  code; the owner sends it to the bot and that chat becomes the shop's
  alert chat (re-linking replaces the old chat).

## Run it

```sh
python3 -m venv .venv
.venv/bin/pip install -r requirements.txt
cp .env.example .env   # fill in SHOPBOT_TG_TOKEN / SHOPBOT_TG_USERNAME
./run.sh               # or: .venv/bin/python app.py
```

Then open http://127.0.0.1:8612 — register the first account and log
in; the welcome page offers a one-time "claim admin" button (works only
while no admin exists). The admin panel is at /admin; create shop
accounts there.

## Bot token & username (in-app settings)

The platform admin can set the Telegram bot token and username from
the web UI — **Admin → Bot ဆက်တင်** (`/admin/bot-settings`). Saving
writes both values to the app's `.env` file (chmod 600) and restarts
the bot poller in-process, so a new token takes effect immediately
with no service restart. The token is never shown again anywhere —
pages only display "set / not set" plus the (public) bot username,
which is what shop deep links are rendered from. This way the token
never travels through chat or gets typed into a server console.

## Env vars

| Var | Meaning |
|---|---|
| `SHOPBOT_TG_TOKEN` | Telegram bot token. Unset → bot poller off, web still runs. Usually set via the admin UI (see above). |
| `SHOPBOT_TG_USERNAME` | Bot username (no @), used to render shop deep links. |
| `SHOPBOT_PORT` | Web port (default 8612). |
| `SHOPBOT_DATA_DIR` | Data dir (default `./data`): `shops.db`, `uploads/`. |
| `SHOPBOT_ENV_FILE` | Path of the `.env` file (default `./.env` next to `app.py`). Read at startup for keys not already in the environment; written by the bot settings page. |
| `SHOPBOT_TG_STUB` | `1` = record Telegram sends in memory, no network (tests). |

## Deploy on the VPS

The deployable copy lives in the monorepo at
`standalone/shop-automation/`. On the VPS (Ubuntu 24.04, root), with
the repo cloned at `/opt/mlbb-platform`:

```sh
bash /opt/mlbb-platform/standalone/shop-automation/deploy/bootstrap.sh
```

The bootstrap is idempotent: it installs `python3-venv` if missing,
copies the app to `/opt/shopbot` with its own virtualenv, creates an
empty `/opt/shopbot/.env` (chmod 600) only if none exists (an existing
`.env` and the `data/` directory are never overwritten), installs the
`shopbot.service` systemd unit (the app listens on 127.0.0.1:8612),
enables and restarts it, and prints `SHOPBOT_DONE`. After the first
deploy, claim admin in the web UI and set the bot token there.

There is deliberately **no auto-updater** for ShopBot: to update,
re-run the same bootstrap after pulling the new code.

## Real vs stubbed

- Real: all web flows, auth (scrypt hashes, revocable DB sessions,
  5-fail/15-min lockout), SQLite storage, photo upload + scoped serving,
  order state machine, subscription expiry enforcement, and — when a
  token is set — real Telegram long-polling with sendMessage/sendPhoto.
- Stubbed (only under `SHOPBOT_TG_STUB=1`, used by the proof suite):
  Telegram API calls are recorded in `app.TG_STUB_SENT` instead of being
  sent; updates are injected by calling `app.handle_update(dict)`.

## Tests

```sh
TMPDIR=~/workspace/scratch-test/tmp \
  ~/workspace/shop-automation/.venv/bin/python \
  ~/workspace/scratch-test/proof_p3/proof_p3.py
```

Boots the app on port 8612 with a temp DB and stubbed Telegram, then
verifies accounts/admin claim, shop creation, tenant isolation (IDOR),
product + FAQ CRUD, the full bot order flow, owner link codes,
unmatched-message forwarding, subscription-expiry blocking, anonymous
probes and login lockout. Prints PASS/FAIL counts; zero FAIL required.

Build-2 (deploy readiness) checks live in `proof_p3_b2.py` alongside
it: admin-only bot settings page, token written to `.env` with 0600
permissions and never leaked into any page, poller start/stop on
token save/clear in stub mode, and deep links using the saved
username. Run it the same way, with the same venv python.
