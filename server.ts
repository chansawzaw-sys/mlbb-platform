// Standalone host for the MLBB Platform space.
//
// Replicates the Muse runtime's action host outside Muse:
//   - POST /actions  — the exact protocol the built client speaks
//     (see @hatch/space-sdk/dist/client.js: body {action, args, actionCallId},
//     success -> 200 {data}, failure -> non-2xx {error})
//   - ctx per invocation, same shape the runtime worker builds
//     (worker.js buildCtx): { slug, invocationId, spaceDir, db, blobs,
//     executePrivileged, emit, invalidateQueries } — this app's actions
//     only use ctx.db, ctx.blobs and ctx.invalidateQueries.
//   - db: drizzle over bun:sqlite (the runtime uses libsql; both expose
//     the same SpaceDb surface the actions were written against)
//   - blobs: local-disk store under DATA_DIR/blobs (src/blobs.ts);
//     getUrl() returns ./blobs/<token>, served by this server
//   - drizzle migrations run on boot; static client served from
//     client/dist with SPA fallback
//
// Env: PORT (default 3000), DATA_DIR (default ./data)
import { Database } from "bun:sqlite";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { drizzle } from "drizzle-orm/bun-sqlite";
import { eq } from "drizzle-orm";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import { isAction } from "@hatch/space-sdk";
import { Actions, FIXED_ADMIN_EMAIL } from "./src/actions";
import * as schema from "./src/schema";
import { LocalBlobStore } from "./src/blobs";

const ROOT = import.meta.dir;
const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = resolve(process.env.DATA_DIR ?? join(ROOT, "data"));
const DB_PATH = join(DATA_DIR, "app.db");
const CLIENT_DIR = join(ROOT, "client", "dist");
const MIGRATIONS_DIR = join(ROOT, "drizzle");
const SLUG = "mlbb-platform";

mkdirSync(DATA_DIR, { recursive: true });

// --- database ------------------------------------------------------------
const sqlite = new Database(DB_PATH, { create: true });
sqlite.exec("PRAGMA journal_mode = WAL");
sqlite.exec("PRAGMA foreign_keys = ON");
const db = drizzle(sqlite, { schema });

// --- F12: restore-safety warning for migration 0012 ----------------------
// Migration 0012 is a historic one-time PURGE (owner order 2026-10-28): it
// deletes every player except the fixed-Gmail Owner and wipes their money
// history. It is data-only and correctly recorded as applied on the
// production lineage, so it never re-runs there — but a RESTORED BACKUP
// whose migration journal predates 0012 will replay it on this boot and
// destroy that backup's accounts. This block is a WARNING ONLY: it never
// blocks boot and never skips a migration. If the database below is a
// restored backup whose data post-dates the real purge, stop the server
// and run the restore guard first (deploy-tools/restore-guard.ts — see
// relaunch/RUNBOOK.md, "Restore safety (F12)").
{
  const WHEN_0012 = 1793700000000;
  const tableExists = (name: string) =>
    (
      sqlite
        .query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name = ?")
        .get(name) as { n: number }
    ).n > 0;
  if (tableExists("players") && tableExists("__drizzle_migrations")) {
    const lastMig = sqlite
      .query("SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1")
      .get() as { created_at: number } | null;
    const playerCount = (
      sqlite.query("SELECT COUNT(*) AS n FROM players").get() as { n: number }
    ).n;
    if (lastMig && Number(lastMig.created_at) < WHEN_0012 && playerCount > 0) {
      console.warn(
        [
          "************************************************************",
          "[mlbb-standalone] *** RESTORE SAFETY WARNING (F12) ***",
          `[mlbb-standalone] This database's migration journal predates migration 0012`,
          `[mlbb-standalone] (purge_non_owner_players) but the players table is NOT empty`,
          `[mlbb-standalone] (${playerCount} players). Boot is about to replay migration 0012,`,
          "[mlbb-standalone] which DELETES every player except the fixed-Gmail Owner and",
          "[mlbb-standalone] wipes their matches, transactions and requests.",
          "[mlbb-standalone] If this database is a RESTORED BACKUP whose data post-dates",
          "[mlbb-standalone] the real 2026-10-28 purge, STOP THIS SERVER NOW and run the",
          "[mlbb-standalone] restore guard before booting again:",
          "[mlbb-standalone]   bun deploy-tools/restore-guard.ts <app.db> --confirm --backup-out <copy>",
          "[mlbb-standalone] See relaunch/RUNBOOK.md — Restore safety (F12).",
          "************************************************************",
        ].join("\n"),
      );
    }
  }
}

