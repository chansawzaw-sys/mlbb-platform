#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
ShopBot — multi-tenant shop automation service (Project 3).

One Flask app + SQLite. Platform admin creates shop accounts; each shop
gets a dashboard (products, FAQ auto-reply rules, orders, settings) and
a customer-facing flow on ONE shared Telegram bot (deep link per shop).

Env:
  SHOPBOT_TG_TOKEN   Telegram bot token. Unset -> bot poller stays off,
                     web app still runs. Can also be saved from the
                     admin UI (Admin -> Bot settings), which writes it
                     to the app .env and applies it immediately.
  SHOPBOT_TG_STUB    "1" -> Telegram sends are recorded in TG_STUB_SENT
                     instead of hitting the network (tests).
  SHOPBOT_DATA_DIR   Data directory (default: ./data next to this file).
  SHOPBOT_PORT       Web port (default 8612).
  SHOPBOT_ENV_FILE   Path of the .env file (default: ./.env next to
                     this file). Read at startup for keys not already
                     in the environment; written by the bot settings
                     page (chmod 600).
"""
import hashlib
import json
import os
import re
import secrets
import sqlite3
import threading
import time
import urllib.parse
import urllib.request
from datetime import date

from flask import (Flask, abort, g, redirect, request, send_file, url_for)
from werkzeug.security import check_password_hash, generate_password_hash

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
ENV_PATH = os.environ.get("SHOPBOT_ENV_FILE") or os.path.join(BASE_DIR, ".env")


def _load_env_file():
    """Load KEY=VALUE pairs from the app .env into os.environ, for keys
    not already set — so bot settings saved from the admin UI apply on
    the next start even when run.sh/systemd did not source the file."""
    try:
        with open(ENV_PATH, encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    except OSError:
        return
    for line in lines:
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, val = line.partition("=")
        key = key.strip()
        if key and key not in os.environ:
            os.environ[key] = val.strip()


_load_env_file()

DATA_DIR = os.environ.get("SHOPBOT_DATA_DIR") or os.path.join(BASE_DIR, "data")
UPLOAD_DIR = os.path.join(DATA_DIR, "uploads")
DB_PATH = os.path.join(DATA_DIR, "shops.db")
TG_TOKEN = os.environ.get("SHOPBOT_TG_TOKEN", "").strip()
TG_BOT_USERNAME = os.environ.get("SHOPBOT_TG_USERNAME", "").strip().lstrip("@")
TG_STUB = os.environ.get("SHOPBOT_TG_STUB") == "1"
PORT = int(os.environ.get("SHOPBOT_PORT", "8612"))

os.makedirs(UPLOAD_DIR, exist_ok=True)

app = Flask(__name__)

SESSION_TTL = 7 * 24 * 3600
LOCKOUT_FAILS = 5
LOCKOUT_SECONDS = 15 * 60
LINK_CODE_TTL = 10 * 60
BOT_STATE_TTL = 2 * 3600
MAX_PHOTO_BYTES = 5 * 1024 * 1024
PHOTO_EXTS = {"png", "jpg", "jpeg", "webp"}
SHOPCODE_ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789"

# ---------------------------------------------------------------- DB ----

def db():
    if "db" not in g:
        conn = sqlite3.connect(DB_PATH)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        g.db = conn
    return g.db


def db_bg():
    """Connection for non-request contexts (bot thread)."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


@app.teardown_appcontext
def _close_db(exc):
    conn = g.pop("db", None)
    if conn is not None:
        conn.close()


SCHEMA = """
CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    username TEXT NOT NULL,
    username_lc TEXT NOT NULL UNIQUE,
    pass_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'shop',        -- 'admin' | 'shop'
    active INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS shops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    user_id INTEGER NOT NULL UNIQUE REFERENCES users(id),
    shopcode TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL DEFAULT '',
    phone TEXT NOT NULL DEFAULT '',
    address TEXT NOT NULL DEFAULT '',
    hours TEXT NOT NULL DEFAULT '',
    delivery_info TEXT NOT NULL DEFAULT '',
    payment_text TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    sub_expiry TEXT,                          -- 'YYYY-MM-DD' or NULL = no expiry
    tg_chat_id INTEGER,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_at REAL NOT NULL,
    expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS login_fails (
    key TEXT PRIMARY KEY,                     -- username_lc|ip
    count INTEGER NOT NULL DEFAULT 0,
    locked_until REAL NOT NULL DEFAULT 0,
    last_fail REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_id INTEGER NOT NULL REFERENCES shops(id),
    name TEXT NOT NULL,
    price INTEGER NOT NULL DEFAULT 0,
    photo TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS faq_rules (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_id INTEGER NOT NULL REFERENCES shops(id),
    keywords TEXT NOT NULL,                   -- comma / newline separated
    reply TEXT NOT NULL,
    sort INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    shop_id INTEGER NOT NULL REFERENCES shops(id),
    cust_name TEXT NOT NULL,
    cust_phone TEXT NOT NULL,
    cust_address TEXT NOT NULL,
    items_json TEXT NOT NULL,
    total INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'new',       -- new|confirmed|delivered|cancelled
    tg_chat_id INTEGER,
    created_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS order_events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    order_id INTEGER NOT NULL REFERENCES orders(id),
    status TEXT NOT NULL,
    ts REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS link_codes (
    code TEXT PRIMARY KEY,
    shop_id INTEGER NOT NULL REFERENCES shops(id),
    expires_at REAL NOT NULL,
    used INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS bot_state (
    chat_id INTEGER PRIMARY KEY,
    shop_id INTEGER,
    state TEXT NOT NULL DEFAULT 'idle',
    data_json TEXT NOT NULL DEFAULT '{}',
    updated_at REAL NOT NULL DEFAULT 0
);
"""


def init_db():
    conn = sqlite3.connect(DB_PATH)
    conn.executescript(SCHEMA)
    conn.commit()
    conn.close()


init_db()

# ------------------------------------------------------------- helpers ----

def now():
    return time.time()


def fmt_ts(ts):
    return time.strftime("%Y-%m-%d %H:%M", time.localtime(ts))


def money(n):
    return f"{int(n):,} ကျပ်"


def norm_text(s):
    return re.sub(r"\s+", " ", (s or "").strip().lower())


def gen_shopcode(conn):
    while True:
        code = "".join(secrets.choice(SHOPCODE_ALPHABET) for _ in range(6))
        if not conn.execute("SELECT 1 FROM shops WHERE shopcode=?",
                            (code,)).fetchone():
            return code

# ------------------------------------------------------------ sessions ----

def _token_hash(token):
    return hashlib.sha256(token.encode()).hexdigest()


def create_session(user_id):
    token = secrets.token_urlsafe(32)
    conn = db()
    conn.execute(
        "INSERT INTO sessions (token_hash, user_id, created_at, expires_at)"
        " VALUES (?,?,?,?)",
        (_token_hash(token), user_id, now(), now() + SESSION_TTL))
    conn.commit()
    return token


def current_user():
    if "user" in g:
        return g.user
    g.user = None
    token = request.cookies.get("sb_session")
    if token:
        row = db().execute(
            "SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id"
            " WHERE s.token_hash=? AND s.expires_at>?",
            (_token_hash(token), now())).fetchone()
        if row:
            g.user = row
    return g.user


def current_shop():
    """The shop owned by the logged-in user (shop role), else None."""
    if "shop" in g:
        return g.shop
    g.shop = None
    user = current_user()
    if user:
        g.shop = db().execute("SELECT * FROM shops WHERE user_id=?",
                              (user["id"],)).fetchone()
    return g.shop


def login_required(fn):
    def wrapper(*a, **kw):
        if not current_user():
            return redirect(url_for("login"))
        return fn(*a, **kw)
    wrapper.__name__ = fn.__name__
    return wrapper


def shop_required(fn):
    def wrapper(*a, **kw):
        user = current_user()
        if not user:
            return redirect(url_for("login"))
        if user["role"] == "admin":
            return redirect(url_for("admin_panel"))
        if not current_shop():
            return redirect(url_for("welcome"))
        return fn(*a, **kw)
    wrapper.__name__ = fn.__name__
    return wrapper


def admin_required(fn):
    def wrapper(*a, **kw):
        user = current_user()
        if not user:
            return redirect(url_for("login"))
        if user["role"] != "admin":
            abort(403)
        return fn(*a, **kw)
    wrapper.__name__ = fn.__name__
    return wrapper

# --------------------------------------------------------------- CSRF -----

@app.before_request
def _csrf_cookie():
    if not request.cookies.get("sb_csrf"):
        g.set_csrf = secrets.token_urlsafe(24)


@app.after_request
def _csrf_set_cookie(resp):
    token = getattr(g, "set_csrf", None)
    if token:
        resp.set_cookie("sb_csrf", token, httponly=True, samesite="Lax")
    return resp


@app.errorhandler(400)
def bad_request(e):
    return render("error", title="မှားယွင်းချက်"), 400


def csrf_token():
    return request.cookies.get("sb_csrf") or getattr(g, "set_csrf", "")


def csrf_field():
    return ('<input type="hidden" name="csrf" value="%s">'
            % csrf_token())


@app.before_request
def _csrf_check():
    if request.method == "POST":
        sent = request.form.get("csrf", "")
        cookie = request.cookies.get("sb_csrf", "")
        if not sent or not cookie or not secrets.compare_digest(sent, cookie):
            abort(400)


app.jinja_env.globals["csrf_field"] = csrf_field
app.jinja_env.globals["money"] = money
app.jinja_env.globals["fmt_ts"] = fmt_ts

# ------------------------------------------------------------ lockout -----

def _fail_key(username_lc):
    return username_lc + "|" + (request.remote_addr or "?")


def is_locked(username_lc):
    row = db().execute("SELECT * FROM login_fails WHERE key=?",
                       (_fail_key(username_lc),)).fetchone()
    return bool(row and row["locked_until"] > now())


def record_fail(username_lc):
    conn = db()
    key = _fail_key(username_lc)
    row = conn.execute("SELECT * FROM login_fails WHERE key=?",
                       (key,)).fetchone()
    count = (row["count"] if row else 0) + 1
    locked_until = now() + LOCKOUT_SECONDS if count >= LOCKOUT_FAILS else 0
    conn.execute(
        "INSERT INTO login_fails (key, count, locked_until, last_fail)"
        " VALUES (?,?,?,?) ON CONFLICT(key) DO UPDATE SET"
        " count=excluded.count, locked_until=excluded.locked_until,"
        " last_fail=excluded.last_fail",
        (key, count, locked_until, now()))
    conn.commit()