// --- Batch 14 fix: boot-safety reconciliation for migration 0017 --------
// The first Batch 14 deploy crash-looped: migration 0017's CREATE UNIQUE
// INDEX can never succeed on production data (legacy duplicate
// (mlbb_id, server_id) pairs), and the fixed 0017 must boot from EVERY
// state that saga can leave behind:
//   (a) journal at 0016, no 0017 objects (the migrator's per-run
//       transaction rolled the failed attempt back — the proven
//       production state): the objects are created here;
//   (b) 0017 objects present but journal still at 0016 (DDL applied
//       outside the migrator): the raw migration would die with
//       "duplicate column name", so only the journal row is recorded;
//   (c) journal already at 0017: nothing to do.
// The drizzle migrator selects purely by the latest recorded created_at
// (hashes are stored, never verified), so recording 0017 here — with the
// same sha256 the migrator computes over the migration file — makes
// migrate() skip it cleanly. The guard fires ONLY when the journal sits
// exactly at 0016 (created_at 1795000000000): older DBs (restored
// backups) keep the normal migration path, and fresh DBs have no
// players table yet.
{
  const WHEN_0016 = 1795000000000;
  const WHEN_0017 = 1795100000000;
  const tableExists = (name: string) =>
    (
      sqlite
        .query("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name = ?")
        .get(name) as { n: number }
    ).n > 0;
  if (tableExists("players") && tableExists("__drizzle_migrations")) {
    const lastMig = sqlite
      .query("SELECT created_at FROM __drizzle_migrations ORDER BY created_at DESC LIMIT 1")
      .get() as { created_at: number } | null;
    if (lastMig && Number(lastMig.created_at) === WHEN_0016) {
      const cols = sqlite
        .query("SELECT name FROM pragma_table_info('players')")
        .all() as { name: string }[];
      if (!cols.some((c) => c.name === "game_name_locked")) {
        sqlite.exec(
          "ALTER TABLE `players` ADD COLUMN `game_name_locked` integer DEFAULT 0 NOT NULL",
        );
      }
      sqlite.exec(
        "CREATE TABLE IF NOT EXISTS `google_pending` (`token_hash` text PRIMARY KEY NOT NULL, `google_sub` text DEFAULT '' NOT NULL, `email` text DEFAULT '' NOT NULL, `name` text DEFAULT '' NOT NULL, `created_at` integer NOT NULL, `expires_at` integer NOT NULL)",
      );
      const query0017 = readFileSync(
        join(MIGRATIONS_DIR, "0017_batch14_game_name_lock_google_pending_pair_unique.sql"),
        "utf8",
      );
      const hash0017 = createHash("sha256").update(query0017).digest("hex");
      sqlite
        .query('INSERT INTO `__drizzle_migrations` ("hash", "created_at") VALUES (?, ?)')
        .run(hash0017, WHEN_0017);
      console.log(
        "[mlbb-standalone] migration 0017 reconciled at boot (objects ensured, journal recorded)",
      );
    }
  }
}

await migrate(db, { migrationsFolder: MIGRATIONS_DIR });

// --- blobs ---------------------------------------------------------------
const blobs = new LocalBlobStore(join(DATA_DIR, "blobs"));

// --- bundled binary assets -------------------------------------------------
// The hero images ship in the repo as base64 text (hero*.webp.b64) so the
// repository stays text-only; restore the real .webp files on boot.
const ASSETS_DIR = join(CLIENT_DIR, "assets");
if (existsSync(ASSETS_DIR)) {
  for (const name of readdirSync(ASSETS_DIR)) {
    if (!name.endsWith(".b64")) continue;
    const target = join(ASSETS_DIR, name.slice(0, -4));
    if (!existsSync(target)) {
      writeFileSync(target, Buffer.from(readFileSync(join(ASSETS_DIR, name), "utf8"), "base64"));
    }
  }
}
// Root-level bundled binaries restore the same way (Batch 26: the
// favicon ships as client/dist/favicon.ico.b64 so /favicon.ico can be
// served as a real file instead of the SPA fallback).
if (existsSync(CLIENT_DIR)) {
  for (const name of readdirSync(CLIENT_DIR)) {
    if (!name.endsWith(".b64")) continue;
    const target = join(CLIENT_DIR, name.slice(0, -4));
    if (!existsSync(target)) {
      writeFileSync(target, Buffer.from(readFileSync(join(CLIENT_DIR, name), "utf8"), "base64"));
    }
  }
}

// --- action dispatch table ----------------------------------------------
// The runtime worker also accepts the slugified name as a fallback.
function slugifyActionName(raw: string): string {
  let normalized = "";
  let lastWasSeparator = true;
  for (const ch of raw.trim()) {
    if (/[A-Za-z0-9]/.test(ch)) {
      normalized += ch.toLowerCase();
      lastWasSeparator = false;
    } else if (!lastWasSeparator) {
      normalized += "_";
      lastWasSeparator = true;
    }
  }
  normalized = normalized.replace(/^_+|_+$/g, "");
  return normalized.length > 0 ? normalized : "action";
}

const actionsByName = new Map<string, (typeof Actions)[keyof typeof Actions]>();
for (const [name, value] of Object.entries(Actions)) {
  if (isAction(value)) {
    actionsByName.set(name, value);
    actionsByName.set(slugifyActionName(name), value);
  }
}

// Per-boot host secret (security fix C1): generated fresh on every start
// and attached ONLY to the ctx of this host's INTERNAL dispatches (the
// Telegram poller). The telegramCallback action requires it, so a forged
// POST /actions call — even one quoting the correct admin chat id — can
// never reach the money decision cores. External requests get a ctx
// WITHOUT the secret (see handleAction vs invokeActionInternal).
const TG_HOST_SECRET = `${randomUUID()}${randomUUID()}`;

// --- Batch 46: security headers (audit Part 1 §4 + Part 2 §7) ------------
// Applied to EVERY response this host serves (JSON, static files, blobs,
// /health, 404s) via withSecurityHeaders() in fetch() below. Caddy also
// sets HSTS/nosniff/SAMEORIGIN/Referrer-Policy at the edge; these are the
// app-side fallback so the headers hold even if the edge config drifts.
// CSP notes:
//   - script-src/style-src keep 'unsafe-inline' ONLY because
//     client/index.html ships an inline splash controller + inline splash
//     <style> (static literals, no user data). External scripts are still
//     blocked (no host other than 'self'), as are plugins, framing and
//     form posts elsewhere. If the splash controller ever moves to an
//     external file, drop 'unsafe-inline' from script-src.
//   - img-src 'self' data: blob: also blocks an external tracker pixel
//     smuggled in through a stored style value (avatar_color beacon).
//   - connect-src 'self': the client only ever POSTs ./actions; Google
//     login is a top-level navigation, TURN/STUN is WebRTC (not fetch).
const SECURITY_HEADERS: Record<string, string> = {
  "content-security-policy":
    "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob: data:; connect-src 'self'; font-src 'self' data:; worker-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000; includeSubDomains",
};

/** Attach the Batch 46 security headers to a response (mutates and
 *  returns it). Existing per-response headers (content-type,
 *  cache-control, content-disposition) are preserved. */
function withSecurityHeaders(res: Response): Response {
  for (const [k, v] of Object.entries(SECURITY_HEADERS)) res.headers.set(k, v);
  return res;
}

/** Content-Disposition for a blob: inline ONLY for the allowlisted
 *  image/audio types this app ever stores (avatars, art, BGM, proofs,
 *  evidence); anything else is served as an attachment so a smuggled
 *  HTML/SVG/JS payload can never execute in the app's origin. */
function blobDisposition(contentType: string): string {
  const t = (contentType ?? "").toLowerCase();
  if (t.startsWith("image/") || t.startsWith("audio/")) return "inline";
  return "attachment";
}

// --- Client source identification (Batch 19) ------------------------------
// Registration rate limiting is per-source, keyed on the address the
// TRUSTED edge observed — never on a client-supplied header value alone.
// Topology: browsers reach this process either directly (local/direct
// hosting) or through Railway's edge proxy, the only proxy in front of
// the production deployment. Rule:
//   - Direct peer is a public address -> the peer IS the client; any
//     x-forwarded-for is client-controlled and is ignored.
//   - Direct peer is loopback/private (we sit behind the edge) -> the
//     edge appends the address it observed as the LAST x-forwarded-for
//     entry; earlier entries are client-supplied and ignored.
// If the edge peer were ever public, every request would key on the edge
// address and the limiter degrades to its global backstop — safe, just
// coarser. IPv6 sources key on their /64 (one subscriber's addresses
// rotate inside a /64; a whole neighbourhood never shares one).
function isLoopbackOrPrivate(ip: string): boolean {
  if (ip === "::1" || ip === "::") return true;
  if (
    ip.startsWith("127.") ||
    ip.startsWith("10.") ||
    ip.startsWith("192.168.") ||
    ip.startsWith("169.254.")
  )
    return true;
  if (ip.startsWith("172.")) {
    const second = Number(ip.split(".")[1]);
    if (second >= 16 && second <= 31) return true;
  }
  const low = ip.toLowerCase();
  if (
    low.startsWith("fc") ||
    low.startsWith("fd") ||
    low.startsWith("fe8") ||
    low.startsWith("fe9") ||
    low.startsWith("fea") ||
    low.startsWith("feb")
  )
    return true;
  return false;
}