def clear_fails(username_lc):
    conn = db()
    conn.execute("DELETE FROM login_fails WHERE key=?",
                 (_fail_key(username_lc),))
    conn.commit()

# ---------------------------------------------------------- shop state ----

def shop_expired(shop):
    exp = shop["sub_expiry"]
    return bool(exp and date.today().isoformat() > exp)

# ------------------------------------------------------------ Telegram ----

TG_STUB_SENT = []          # stub mode: list of dicts describing each send
_tg_lock = threading.Lock()


def tg_send(chat_id, text, reply_markup=None):
    """Send a text message. Stubbed when TG_STUB=1 (no network)."""
    if TG_STUB:
        with _tg_lock:
            TG_STUB_SENT.append({"kind": "message", "chat_id": chat_id,
                                 "text": text, "reply_markup": reply_markup})
        return {"ok": True}
    payload = {"chat_id": chat_id, "text": text}
    if reply_markup is not None:
        payload["reply_markup"] = json.dumps(reply_markup)
    return _tg_api("sendMessage", payload)


def tg_send_photo(chat_id, photo_path, caption=None):
    if TG_STUB:
        with _tg_lock:
            TG_STUB_SENT.append({"kind": "photo", "chat_id": chat_id,
                                 "photo": os.path.basename(photo_path),
                                 "caption": caption})
        return {"ok": True}
    # multipart upload
    boundary = "----shopbot" + secrets.token_hex(8)
    with open(photo_path, "rb") as fh:
        file_bytes = fh.read()
    parts = []

    def field(name, value):
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\""
                      "\r\n\r\n%s\r\n" % (boundary, name, value)).encode())

    field("chat_id", str(chat_id))
    if caption:
        field("caption", caption)
    parts.append(("--%s\r\nContent-Disposition: form-data; name=\"photo\";"
                  " filename=\"photo\"\r\nContent-Type: application/octet-stream"
                  "\r\n\r\n" % boundary).encode())
    parts.append(file_bytes)
    parts.append(("\r\n--%s--\r\n" % boundary).encode())
    body = b"".join(parts)
    req = urllib.request.Request(
        "https://api.telegram.org/bot%s/sendPhoto" % TG_TOKEN,
        data=body,
        headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.loads(resp.read().decode())


def tg_answer_callback(cb_id, text=None):
    if TG_STUB:
        with _tg_lock:
            TG_STUB_SENT.append({"kind": "answer_callback",
                                 "callback_id": cb_id, "text": text})
        return {"ok": True}
    payload = {"callback_query_id": cb_id}
    if text:
        payload["text"] = text
    return _tg_api("answerCallbackQuery", payload)


def _tg_api(method, payload):
    data = urllib.parse.urlencode(payload).encode()
    req = urllib.request.Request(
        "https://api.telegram.org/bot%s/%s" % (TG_TOKEN, method), data=data)
    with urllib.request.urlopen(req, timeout=40) as resp:
        return json.loads(resp.read().decode())

# ------------------------------------------------------------ bot core ----

def get_bot_state(conn, chat_id):
    row = conn.execute("SELECT * FROM bot_state WHERE chat_id=?",
                       (chat_id,)).fetchone()
    if not row:
        return {"shop_id": None, "state": "idle", "data": {}}
    if row["state"] != "idle" and row["updated_at"] < now() - BOT_STATE_TTL:
        set_bot_state(conn, chat_id, row["shop_id"], "idle", {})
        return {"shop_id": row["shop_id"], "state": "idle", "data": {}}
    return {"shop_id": row["shop_id"], "state": row["state"],
            "data": json.loads(row["data_json"] or "{}")}


def set_bot_state(conn, chat_id, shop_id, state, data):
    conn.execute(
        "INSERT INTO bot_state (chat_id, shop_id, state, data_json, updated_at)"
        " VALUES (?,?,?,?,?) ON CONFLICT(chat_id) DO UPDATE SET"
        " shop_id=excluded.shop_id, state=excluded.state,"
        " data_json=excluded.data_json, updated_at=excluded.updated_at",
        (chat_id, shop_id, state, json.dumps(data), now()))
    conn.commit()


def kb(rows):
    return {"inline_keyboard": rows}


def btn(text, data):
    return {"text": text, "callback_data": data}


def main_menu_kb():
    return kb([[btn("🛍 ပစ္စည်းများ", "menu:products")],
               [btn("❓ မေးခွန်းများ", "menu:faq"),
                btn("📞 ဆက်သွယ်ရန်", "menu:contact")]])


def builtin_price_list(conn, shop):
    rows = conn.execute(
        "SELECT * FROM products WHERE shop_id=? AND active=1"
        " ORDER BY sort, id", (shop["id"],)).fetchall()
    if not rows:
        return "လက်ရှိ ပစ္စည်း စာရင်း မရှိသေးပါ။"
    lines = ["💰 ဈေးနှုန်းစာရင်း"]
    for p in rows:
        lines.append("• %s — %s" % (p["name"], money(p["price"])))
    return "\n".join(lines)


def builtin_reply(conn, shop, topic):
    if topic == "price":
        return builtin_price_list(conn, shop)
    if topic == "delivery":
        return "🚚 ပို့ဆောင်မှု\n" + (shop["delivery_info"] or
                                      "အချက်အလက် မရှိသေးပါ။ ဆိုင်ကို ဆက်သွယ်ပါ။")
    if topic == "address":
        out = ["📍 ဆိုင် အချက်အလက်", "🏪 " + (shop["name"] or "")]
        if shop["address"]:
            out.append("လိပ်စာ: " + shop["address"])
        if shop["hours"]:
            out.append("ဖွင့်ချိန်: " + shop["hours"])
        if shop["phone"]:
            out.append("ဖုန်း: " + shop["phone"])
        return "\n".join(out)
    if topic == "pay":
        return "💳 ငွေပေးချေမှု\n" + (shop["payment_text"] or
                                      "အချက်အလက် မရှိသေးပါ။ ဆိုင်ကို ဆက်သွယ်ပါ။")
    if topic == "contact":
        out = ["📞 ဆက်သွယ်ရန်"]
        if shop["phone"]:
            out.append("ဖုန်း: " + shop["phone"])
        if shop["address"]:
            out.append("လိပ်စာ: " + shop["address"])
        return "\n".join(out)
    return ""


def faq_match(conn, shop, text):
    """Return the reply of the first matching FAQ rule, else None."""
    msg = norm_text(text)
    if not msg:
        return None
    rules = conn.execute(
        "SELECT * FROM faq_rules WHERE shop_id=? ORDER BY sort, id",
        (shop["id"],)).fetchall()
    for rule in rules:
        for kw in re.split(r"[,\n]", rule["keywords"]):
            kw = norm_text(kw)
            if kw and kw in msg:
                return rule["reply"]
    return None


def cart_total(conn, cart):
    total = 0
    items = []
    for entry in cart:
        p = conn.execute("SELECT * FROM products WHERE id=?",
                         (entry["pid"],)).fetchone()
        if p:
            total += p["price"] * entry["qty"]
            items.append({"pid": p["id"], "name": p["name"],
                          "price": p["price"], "qty": entry["qty"]})
    return total, items


def cart_text(conn, cart):
    total, items = cart_total(conn, cart)
    lines = ["🧺 သင့်ဈေးခြင်း"]
    for it in items:
        lines.append("• %s × %d = %s" % (it["name"], it["qty"],
                                         money(it["price"] * it["qty"])))
    lines.append("စုစုပေါင်း: %s" % money(total))
    return "\n".join(lines)


def show_products(conn, chat_id, shop):
    rows = conn.execute(
        "SELECT * FROM products WHERE shop_id=? AND active=1"
        " ORDER BY sort, id", (shop["id"],)).fetchall()
    if not rows:
        tg_send(chat_id, "လက်ရှိ ပစ္စည်း မရှိသေးပါ။", main_menu_kb())
        return
    buttons = [[btn("%s — %s" % (p["name"], money(p["price"])),
                    "prod:%d" % p["id"])] for p in rows]
    buttons.append([btn("🏠 မူလ စာမျက်နှာ", "menu:home")])
    tg_send(chat_id, "🛍 ပစ္စည်းများ — ဝယ်ယူလိုတာ ရွေးပါ:", kb(buttons))


def show_faq_topics(chat_id):
    tg_send(chat_id, "❓ သိလိုတာ ရွေးပါ (သို့) မေးခွန်းကို စာရိုက် ပို့နိုင်ပါတယ်:",
            kb([[btn("💰 ဈေးနှုန်းစာရင်း", "faq:price")],
                [btn("🚚 ပို့ဆောင်မှု", "faq:delivery"),
                 btn("📍 လိပ်စာ / ဖွင့်ချိန်", "faq:address")],
                [btn("💳 ငွေပေးချေမှု", "faq:pay")],
                [btn("🏠 မူလ စာမျက်နှာ", "menu:home")]]))


def shop_by_id(conn, shop_id):
    if shop_id is None:
        return None
    return conn.execute("SELECT * FROM shops WHERE id=?",
                        (shop_id,)).fetchone()


def orderable(conn, shop):
    if not shop or not shop["active"]:
        return False
    owner = conn.execute("SELECT active FROM users WHERE id=?",
                         (shop["user_id"],)).fetchone()
    if not owner or not owner["active"]:
        return False
    exp = shop["sub_expiry"]
    if exp and date.today().isoformat() > exp:
        return False
    return True


def blocked_notice(chat_id):
    tg_send(chat_id,
            "ဆိုင်သည် ယာယီ ပိတ်ထားပါသည်။ နောက်မှ ပြန်လည် ကြိုးစားပါ။ 🙏")


def handle_start(conn, chat_id, param):
    shop = None
    if param and param.startswith("shop_"):
        shop = conn.execute("SELECT * FROM shops WHERE shopcode=?",
                            (param[5:],)).fetchone()
    state = get_bot_state(conn, chat_id)
    if shop is None and state["shop_id"]:
        shop = shop_by_id(conn, state["shop_id"])
    if shop is None:
        set_bot_state(conn, chat_id, None, "idle", {})
        tg_send(chat_id,
                "မင်္ဂလာပါ 🙏 ဆိုင်တစ်ဆိုင်၏ လင့်ခ် မှတစ်ဆင့် ဝင်ရောက်ပါ။"
                " (ဆိုင်မှ ပေးသော t.me လင့်ခ်ကို နှိပ်ပါ)")
        return
    set_bot_state(conn, chat_id, shop["id"], "idle", {})
    tg_send(chat_id,
            "မင်္ဂလာပါ 🙏 %s မှ ကြိုဆိုပါတယ်။\nအောက်က ခလုတ်များဖြင့်"
            " ပစ္စည်း ကြည့်ခြင်း၊ မှာယူခြင်း၊ မေးခွန်း မေးခြင်း"
            " လုပ်နိုင်ပါတယ်။" % (shop["name"] or "ဆိုင်"),
            main_menu_kb())


def start_checkout(conn, chat_id, shop, state):
    if not state["data"].get("cart"):
        tg_send(chat_id, "ဈေးခြင်း အလွတ် ဖြစ်နေပါတယ်။", main_menu_kb())
        return
    if not orderable(conn, shop):
        blocked_notice(chat_id)
        set_bot_state(conn, chat_id, shop["id"], "idle",
                      dict(state["data"]))  # keep the cart
        return
    data = dict(state["data"])
    set_bot_state(conn, chat_id, shop["id"], "await_name", data)
    tg_send(chat_id, "မှာယူရန် သင့် အမည် ကို ပို့ပေးပါ:")


def finish_order(conn, chat_id, shop, state, from_user):
    data = state["data"]
    total, items = cart_total(conn, data.get("cart", []))
    if not items:
        tg_send(chat_id, "ဈေးခြင်း အလွတ် ဖြစ်နေပါတယ်။", main_menu_kb())
        set_bot_state(conn, chat_id, shop["id"], "idle", {})
        return
    if not orderable(conn, shop):
        blocked_notice(chat_id)
        set_bot_state(conn, chat_id, shop["id"], "idle", {})
        return
    cur = conn.execute(
        "INSERT INTO orders (shop_id, cust_name, cust_phone, cust_address,"
        " items_json, total, status, tg_chat_id, created_at)"
        " VALUES (?,?,?,?,?,?, 'new', ?, ?)",
        (shop["id"], data.get("name", ""), data.get("phone", ""),
         data.get("address", ""), json.dumps(items), total, chat_id, now()))
    order_id = cur.lastrowid
    conn.execute("INSERT INTO order_events (order_id, status, ts)"
                 " VALUES (?, 'new', ?)", (order_id, now()))
    conn.commit()
    lines = ["✅ အော်ဒါ ရရှိပါပြီ (Order #%d)" % order_id]
    for it in items:
        lines.append("• %s × %d = %s" % (it["name"], it["qty"],
                                         money(it["price"] * it["qty"])))
    lines.append("စုစုပေါင်း: %s" % money(total))
    if shop["payment_text"]:
        lines.append("\n💳 ငွေပေးချေရန်:\n" + shop["payment_text"])
    lines.append("\nကျေးဇူးတင်ပါတယ် 🙏 ဆိုင်မှ မကြာမီ ဆက်သွယ်ပါမယ်။")
    tg_send(chat_id, "\n".join(lines), main_menu_kb())
    if shop["tg_chat_id"]:
        alert = ["🛎 အော်ဒါ အသစ် #%d — %s" % (order_id, shop["name"] or "ဆိုင်"),
                 "အမည်: " + data.get("name", ""),
                 "ဖုန်း: " + data.get("phone", ""),
                 "လိပ်စာ: " + data.get("address", "")]
        for it in items:
            alert.append("• %s × %d = %s" % (it["name"], it["qty"],
                                             money(it["price"] * it["qty"])))
        alert.append("စုစုပေါင်း: %s" % money(total))
        tg_send(shop["tg_chat_id"], "\n".join(alert))
    set_bot_state(conn, chat_id, shop["id"], "idle", {})


def handle_callback(conn, cb):
    chat_id = cb["message"]["chat"]["id"]
    data = cb.get("data", "")
    tg_answer_callback(cb["id"])
    state = get_bot_state(conn, chat_id)
    shop = shop_by_id(conn, state["shop_id"])
    if data == "menu:home":
        if shop:
            set_bot_state(conn, chat_id, shop["id"], "idle",
                          {"cart": state["data"].get("cart", [])})
            tg_send(chat_id, "🏠 မူလ စာမျက်နှာ", main_menu_kb())
        return
    if shop is None:
        tg_send(chat_id, "ဆိုင်လင့်ခ် မှတစ်ဆင့် အရင် ဝင်ရောက်ပါ။")
        return
    if data == "menu:products":
        show_products(conn, chat_id, shop)
    elif data == "menu:faq":
        show_faq_topics(chat_id)
    elif data == "menu:contact":
        tg_send(chat_id, builtin_reply(conn, shop, "contact"), main_menu_kb())
    elif data.startswith("faq:"):
        tg_send(chat_id, builtin_reply(conn, shop, data[4:]), main_menu_kb())
    elif data.startswith("prod:"):
        try:
            pid = int(data[5:])
        except ValueError:
            return
        p = conn.execute(
            "SELECT * FROM products WHERE id=? AND shop_id=? AND active=1",
            (pid, shop["id"])).fetchone()
        if not p:
            tg_send(chat_id, "ထိုပစ္စည်း မရှိတော့ပါ။")
            return
        if p["photo"]:
            path = os.path.join(UPLOAD_DIR, str(shop["id"]), p["photo"])
            if os.path.exists(path):
                tg_send_photo(chat_id, path,
                              "%s — %s" % (p["name"], money(p["price"])))
        st_data = dict(state["data"])
        st_data["pending_pid"] = pid
        set_bot_state(conn, chat_id, shop["id"], "await_qty", st_data)
        qty_kb = kb([[btn("1", "qty:1"), btn("2", "qty:2"), btn("3", "qty:3"),
                      btn("4", "qty:4"), btn("5", "qty:5")],
                     [btn("❌ ပယ်ဖျက်", "menu:home")]])
        tg_send(chat_id, "%s — %s\nအရေအတွက် ရွေးပါ (သို့) ကိန်းဂဏန်း"
                " ရိုက်ပို့နိုင်ပါတယ်:" % (p["name"], money(p["price"])),
                qty_kb)
    elif data.startswith("qty:"):
        try:
            qty = int(data[4:])
        except ValueError:
            return
        add_to_cart(conn, chat_id, shop, state, qty)
    elif data == "checkout":
        start_checkout(conn, chat_id, shop, state)
    elif data == "confirm":
        if state["state"] == "confirm":
            finish_order(conn, chat_id, shop, state,
                         cb.get("from", {}))
    elif data == "cancel_order":
        set_bot_state(conn, chat_id, shop["id"], "idle", {})
        tg_send(chat_id, "အော်ဒါ ပယ်ဖျက်လိုက်ပါပြီ။", main_menu_kb())


def add_to_cart(conn, chat_id, shop, state, qty):
    data = dict(state["data"])
    pid = data.get("pending_pid")
    if pid is None or qty < 1 or qty > 999:
        tg_send(chat_id, "အရေအတွက် မှန်ကန်စွာ ရွေးပါ။")
        return
    p = conn.execute(
        "SELECT * FROM products WHERE id=? AND shop_id=? AND active=1",
        (pid, shop["id"])).fetchone()
    if not p:
        tg_send(chat_id, "ထိုပစ္စည်း မရှိတော့ပါ။")
        set_bot_state(conn, chat_id, shop["id"], "idle", data)
        return
    cart = data.get("cart", [])
    for entry in cart:
        if entry["pid"] == pid:
            entry["qty"] += qty
            break
    else:
        cart.append({"pid": pid, "qty": qty})
    data["cart"] = cart
    data.pop("pending_pid", None)
    set_bot_state(conn, chat_id, shop["id"], "idle", data)
    tg_send(chat_id, cart_text(conn, cart) +
            "\nထပ်ထည့်ဦးမလား၊ မှာယူမလား?",
            kb([[btn("➕ ထပ်ထည့်မယ်", "menu:products"),
                 btn("✅ မှာမယ်", "checkout")],
                [btn("🏠 မူလ စာမျက်နှာ", "menu:home")]]))


def handle_message(conn, msg):
    chat_id = msg["chat"]["id"]
    text = (msg.get("text") or "").strip()
    from_user = msg.get("from", {})

    # 1) Telegram link code (owner linking their chat to a shop)
    if re.fullmatch(r"\d{8}", text):
        row = conn.execute(
            "SELECT * FROM link_codes WHERE code=? AND used=0"
            " AND expires_at>?", (text, now())).fetchone()
        if row:
            conn.execute("UPDATE shops SET tg_chat_id=? WHERE id=?",
                         (chat_id, row["shop_id"]))
            conn.execute("UPDATE link_codes SET used=1 WHERE code=?",
                         (text,))
            conn.commit()
            shop = shop_by_id(conn, row["shop_id"])
            tg_send(chat_id, "✅ ချိတ်ဆက်ပြီးပါပြီ။ %s ၏ အော်ဒါ"
                    " အကြောင်းကြားချက်များ ဒီ chat သို့ ရောက်ပါမယ်။"
                    % (shop["name"] if shop else "ဆိုင်"))
            return

    state = get_bot_state(conn, chat_id)

    # 2) /start
    if text.startswith("/start"):
        parts = text.split(maxsplit=1)
        handle_start(conn, chat_id, parts[1] if len(parts) > 1 else "")
        return
    if text in ("/menu", "/help"):
        shop = shop_by_id(conn, state["shop_id"])
        if shop:
            tg_send(chat_id, "🏠 မူလ စာမျက်နှာ", main_menu_kb())
        else:
            tg_send(chat_id, "ဆိုင်လင့်ခ် မှတစ်ဆင့် အရင် ဝင်ရောက်ပါ။")
        return

    shop = shop_by_id(conn, state["shop_id"])
    if shop is None:
        tg_send(chat_id, "မင်္ဂလာပါ 🙏 ဆိုင်တစ်ဆိုင်၏ လင့်ခ် မှတစ်ဆင့်"
                " ဝင်ရောက်ပါ။")
        return

    # 3) Checkout text steps
    st = state["state"]
    data = dict(state["data"])
    if st == "await_qty" and re.fullmatch(r"\d{1,3}", text):
        add_to_cart(conn, chat_id, shop, state, int(text))
        return
    if st == "await_name":
        data["name"] = text[:120]
        set_bot_state(conn, chat_id, shop["id"], "await_phone", data)
        tg_send(chat_id, "ဆက်သွယ်ရန် ဖုန်းနံပါတ် ပို့ပေးပါ:")
        return
    if st == "await_phone":
        data["phone"] = text[:40]
        set_bot_state(conn, chat_id, shop["id"], "await_address", data)
        tg_send(chat_id, "ပို့ဆောင်ရမည့် လိပ်စာ အပြည့်အစုံ ပို့ပေးပါ:")
        return
    if st == "await_address":
        data["address"] = text[:500]
        set_bot_state(conn, chat_id, shop["id"], "confirm", data)
        summary = [cart_text(conn, data.get("cart", [])),
                   "အမည်: " + data.get("name", ""),
                   "ဖုန်း: " + data.get("phone", ""),
                   "လိပ်စာ: " + data.get("address", ""),
                   "\nအတည်ပြုမှာ သေချာပါသလား?"]
        tg_send(chat_id, "\n".join(summary),
                kb([[btn("✅ အတည်ပြု", "confirm"),
                     btn("❌ ပယ်ဖျက်", "cancel_order")]]))
        return
    if st == "confirm":
        tg_send(chat_id, "အတည်ပြု ခလုတ်ကို နှိပ်ပါ (သို့) ပယ်ဖျက်ပါ။")
        return

    # 4) FAQ keyword match on free text
    reply = faq_match(conn, shop, text)
    if reply is not None:
        tg_send(chat_id, reply, main_menu_kb())
        return

    # 5) Unmatched -> forward to shop owner chat
    if shop["tg_chat_id"] and shop["tg_chat_id"] != chat_id:
        who = from_user.get("first_name", "") or "Customer"
        uname = from_user.get("username")
        who += " (@%s)" % uname if uname else ""
        who += " [id:%s]" % from_user.get("id", "?")
        tg_send(shop["tg_chat_id"],
                "💬 ဝယ်သူ၏ မေးခွန်း (%s)\n%s\n\n%s"
                % (shop["name"] or "ဆိုင်", who, text))
    tg_send(chat_id, "ဆိုင်ပိုင်ရှင် ခဏနေ ပြန်ဖြေပေးပါမယ် 🙏",
            main_menu_kb())


def handle_update(update):
    """Entry point for one Telegram update dict (also used by tests)."""
    conn = db_bg()
    try:
        if "callback_query" in update:
            handle_callback(conn, update["callback_query"])
        elif "message" in update:
            handle_message(conn, update["message"])
    finally:
        conn.close()


def bot_poller(stop_event, token):
    if TG_STUB:
        # No network in stub mode; idle until stopped so the poller
        # lifecycle (start/stop on settings save) stays observable.
        stop_event.wait()
        return
    offset = 0
    while not stop_event.is_set():
        try:
            data = urllib.parse.urlencode(
                {"offset": offset, "timeout": 30}).encode()
            req = urllib.request.Request(
                "https://api.telegram.org/bot%s/getUpdates" % token,
                data=data)
            with urllib.request.urlopen(req, timeout=45) as resp:
                result = json.loads(resp.read().decode())
            for upd in result.get("result", []):
                offset = upd["update_id"] + 1
                try:
                    handle_update(upd)
                except Exception as exc:  # keep polling no matter what
                    app.logger.warning("bot update failed: %s", exc)
        except Exception as exc:
            app.logger.warning("bot poll failed: %s", exc)
            stop_event.wait(5)


_poller_lock = threading.Lock()
_poller_thread = None
_poller_stop = None


def start_poller():
    """Start the bot poller with the current TG_TOKEN (no-op without a
    token, or when a live poller is already running)."""
    global _poller_thread, _poller_stop
    with _poller_lock:
        if not TG_TOKEN:
            return False
        if (_poller_thread is not None and _poller_thread.is_alive()
                and _poller_stop is not None
                and not _poller_stop.is_set()):
            return True
        _poller_stop = threading.Event()
        _poller_thread = threading.Thread(
            target=bot_poller, args=(_poller_stop, TG_TOKEN), daemon=True)
        _poller_thread.start()
        return True


def stop_poller():
    global _poller_thread, _poller_stop
    with _poller_lock:
        if _poller_stop is not None:
            _poller_stop.set()
        thread = _poller_thread
        _poller_thread = None
        _poller_stop = None
    if thread is not None:
        thread.join(timeout=2)


def poller_running():
    with _poller_lock:
        return bool(_poller_thread is not None
                    and _poller_thread.is_alive()
                    and _poller_stop is not None
                    and not _poller_stop.is_set())


def restart_poller():
    stop_poller()
    return start_poller()

# ------------------------------------------------------- bot settings -----

def save_env_settings(updates):
    """Write KEY=VALUE updates into the app .env file (chmod 600),
    preserving unrelated lines and dropping duplicate keys."""
    lines = []
    if os.path.exists(ENV_PATH):
        with open(ENV_PATH, encoding="utf-8") as fh:
            lines = fh.read().splitlines()
    seen = set()
    out = []
    for line in lines:
        m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*=", line)
        if m and m.group(1) in updates:
            key = m.group(1)
            if key not in seen:
                out.append("%s=%s" % (key, updates[key]))
                seen.add(key)
        else:
            out.append(line)
    for key, val in updates.items():
        if key not in seen:
            out.append("%s=%s" % (key, val))
    tmp_path = ENV_PATH + ".tmp"
    with open(tmp_path, "w", encoding="utf-8") as fh:
        fh.write("\n".join(out) + "\n")
    os.chmod(tmp_path, 0o600)
    os.replace(tmp_path, ENV_PATH)
    os.chmod(ENV_PATH, 0o600)
    return ENV_PATH


def apply_bot_settings(token, username):
    """Persist bot settings to .env, apply them in-process, and restart
    the poller when the token changed. The token is never rendered
    back into any page or payload — only 'set / not set' is shown."""
    global TG_TOKEN, TG_BOT_USERNAME
    old_token = TG_TOKEN
    save_env_settings({"SHOPBOT_TG_TOKEN": token,
                       "SHOPBOT_TG_USERNAME": username})
    TG_TOKEN = token
    TG_BOT_USERNAME = username
    os.environ["SHOPBOT_TG_TOKEN"] = token
    os.environ["SHOPBOT_TG_USERNAME"] = username
    if token != old_token:
        restart_poller()


start_poller()

# ------------------------------------------------------------ templates ---

from jinja2 import DictLoader, Environment

CSS = """
* { box-sizing: border-box; }
body { font-family: sans-serif; margin: 0; background: #f4f6f8; color: #222; }
header { background: #14532d; color: #fff; padding: 10px 14px; }
header .brand { font-weight: bold; font-size: 18px; }
header nav { margin-top: 6px; display: flex; flex-wrap: wrap; gap: 6px; }
header nav a { color: #d1fae5; text-decoration: none; background: #166534;
  padding: 5px 10px; border-radius: 6px; font-size: 14px; }
main { max-width: 860px; margin: 0 auto; padding: 14px; }
.card { background: #fff; border-radius: 10px; padding: 14px; margin-bottom: 14px;
  box-shadow: 0 1px 3px rgba(0,0,0,.08); }
h1 { font-size: 20px; } h2 { font-size: 17px; margin-top: 0; }
label { display: block; margin: 8px 0 4px; font-size: 14px; }
input, textarea, select { width: 100%; padding: 9px; border: 1px solid #ccc;
  border-radius: 6px; font-size: 15px; }
button, .btn { background: #16a34a; color: #fff; border: 0; padding: 9px 16px;
  border-radius: 6px; font-size: 15px; cursor: pointer; text-decoration: none;
  display: inline-block; }
button.danger { background: #dc2626; }
button.grey { background: #6b7280; }
button.small, .btn.small { padding: 5px 10px; font-size: 13px; }
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { border-bottom: 1px solid #e5e7eb; padding: 7px 6px; text-align: left;
  vertical-align: top; }
.err { background: #fee2e2; color: #991b1b; padding: 9px; border-radius: 6px; }
.ok { background: #dcfce7; color: #166534; padding: 9px; border-radius: 6px; }
.mut { color: #6b7280; font-size: 13px; }
.stat { font-size: 26px; font-weight: bold; }
img.thumb { width: 54px; height: 54px; object-fit: cover; border-radius: 6px; }
code.link { background: #eef2ff; padding: 3px 6px; border-radius: 4px;
  word-break: break-all; }
"""

TEMPLATES = {
"base": """<!doctype html><html lang="my"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{{ title }} — ShopBot</title><style>""" + CSS + """</style></head>
<body><header><span class="brand">🤖 ShopBot</span>
{% if user %}<nav>
{% if user.role == 'admin' %}
<a href="/admin">စီမံခန့်ခွဲမှု</a><a href="/admin/bot-settings">Bot ဆက်တင်</a>
{% else %}
<a href="/dashboard">ခြုံငုံ</a><a href="/products">ပစ္စည်းများ</a>
<a href="/faq">မေးခွန်းများ</a><a href="/orders">အော်ဒါများ</a>
<a href="/settings">ဆိုင် ဆက်တင်</a><a href="/telegram">Telegram</a>
{% endif %}
<form method="post" action="/logout" style="display:inline">{{ csrf_field()|safe }}<button class="small grey">ထွက်မယ်</button></form>
</nav>{% endif %}</header><main>
{% if msg %}<p class="ok">{{ msg }}</p>{% endif %}
{% if err %}<p class="err">{{ err }}</p>{% endif %}
{% block body %}{% endblock %}</main></body></html>""",

"welcome": """{% extends "base" %}{% block body %}
<div class="card"><h1>မင်္ဂလာပါ {{ user.username }}</h1>
{% if no_admin %}
<p>ပထမဆုံး အကောင့် ဖြစ်ပါက စီမံခန့်ခွဲသူ (Admin) အဖြစ် သတ်မှတ်နိုင်ပါတယ်။</p>
<form method="post" action="/claim-admin">{{ csrf_field()|safe }}
<button>Admin အဖြစ် သတ်မှတ်မယ်</button></form>
{% else %}
<p class="mut">သင့် အကောင့်အတွက် ဆိုင် မဖွင့်ရသေးပါ။ စီမံခန့်ခွဲသူ က ဆိုင် ဖွင့်ပေးပါမည်။</p>
{% endif %}
</div>{% endblock %}""",

"error": """{% extends "base" %}{% block body %}
<div class="card"><h1>တစ်ခုခု မှားနေပါတယ်</h1>
<p>တောင်းဆိုချက် မပြည့်စုံပါ။ နောက်သို့ ပြန်သွားပြီး ဖြည့်သွင်းထားသည်များ စစ်ဆေးကာ ပြန်ကြိုးစားပါ။</p>
<p><a href="/">ပင်မ စာမျက်နှာ သို့ ပြန်သွားမယ်</a></p>
</div>{% endblock %}""",

"login": """{% extends "base" %}{% block body %}
<div class="card"><h1>အကောင့် ဝင်ရန်</h1>
<form method="post">{{ csrf_field()|safe }}
<label>အသုံးပြုသူ အမည်</label><input name="username" required>
<label>စကားဝှက်</label><input name="password" type="password" required>
<p><button>ဝင်မယ်</button></p></form>
<p class="mut">အကောင့် မရှိသေးပါက <a href="/register">စာရင်းသွင်းပါ</a></p>
</div>{% endblock %}""",

"register": """{% extends "base" %}{% block body %}
<div class="card"><h1>စာရင်းသွင်းရန်</h1>
<form method="post">{{ csrf_field()|safe }}
<label>အသုံးပြုသူ အမည်</label><input name="username" required>
<label>စကားဝှက် (အနည်းဆုံး ၆ လုံး)</label><input name="password" type="password" required>
<p><button>စာရင်းသွင်းမယ်</button></p></form>
<p class="mut">စာရင်းသွင်းပြီးပါက စီမံခန့်ခွဲသူ က ဆိုင် ဖွင့်ပေးပါမည်။</p>
</div>{% endblock %}""",

"dashboard": """{% extends "base" %}{% block body %}
<div class="card"><h1>🏪 {{ shop.name or 'ဆိုင်' }}</h1>
<p>ယနေ့ အော်ဒါ: <span class="stat">{{ today_count }}</span> ·
အသစ်: <span class="stat">{{ new_count }}</span></p>
{% if expired %}<p class="err">သက်တမ်း ကုန်ဆုံးနေပါသည် ({{ shop.sub_expiry }}) — Bot မှ အော်ဒါ လက်မခံတော့ပါ။ သက်တမ်းတိုးရန် စီမံခန့်ခွဲသူနှင့် ဆက်သွယ်ပါ။</p>
{% elif shop.sub_expiry %}<p class="mut">သက်တမ်း: {{ shop.sub_expiry }} ထိ</p>{% endif %}
<p>ဆိုင် Bot လင့်ခ်: <code class="link">{{ bot_link }}</code></p>
</div>
<div class="card"><h2>နောက်ဆုံး အော်ဒါများ</h2>
{% if recent %}<table><tr><th>#</th><th>အမည်</th><th>စုစုပေါင်း</th><th>အခြေအနေ</th></tr>
{% for o in recent %}<tr><td>{{ o.id }}</td><td>{{ o.cust_name }}</td>
<td>{{ money(o.total) }}</td><td>{{ o.status }}</td></tr>{% endfor %}</table>
{% else %}<p class="mut">အော်ဒါ မရှိသေးပါ။</p>{% endif %}
</div>{% endblock %}""",

"products": """{% extends "base" %}{% block body %}
<div class="card"><h2>ပစ္စည်း အသစ် ထည့်ရန်</h2>
<form method="post" action="/products" enctype="multipart/form-data">{{ csrf_field()|safe }}
<label>အမည်</label><input name="name" required>
<label>ဈေးနှုန်း (ကျပ်)</label><input name="price" type="number" min="0" required>
<label>ဓာတ်ပုံ (ရွေးချယ်နိုင်၊ ≤ 5MB)</label><input name="photo" type="file" accept=".png,.jpg,.jpeg,.webp">
<label>အစီအစဉ် နံပါတ်</label><input name="sort" type="number" value="0">
<p><button>ထည့်မယ်</button></p></form></div>
<div class="card"><h2>ပစ္စည်းများ ({{ products|length }})</h2>
<table><tr><th>ပုံ</th><th>အမည်</th><th>ဈေး</th><th>အခြေအနေ</th><th></th></tr>
{% for p in products %}<tr>
<td>{% if p.photo %}<img class="thumb" src="/product-photo/{{ p.id }}">{% endif %}</td>
<td>{{ p.name }}</td><td>{{ money(p.price) }}</td>
<td>{{ 'ဖွင့်' if p.active else 'ပိတ်' }}</td>
<td><a class="btn small grey" href="/products/{{ p.id }}/edit">ပြင်ရန်</a></td>
</tr>{% endfor %}</table></div>{% endblock %}""",

"product_edit": """{% extends "base" %}{% block body %}
<div class="card"><h2>ပစ္စည်း ပြင်ရန်</h2>
<form method="post" action="/products/{{ p.id }}/edit" enctype="multipart/form-data">{{ csrf_field()|safe }}
<label>အမည်</label><input name="name" value="{{ p.name }}" required>
<label>ဈေးနှုန်း (ကျပ်)</label><input name="price" type="number" min="0" value="{{ p.price }}" required>
<label>ဓာတ်ပုံ အသစ် (မပြောင်းလိုပါက အလွတ်ထားပါ)</label><input name="photo" type="file" accept=".png,.jpg,.jpeg,.webp">
<label>အစီအစဉ် နံပါတ်</label><input name="sort" type="number" value="{{ p.sort }}">
<p><button>သိမ်းမယ်</button></p></form>
<form method="post" action="/products/{{ p.id }}/toggle">{{ csrf_field()|safe }}
<button class="grey">{{ 'ပိတ်မယ်' if p.active else 'ဖွင့်မယ်' }}</button></form>
<form method="post" action="/products/{{ p.id }}/delete" onsubmit="return confirm('ဖျက်မှာ သေချာပါသလား?')">{{ csrf_field()|safe }}
<button class="danger">ဖျက်မယ်</button></form>
</div>{% endblock %}""",

"faq": """{% extends "base" %}{% block body %}
<div class="card"><h2>အလိုအလျောက် အဖြေ စည်းမျဉ်း အသစ်</h2>
<form method="post" action="/faq">{{ csrf_field()|safe }}
<label>သော့ချက် စကားလုံးများ (ကော်မာ ဖြင့် ခြားပါ) — ဥပမာ: ပို့ခ, delivery, ပို့ဆောင်</label>
<input name="keywords" required>
<label>အဖြေ စာသား</label><textarea name="reply" rows="3" required></textarea>
<label>အစီအစဉ် နံပါတ်</label><input name="sort" type="number" value="0">
<p><button>ထည့်မယ်</button></p></form>
<p class="mut">အလိုအလျောက် ပါဝင်သော အဖြေများ: ဈေးနှုန်းစာရင်း (ပစ္စည်းများမှ)၊ ပို့ဆောင်မှု၊ လိပ်စာ/ဖွင့်ချိန်၊ ငွေပေးချေမှု — ဆိုင် ဆက်တင် မှ ပြင်နိုင်ပါတယ်။</p></div>
<div class="card"><h2>စည်းမျဉ်းများ ({{ rules|length }})</h2>
<table><tr><th>သော့ချက်</th><th>အဖြေ</th><th></th></tr>
{% for r in rules %}<tr><td>{{ r.keywords }}</td><td>{{ r.reply }}</td>
<td><a class="btn small grey" href="/faq/{{ r.id }}/edit">ပြင်ရန်</a></td></tr>
{% endfor %}</table></div>{% endblock %}""",

"faq_edit": """{% extends "base" %}{% block body %}
<div class="card"><h2>စည်းမျဉ်း ပြင်ရန်</h2>
<form method="post" action="/faq/{{ r.id }}/edit">{{ csrf_field()|safe }}
<label>သော့ချက် စကားလုံးများ</label><input name="keywords" value="{{ r.keywords }}" required>
<label>အဖြေ စာသား</label><textarea name="reply" rows="3" required>{{ r.reply }}</textarea>
<label>အစီအစဉ် နံပါတ်</label><input name="sort" type="number" value="{{ r.sort }}">
<p><button>သိမ်းမယ်</button></p></form>
<form method="post" action="/faq/{{ r.id }}/delete" onsubmit="return confirm('ဖျက်မှာ သေချာပါသလား?')">{{ csrf_field()|safe }}
<button class="danger">ဖျက်မယ်</button></form>
</div>{% endblock %}""",

"orders": """{% extends "base" %}{% block body %}
<div class="card"><h2>အော်ဒါများ</h2>
{% if orders %}<table><tr><th>#</th><th>အချိန်</th><th>ဝယ်သူ</th><th>ပစ္စည်းများ</th><th>စုစုပေါင်း</th><th>အခြေအနေ</th><th></th></tr>
{% for o in orders %}<tr><td>{{ o.id }}</td><td>{{ fmt_ts(o.created_at) }}</td>
<td>{{ o.cust_name }}<br><span class="mut">{{ o.cust_phone }}<br>{{ o.cust_address }}</span></td>
<td>{% for it in o['items'] %}• {{ it.name }} × {{ it.qty }}<br>{% endfor %}
<span class="mut">{{ o.history }}</span></td>
<td>{{ money(o.total) }}</td><td>{{ o.status }}</td>
<td><form method="post" action="/orders/{{ o.id }}/status">{{ csrf_field()|safe }}
<select name="status">
{% for s in ['new','confirmed','delivered','cancelled'] %}<option value="{{ s }}" {% if o.status == s %}selected{% endif %}>{{ s }}</option>{% endfor %}
</select><button class="small">ပြောင်းမယ်</button></form></td></tr>{% endfor %}</table>
{% else %}<p class="mut">အော်ဒါ မရှိသေးပါ။</p>{% endif %}
</div>{% endblock %}""",

"settings": """{% extends "base" %}{% block body %}
<div class="card"><h2>ဆိုင် ဆက်တင်</h2>
<form method="post" action="/settings">{{ csrf_field()|safe }}
<label>ဆိုင် အမည်</label><input name="name" value="{{ shop.name }}">
<label>ဖုန်း</label><input name="phone" value="{{ shop.phone }}">
<label>လိပ်စာ</label><textarea name="address" rows="2">{{ shop.address }}</textarea>
<label>ဖွင့်ချိန်</label><input name="hours" value="{{ shop.hours }}">
<label>ပို့ဆောင်မှု အချက်အလက်</label><textarea name="delivery_info" rows="3">{{ shop.delivery_info }}</textarea>
<label>ငွေပေးချေမှု အချက်အလက် (KPay/Wave နံပါတ် စသည် — အော်ဒါ အတည်ပြု စာတွင် ပြပါမည်)</label>
<textarea name="payment_text" rows="3">{{ shop.payment_text }}</textarea>
<p><button>သိမ်းမယ်</button></p></form></div>{% endblock %}""",

"telegram": """{% extends "base" %}{% block body %}
<div class="card"><h2>Telegram ချိတ်ဆက်မှု</h2>
<p>ဆိုင် Bot လင့်ခ် (ဝယ်သူများကို မျှဝေရန်):</p>
<p><code class="link" id="botlink">{{ bot_link }}</code>
<button type="button" class="small grey" onclick="navigator.clipboard.writeText(document.getElementById('botlink').textContent)">ကူးယူမယ်</button></p>
{% if shop.tg_chat_id %}<p class="ok">✅ အော်ဒါ အကြောင်းကြားချက် chat ချိတ်ထားပြီး (chat id: {{ shop.tg_chat_id }})</p>
{% else %}<p class="err">အော်ဒါ အကြောင်းကြားချက် chat မချိတ်ရသေးပါ။</p>{% endif %}
<form method="post" action="/telegram/code">{{ csrf_field()|safe }}
<p><button>ချိတ်ဆက် ကုဒ် ထုတ်မယ်</button></p></form>
{% if code %}<p>ဒီ ကုဒ် ကို Bot ထဲသို့ ပို့ပါ (၁၀ မိနစ် အတွင်း):</p>
<p style="font-size:28px;font-weight:bold;letter-spacing:3px">{{ code }}</p>{% endif %}
<p class="mut">ကုဒ် အသစ် ထုတ်ရင် အရင် chat အစား အသစ် ချိတ်သွားပါမည်။</p>
</div>{% endblock %}""",

"admin": """{% extends "base" %}{% block body %}
<div class="card"><h2>Telegram Bot</h2>
<p>Token: {{ 'သတ်မှတ်ထားပြီး (Bot အလုပ်လုပ်နေပါတယ်)' if bot_token_set else 'မရှိသေး — Bot အလုပ် မလုပ်ပါ' }}
· Username: {{ bot_username or '—' }}</p>
<p><a class="btn small" href="/admin/bot-settings">Bot ဆက်တင် ပြင်ရန်</a></p></div>
<div class="card"><h2>ဆိုင် အသစ် ဖွင့်ရန်</h2>
<form method="post" action="/admin/shops">{{ csrf_field()|safe }}
<label>အသုံးပြုသူ အမည် (အသစ် သို့မဟုတ် ရှိပြီးသား ဆိုင်မရှိသော အကောင့်)</label><input name="username" required>
<label>စကားဝှက် (အကောင့် အသစ် အတွက်သာ)</label><input name="password" type="text">
<label>ဆိုင် အမည်</label><input name="shop_name" required>
<label>သက်တမ်း ကုန်ရက် (YYYY-MM-DD၊ အလွတ်ထားလျှင် သက်တမ်း မကန့်သတ်)</label><input name="sub_expiry" placeholder="2026-12-31">
<p><button>ဖွင့်မယ်</button></p></form></div>
<div class="card"><h2>ဆိုင်များ</h2>
<table><tr><th>ဆိုင်</th><th>အကောင့်</th><th>ကုဒ်</th><th>အခြေအနေ</th><th>သက်တမ်း</th><th></th></tr>
{% for s in shops %}<tr><td>{{ s.name }}</td><td>{{ s.username }}</td>
<td>{{ s.shopcode }}</td>
<td>ဆိုင်: {{ 'ဖွင့်' if s.active else 'ပိတ်' }} / အကောင့်: {{ 'ဖွင့်' if s.user_active else 'ပိတ်' }}</td>
<td><form method="post" action="/admin/shops/{{ s.id }}/expiry">{{ csrf_field()|safe }}
<input name="sub_expiry" value="{{ s.sub_expiry or '' }}" placeholder="YYYY-MM-DD" style="width:120px">
<button class="small">သတ်မှတ်မယ်</button></form></td>
<td><form method="post" action="/admin/shops/{{ s.id }}/toggle">{{ csrf_field()|safe }}
<button class="small grey">ဆိုင် ဖွင့်/ပိတ်</button></form>
<form method="post" action="/admin/users/{{ s.user_id }}/toggle">{{ csrf_field()|safe }}
<button class="small grey">အကောင့် ဖွင့်/ပိတ်</button></form></td></tr>{% endfor %}</table></div>
<div class="card"><h2>ဆိုင် မရှိသေးသော အကောင့်များ</h2>
{% if pending %}<table><tr><th>အမည်</th><th>အခြေအနေ</th><th></th></tr>
{% for u in pending %}<tr><td>{{ u.username }}</td><td>{{ 'ဖွင့်' if u.active else 'ပိတ်' }}</td>
<td><form method="post" action="/admin/users/{{ u.id }}/toggle">{{ csrf_field()|safe }}
<button class="small grey">အကောင့် ဖွင့်/ပိတ်</button></form></td></tr>{% endfor %}</table>
{% else %}<p class="mut">မရှိပါ။</p>{% endif %}</div>
<div class="card"><h2>အော်ဒါ အားလုံး (နောက်ဆုံး ၁၀၀)</h2>
<table><tr><th>#</th><th>အချိန်</th><th>ဆိုင်</th><th>ဝယ်သူ</th><th>စုစုပေါင်း</th><th>အခြေအနေ</th></tr>
{% for o in all_orders %}<tr><td>{{ o.id }}</td><td>{{ fmt_ts(o.created_at) }}</td>
<td>{{ o.shop_name }}</td><td>{{ o.cust_name }} ({{ o.cust_phone }})</td>
<td>{{ money(o.total) }}</td><td>{{ o.status }}</td></tr>{% endfor %}</table></div>
{% endblock %}""",

"bot_settings": """{% extends "base" %}{% block body %}
<div class="card"><h2>Telegram Bot ဆက်တင်</h2>
<p>Bot token အခြေအနေ: {% if token_set %}<b>သတ်မှတ်ထားပြီး</b> — Bot အလုပ်လုပ်နေပါတယ်။{% else %}<b>မရှိသေး</b> — Bot အလုပ် မလုပ်ပါ။{% endif %}</p>
<form method="post" action="/admin/bot-settings">{{ csrf_field()|safe }}
<label>Bot token အသစ် (BotFather မှ ရသော token — မပြောင်းလိုပါက အလွတ်ထားပါ)</label>
<input name="tg_token" type="password" autocomplete="off" placeholder="အလွတ်ထားလျှင် လက်ရှိ token ကို ဆက်သုံးပါမည်">
<label style="display:flex;gap:8px;align-items:center"><input type="checkbox" name="clear_token" value="1" style="width:auto"> Token ဖျက်မယ် (Bot ပိတ်မယ်)</label>
<label>Bot username (@ မပါဘဲ — ဥပမာ: my_shop_bot)</label>
<input name="tg_username" value="{{ bot_username }}" autocomplete="off">
<p><button>သိမ်းမယ်</button></p></form>
<p class="mut">သိမ်းလိုက်သည်နှင့် ဆက်တင် ချက်ချင်း အကျိုးသက်ရောက်ပါတယ် — service restart လုပ်စရာ မလိုပါ။ လုံခြုံရေး အရ token ကို ဘယ် စာမျက်နှာတွင်မှ ပြန်လည် မပြပါ။</p>
</div>{% endblock %}""",
}

jinja = Environment(loader=DictLoader(TEMPLATES), autoescape=True)
jinja.globals["csrf_field"] = csrf_field
jinja.globals["money"] = money
jinja.globals["fmt_ts"] = fmt_ts


def render(name, title="", msg=None, err=None, **ctx):
    ctx["user"] = current_user()
    ctx["title"] = title
    ctx["msg"] = msg
    ctx["err"] = err
    return jinja.get_template(name).render(**ctx)


def bot_link(shop):
    if not TG_BOT_USERNAME:
        return "(SHOPBOT_TG_USERNAME သတ်မှတ်ထားခြင်း မရှိပါ)"
    return "https://t.me/%s?start=shop_%s" % (TG_BOT_USERNAME, shop["shopcode"])

# ---------------------------------------------------------------- routes --

@app.route("/health")
def health():
    return {"ok": True, "app": "shopbot"}


@app.route("/")
def index():
    user = current_user()
    if not user:
        return redirect(url_for("login"))
    if user["role"] == "admin":
        return redirect(url_for("admin_panel"))
    if not current_shop():
        return redirect(url_for("welcome"))
    return redirect(url_for("dashboard"))


@app.route("/welcome")
@login_required
def welcome():
    user = current_user()
    if user["role"] == "admin":
        return redirect(url_for("admin_panel"))
    if current_shop():
        return redirect(url_for("dashboard"))
    no_admin = not db().execute(
        "SELECT 1 FROM users WHERE role='admin'").fetchone()
    return render("welcome", title="ကြိုဆိုပါတယ်", no_admin=no_admin)


@app.route("/register", methods=["GET", "POST"])
def register():
    err = None
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        if len(username) < 3:
            err = "အသုံးပြုသူ အမည် အနည်းဆုံး ၃ လုံး လိုပါတယ်။"
        elif len(password) < 6:
            err = "စကားဝှက် အနည်းဆုံး ၆ လုံး လိုပါတယ်။"
        else:
            conn = db()
            exists = conn.execute("SELECT 1 FROM users WHERE username_lc=?",
                                  (username.lower(),)).fetchone()
            if exists:
                err = "ထို အမည် သုံးပြီး ဖြစ်နေပါတယ်။"
            else:
                # The very first account starts active so it can log in
                # and claim admin; later registrations wait for admin
                # activation.
                first = not conn.execute("SELECT 1 FROM users").fetchone()
                conn.execute(
                    "INSERT INTO users (username, username_lc, pass_hash,"
                    " role, active, created_at) VALUES (?,?,?,'shop',?,?)",
                    (username, username.lower(),
                     generate_password_hash(password), 1 if first else 0,
                     now()))
                conn.commit()
                return redirect(url_for("login"))
    return render("register", title="စာရင်းသွင်းရန်", err=err)


@app.route("/login", methods=["GET", "POST"])
def login():
    err = None
    if request.method == "POST":
        username = request.form.get("username", "").strip()
        password = request.form.get("password", "")
        lc = username.lower()
        if is_locked(lc):
            err = "ဝင်ရောက် ကြိုးစားမှု များလွန်း၍ ၁၅ မိနစ် ယာယီ ပိတ်ထားပါသည်။"
        else:
            user = db().execute("SELECT * FROM users WHERE username_lc=?",
                                (lc,)).fetchone()
            if not user or not check_password_hash(user["pass_hash"], password):
                record_fail(lc)
                err = "အမည် သို့မဟုတ် စကားဝှက် မှားနေပါတယ်။"
            elif not user["active"] and user["role"] != "admin":
                err = "အကောင့် မဖွင့်ရသေးပါ။ စီမံခန့်ခွဲသူနှင့် ဆက်သွယ်ပါ။"
            else:
                clear_fails(lc)
                token = create_session(user["id"])
                resp = redirect(url_for("index"))
                resp.set_cookie("sb_session", token, httponly=True,
                                samesite="Lax", max_age=SESSION_TTL)
                return resp
    return render("login", title="အကောင့် ဝင်ရန်", err=err)


@app.route("/logout", methods=["POST"])
@login_required
def logout():
    token = request.cookies.get("sb_session")
    if token:
        conn = db()
        conn.execute("DELETE FROM sessions WHERE token_hash=?",
                     (_token_hash(token),))
        conn.commit()
    resp = redirect(url_for("login"))
    resp.delete_cookie("sb_session")
    return resp


@app.route("/claim-admin", methods=["POST"])
@login_required
def claim_admin():
    conn = db()
    admin = conn.execute("SELECT 1 FROM users WHERE role='admin'").fetchone()
    if admin:
        abort(403)
    user = current_user()
    conn.execute("UPDATE users SET role='admin', active=1 WHERE id=?",
                 (user["id"],))
    conn.commit()
    return redirect(url_for("admin_panel"))

# ------------------------------------------------------------- dashboard --

@app.route("/dashboard")
@shop_required
def dashboard():
    shop = current_shop()
    conn = db()
    today_start = time.mktime(time.strptime(
        time.strftime("%Y-%m-%d"), "%Y-%m-%d"))
    today_count = conn.execute(
        "SELECT COUNT(*) c FROM orders WHERE shop_id=? AND created_at>=?",
        (shop["id"], today_start)).fetchone()["c"]
    new_count = conn.execute(
        "SELECT COUNT(*) c FROM orders WHERE shop_id=? AND status='new'",
        (shop["id"],)).fetchone()["c"]
    recent = conn.execute(
        "SELECT * FROM orders WHERE shop_id=? ORDER BY id DESC LIMIT 10",
        (shop["id"],)).fetchall()
    return render("dashboard", title="ခြုံငုံ", shop=shop,
                  today_count=today_count, new_count=new_count,
                  recent=recent, expired=shop_expired(shop),
                  bot_link=bot_link(shop))


def save_photo(shop_id, file_storage):
    """Validate + store an uploaded photo; return stored filename or None."""
    if not file_storage or not file_storage.filename:
        return None
    ext = file_storage.filename.rsplit(".", 1)[-1].lower() \
        if "." in file_storage.filename else ""
    if ext not in PHOTO_EXTS:
        abort(400)
    data = file_storage.read()
    if len(data) > MAX_PHOTO_BYTES:
        abort(400)
    name = secrets.token_hex(12) + "." + ext
    shop_dir = os.path.join(UPLOAD_DIR, str(shop_id))
    os.makedirs(shop_dir, exist_ok=True)
    with open(os.path.join(shop_dir, name), "wb") as fh:
        fh.write(data)
    return name


@app.route("/products", methods=["GET", "POST"])
@shop_required
def products():
    shop = current_shop()
    conn = db()
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        price = request.form.get("price", "0")
        sort = request.form.get("sort", "0")
        if not name:
            abort(400)
        try:
            price = int(price)
            sort = int(sort)
        except ValueError:
            abort(400)
        photo = save_photo(shop["id"], request.files.get("photo"))
        conn.execute(
            "INSERT INTO products (shop_id, name, price, photo, active, sort,"
            " created_at) VALUES (?,?,?,?,1,?,?)",
            (shop["id"], name[:200], max(price, 0), photo, sort, now()))
        conn.commit()
        return redirect(url_for("products"))
    rows = conn.execute(
        "SELECT * FROM products WHERE shop_id=? ORDER BY sort, id",
        (shop["id"],)).fetchall()
    return render("products", title="ပစ္စည်းများ", products=rows)


def _own_product_or_404(shop, pid):
    row = db().execute("SELECT * FROM products WHERE id=? AND shop_id=?",
                       (pid, shop["id"])).fetchone()
    if not row:
        abort(404)
    return row


@app.route("/products/<int:pid>/edit", methods=["GET", "POST"])
@shop_required
def product_edit(pid):
    shop = current_shop()
    p = _own_product_or_404(shop, pid)
    conn = db()
    if request.method == "POST":
        name = request.form.get("name", "").strip()
        try:
            price = int(request.form.get("price", "0"))
            sort = int(request.form.get("sort", "0"))
        except ValueError:
            abort(400)
        if not name:
            abort(400)
        photo = save_photo(shop["id"], request.files.get("photo"))
        if photo:
            conn.execute(
                "UPDATE products SET name=?, price=?, sort=?, photo=?"
                " WHERE id=? AND shop_id=?",
                (name[:200], max(price, 0), sort, photo, pid, shop["id"]))
        else:
            conn.execute(
                "UPDATE products SET name=?, price=?, sort=?"
                " WHERE id=? AND shop_id=?",
                (name[:200], max(price, 0), sort, pid, shop["id"]))
        conn.commit()
        return redirect(url_for("products"))
    return render("product_edit", title="ပစ္စည်း ပြင်ရန်", p=p)


@app.route("/products/<int:pid>/toggle", methods=["POST"])
@shop_required
def product_toggle(pid):
    shop = current_shop()
    _own_product_or_404(shop, pid)
    conn = db()
    conn.execute("UPDATE products SET active=1-active WHERE id=? AND shop_id=?",
                 (pid, shop["id"]))
    conn.commit()
    return redirect(url_for("products"))


@app.route("/products/<int:pid>/delete", methods=["POST"])
@shop_required
def product_delete(pid):
    shop = current_shop()
    _own_product_or_404(shop, pid)
    conn = db()
    conn.execute("DELETE FROM products WHERE id=? AND shop_id=?",
                 (pid, shop["id"]))
    conn.commit()
    return redirect(url_for("products"))


@app.route("/product-photo/<int:pid>")
@login_required
def product_photo(pid):
    user = current_user()
    conn = db()
    if user["role"] == "admin":
        p = conn.execute("SELECT * FROM products WHERE id=?",
                         (pid,)).fetchone()
    else:
        shop = current_shop()
        if not shop:
            abort(403)
        p = conn.execute("SELECT * FROM products WHERE id=? AND shop_id=?",
                         (pid, shop["id"])).fetchone()
    if not p or not p["photo"]:
        abort(404)
    path = os.path.join(UPLOAD_DIR, str(p["shop_id"]), p["photo"])
    if not os.path.exists(path):
        abort(404)
    return send_file(path)

# ------------------------------------------------------------------ FAQ ---

@app.route("/faq", methods=["GET", "POST"])
@shop_required
def faq():
    shop = current_shop()
    conn = db()
    if request.method == "POST":
        keywords = request.form.get("keywords", "").strip()
        reply = request.form.get("reply", "").strip()
        try:
            sort = int(request.form.get("sort", "0"))
        except ValueError:
            sort = 0
        if not keywords or not reply:
            abort(400)
        conn.execute(
            "INSERT INTO faq_rules (shop_id, keywords, reply, sort, created_at)"
            " VALUES (?,?,?,?,?)",
            (shop["id"], keywords[:500], reply[:2000], sort, now()))
        conn.commit()
        return redirect(url_for("faq"))
    rules = conn.execute(
        "SELECT * FROM faq_rules WHERE shop_id=? ORDER BY sort, id",
        (shop["id"],)).fetchall()
    return render("faq", title="မေးခွန်းများ", rules=rules)


def _own_rule_or_404(shop, rid):
    row = db().execute("SELECT * FROM faq_rules WHERE id=? AND shop_id=?",
                       (rid, shop["id"])).fetchone()
    if not row:
        abort(404)
    return row


@app.route("/faq/<int:rid>/edit", methods=["GET", "POST"])
@shop_required
def faq_edit(rid):
    shop = current_shop()
    r = _own_rule_or_404(shop, rid)
    conn = db()
    if request.method == "POST":
        keywords = request.form.get("keywords", "").strip()
        reply = request.form.get("reply", "").strip()
        try:
            sort = int(request.form.get("sort", "0"))
        except ValueError:
            sort = 0
        if not keywords or not reply:
            abort(400)
        conn.execute(
            "UPDATE faq_rules SET keywords=?, reply=?, sort=?"
            " WHERE id=? AND shop_id=?",
            (keywords[:500], reply[:2000], sort, rid, shop["id"]))
        conn.commit()
        return redirect(url_for("faq"))
    return render("faq_edit", title="စည်းမျဉ်း ပြင်ရန်", r=r)


@app.route("/faq/<int:rid>/delete", methods=["POST"])
@shop_required
def faq_delete(rid):
    shop = current_shop()
    _own_rule_or_404(shop, rid)
    conn = db()
    conn.execute("DELETE FROM faq_rules WHERE id=? AND shop_id=?",
                 (rid, shop["id"]))
    conn.commit()
    return redirect(url_for("faq"))

# --------------------------------------------------------------- orders ---

ORDER_TRANSITIONS = {
    "new": {"confirmed", "cancelled"},
    "confirmed": {"delivered", "cancelled"},
    "delivered": set(),
    "cancelled": set(),
}


@app.route("/orders")
@shop_required
def orders():
    shop = current_shop()
    conn = db()
    rows = conn.execute(
        "SELECT * FROM orders WHERE shop_id=? ORDER BY id DESC LIMIT 200",
        (shop["id"],)).fetchall()
    out = []
    for o in rows:
        d = dict(o)
        d["items"] = json.loads(o["items_json"])
        evs = conn.execute(
            "SELECT status, ts FROM order_events WHERE order_id=?"
            " ORDER BY id", (o["id"],)).fetchall()
        d["history"] = " → ".join(
            "%s (%s)" % (e["status"], fmt_ts(e["ts"])) for e in evs)
        out.append(d)
    return render("orders", title="အော်ဒါများ", orders=out)


@app.route("/orders/<int:oid>/status", methods=["POST"])
@shop_required
def order_status(oid):
    shop = current_shop()
    conn = db()
    o = conn.execute("SELECT * FROM orders WHERE id=? AND shop_id=?",
                     (oid, shop["id"])).fetchone()
    if not o:
        abort(404)
    new_status = request.form.get("status", "")
    if new_status != o["status"]:
        if new_status not in ORDER_TRANSITIONS.get(o["status"], set()):
            abort(400)
        conn.execute("UPDATE orders SET status=? WHERE id=? AND shop_id=?",
                     (new_status, oid, shop["id"]))
        conn.execute("INSERT INTO order_events (order_id, status, ts)"
                     " VALUES (?,?,?)", (oid, new_status, now()))
        conn.commit()
    return redirect(url_for("orders"))

# ------------------------------------------------------------- settings ---

@app.route("/settings", methods=["GET", "POST"])
@shop_required
def settings():
    shop = current_shop()
    conn = db()
    msg = None
    if request.method == "POST":
        conn.execute(
            "UPDATE shops SET name=?, phone=?, address=?, hours=?,"
            " delivery_info=?, payment_text=? WHERE id=?",
            (request.form.get("name", "")[:200],
             request.form.get("phone", "")[:60],
             request.form.get("address", "")[:500],
             request.form.get("hours", "")[:200],
             request.form.get("delivery_info", "")[:2000],
             request.form.get("payment_text", "")[:2000],
             shop["id"]))
        conn.commit()
        msg = "သိမ်းပြီးပါပြီ။"
        shop = db().execute("SELECT * FROM shops WHERE id=?",
                            (shop["id"],)).fetchone()
    return render("settings", title="ဆိုင် ဆက်တင်", shop=shop, msg=msg)


@app.route("/telegram", methods=["GET"])
@shop_required
def telegram_page():
    shop = current_shop()
    return render("telegram", title="Telegram", shop=shop,
                  bot_link=bot_link(shop), code=None)


@app.route("/telegram/code", methods=["POST"])
@shop_required
def telegram_code():
    shop = current_shop()
    conn = db()
    code = "%08d" % secrets.randbelow(100_000_000)
    conn.execute("DELETE FROM link_codes WHERE shop_id=?", (shop["id"],))
    conn.execute(
        "INSERT INTO link_codes (code, shop_id, expires_at, used)"
        " VALUES (?,?,?,0)",
        (code, shop["id"], now() + LINK_CODE_TTL))
    conn.commit()
    return render("telegram", title="Telegram", shop=shop,
                  bot_link=bot_link(shop), code=code)

# ---------------------------------------------------------------- admin ---

@app.route("/admin")
@admin_required
def admin_panel():
    conn = db()
    shops = conn.execute(
        "SELECT s.*, u.username, u.active AS user_active FROM shops s"
        " JOIN users u ON u.id = s.user_id ORDER BY s.id").fetchall()
    pending = conn.execute(
        "SELECT u.* FROM users u LEFT JOIN shops s ON s.user_id = u.id"
        " WHERE u.role='shop' AND s.id IS NULL ORDER BY u.id").fetchall()
    all_orders = conn.execute(
        "SELECT o.*, s.name AS shop_name FROM orders o"
        " JOIN shops s ON s.id = o.shop_id ORDER BY o.id DESC"
        " LIMIT 100").fetchall()
    no_admin = not conn.execute(
        "SELECT 1 FROM users WHERE role='admin'").fetchone()
    return render("admin", title="စီမံခန့်ခွဲမှု", shops=shops,
                  pending=pending, all_orders=all_orders,
                  bot_token_set=bool(TG_TOKEN),
                  bot_username=TG_BOT_USERNAME,
                  err=request.args.get("err") or None,
                  msg=request.args.get("msg") or None)


@app.route("/admin/bot-settings", methods=["GET", "POST"])
@admin_required
def admin_bot_settings():
    msg = None
    err = None
    if request.method == "POST":
        token_field = request.form.get("tg_token", "").strip()
        clear = request.form.get("clear_token") == "1"
        username = request.form.get("tg_username", "").strip().lstrip("@")
        if username and not re.fullmatch(r"[A-Za-z0-9_]{3,}", username):
            err = "Bot username မှာ အက္ခရာ၊ ဂဏန်းနှင့် _ သာ သုံးနိုင်ပါတယ်။"
        elif token_field and not re.fullmatch(r"\S{10,}", token_field):
            err = "Token ပုံစံ မမှန်ပါ — BotFather မှ ရသော token အပြည့်အစုံ ထည့်ပါ။"
        else:
            if clear:
                token = ""
            elif token_field:
                token = token_field
            else:
                token = TG_TOKEN  # blank field = keep the current token
            apply_bot_settings(token, username)
            msg = "Bot ဆက်တင် သိမ်းပြီးပါပြီ။"
    return render("bot_settings", title="Bot ဆက်တင်", msg=msg, err=err,
                  token_set=bool(TG_TOKEN), bot_username=TG_BOT_USERNAME)


@app.route("/admin/shops", methods=["POST"])
@admin_required
def admin_create_shop():
    conn = db()
    username = request.form.get("username", "").strip()
    password = request.form.get("password", "")
    shop_name = request.form.get("shop_name", "").strip()
    sub_expiry = request.form.get("sub_expiry", "").strip() or None
    if sub_expiry and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", sub_expiry):
        return redirect(url_for(
            "admin_panel",
            err="သက်တမ်း ရက် ပုံစံ မှားနေပါတယ် (YYYY-MM-DD ဖြင့် ရေးပါ)။"))
    if not username or not shop_name:
        return redirect(url_for(
            "admin_panel",
            err="Username နှင့် ဆိုင် အမည် ဖြည့်ရန် လိုပါတယ်။"))
    user = conn.execute("SELECT * FROM users WHERE username_lc=?",
                        (username.lower(),)).fetchone()
    if user:
        has_shop = conn.execute("SELECT 1 FROM shops WHERE user_id=?",
                                (user["id"],)).fetchone()
        if has_shop:
            return redirect(url_for(
                "admin_panel",
                err="ထို အကောင့်မှာ ဆိုင် ရှိပြီးသား ဖြစ်နေပါတယ်။"))
        conn.execute("UPDATE users SET active=1 WHERE id=?", (user["id"],))
        user_id = user["id"]
    else:
        if len(password) < 6:
            return redirect(url_for(
                "admin_panel",
                err="စကားဝှက် အနည်းဆုံး ၆ လုံး လိုပါတယ်။"))
        cur = conn.execute(
            "INSERT INTO users (username, username_lc, pass_hash, role,"
            " active, created_at) VALUES (?,?,?,'shop',1,?)",
            (username, username.lower(), generate_password_hash(password),
             now()))
        user_id = cur.lastrowid
    conn.execute(
        "INSERT INTO shops (user_id, shopcode, name, sub_expiry, created_at)"
        " VALUES (?,?,?,?,?)",
        (user_id, gen_shopcode(conn), shop_name[:200], sub_expiry, now()))
    conn.commit()
    return redirect(url_for("admin_panel", msg="ဆိုင် ဖွင့်ပြီးပါပြီ။"))


@app.route("/admin/shops/<int:sid>/toggle", methods=["POST"])
@admin_required
def admin_shop_toggle(sid):
    conn = db()
    conn.execute("UPDATE shops SET active=1-active WHERE id=?", (sid,))
    conn.commit()
    return redirect(url_for("admin_panel"))


@app.route("/admin/shops/<int:sid>/expiry", methods=["POST"])
@admin_required
def admin_shop_expiry(sid):
    sub_expiry = request.form.get("sub_expiry", "").strip() or None
    if sub_expiry and not re.fullmatch(r"\d{4}-\d{2}-\d{2}", sub_expiry):
        return redirect(url_for(
            "admin_panel",
            err="သက်တမ်း ရက် ပုံစံ မှားနေပါတယ် (YYYY-MM-DD ဖြင့် ရေးပါ)။"))
    conn = db()
    conn.execute("UPDATE shops SET sub_expiry=? WHERE id=?",
                 (sub_expiry, sid))
    conn.commit()
    return redirect(url_for("admin_panel"))


@app.route("/admin/users/<int:uid>/toggle", methods=["POST"])
@admin_required
def admin_user_toggle(uid):
    conn = db()
    user = conn.execute("SELECT * FROM users WHERE id=?", (uid,)).fetchone()
    if not user:
        abort(404)
    if user["role"] == "admin":
        abort(400)  # never deactivate the platform admin this way
    new_active = 0 if user["active"] else 1
    conn.execute("UPDATE users SET active=? WHERE id=?", (new_active, uid))
    if not new_active:
        conn.execute("DELETE FROM sessions WHERE user_id=?", (uid,))
    conn.commit()
    return redirect(url_for("admin_panel"))


if __name__ == "__main__":
    app.run(host=os.environ.get("SHOPBOT_HOST", "0.0.0.0"), port=PORT)