function ipLike(s: string): boolean {
  return (
    s.length <= 45 &&
    /^[0-9a-fA-F:.]+$/.test(s) &&
    (s.includes(".") || s.includes(":"))
  );
}

function clientSourceFor(req: Request, peer: string): string | null {
  let source = peer;
  if (isLoopbackOrPrivate(peer)) {
    const xff = req.headers.get("x-forwarded-for");
    if (xff) {
      const parts = xff
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const last = parts[parts.length - 1] ?? "";
      if (ipLike(last)) source = last;
    }
  }
  if (!source || !ipLike(source)) return null;
  if (source.includes(":")) {
    return `${source.split(":").slice(0, 4).join(":")}::/64`;
  }
  return source;
}

function buildCtx(internal = false, clientIp?: string | null) {
  return {
    slug: SLUG,
    invocationId: randomUUID(),
    spaceDir: ROOT,
    db: () => db,
    blobs,
    ...(internal ? { hostSecret: TG_HOST_SECRET } : {}),
    // Batch 19: per-source rate-limit key, attached ONLY to external
    // dispatches (see clientSourceFor above). Absent -> the actions fall
    // back to the global registration backstop alone.
    ...(clientIp ? { clientIp } : {}),
    // Host hook used by the money actions to read proof/QR image bytes
    // (e.g. to forward a top-up screenshot to Telegram via sendPhoto).
    // The portable BlobClient contract has no byte read, so the actions
    // feature-detect this; the Muse runtime host does not provide it and
    // the actions degrade to text-only Telegram messages there.
    blobBytes: (key: string) => blobs.getBytes(key),
    // No privileged contracts are declared by this app's actions; any
    // attempt to use one standalone fails loudly instead of silently.
    executePrivileged: async () => {
      throw new Error("privileged contracts are not available in standalone hosting");
    },
    emit: () => {},
    invalidateQueries: () => {},
  };
}

// --- H5: global per-IP rate limit (spam/flood protection) ------------------
// Applies to POST /actions only; /health and static assets are not counted.
// googleLogin gets a stricter bucket because it triggers an outbound Google
// tokeninfo fetch (amplification). Buckets are in-memory, one 60s window
// per key; stale entries are pruned when the map grows.
const GLOBAL_RATE_LIMIT = 300; // requests/min per client IP
const GOOGLE_LOGIN_RATE_LIMIT = 10; // googleLogin calls/min per client IP
const RATE_WINDOW_MS = 60_000;
const ipRateBuckets = new Map<string, { count: number; windowStart: number }>();
function rateLimited(bucketKey: string, limit: number): boolean {
  const now = Date.now();
  const b = ipRateBuckets.get(bucketKey);
  if (!b || now - b.windowStart >= RATE_WINDOW_MS) {
    ipRateBuckets.set(bucketKey, { count: 1, windowStart: now });
    if (ipRateBuckets.size > 20000) {
      for (const [k, v] of ipRateBuckets) {
        if (now - v.windowStart >= RATE_WINDOW_MS) ipRateBuckets.delete(k);
      }
    }
    return false;
  }
  b.count += 1;
  return b.count > limit;
}

// --- H2: private-blob authorization ---------------------------------------
// Public by key prefix (see isPublicBlobKey in src/blobs.ts): avatars/,
// team-logos/, home-art/, page-art/, slides/, wizard-art/, bgm/,
// payments/ — no session needed. Private: dispute/, proofs/, evidence/,
// report-evidence/, and anything else. A private blob may be fetched only by:
//   - dispute/<matchId>/... : a participant of that match, or staff
//   - evidence/<matchId>/...: a participant of that match, or staff
//   - proofs/p<playerId>/...: that player, or staff
//   - anything else private: staff only
// Staff = effective owner/admin role (same rule as the actions: fixed admin
// Gmail is owner, a stored "owner" role on any other account is demoted).
function effectiveStaffRole(email: string, storedRole: string): string {
  if ((email ?? "").trim().toLowerCase() === FIXED_ADMIN_EMAIL) return "owner";
  if (storedRole === "owner") return "player";
  return storedRole;
}

async function authorizePrivateBlob(
  key: string,
  playerId: number,
  sessionToken: string,
): Promise<boolean> {
  if (!playerId || !sessionToken) return false;
  const sess = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.token, sessionToken))
    .limit(1);
  const s = sess[0];
  if (!s || s.playerId !== playerId) return false;
  if (s.expiresAt.getTime() < Date.now()) return false;
  const players = await db
    .select()
    .from(schema.players)
    .where(eq(schema.players.id, playerId))
    .limit(1);
  const p = players[0];
  if (!p || p.status === "perm_banned") return false;
  const role = effectiveStaffRole(p.email ?? "", (p as { role?: string }).role ?? "player");
  if (role === "owner" || role === "admin") return true;
  const parts = key.split("/");
  if (parts[0] === "dispute" && parts[1]) {
    const matchId = Number(parts[1]);
    if (Number.isInteger(matchId) && matchId > 0) {
      const m = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, matchId))
        .limit(1);
      const row = m[0];
      if (row && (row.playerAId === playerId || row.playerBId === playerId)) return true;
    }
    return false;
  }
  // H2 fix (2026-12-08): match result evidence has the same shape as a
  // dispute key (evidence/<matchId>/...) and the same audience — the two
  // players in the match, or staff. Without this branch it fell through
  // to staff-only and players saw broken result images.
  if (parts[0] === "evidence" && parts[1]) {
    const matchId = Number(parts[1]);
    if (Number.isInteger(matchId) && matchId > 0) {
      const m = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, matchId))
        .limit(1);
      const row = m[0];
      if (row && (row.playerAId === playerId || row.playerBId === playerId)) return true;
    }
    return false;
  }
  if (parts[0] === "proofs" && parts[1]) {
    const m = /^p(\d+)$/.exec(parts[1]);
    if (m && Number(m[1]) === playerId) return true;
    return false;
  }
  return false;
}

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function handleAction(req: Request, clientIp: string | null): Promise<Response> {
  // Batch 46 (audit Part 1 §2): one invocation id per request, used only
  // for server-side log correlation — it is never sent to the client.
  const invocationId = randomUUID();
  let body: { action?: unknown; args?: unknown };
  try {
    body = (await req.json()) as { action?: unknown; args?: unknown };
  } catch {
    return json({ error: "invalid JSON body" }, 400);
  }
  const actionName = typeof body.action === "string" ? body.action : "";
  // H5: googleLogin triggers an outbound Google fetch, so it gets its own
  // stricter per-IP bucket on top of the global /actions bucket.
  // NOTE: slugifyActionName("googleLogin") is "googlelogin" (the slugifier
  // only inserts "_" at non-alphanumeric separators, and "googleLogin" has
  // none) — comparing against "google_login" made this bucket dead code
  // until the 2026-12-08 fix.
  if (slugifyActionName(actionName) === "googlelogin") {
    if (rateLimited(`googlelogin:${clientIp ?? "unknown"}`, GOOGLE_LOGIN_RATE_LIMIT)) {
      return json({ error: "Login ကို ခဏခဏ ကြိုးစားနေပါတယ် — ခဏစောင့်ပြီး ပြန်ကြိုးစားပါ" }, 429);
    }
  }
  const definition = actionsByName.get(actionName) ?? actionsByName.get(slugifyActionName(actionName));
  if (!definition) {
    return json({ error: `action '${actionName}' is not defined` }, 404);
  }
  let parsedArgs: unknown;
  try {
    parsedArgs = definition.request.parse(body.args ?? {});
  } catch (err) {
    // Batch 46 (audit Part 1 §2): never echo a raw Zod/internal error to
    // the client — it can leak field names, SQL fragments or table names
    // (error oracle). Full detail goes to the server log with the action
    // name + invocation id; the client gets a generic message only.
    console.error(
      `[mlbb-standalone] action '${actionName}' (${invocationId}) invalid args: ${err instanceof Error ? err.message : String(err)}`,
    );
    return json({ error: "invalid args" }, 400);
  }
  try {
    const result = await definition.handler(buildCtx(false, clientIp) as never, parsedArgs as never);
    const validated = definition.response.parse(result);
    return json({ data: validated });
  } catch (err) {
    // Batch 46 (audit Part 1 §2): same rule as the 400 path — internal
    // (Drizzle/SQLite/blob-store) messages stay server-side.
    console.error(
      `[mlbb-standalone] action '${actionName}' (${invocationId}) failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return json({ error: "တစ်ခုခု မှားယွင်းသွားပါတယ် — ပြန်ကြိုးစားပါ" }, 500);
  }
}

/** Internal dispatch (same lookup/parse/validate path as POST /actions),
 *  used by the Telegram update poller below. */
async function invokeActionInternal(actionName: string, rawArgs: unknown): Promise<unknown> {
  const definition = actionsByName.get(actionName) ?? actionsByName.get(slugifyActionName(actionName));
  if (!definition) throw new Error(`action '${actionName}' is not defined`);
  const parsedArgs = definition.request.parse(rawArgs ?? {});
  const result = await definition.handler(buildCtx(true) as never, parsedArgs as never);
  return definition.response.parse(result);
}

// --- Telegram update poller -------------------------------------------------
// The money actions send top-up/withdrawal requests to the admin's Telegram
// chat with ✅/❌ inline buttons. Button taps arrive as callback_query
// updates, which only a poller/webhook can receive — this host long-polls
// getUpdates and dispatches each callback_query into the telegramCallback
// action (which itself validates the chat id and runs the shared decision
// core, so a replayed or foreign update cannot move money twice).
// Design: single loop started once at boot; offset persisted in a small
// state file under DATA_DIR so restarts don't re-deliver old updates;
// exponential backoff on network/API errors; sleeps quietly while Telegram
// is not configured (checked from the settings table every cycle, so
// saving the token/chat id in the admin UI starts polling with no restart).
const TG_OFFSET_FILE = join(DATA_DIR, "telegram-offset.json");
let telegramPollerStarted = false;

function readTelegramOffset(): number {
  try {
    const parsed = JSON.parse(readFileSync(TG_OFFSET_FILE, "utf8")) as { offset?: unknown };
    return typeof parsed.offset === "number" && Number.isFinite(parsed.offset) ? parsed.offset : 0;
  } catch {
    return 0;
  }
}

function writeTelegramOffset(offset: number): void {
  try {
    writeFileSync(TG_OFFSET_FILE, JSON.stringify({ offset }));
  } catch {
    /* state file is best-effort; a lost offset only re-delivers updates,
       and telegramCallback decisions are idempotent */
  }
}

async function telegramConfig(): Promise<{ token: string; chatId: string }> {
  const rows = await db.select().from(schema.settings);
  const map = new Map(rows.map((r) => [r.key, r.value]));
  return {
    token: (map.get("telegram_bot_token") ?? "").trim(),
    chatId: (map.get("telegram_chat_id") ?? "").trim(),
  };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function telegramSendText(token: string, chatId: string, text: string): Promise<void> {
  try {
    await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    /* replies are best-effort */
  }
}

/** Diamond-shop text commands, ADMIN CHAT ONLY — messages from any other
 *  chat are ignored entirely. Runs against the same database the actions
 *  use, so a price changed here is the price players immediately see.
 *    /diamond                     list packages (id, name, 💎, price, on/off)
 *    /diamond_price <id> <coins>  set a package's coin price
 *    /diamond_toggle <id>         flip a package on/off sale              */
async function handleTelegramTextCommand(
  message: Record<string, unknown>,
  token: string,
  configuredChatId: string,
): Promise<void> {
  const chat = message["chat"] as { id?: unknown } | undefined;
  const fromChatId = chat?.id !== undefined && chat?.id !== null ? String(chat.id) : "";
  if (!fromChatId || fromChatId !== configuredChatId) return;
  const text = typeof message["text"] === "string" ? message["text"].trim() : "";
  if (!text.startsWith("/")) return;
  const parts = text.split(/\s+/);
  const cmd = (parts[0] ?? "").split("@")[0];
  const reply = (t: string) => telegramSendText(token, configuredChatId, t);
  if (cmd === "/diamond") {
    const pkgs = await db
      .select()
      .from(schema.diamondPackages)
      .orderBy(schema.diamondPackages.sort, schema.diamondPackages.id);
    if (pkgs.length === 0) {
      await reply("💎 Diamond packages မရှိသေးပါ — Admin မှာ အရင် ထည့်ပါ။");
      return;
    }
    const lines = pkgs.map(
      (p) =>
        `#${p.id} 💎 ${p.diamonds.toLocaleString()} ${p.name} — 🪙 ${p.priceCoins.toLocaleString()} coins (${p.enabled === 1 ? "ON ✅" : "OFF ❌"})`,
    );
    await reply(
      ["💎 Diamond Packages", ...lines, "", "/diamond_price <id> <coins> — ဈေးပြောင်း", "/diamond_toggle <id> — ဖွင့်/ပိတ်"].join("\n"),
    );
    return;
  }
  if (cmd === "/diamond_price") {
    const id = Number(parts[1]);
    const coins = Number(parts[2]);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(coins) || coins < 0) {
      await reply("ပုံစံ: /diamond_price <id> <coins>");
      return;
    }
    const upd = await db
      .update(schema.diamondPackages)
      .set({ priceCoins: coins })
      .where(eq(schema.diamondPackages.id, id))
      .returning({ name: schema.diamondPackages.name, diamonds: schema.diamondPackages.diamonds });
    if (upd.length === 0) {
      await reply(`Package #${id} မတွေ့ပါ`);
      return;
    }
    // M6: log every Telegram price change (the reply below is the
    // confirmation summary back to the admin chat).
    await db.insert(schema.activityLog).values({
      actor: "telegram-admin",
      action: `Diamond package #${id} (${upd[0]!.name}, 💎 ${upd[0]!.diamonds.toLocaleString()}) price set to 🪙 ${coins.toLocaleString()} coins (via Telegram /diamond_price)`,
    });
    await reply(`✅ Package #${id} (${upd[0]!.name}, 💎 ${upd[0]!.diamonds.toLocaleString()}) ဈေးနှုန်း → 🪙 ${coins.toLocaleString()} coins`);
    return;
  }
  if (cmd === "/diamond_toggle") {
    const id = Number(parts[1]);
    if (!Number.isInteger(id) || id <= 0) {
      await reply("ပုံစံ: /diamond_toggle <id>");
      return;
    }
    const rows = await db
      .select()
      .from(schema.diamondPackages)
      .where(eq(schema.diamondPackages.id, id))
      .limit(1);
    const pk = rows[0];
    if (!pk) {
      await reply(`Package #${id} မတွေ့ပါ`);
      return;
    }
    const next = pk.enabled === 1 ? 0 : 1;
    await db
      .update(schema.diamondPackages)
      .set({ enabled: next })
      .where(eq(schema.diamondPackages.id, id));
    // M6: log every Telegram toggle (the reply below is the confirmation).
    await db.insert(schema.activityLog).values({
      actor: "telegram-admin",
      action: `Diamond package #${id} (${pk.name}) ${next === 1 ? "enabled" : "disabled"} (via Telegram /diamond_toggle)`,
    });
    await reply(`${next === 1 ? "✅ ဖွင့်လိုက်ပါပြီ" : "❌ ပိတ်လိုက်ပါပြီ"} — Package #${id} (${pk.name})`);
  }
}

async function telegramPollLoop(): Promise<void> {
  let offset = readTelegramOffset();
  let backoffMs = 1000;
  for (;;) {
    try {
      const { token, chatId } = await telegramConfig();
      if (!token || !chatId) {
        await sleep(15000);
        continue;
      }
      const res = await fetch(
        `https://api.telegram.org/bot${token}/getUpdates?timeout=25&offset=${offset}&allowed_updates=${encodeURIComponent('["callback_query","message"]')}`,
        { signal: AbortSignal.timeout(40000) },
      );
      const body = (await res.json()) as { ok?: boolean; result?: Array<Record<string, unknown>> };
      if (!body.ok || !Array.isArray(body.result)) throw new Error("getUpdates not ok");
      backoffMs = 1000;
      for (const update of body.result) {
        const updateId = typeof update["update_id"] === "number" ? update["update_id"] : null;
        if (updateId !== null && updateId >= offset) {
          offset = updateId + 1;
          writeTelegramOffset(offset);
        }
        if (update["callback_query"]) {
          try {
            await invokeActionInternal("telegramCallback", { update });
          } catch (err) {
            console.error(`[mlbb-standalone] telegramCallback dispatch failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (update["message"]) {
          try {
            await handleTelegramTextCommand(update["message"] as Record<string, unknown>, token, chatId);
          } catch (err) {
            console.error(`[mlbb-standalone] telegram text command failed: ${err instanceof Error ? err.message : String(err)}`);
          }
        }
      }
    } catch (err) {
      console.error(`[mlbb-standalone] telegram poll error: ${err instanceof Error ? err.message : String(err)} (retry in ${Math.round(backoffMs / 1000)}s)`);
      await sleep(backoffMs);
      backoffMs = Math.min(backoffMs * 2, 30000);
    }
  }
}

function startTelegramPoller(): void {
  if (telegramPollerStarted) return;
  telegramPollerStarted = true;
  console.log("[mlbb-standalone] telegram update poller started (activates when bot token + chat id are configured)");
  void telegramPollLoop();
}

// --- static client --------------------------------------------------------
const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
};

// Batch 29: clean reviewer/crawler paths map to the REAL static files in
// client/dist (authored in the artifact's client/public/). Exact-path
// matches only, resolved BEFORE the SPA fallback; "/" and every other
// path keep the existing file-or-SPA behavior byte-for-byte.
const STATIC_PAGES: Record<string, string> = {
  "/about": "about.html",
  "/terms": "terms.html",
  "/privacy": "privacy.html",
  "/contact": "contact.html",
};

// Cache policy (BGM/caching build): hashed bundle files and icons under
// /assets/ never change at a given URL, and blob URLs embed a unique
// per-upload token, so both are immutable-cacheable for a long time.
// HTML, the service worker and the manifest must revalidate on every
// load so a new deploy lands immediately.
function cacheControlFor(pathname: string, servedExt: string): string | null {
  if (pathname.startsWith("/assets/"))
    return "public, max-age=31536000, immutable";
  if (servedExt === ".html" || pathname === "/sw.js" || pathname === "/manifest.json")
    return "no-cache";
  return null;
}

async function serveStatic(pathname: string): Promise<Response> {
  const rel =
    pathname === "/"
      ? "index.html"
      : STATIC_PAGES[pathname] ?? pathname.replace(/^\/+/, "");
  const filePath = resolve(join(CLIENT_DIR, rel));
  if (filePath.startsWith(CLIENT_DIR + sep) && existsSync(filePath)) {
    const file = Bun.file(filePath);
    if (file.size > 0 || (await file.exists())) {
      const ext = filePath.slice(filePath.lastIndexOf("."));
      const headers: Record<string, string> = {
        "content-type": MIME[ext] ?? file.type ?? "application/octet-stream",
      };
      const cc = cacheControlFor(pathname, ext);
      if (cc) headers["cache-control"] = cc;
      return new Response(file, { headers });
    }
  }
  // SPA fallback
  const index = Bun.file(join(CLIENT_DIR, "index.html"));
  return new Response(index, {
    headers: { "content-type": MIME[".html"], "cache-control": "no-cache" },
  });
}

// --- server ---------------------------------------------------------------
const server = Bun.serve({
  hostname: "0.0.0.0",
  port: PORT,
  // avatar uploads travel as base64 JSON (up to ~12M chars from the client)
  maxRequestBodySize: 64 * 1024 * 1024,
  async fetch(req, server) {
    // Batch 46: every response carries the security headers, no matter
    // which branch produced it.
    return withSecurityHeaders(await routeRequest(req, server));
  },
});

/** Request routing, extracted so fetch() can wrap every response with
 *  the Batch 46 security headers. `server` is only used for requestIP. */
async function routeRequest(
  req: Request,
  server: { requestIP: (req: Request) => { address: string } | null },
): Promise<Response> {
    const url = new URL(req.url);
    const path = url.pathname;

    if (req.method === "GET" && path === "/health") {
      return json({ ok: true, slug: SLUG, actions: Object.keys(Actions).length, time: new Date().toISOString() });
    }
    if (req.method === "POST" && (path === "/actions" || path.endsWith("/actions"))) {
      const peer = server.requestIP(req)?.address ?? "";
      const clientIp = clientSourceFor(req, peer);
      // H5: global per-IP rate limit (300 req/min). Heartbeat and every
      // other action count toward the same bucket.
      if (rateLimited(`global:${clientIp ?? "unknown"}`, GLOBAL_RATE_LIMIT)) {
        return json({ error: "ခဏခဏ တောင်းဆိုနေပါတယ် — ခဏစောင့်ပြီး ပြန်ကြိုးစားပါ (rate limit)" }, 429);
      }
      return handleAction(req, clientIp);
    }
    if (req.method === "GET" && path.startsWith("/blobs/")) {
      const found = await blobs.fileForToken(decodeURIComponent(path.slice("/blobs/".length)));
      if (!found) return new Response("not found", { status: 404 });
      if (found.visibility === "public") {
        // Public blobs (avatars, art, slides, BGM, payment QR) are
        // immutable at a given URL — cache for 30 days.
        return new Response(found.file, {
          headers: {
            "content-type": found.contentType,
            "content-disposition": blobDisposition(found.contentType),
            "cache-control": "public, max-age=2592000, immutable",
          },
        });
      }
      // H2: private blobs (dispute screenshots, payment proofs) need a
      // valid player session (?s=token&p=playerId, appended by the client)
      // and authorization for the underlying resource. No long cache.
      const url = new URL(req.url);
      const ok = await authorizePrivateBlob(
        found.key,
        Number(url.searchParams.get("p") ?? 0),
        url.searchParams.get("s") ?? "",
      );
      if (!ok) return new Response("forbidden", { status: 403 });
      return new Response(found.file, {
        headers: {
          "content-type": found.contentType,
          "content-disposition": blobDisposition(found.contentType),
          "cache-control": "private, no-store",
        },
      });
    }
    if (req.method === "GET") {
      return serveStatic(path);
    }
    return new Response("not found", { status: 404 });
}

console.log(`[mlbb-standalone] listening on http://0.0.0.0:${server.port}`);
console.log(`[mlbb-standalone] data dir: ${DATA_DIR}`);
console.log(`[mlbb-standalone] actions loaded: ${Object.keys(Actions).length}`);
startTelegramPoller();
