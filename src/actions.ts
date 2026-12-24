import { defineAction, z, type ActionsModule, type Ctx } from "@hatch/space-sdk";
import { and, asc, desc, eq, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import * as schema from "./schema";

function getDb(ctx: Ctx) {
  return ctx.db<typeof schema>();
}
type Db = ReturnType<typeof getDb>;

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);
// Crypto-grade randomness — the predictable built-in PRNG is banned
// from security paths in this file; use these helpers instead.
function cryptoRandomBytes(n: number): Uint8Array {
  const bytes = new Uint8Array(n);
  crypto.getRandomValues(bytes);
  return bytes;
}
const BASE36_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
function cryptoBase36(nChars: number): string {
  let out = "";
  while (out.length < nChars) {
    const bytes = cryptoRandomBytes(Math.max(16, nChars - out.length + 8));
    for (const b of bytes) {
      if (out.length >= nChars) break;
      if (b >= 252) continue;
      out += BASE36_CHARS.charAt(b % 36);
    }
  }
  return out;
}
function cryptoInt(bound: number): number {
  if (bound <= 1) return 0;
  const max = Math.floor(4294967296 / bound) * bound;
  const arr = new Uint32Array(1);
  for (;;) {
    crypto.getRandomValues(arr);
    const v = arr[0]!;
    if (v < max) return v % bound;
  }
}
export function newSessionToken(): string {
  return `SES-${Date.now().toString(36).toUpperCase()}-${cryptoBase36(25)}`;
}
const uid = (p: string) =>
  `${p}-${Date.now().toString(36).toUpperCase()}-${cryptoInt(1000000)
    .toString(36)
    .toUpperCase()}`;

/** HARD-FIXED admin/owner identity. This email is a server-side constant:
 *  it is NOT stored in settings and can never be changed from the admin UI.
 *  Only a Google login with exactly this email can be Owner. */
export const FIXED_ADMIN_EMAIL = "nnominalhuman@gmail.com";
export const isFixedAdminEmail = (email: string) =>
  (email ?? "").trim().toLowerCase() === FIXED_ADMIN_EMAIL;
/** The role a player effectively holds. A stored "owner" role only counts
 *  when the account email is the fixed admin Gmail; the fixed Gmail always
 *  counts as owner. Nobody else can be owner, whatever the DB row says. */
function effectiveRole(p: PlayerRow): string {
  if (isFixedAdminEmail(p.email)) return "owner";
  if (p.role === "owner") return "player";
  return p.role;
}

/** Earned rank ladder — a player's rank is COMPUTED from their total wins,
 *  never self-declared. Original metal/gem names (not MLBB's official ones).
 *  The stored players.rank column is legacy: display always uses this. */
export const RANK_TIERS: { name: string; min: number }[] = [
  { name: "Bronze", min: 0 },
  { name: "Silver", min: 5 },
  { name: "Gold", min: 15 },
  { name: "Platinum", min: 30 },
  { name: "Diamond", min: 50 },
  { name: "Ruby", min: 80 },
  { name: "Champion", min: 120 },
  { name: "Supreme", min: 180 },
];
export function rankFromWins(wins: number): string {
  let name = RANK_TIERS[0]!.name;
  for (const t of RANK_TIERS) if ((wins ?? 0) >= t.min) name = t.name;
  return name;
}

/** Hero catalog used for REAL ban / role enforcement (name -> role). */
export const HERO_CATALOG: Record<string, string> = {
  Miya: "marksman", Layla: "marksman", Clint: "marksman", Bruno: "marksman",
  Moskov: "marksman", Karrie: "marksman", Granger: "marksman", Wanwan: "marksman",
  Beatrix: "marksman", Melissa: "marksman", Brody: "marksman", Popol: "marksman",
  Alucard: "fighter", Zilong: "fighter", Balmond: "fighter", Freya: "fighter",
  Chou: "fighter", Guinevere: "fighter", Paquito: "fighter", Yin: "fighter",
  Martis: "fighter", Dyrroth: "fighter", Terizla: "fighter", Xborg: "fighter",
  Eudora: "mage", Gord: "mage", Kagura: "mage", Cyclops: "mage",
  Aurora: "mage", Odette: "mage", Zhask: "mage", Valir: "mage",
  Lunox: "mage", Harith: "mage", Cecilion: "mage", Yve: "mage",
  Saber: "assassin", Hayabusa: "assassin", Lancelot: "assassin", Gusion: "assassin",
  Selena: "assassin", Ling: "assassin", Benedetta: "assassin", Aamon: "assassin",
  Natalia: "assassin", Joy: "assassin", Nolan: "assassin", Hanzo: "assassin",
  Tigreal: "tank", Akai: "tank", Franco: "tank", Minotaur: "tank",
  Gatotkaca: "tank", Johnson: "tank", Khufra: "tank", Atlas: "tank",
  Belerick: "tank", Edith: "tank", Fredrinn: "tank", Barats: "tank",
  Rafaela: "support", Estes: "support", Angela: "support", Diggie: "support",
  Mathilda: "support", Floryn: "support", Carmilla: "support", Faramis: "support",
};
export const HERO_NAMES = Object.keys(HERO_CATALOG);
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_AUDIO_BYTES = 12 * 1024 * 1024;
export const ALLOWED_AUDIO_MIMES: Record<string, string> = {
  "audio/mpeg": "mp3",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/x-m4a": "m4a",
  "audio/wav": "wav",
  "audio/x-wav": "wav",
  "audio/wave": "wav",
};
export const ALLOWED_IMAGE_MIMES: Record<string, string> = {
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};
function normalizeImageMime(mime: string): string {
  const m = (mime ?? "").trim().toLowerCase();
  if (m === "image/jpg") return "image/jpeg";
  return m;
}
function validateImage(base64: string, mimeRaw: string): { error: string; bytes: Buffer | null; mime: string; ext: string } {
  const mime = normalizeImageMime(mimeRaw);
  const ext = ALLOWED_IMAGE_MIMES[mimeRaw.trim().toLowerCase()] ?? ALLOWED_IMAGE_MIMES[mime];
  if (!ext) return { error: "ပုံ အမျိုးအစား မမှန်ပါ — JPG, PNG, WebP ပုံပဲ တင်လို့ရပါတယ်", bytes: null, mime, ext: "" };
  if (!base64 || base64.length < 20) return { error: "ပုံ file မတွေ့ပါ — ပုံ တစ်ခုရွေးပြီး ပြန်ကြိုးစားပါ", bytes: null, mime, ext };
  let bytes: Buffer;
  try { bytes = Buffer.from(base64, "base64"); } catch { return { error: "ပုံ file ကို ဖတ်လို့ မရပါ — တခြားပုံနဲ့ ပြန်ကြိုးစားပါ", bytes: null, mime, ext }; }
  if (bytes.length === 0) return { error: "ပုံ file အလွတ် ဖြစ်နေပါတယ်", bytes: null, mime, ext };
  if (bytes.length > MAX_IMAGE_BYTES) return { error: "ပုံ size ကြီးလွန်းပါတယ် — အများဆုံး 3MB အောက် ပုံပဲ တင်လို့ရပါတယ်", bytes: null, mime, ext };
  // magic bytes check so a renamed non-image is rejected even if mime is spoofed
  const isJpeg = bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  const isPng = bytes.length >= 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  const isWebp = bytes.length >= 12 && bytes.toString("ascii",0,4)==="RIFF" && bytes.toString("ascii",8,12)==="WEBP";
  if (mime==="image/jpeg" && !isJpeg) return { error: "ပုံ file အစစ် မဟုတ်ပါ — JPG ပုံ အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  if (mime==="image/png" && !isPng) return { error: "ပုံ file အစစ် မဟုတ်ပါ — PNG ပုံ အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  if (mime==="image/webp" && !isWebp) return { error: "ပုံ file အစစ် မဟုတ်ပါ — WebP ပုံ အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  return { error: "", bytes, mime, ext };
}
function validateAudio(base64: string, mimeRaw: string): { error: string; bytes: Buffer | null; mime: string; ext: string } {
  const mime = (mimeRaw ?? "").trim().toLowerCase();
  const ext = ALLOWED_AUDIO_MIMES[mime];
  if (!ext) return { error: "သီချင်း အမျိုးအစား မမှန်ပါ — MP3, OGG, M4A, WAV သီချင်းပဲ တင်လို့ရပါတယ်", bytes: null, mime, ext: "" };
  if (!base64 || base64.length < 20) return { error: "သီချင်း file မတွေ့ပါ — သီချင်း တစ်ခုရွေးပြီး ပြန်ကြိုးစားပါ", bytes: null, mime, ext };
  let bytes: Buffer;
  try { bytes = Buffer.from(base64, "base64"); } catch { return { error: "သီချင်း file ကို ဖတ်လို့ မရပါ — တခြား သီချင်းနဲ့ ပြန်ကြိုးစားပါ", bytes: null, mime, ext }; }
  if (bytes.length === 0) return { error: "သီချင်း file အလွတ် ဖြစ်နေပါတယ်", bytes: null, mime, ext };
  if (bytes.length > MAX_AUDIO_BYTES) return { error: "သီချင်း size ကြီးလွန်းပါတယ် — အများဆုံး 12MB အောက် သီချင်းပဲ တင်လို့ရပါတယ်", bytes: null, mime, ext };
  // magic bytes check so a renamed non-audio file is rejected even if mime is spoofed
  const isMp3 = bytes.length >= 3 && (bytes.toString("ascii", 0, 3) === "ID3" || (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0));
  const isOgg = bytes.length >= 4 && bytes.toString("ascii", 0, 4) === "OggS";
  const isWav = bytes.length >= 12 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WAVE";
  const isM4a = bytes.length >= 8 && bytes.toString("ascii", 4, 8) === "ftyp";
  if (ext === "mp3" && !isMp3) return { error: "သီချင်း file အစစ် မဟုတ်ပါ — MP3 သီချင်း အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  if (ext === "ogg" && !isOgg) return { error: "သီချင်း file အစစ် မဟုတ်ပါ — OGG သီချင်း အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  if (ext === "wav" && !isWav) return { error: "သီချင်း file အစစ် မဟုတ်ပါ — WAV သီချင်း အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  if (ext === "m4a" && !isM4a) return { error: "သီချင်း file အစစ် မဟုတ်ပါ — M4A သီချင်း အစစ်ပဲ တင်ပါ", bytes: null, mime, ext };
  return { error: "", bytes, mime, ext };
}
async function blobUrlSafe(ctx: Ctx, key: string): Promise<string> {
  if (!key) return "";
  try { return await ctx.blobs.getUrl(key); } catch { return ""; }
}

function bannedHeroList(raw: string): string[] {
  return (raw ?? "").split(",").map((x) => x.trim()).filter(Boolean);
}
function isHeroBanned(hero: string, bannedRaw: string): boolean {
  const h = hero.trim().toLowerCase();
  return bannedHeroList(bannedRaw).some((b) => b.toLowerCase() === h);
}

const DEFAULT_SETTINGS: Record<string, string> = {
  announcement_my: "",
  announcement_en: "",
  banner_title: "",
  banner_subtitle: "",
  fee_1v1_type: "percent",
  fee_1v1_value: "5",
  fee_classic_type: "percent",
  fee_classic_value: "5",
  fee_brawl_type: "percent",
  fee_brawl_value: "5",
  referral_percent_x100: "100",
  packages: JSON.stringify([
    { coins: 100, price: 1000 },
    { coins: 500, price: 4500 },
    { coins: 1000, price: 8500 },
    { coins: 5000, price: 40000 },
  ]),
  banned_heroes: "",
  custom_hero_rules: "",
  maintenance: "0",
  emergency: "0",
  ready_timeout_min: "3",
  result_delay_min: "5",
  match_timeout_min: "180",
  accent: "#e9c767",
  rules_version: "1",
  telegram_bot: "",
  telegram_bot_token: "",
  telegram_chat_id: "",
  // Batch 12: public Telegram CHANNEL link for the header "Channel Join"
  // button. Default EMPTY — the Owner enters it later; the button only
  // renders when a valid https URL is stored. Validated in updateSettings.
  telegram_channel_url: "",
  // Batch 27 (Job 1): MLBB Account Recovery page control — Admin-toggleable
  // from Admin → Integrations. The username is the SINGLE config point for
  // the page's https://t.me/<username> contact button.
  recovery_enabled: "1",
  recovery_telegram_username: "Truelovesjejek",
  turn_url: "",
  turn_username: "",
  turn_credential: "",
  // Security batch (2026-12-08, M1): REST secret for time-limited TURN
  // credentials (coturn use-auth-secret style). Seeded once by migration
  // 0024 with a random 32-byte hex value; server-side ONLY — never in
  // settingsOut, never returned to any client. Empty = fall back to the
  // static turn_username / turn_credential pair above.
  turn_rest_secret: "",
  google_client_id: "",
  google_enabled: "0",
  google_pending_client_id: "",
  google_setup_state: "",
  google_setup_by_id: "",
  google_setup_by_name: "",
  google_setup_at: "",
  kpay_phone: "",
  kpay_name: "",
  kpay_qr: "",
  kpay_qr_key: "",
  wave_phone: "",
  wave_name: "",
  wave_qr: "",
  wave_qr_key: "",
  coin_rate_kyat: "8",
  withdraw_fee_percent: "0",
  withdraw_min_coins: "1000",
  withdraw_max_coins_per_day: "100000",
  topup_min_coins: "10",
  topup_max_coins: "1000000",
  terms_version: "1",
  terms_text: "",
  rules_text: "",
  slide_image_1: "",
  slide_image_1_key: "",
  slide_image_2: "",
  slide_image_2_key: "",
  slide_image_3: "",
  slide_image_3_key: "",
  slide_image_4: "",
  slide_image_4_key: "",
  slide_image_5: "",
  slide_image_5_key: "",
  slide_image_6: "",
  slide_image_6_key: "",
  slide_image_7: "",
  slide_image_7_key: "",
  slide_image_8: "",
  slide_image_8_key: "",
  slide_image_9: "",
  slide_image_9_key: "",
  slide_image_10: "",
  slide_image_10_key: "",
  // Wizard selection art (Batch 10): admin-replaceable slots for the 7
  // Batch 9 wizard images. Empty = the baked bundle crop is the default;
  // the _key fields are server-side only (never exposed, like
  // slide_image_N_key).
  wizard_art_mode_1v1: "",
  wizard_art_mode_1v1_key: "",
  wizard_art_mode_classic: "",
  wizard_art_mode_classic_key: "",
  wizard_art_mode_brawl: "",
  wizard_art_mode_brawl_key: "",
  wizard_art_role_fighter: "",
  wizard_art_role_fighter_key: "",
  wizard_art_role_assassin: "",
  wizard_art_role_assassin_key: "",
  wizard_art_role_mage: "",
  wizard_art_role_mage_key: "",
  wizard_art_role_marksman: "",
  wizard_art_role_marksman_key: "",
  // Background music (BGM): admin-managed playlist that loops quietly
  // in the player app. bgm_tracks is a JSON array of {key, url, name};
  // the blob key stays server-side (settingsOut ships only {name, url},
  // like slide_image_N_key).
  bgm_enabled: "1",
  bgm_tracks: "[]",
  preset_rules: JSON.stringify([
    "ပထမ tower ရသူ နိုင်",
    "Lord မသတ်ရ",
    "Mid lane သာ",
    "Recall မလုပ်ရ",
    "Emote မသုံးရ",
    "ပထမ kill ရသူ နိုင်",
  ]),
  // Fixed rule sets ("ပုံသေ") keyed by mode × team size — the server stamps
  // the matching set onto every challenge; players can never add rules.
  rules_1v1: JSON.stringify(["No Rule — ကြိုက်သလိုဆော့", "Victory ရသူ အနိုင်"]),
  rules_brawl: JSON.stringify(["No Rule — ကြိုက်သလိုဆော့", "Victory ရသူ အနိုင်"]),
  rules_classic_1: JSON.stringify([
    "4 Kill အရင် ရသူ အနိုင်",
    "Def item 1 ခုပဲ ဆက်ခွင့်ရှိ",
    "Ban items: Rose Gold, Wind Chant",
    "Assassin role သာ Retri ယူခွင့်ရှိ",
  ]),
  rules_classic_2_3: JSON.stringify([
    "Mid only",
    "ကြိုက်သလိုဆော့",
    "Item အကုန် ဆက်လို့ရ",
    "Hero အကုန် ကိုင်ခွင့်ရှိ",
  ]),
  rules_classic_4_5: JSON.stringify(["Hero အကုန် ကိုင်ခွင့်ရှိ", "ကြိုက်သလိုဆော့"]),
  // Per-size Classic sets (2026-10-28): EMPTY default is the "never saved"
  // sentinel — parseFixedRules falls back to the grouped set
  // (rules_classic_2_3 / rules_classic_4_5) until the Owner saves the
  // per-size key, so no existing text changes until then. The keys must
  // exist here or updateSettings' allowlist (k in DEFAULT_SETTINGS)
  // would refuse to store them.
  rules_classic_2: "",
  rules_classic_3: "",
  rules_classic_4: "",
  rules_classic_5: "",
  challenge_min_stake_coins: "100",
  // Feature batch (2026-11-30): Cashback Points + VIP fee tiers.
  // cashback_percent = share of the charged fee returned to the match's
  // participants as Points (Owner default 10). VIP rates REPLACE the
  // arena percent fee per player in percent mode: a player's fee share
  // is their own stake × their own tier rate (completed matches in the
  // last 7 days decide the tier; thresholds are match counts).
  cashback_percent: "10",
  // Owner amendment (2026-11-30): of the cashback pool, this % goes to
  // the WINNING side and the rest to the losing side (each side then
  // splits its share equally among its own players). 50 = even split;
  // a draw always splits the pool equally among all participants.
  cashback_winner_share_percent: "50",
  vip_pro_matches: "5",
  vip_elite_matches: "10",
  vip_basic_rate: "5",
  vip_pro_rate: "4",
  vip_elite_rate: "3",
  // Home art slots (Feature batch): the home header background and the
  // six home tile backgrounds, admin-replaceable exactly like the
  // wizard art. Empty = the bundled image is the default; the _key
  // fields are server-side only (never exposed).
  home_art_header: "",
  home_art_header_key: "",
  home_art_tile_challenge: "",
  home_art_tile_challenge_key: "",
  home_art_tile_tournament: "",
  home_art_tile_tournament_key: "",
  home_art_tile_leaderboard: "",
  home_art_tile_leaderboard_key: "",
  home_art_tile_diamond: "",
  home_art_tile_diamond_key: "",
  home_art_tile_wallet: "",
  home_art_tile_wallet_key: "",
  home_art_tile_team: "",
  home_art_tile_team_key: "",
  // Batch 31: page art slots — the other pages' backgrounds + banner,
  // admin-replaceable exactly like the home art. Empty = the bundled
  // image is the default; the _key fields are server-side only (never
  // exposed). Slots: challenge_bg = match-room background, tournament_bg
  // = tournament page, diamond_banner/diamond_bg = Diamond shop banner
  // + background, wallet_bg = Wallet page, chat_bg = Chat + DM thread,
  // leaderboard_bg = More-tab leaderboard backdrop, leaderboard_frame_bg
  // = leaderboard board background image.
  page_art_challenge_bg: "",
  page_art_challenge_bg_key: "",
  page_art_tournament_bg: "",
  page_art_tournament_bg_key: "",
  page_art_diamond_banner: "",
  page_art_diamond_banner_key: "",
  page_art_diamond_bg: "",
  page_art_diamond_bg_key: "",
  page_art_wallet_bg: "",
  page_art_wallet_bg_key: "",
  page_art_chat_bg: "",
  page_art_chat_bg_key: "",
  page_art_leaderboard_bg: "",
  page_art_leaderboard_bg_key: "",
  page_art_leaderboard_frame_bg: "",
  page_art_leaderboard_frame_bg_key: "",
  // Batch 31: leaderboard board frame color — a validated hex (#rrggbb)
  // or "" for the current default frame. Changed only through the
  // dedicated setLeaderboardFrameColor action (Owner/Admin +
  // confirmation + PIN).
  leaderboard_frame_color: "",
};

/** Batch 16 — settings key classification for the updateSettings split.
 *  A granted Admin (players.role = "admin") may change CONTENT and
 *  PRICING keys only; everything else stays Owner-only. The slide /
 *  wizard image keys are Owner-only VIA updateSettings because images
 *  change through the dedicated upload/delete actions instead (those
 *  actions accept Owner/Admin). There is NO default-allow: the checks
 *  below throw at module load if any DEFAULT_SETTINGS key is missing
 *  from the classification, classified twice, or a classified key does
 *  not exist in DEFAULT_SETTINGS. */
const SETTINGS_KEYS_CONTENT: string[] = [
  "announcement_my",
  "announcement_en",
  "banner_title",
  "banner_subtitle",
  "accent",
  "banned_heroes",
  "custom_hero_rules",
  "preset_rules",
  "rules_1v1",
  "rules_brawl",
  "rules_classic_1",
  "rules_classic_2",
  "rules_classic_3",
  "rules_classic_4",
  "rules_classic_5",
  "rules_classic_2_3",
  "rules_classic_4_5",
  "rules_text",
  "rules_version",
  "terms_text",
  "terms_version",
  "telegram_channel_url",
  "recovery_enabled",
  "recovery_telegram_username",
  "ready_timeout_min",
];
const SETTINGS_KEYS_PRICING: string[] = [
  "fee_1v1_type",
  "fee_1v1_value",
  "fee_classic_type",
  "fee_classic_value",
  "fee_brawl_type",
  "fee_brawl_value",
  "referral_percent_x100",
  "packages",
  "coin_rate_kyat",
  "withdraw_fee_percent",
  "withdraw_min_coins",
  "withdraw_max_coins_per_day",
  "topup_min_coins",
  "topup_max_coins",
  "challenge_min_stake_coins",
  // Feature batch: cashback + VIP fee tiers are money rules — granted
  // Admin may tune them like the other pricing keys (and they join the
  // confirm+PIN critical list in updateSettings).
  "cashback_percent",
  "cashback_winner_share_percent",
  "vip_pro_matches",
  "vip_elite_matches",
  "vip_basic_rate",
  "vip_pro_rate",
  "vip_elite_rate",
];
const SETTINGS_KEYS_OWNER_ONLY: string[] = [
  "maintenance",
  "emergency",
  "result_delay_min",
  "match_timeout_min",
  "telegram_bot",
  "telegram_bot_token",
  "telegram_chat_id",
  "turn_url",
  "turn_username",
  "turn_credential",
  "turn_rest_secret",
  "google_client_id",
  "google_enabled",
  "google_pending_client_id",
  "google_setup_state",
  "google_setup_by_id",
  "google_setup_by_name",
  "google_setup_at",
  "kpay_phone",
  "kpay_name",
  "kpay_qr",
  "kpay_qr_key",
  "wave_phone",
  "wave_name",
  "wave_qr",
  "wave_qr_key",
  "slide_image_1",
  "slide_image_1_key",
  "slide_image_2",
  "slide_image_2_key",
  "slide_image_3",
  "slide_image_3_key",
  "slide_image_4",
  "slide_image_4_key",
  "slide_image_5",
  "slide_image_5_key",
  "slide_image_6",
  "slide_image_6_key",
  "slide_image_7",
  "slide_image_7_key",
  "slide_image_8",
  "slide_image_8_key",
  "slide_image_9",
  "slide_image_9_key",
  "slide_image_10",
  "slide_image_10_key",
  "wizard_art_mode_1v1",
  "wizard_art_mode_1v1_key",
  "wizard_art_mode_classic",
  "wizard_art_mode_classic_key",
  "wizard_art_mode_brawl",
  "wizard_art_mode_brawl_key",
  "wizard_art_role_fighter",
  "wizard_art_role_fighter_key",
  "wizard_art_role_assassin",
  "wizard_art_role_assassin_key",
  "wizard_art_role_mage",
  "wizard_art_role_mage_key",
  "wizard_art_role_marksman",
  "wizard_art_role_marksman_key",
  // bgm_enabled / bgm_tracks change only through the dedicated BGM
  // actions below (which accept Owner/Admin) — same treatment as the
  // slide_image keys.
  "bgm_enabled",
  "bgm_tracks",
  // Home art slots change only through the dedicated upload/delete
  // actions (Owner/Admin), like the wizard art keys.
  "home_art_header",
  "home_art_header_key",
  "home_art_tile_challenge",
  "home_art_tile_challenge_key",
  "home_art_tile_tournament",
  "home_art_tile_tournament_key",
  "home_art_tile_leaderboard",
  "home_art_tile_leaderboard_key",
  "home_art_tile_diamond",
  "home_art_tile_diamond_key",
  "home_art_tile_wallet",
  "home_art_tile_wallet_key",
  "home_art_tile_team",
  "home_art_tile_team_key",
  // Batch 31: page art slots change only through the dedicated
  // upload/delete actions (Owner/Admin), like the home art keys.
  "page_art_challenge_bg",
  "page_art_challenge_bg_key",
  "page_art_tournament_bg",
  "page_art_tournament_bg_key",
  "page_art_diamond_banner",
  "page_art_diamond_banner_key",
  "page_art_diamond_bg",
  "page_art_diamond_bg_key",
  "page_art_wallet_bg",
  "page_art_wallet_bg_key",
  "page_art_chat_bg",
  "page_art_chat_bg_key",
  "page_art_leaderboard_bg",
  "page_art_leaderboard_bg_key",
  "page_art_leaderboard_frame_bg",
  "page_art_leaderboard_frame_bg_key",
  // Batch 31: leaderboard frame color changes only through the
  // dedicated setLeaderboardFrameColor action (Owner/Admin).
  "leaderboard_frame_color",
];
const SETTINGS_KEYS_ADMIN_OK = new Set<string>([
  ...SETTINGS_KEYS_CONTENT,
  ...SETTINGS_KEYS_PRICING,
]);
{
  const classified = [
    ...SETTINGS_KEYS_CONTENT,
    ...SETTINGS_KEYS_PRICING,
    ...SETTINGS_KEYS_OWNER_ONLY,
  ];
  const seen = new Set<string>();
  for (const k of classified) {
    if (seen.has(k))
      throw new Error(`Batch 16 settings classification: key classified twice: ${k}`);
    seen.add(k);
    if (!(k in DEFAULT_SETTINGS))
      throw new Error(`Batch 16 settings classification: key not in DEFAULT_SETTINGS: ${k}`);
  }
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    if (!seen.has(k))
      throw new Error(`Batch 16 settings classification: DEFAULT_SETTINGS key unclassified: ${k}`);
  }
}

export const DEFAULT_PRESET_RULES: string[] = [
  "ပထမ tower ရသူ နိုင်",
  "Lord မသတ်ရ",
  "Mid lane သာ",
  "Recall မလုပ်ရ",
  "Emote မသုံးရ",
  "ပထမ kill ရသူ နိုင်",
];

/** Fixed rule sets keyed by mode × team size, as dictated by the Owner.
 *  createChallenge stamps the matching set onto the challenge; the Owner
 *  edits the sets in Admin Content. */
export const DEFAULT_FIXED_RULES: Record<"mode_1v1" | "brawl" | "classic_1" | "classic_2_3" | "classic_4_5", string[]> = {
  mode_1v1: ["No Rule — ကြိုက်သလိုဆော့", "Victory ရသူ အနိုင်"],
  brawl: ["No Rule — ကြိုက်သလိုဆော့", "Victory ရသူ အနိုင်"],
  classic_1: [
    "4 Kill အရင် ရသူ အနိုင်",
    "Def item 1 ခုပဲ ဆက်ခွင့်ရှိ",
    "Ban items: Rose Gold, Wind Chant",
    "Assassin role သာ Retri ယူခွင့်ရှိ",
  ],
  classic_2_3: ["Mid only", "ကြိုက်သလိုဆော့", "Item အကုန် ဆက်လို့ရ", "Hero အကုန် ကိုင်ခွင့်ရှိ"],
  classic_4_5: ["Hero အကုန် ကိုင်ခွင့်ရှိ", "ကြိုက်သလိုဆော့"],
};

/** BGM playlist rows as stored in the bgm_tracks setting (JSON array of
 *  {key, url, name}). Entries without a usable url are dropped; the key
 *  is kept here for server-side blob cleanup only — settingsOut strips
 *  it before anything ships to the client. */
type BgmTrackRow = { key: string; url: string; name: string };
function parseBgmTracks(raw: string | undefined): BgmTrackRow[] {
  try {
    const parsed = JSON.parse(raw ?? "[]") as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: BgmTrackRow[] = [];
    for (const e of parsed) {
      if (!e || typeof e !== "object") continue;
      const rec = e as Record<string, unknown>;
      const url = typeof rec["url"] === "string" ? rec["url"] : "";
      if (!url) continue;
      out.push({
        key: typeof rec["key"] === "string" ? rec["key"] : "",
        url,
        name: typeof rec["name"] === "string" ? rec["name"] : "",
      });
    }
    return out;
  } catch {
    return [];
  }
}

function parseRuleList(raw: string | undefined, defaults: string[]): string[] {
  try {
    const parsed = JSON.parse(raw ?? "[]") as unknown;
    if (Array.isArray(parsed))
      return parsed.filter((x): x is string => typeof x === "string" && x.trim() !== "");
  } catch {
    /* fall through to defaults */
  }
  return [...defaults];
}

/** Per-size Classic resolution (2026-10-28): a per-size key that was
 *  never saved (absent, or the "" DEFAULT_SETTINGS sentinel) falls back
 *  to the GROUPED set; a saved key (any stored JSON, including "[]")
 *  wins. This is the ONE resolution used by fixedRulesFor (server
 *  stamping), settingsOut (bootstrap + admin display) — so what the
 *  Owner sees in Admin → Content is exactly what new challenges stamp. */
function resolvePerSize(raw: string | undefined, grouped: string[]): string[] {
  if (raw === undefined || raw.trim() === "") return [...grouped];
  return parseRuleList(raw, grouped);
}

function parseFixedRules(s: Record<string, string>): { mode_1v1: string[]; brawl: string[]; classic_1: string[]; classic_2: string[]; classic_3: string[]; classic_4: string[]; classic_5: string[]; classic_2_3: string[]; classic_4_5: string[] } {
  const classic_2_3 = parseRuleList(s["rules_classic_2_3"], DEFAULT_FIXED_RULES.classic_2_3);
  const classic_4_5 = parseRuleList(s["rules_classic_4_5"], DEFAULT_FIXED_RULES.classic_4_5);
  return {
    mode_1v1: parseRuleList(s["rules_1v1"], DEFAULT_FIXED_RULES.mode_1v1),
    brawl: parseRuleList(s["rules_brawl"], DEFAULT_FIXED_RULES.brawl),
    classic_1: parseRuleList(s["rules_classic_1"], DEFAULT_FIXED_RULES.classic_1),
    classic_2: resolvePerSize(s["rules_classic_2"], classic_2_3),
    classic_3: resolvePerSize(s["rules_classic_3"], classic_2_3),
    classic_4: resolvePerSize(s["rules_classic_4"], classic_4_5),
    classic_5: resolvePerSize(s["rules_classic_5"], classic_4_5),
    classic_2_3,
    classic_4_5,
  };
}

/** The fixed set that applies to a challenge of this arena + team size:
 *  brawl and the 1v1 mode use one set at any size; classic varies by size. */
function fixedRulesFor(s: Record<string, string>, arena: string, teamSize: number): string[] {
  const sets = parseFixedRules(s);
  if (arena === "brawl") return sets.brawl;
  if (arena === "1v1") return sets.mode_1v1;
  if (teamSize <= 1) return sets.classic_1;
  if (teamSize === 2) return sets.classic_2;
  if (teamSize === 3) return sets.classic_3;
  if (teamSize === 4) return sets.classic_4;
  return sets.classic_5;
}

async function getSettingsMap(db: Db): Promise<Record<string, string>> {
  const rows = await db.select().from(schema.settings);
  const map: Record<string, string> = { ...DEFAULT_SETTINGS };
  for (const r of rows) map[r.key] = r.value;
  return map;
}

function numSetting(s: Record<string, string>, key: string, def: number): number {
  const v = Number(s[key]);
  return s[key] === undefined || s[key] === "" || Number.isNaN(v) ? def : v;
}

async function setSetting(db: Db, key: string, value: string) {
  await db
    .insert(schema.settings)
    .values({ key, value })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value } });
}

/** A pending Google setup expires after 24h so a stale/abandoned first
 *  attempt cannot lock the Owner out forever. */
function pendingSetupExpired(s: Record<string, string>): boolean {
  if ((s["google_setup_state"] ?? "") !== "pending") return true;
  const at = Date.parse(s["google_setup_at"] ?? "");
  if (Number.isNaN(at)) return true;
  return Date.now() - at > 24 * 3600 * 1000;
}

/** Effective Google login state: an ACTIVE (owner-confirmed) client ID, or a
 *  PENDING one that may only be used for the fixed Owner's first sign-in. */
function googleState(s: Record<string, string>) {
  const activeId = (s["google_client_id"] ?? "").trim();
  const activeEnabled = s["google_enabled"] === "1" && activeId !== "";
  const rawState = s["google_setup_state"] ?? "";
  const state = activeEnabled ? "confirmed" : rawState;
  const pendingId =
    state === "pending" ? (s["google_pending_client_id"] ?? "").trim() : "";
  return {
    activeId,
    activeEnabled,
    state,
    pendingId,
    effectiveId: activeEnabled ? activeId : pendingId,
    effectiveEnabled: activeEnabled || pendingId !== "",
  };
}

function feeFor(
  s: Record<string, string>,
  arena: string,
  pot: number,
): { fee: number; label: string } {
  const type = s[`fee_${arena}_type`] ?? "percent";
  const value = Number(s[`fee_${arena}_value`] ?? "5") || 0;
  // The fee is clamped into [0, pot]: a negative fee_*_value in settings
  // must never INFLATE the winner's payout beyond the pot.
  if (type === "fixed") {
    const fee = Math.max(0, Math.min(value, pot));
    return { fee, label: `Fixed ${value} coins` };
  }
  const fee = Math.max(0, Math.min(Math.round((pot * value) / 100), pot));
  return { fee, label: `${value}% of pot` };
}

/** TEAM PAYOUT MODEL (Batch 8) — ONE shared calculator used by every
 *  display (board cards, wizard fee preview, match room) AND by settlement,
 *  so a preview can never drift from what is actually paid.
 *  pot = stake × every staking player (2 sides × team_size; for 1v1 that is
 *  stake × 2, exactly the old model). fee comes from feeFor on the FULL pot.
 *  Winners split (pot − fee) equally: share = floor((pot − fee) / team_size);
 *  the indivisible remainder goes to the platform (added to the recorded
 *  fee take) so winners×share + fee + remainder = pot exactly.
 *  For team_size 1: share = pot − fee and remainder = 0 — the old model. */
/** Batch 27 (Job 7 clarification): PERSISTENT all-time completed-match
 *  counter. Home's stats.completed_matches used to count match rows, so
 *  the 7-day retention sweep would have shrunk it. The counter lives in
 *  the settings table under a key that is NOT part of DEFAULT_SETTINGS
 *  (so it never enters the 99-key classification and cannot be edited
 *  through updateSettings). It is seeded from the live completed-row
 *  count the first time it is read or a match completes, and incremented
 *  exactly once per completion inside settleMatch — whose atomic claim
 *  guarantees the increment runs at most once per match. */
const STAT_COMPLETED_KEY = "stat_completed_matches_total";
async function completedMatchesTotal(db: Db): Promise<number> {
  const rows = await db.select().from(schema.settings).where(eq(schema.settings.key, STAT_COMPLETED_KEY)).limit(1);
  const raw = rows[0]?.value;
  if (raw !== undefined && raw !== "" && Number.isFinite(Number(raw))) return Number(raw);
  const done = (await db.select().from(schema.matches)).filter((m) => m.status === "completed").length;
  await setSetting(db, STAT_COMPLETED_KEY, String(done));
  return done;
}

/** Batch 27 (Job 6): stamp first_ready_at the first time any participant
 *  becomes ready in a ready_check match. Conditional update — an existing
 *  stamp is never overwritten and unready never clears it. */
async function stampFirstReady(db: Db, matchId: number): Promise<void> {
  await db
    .update(schema.matches)
    .set({ firstReadyAt: new Date() })
    .where(and(eq(schema.matches.id, matchId), isNull(schema.matches.firstReadyAt)));
}

function payoutCalc(stake: number, teamSize: number, fee: number) {
  const size = Math.max(1, Math.floor(teamSize) || 1);
  const pot = stake * 2 * size;
  const share = Math.floor((pot - fee) / size);
  const remainder = pot - fee - share * size;
  return { pot, fee, share, remainder };
}

/* ================= Feature batch (2026-11-30) helpers =================
 * Cashback Points, VIP fee tiers and the strike system. Points live in
 * players.points with their own ledger (points_transactions) mirroring
 * the coin ledger's shape. Points are spend-only value: 1 Point = 1
 * coin when paying for diamonds / tournament entry; they can never be
 * withdrawn, transferred, or converted back to coins. */

async function addPointsTxn(
  db: Db,
  args: {
    playerId: number | null;
    type: string;
    amount: number;
    balanceAfter?: number | null;
    note?: string;
    matchId?: number | null;
    /** Explicit ledger code (e.g. a diamond order's txn code, so the
     *  F01-style resume lookup can find the row). Default: fresh PTS. */
    code?: string;
  },
) {
  await db.insert(schema.pointsTransactions).values({
    code: args.code ?? uid("PTS"),
    playerId: args.playerId,
    type: args.type,
    amount: args.amount,
    balanceAfter: args.balanceAfter ?? null,
    note: args.note ?? "",
    matchId: args.matchId ?? null,
  });
}

/** Completed matches in the rolling last 7 days — the VIP activity
 *  measure. A player counts once per match whether they led a side or
 *  appear in the frozen participant snapshot. */
const VIP_WINDOW_MS = 7 * 24 * 3600 * 1000;
async function matchesLast7d(db: Db, playerId: number): Promise<number> {
  const since = new Date(Date.now() - VIP_WINDOW_MS);
  const led = await db
    .select()
    .from(schema.matches)
    .where(
      and(
        eq(schema.matches.status, "completed"),
        gte(schema.matches.completedAt, since),
      ),
    );
  const ids = new Set<number>();
  for (const m of led) {
    if (m.playerAId === playerId || m.playerBId === playerId) ids.add(m.id);
  }
  const parts = await db
    .select()
    .from(schema.matchParticipants)
    .where(eq(schema.matchParticipants.playerId, playerId));
  if (parts.length > 0) {
    const partMatchIds = new Set(parts.map((p) => p.matchId));
    for (const m of led) if (partMatchIds.has(m.id)) ids.add(m.id);
  }
  return ids.size;
}

type VipTier = { tier: "basic" | "pro" | "elite"; rate: number; matches_7d: number; next_at: number | null };
/** The player's VIP tier from the admin-editable settings: thresholds
 *  are completed-match counts in the last 7 days; the rate is the
 *  percent of their own stake charged as their fee share. */
async function vipTierFor(
  db: Db,
  playerId: number,
  s: Record<string, string>,
): Promise<VipTier> {
  const count = await matchesLast7d(db, playerId);
  const proAt = Math.max(1, Math.floor(numSetting(s, "vip_pro_matches", 5)));
  const eliteAt = Math.max(proAt + 1, Math.floor(numSetting(s, "vip_elite_matches", 10)));
  const basicRate = Math.max(0, numSetting(s, "vip_basic_rate", 5));
  const proRate = Math.max(0, numSetting(s, "vip_pro_rate", 4));
  const eliteRate = Math.max(0, numSetting(s, "vip_elite_rate", 3));
  if (count >= eliteAt) return { tier: "elite", rate: eliteRate, matches_7d: count, next_at: null };
  if (count >= proAt) return { tier: "pro", rate: proRate, matches_7d: count, next_at: eliteAt };
  return { tier: "basic", rate: basicRate, matches_7d: count, next_at: proAt };
}


/* ---------- Strikes ----------
 * One row per strike in player_strikes. A strike is ACTIVE while
 * expiresAt > now. Expiry spacing: a new strike expires 15 days after
 * the LATEST still-active strike's expiry (or 15 days from now when
 * none is active), so exactly one strike decays per 15 days, oldest
 * first. Reads are always computed from expiresAt (lazy — never stale);
 * the sweep only prunes long-dead rows. */
const STRIKE_WINDOW_MS = 15 * 24 * 3600 * 1000;
const STRIKE_LIMIT = 3;

async function activeStrikes(db: Db, playerId: number) {
  const now = Date.now();
  const rows = await db
    .select()
    .from(schema.playerStrikes)
    .where(eq(schema.playerStrikes.playerId, playerId))
    .orderBy(asc(schema.playerStrikes.expiresAt));
  return rows.filter((r) => r.expiresAt.getTime() > now);
}

/** Add one strike (staff flows only — callers enforce role + gates).
 *  Notifies the player with the running count ("ပစ်ဒဏ် N/3"). When the
 *  count reaches the limit: automatic permanent ban AND balance
 *  forfeiture — the spendable balance is zeroed WITH a coin-ledger row
 *  (type "forfeit") recording the exact amount, so coins never vanish
 *  silently. The fixed Owner account can never be struck. Returns the
 *  new active count. */
async function addStrike(
  db: Db,
  target: PlayerRow,
  source: string,
  note: string,
): Promise<number> {
  if (isFixedAdminEmail(target.email)) return 0;
  const active = await activeStrikes(db, target.id);
  const base = active.length > 0 ? Math.max(Date.now(), active[active.length - 1]!.expiresAt.getTime()) : Date.now();
  await db.insert(schema.playerStrikes).values({
    playerId: target.id,
    source,
    note,
    expiresAt: new Date(base + STRIKE_WINDOW_MS),
  });
  const count = active.length + 1;
  await notify(db, {
    playerId: target.id,
    type: "strike",
    title: `⚠️ ပစ်ဒဏ် ${count}/${STRIKE_LIMIT}`,
    body:
      count >= STRIKE_LIMIT
        ? `ပစ်ဒဏ် ${STRIKE_LIMIT} ခု ပြည့်သွားလို့ အကောင့် အပြီးတိုင် ပိတ်လိုက်ပါပြီ — လက်ကျန် coin များလည်း သိမ်းဆည်းခံရပါတယ်။`
        : `စည်းကမ်း ချိုးဖောက်မှုကြောင့် ပစ်ဒဏ် တစ်ခု ရရှိပါတယ် — လက်ရှိ ပစ်ဒဏ် ${count}/${STRIKE_LIMIT} ပါ။ ပစ်ဒဏ် ${STRIKE_LIMIT} ခု ပြည့်ရင် အကောင့် အပြီးတိုင် ပိတ်ပြီး လက်ကျန် coin သိမ်းပါမယ်။`,
  });
  if (count >= STRIKE_LIMIT) {
    const fresh = await getPlayer(db, target.id);
    const balance = Math.max(0, fresh?.balance ?? target.balance);
    await db
      .update(schema.players)
      .set({ status: "perm_banned", balance: 0 })
      .where(eq(schema.players.id, target.id));
    if (balance > 0) {
      await addTxn(db, {
        playerId: target.id,
        type: "forfeit",
        amount: -balance,
        balanceAfter: 0,
        note: `Strike ${STRIKE_LIMIT}/${STRIKE_LIMIT} — balance forfeited on automatic permanent ban`,
      });
    }
    await logAct(
      db,
      "system",
      `STRIKE BAN player=${target.id} (${target.name}) strikes=${count} forfeited=${balance} source=${source}`,
    );
    await notify(db, {
      playerId: target.id,
      type: "strike",
      title: "⛔ အကောင့် အပြီးတိုင် ပိတ်လိုက်ပါပြီ",
      body: `ပစ်ဒဏ် ${STRIKE_LIMIT} ခု ပြည့်လို့ အကောင့် ပိတ်လိုက်ပါပြီ။ သိမ်းဆည်းခံရသော coin: ${balance}`,
    });
  }
  return count;
}

type ParticipantRow = typeof schema.matchParticipants.$inferSelect;

/** The frozen participant snapshot of a match (Batch 8). Empty for 1v1
 *  matches and for matches accepted before the team payout model — those
 *  keep the old two-player semantics (cut-over rule). */
async function participantsFor(db: Db, matchId: number): Promise<ParticipantRow[]> {
  return db
    .select()
    .from(schema.matchParticipants)
    .where(eq(schema.matchParticipants.matchId, matchId))
    .orderBy(schema.matchParticipants.id);
}

type ReportHoldRow = typeof schema.reportHolds.$inferSelect;

/** Batch 28: what a player actually RECEIVED from a match — the sum of
 *  their settlement "payout" ledger rows for the match. Falls back to
 *  the frozen participant snapshot (state "paid") when no payout ledger
 *  rows exist. Never negative. */
async function receivedFromMatch(db: Db, matchId: number, playerId: number): Promise<number> {
  const txns = await db
    .select()
    .from(schema.transactions)
    .where(
      and(
        eq(schema.transactions.type, "payout"),
        eq(schema.transactions.matchId, matchId),
        eq(schema.transactions.playerId, playerId),
      ),
    );
  let total = txns.reduce((s, t) => s + t.amount, 0);
  if (total === 0) {
    const parts = await participantsFor(db, matchId);
    total = parts
      .filter((pt) => pt.playerId === playerId && pt.state === "paid")
      .reduce((s, pt) => s + pt.payoutAmount, 0);
  }
  return Math.max(0, total);
}

async function holdForPair(db: Db, matchId: number, playerId: number): Promise<ReportHoldRow | null> {
  const rows = await db
    .select()
    .from(schema.reportHolds)
    .where(
      and(
        eq(schema.reportHolds.matchId, matchId),
        eq(schema.reportHolds.playerId, playerId),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** Batch 28: freeze the reported player's winnings from a completed
 *  match while cases about it are under review. ONE hold per
 *  (match, player) pair — the INSERT OR IGNORE on the unique index
 *  makes repeat reports on the same pair a pure re-read: no money ever
 *  moves twice. The move itself is the house lockSide pattern: a
 *  guarded atomic update (balance −= H, held += H, only while the
 *  CURRENT balance still covers H); on a lost race the player is
 *  re-read and H recomputed, bounded to 3 attempts, so the final H may
 *  legitimately be 0 (e.g. the winnings were already spent). */
async function placeReportHold(
  db: Db,
  args: { match: MatchRow; target: PlayerRow; reporter: PlayerRow; caseCode: string },
): Promise<{ received: number; held: number; state: "held" | "existing" | "zero" }> {
  const { match, target, reporter, caseCode } = args;
  const received = await receivedFromMatch(db, match.id, target.id);
  const inserted = await db
    .insert(schema.reportHolds)
    .values({ matchId: match.id, playerId: target.id, receivedAmount: received })
    .onConflictDoNothing()
    .returning({ id: schema.reportHolds.id });
  if (inserted.length === 0) {
    const existing = await holdForPair(db, match.id, target.id);
    return {
      received: existing?.receivedAmount ?? received,
      held: existing?.heldAmount ?? 0,
      state: "existing",
    };
  }
  let held = 0;
  let newBalance: number | undefined;
  for (let attempt = 0; attempt < 3 && received > 0; attempt++) {
    const fresh = attempt === 0 ? target : await getPlayer(db, target.id);
    if (!fresh || fresh.balance <= 0) break;
    const h = Math.min(received, fresh.balance);
    if (h <= 0) break;
    const r = await db
      .update(schema.players)
      .set({
        balance: sql`${schema.players.balance} - ${h}`,
        heldCoins: sql`${schema.players.heldCoins} + ${h}`,
      })
      .where(
        and(
          eq(schema.players.id, target.id),
          gte(schema.players.balance, h),
        ),
      )
      .returning({ balance: schema.players.balance });
    if (r[0]) {
      held = h;
      newBalance = r[0].balance;
      break;
    }
  }
  if (held > 0) {
    await db
      .update(schema.reportHolds)
      .set({ heldAmount: held })
      .where(
        and(
          eq(schema.reportHolds.matchId, match.id),
          eq(schema.reportHolds.playerId, target.id),
          eq(schema.reportHolds.status, "active"),
        ),
      );
    await addTxn(db, {
      playerId: target.id,
      type: "report_hold",
      amount: -held,
      balanceAfter: newBalance ?? null,
      note: `Report hold — Case ${caseCode} (Match ${match.code})`,
      matchId: match.id,
    });
    await notify(db, {
      playerId: target.id,
      type: "report",
      title: "⏸️ Coin ခေတ္တ ထိန်းထားပါသည်",
      body: `Match ${match.code} မှ ရရှိထားသော 🪙 ${held} coin ကို report case တစ်ခု စစ်ဆေးနေစဉ် ခေတ္တ ထိန်းထားပါသည်။ (${held} coins from match ${match.code} are temporarily held while a report case is under review.)`,
      matchId: match.id,
    });
  }
  await notify(db, {
    playerId: reporter.id,
    type: "report",
    title: "Report လက်ခံရရှိပါပြီ",
    body:
      held > 0
        ? `Case ${caseCode}: သင် report တင်ထားသူထံမှ 🪙 ${held} coin ကို case စစ်ဆေးနေစဉ် ခေတ္တ ထိန်းထားပြီးပါပြီ။ (${held} coins of the reported player are held for your case.)`
        : `Case ${caseCode}: ထိန်းထားရန် ကျန်ငွေ မရှိပါ။ (No available balance could be held for your case.)`,
    matchId: match.id,
  });
  return { received, held, state: held > 0 ? "held" : "zero" };
}

/** Batch 28: settle the (match, reported player) hold once a case on
 *  the pair is decided. Deterministic outcome → hold mapping:
 *   - "uphold" is the ONLY transfer outcome. An uphold on ANY case of
 *     the pair is remembered on the hold (first_upheld_*) even while
 *     other cases remain open; when the pair's LAST open case closes,
 *     the held coins transfer to the FIRST upheld case's reporter.
 *   - "none" / "warning" / "temp_ban" / "perm_ban" all RELEASE the
 *     hold back to the reported player when the last case closes.
 *  Exactly-once: the hold row is claimed (active → resolved) by a
 *  conditional update BEFORE any coin moves, so a replayed resolve can
 *  never move money twice. The held pool is the transfer source, so no
 *  balance can go negative. */
async function resolvePairHold(
  db: Db,
  args: {
    matchId: number;
    targetId: number;
    caseCode: string;
    decidedCase: { id: number; reporterId: number | null; action: string };
  },
): Promise<void> {
  const { matchId, targetId, decidedCase } = args;
  let hold = await holdForPair(db, matchId, targetId);
  if (!hold || hold.status !== "active") return;
  if (decidedCase.action === "uphold" && hold.firstUpheldCaseId == null) {
    await db
      .update(schema.reportHolds)
      .set({
        firstUpheldCaseId: decidedCase.id,
        firstUpheldReporterId: decidedCase.reporterId,
      })
      .where(
        and(
          eq(schema.reportHolds.id, hold.id),
          isNull(schema.reportHolds.firstUpheldCaseId),
        ),
      );
    hold = (await holdForPair(db, matchId, targetId)) ?? hold;
  }
  const openCases = await db
    .select()
    .from(schema.reports)
    .where(
      and(
        eq(schema.reports.matchId, matchId),
        eq(schema.reports.targetId, targetId),
        inArray(schema.reports.status, ["open", "reviewing"]),
      ),
    );
  if (openCases.length > 0) return; // hold persists until the last case closes
  const claimed = await db
    .update(schema.reportHolds)
    .set({ status: "resolved", resolvedAt: new Date() })
    .where(
      and(
        eq(schema.reportHolds.id, hold.id),
        eq(schema.reportHolds.status, "active"),
      ),
    )
    .returning({ id: schema.reportHolds.id });
  if (claimed.length === 0) return; // already resolved by another path
  const held = hold.heldAmount;
  const beneficiary = hold.firstUpheldReporterId;
  if (beneficiary != null && held > 0) {
    // TRANSFER: held pool → the first upheld case's reporter. The
    // reported player's spendable balance is untouched. The debit is
    // guarded on the held pool itself; if it cannot land, the hold row
    // stays claimed/resolved but no coins are minted for the reporter.
    const debited = await db
      .update(schema.players)
      .set({ heldCoins: sql`${schema.players.heldCoins} - ${held}` })
      .where(
        and(
          eq(schema.players.id, targetId),
          gte(schema.players.heldCoins, held),
        ),
      )
      .returning({ id: schema.players.id });
    if (debited.length === 0) return;
    const rep = await getPlayer(db, beneficiary);
    let repBalance: number | null = null;
    if (rep) {
      repBalance = rep.balance + held;
      await db
        .update(schema.players)
        .set({ balance: repBalance })
        .where(eq(schema.players.id, beneficiary));
    }
    await db
      .update(schema.reportHolds)
      .set({ resolution: "transferred", resolvedToId: beneficiary })
      .where(eq(schema.reportHolds.id, hold.id));
    await addTxn(db, {
      playerId: targetId,
      type: "report_hold_transfer",
      amount: 0,
      note: `Report hold transferred — Case ${args.caseCode}: 🪙 ${held} held coins moved to the upheld case's reporter`,
      matchId,
    });
    await addTxn(db, {
      playerId: beneficiary,
      type: "report_compensation",
      amount: held,
      balanceAfter: repBalance,
      note: `Report compensation — Case ${args.caseCode}: upheld report, 🪙 ${held} held coins transferred to you`,
      matchId,
    });
    await notify(db, {
      playerId: targetId,
      type: "report",
      title: "Report ဆုံးဖြတ်ချက် — ထိန်းထားငွေ လွှဲပေးပြီး",
      body: `Case ${args.caseCode} မှန်ကန်ကြောင်း ဆုံးဖြတ်ခဲ့သောကြောင့် ထိန်းထားသော 🪙 ${held} coin ကို report တင်သူထံ လွှဲပေးလိုက်ပါပြီ။ (Your held ${held} coins were transferred to the reporter — the case was upheld.)`,
      matchId,
    });
    await notify(db, {
      playerId: beneficiary,
      type: "report",
      title: "🎉 Report မှန်ကန် — လျော်ကြေး ရရှိပါပြီ",
      body: `Case ${args.caseCode} မှန်ကန်ကြောင်း ဆုံးဖြတ်ခဲ့သောကြောင့် ထိန်းထားသော 🪙 ${held} coin ကို သင့်ထံ လွှဲပေးလိုက်ပါပြီ။ (Compensation received: ${held} held coins were transferred to you.)`,
      matchId,
    });
  } else {
    // RELEASE: held pool → back to the reported player's balance.
    if (held > 0) {
      const tp = await getPlayer(db, targetId);
      if (tp) {
        const nb = tp.balance + held;
        await db
          .update(schema.players)
          .set({
            balance: nb,
            heldCoins: Math.max(0, tp.heldCoins - held),
          })
          .where(eq(schema.players.id, targetId));
        await addTxn(db, {
          playerId: targetId,
          type: "report_hold_release",
          amount: held,
          balanceAfter: nb,
          note: `Report hold released — Case ${args.caseCode}`,
          matchId,
        });
        await notify(db, {
          playerId: targetId,
          type: "report",
          title: "✅ ထိန်းထားငွေ ပြန်လွှတ်ပေးပြီး",
          body: `Case ${args.caseCode} ပြီးဆုံးသွားသောကြောင့် ထိန်းထားသော 🪙 ${held} coin ကို သင့် balance သို့ ပြန်ထည့်ပေးလိုက်ပါပြီ။ (Your held ${held} coins were released back to your balance.)`,
          matchId,
        });
      }
    }
    await db
      .update(schema.reportHolds)
      .set({ resolution: "released" })
      .where(eq(schema.reportHolds.id, hold.id));
  }
}

const OWN_LOBBY_JOIN_ERR = "ကိုယ့် lobby ဖွင့်ထားပါတယ် — သူများ ပွဲဝင်ချင်ရင် ကိုယ့် lobby အရင် ဖျက်ပါ (You have an open lobby — delete your own lobby first to join someone else's match)";

/** Batch 13: the player's own OPEN challenge (creatorId = playerId), or
 *  null. ONE shared guard: createChallenge uses it for the one-lobby
 *  rule and acceptChallenge / joinMatchSlot use it for the own-lobby
 *  join block, so the three paths can never drift apart. */
async function ownOpenChallenge(db: Db, playerId: number) {
  const rows = await db
    .select()
    .from(schema.challenges)
    .where(
      and(
        eq(schema.challenges.creatorId, playerId),
        eq(schema.challenges.status, "open"),
      ),
    )
    .limit(1);
  return rows[0] ?? null;
}

/** Batch 13 Add.3 (Item 9): createChallenge's unfinished-match message —
 *  now THE shared IN_MATCH message for create / accept / join alike. */
const UNFINISHED_MATCH_ERR = "သင့်မှာ မပြီးသေးတဲ့ match တစ်ခု ရှိနေပါတယ် — အဲ့ဒီ match ပြီးမှ lobby အသစ် ထောင်လို့ရပါမယ် (Finish your current match first)";

/** Batch 13 Add.3 (Item 9): THE one lobby guard for createChallenge,
 *  acceptChallenge and joinMatchSlot — the three paths can never drift
 *  apart again. Returns the block reason for a player, or null:
 *   - "OWN_LOBBY": the player holds an OPEN challenge of their own
 *     (ownOpenChallenge — a directed challenge counts too).
 *   - "IN_MATCH": the player participates in a match whose status is
 *     ready_check, live or result_pending. Participation = a leader
 *     column (playerAId / playerBId) OR a match_participants row that
 *     is still state "locked" (a kicked/refunded snapshot row means the
 *     player already left that match, so it no longer binds them).
 *  DISPUTED matches NEVER block: a player whose only commitment is a
 *  disputed match (admin decision pending) may create or accept one
 *  other match; the disputed match itself is untouched — its coins
 *  stay locked and no participant cancel exists for it.
 *  `excludeMatchId` (joinMatchSlot only) skips ONE match in the
 *  IN_MATCH scan — the very match being joined — so that action's own
 *  already-participant rejection keeps firing with its own message
 *  instead of the generic guard error. */
async function lobbyBlockReason(
  db: Db,
  playerId: number,
  excludeMatchId = 0,
): Promise<"OWN_LOBBY" | "IN_MATCH" | null> {
  const own = await ownOpenChallenge(db, playerId);
  if (own) return "OWN_LOBBY";
  // Batch 54: an active Hook Duel lobby/game also binds the account —
  // one account, one place, across MLBB and Hook Duel.
  const hookRows = await db.select({ id: schema.hookGames.id }).from(schema.hookGames).where(
    and(
      inArray(schema.hookGames.status, ["open", "full", "live"]),
      or(eq(schema.hookGames.hostId, playerId), eq(schema.hookGames.guestId, playerId)),
    ),
  ).limit(1);
  if (hookRows.length > 0) return "IN_MATCH";
  const BLOCKING = ["ready_check", "live", "result_pending"];
  const allMatches = await db.select().from(schema.matches);
  const blocking = allMatches.filter(
    (m) => BLOCKING.includes(m.status) && m.id !== excludeMatchId,
  );
  if (
    blocking.some((m) => m.playerAId === playerId || m.playerBId === playerId)
  )
    return "IN_MATCH";
  const blockingIds = new Set(blocking.map((m) => m.id));
  if (blockingIds.size > 0) {
    const myParts = await db
      .select()
      .from(schema.matchParticipants)
      .where(eq(schema.matchParticipants.playerId, playerId));
    if (
      myParts.some((pt) => pt.state === "locked" && blockingIds.has(pt.matchId))
    )
      return "IN_MATCH";
  }
  return null;
}

/** Batch 45 (corrected): duplicate-placement guards — SPLIT by path.
 *  STRICT version (`matchPlacementBlock`): used by the AUTOMATIC
 *  kick-refill and by inviteToMatch, where NO choice is being made by
 *  the player being placed, so ambiguity is not acceptable:
 *   - "IN_MATCH": the player is either side's leader (playerAId /
 *     playerBId) OR already holds a participant row on EITHER side of
 *     this match (any state). The leader-vs-participant overlap is
 *     exactly how a player once ended up shown on BOTH teams.
 *   - "BOTH_TEAMS": the player is a member of BOTH leaders' team
 *     pools — placing them on one side would still leave them in the
 *     other side's pool.
 *  OPEN version (`matchPlacementBlockOpen`): used by SELF-joins
 *  (joinMatchSlot) where the player CHOOSES the side — only the
 *  IN_MATCH duplicate check applies; being in both leaders' teams no
 *  longer blocks, because the chosen side removes the ambiguity.
 *  acceptChallenge needs no call here: it builds both rosters itself
 *  and already rejects any player appearing on both sides before the
 *  match exists. swapTeamSlot moves the caller's OWN single row, so
 *  it can never duplicate (it asserts that invariant inline). */
async function matchPlacementBlock(
  db: Db,
  m: MatchRow,
  playerId: number,
): Promise<"IN_MATCH" | "BOTH_TEAMS" | null> {
  if (playerId === m.playerAId || playerId === m.playerBId) return "IN_MATCH";
  const parts = await participantsFor(db, m.id);
  if (parts.some((pt) => pt.playerId === playerId)) return "IN_MATCH";
  if (m.teamSize >= 2) {
    const poolA = await teamPoolFor(db, m.playerAId);
    const poolB = await teamPoolFor(db, m.playerBId);
    if (
      poolA.some((e) => e.player.id === playerId) &&
      poolB.some((e) => e.player.id === playerId)
    )
      return "BOTH_TEAMS";
  }
  return null;
}

/** Batch 45 (corrected): OPEN self-join guard — duplicate check ONLY.
 *  Rejects a player who is already a leader of either side or already
 *  a participant on EITHER side of this match. Deliberately does NOT
 *  check team-pool membership at all: open joins need no team, and a
 *  player in both leaders' teams may join once, on the side they
 *  choose. */
async function matchPlacementBlockOpen(
  db: Db,
  m: MatchRow,
  playerId: number,
): Promise<"IN_MATCH" | null> {
  if (playerId === m.playerAId || playerId === m.playerBId) return "IN_MATCH";
  const parts = await participantsFor(db, m.id);
  if (parts.some((pt) => pt.playerId === playerId)) return "IN_MATCH";
  return null;
}

/** Batch 45: polite Burmese wordings for matchPlacementBlock reasons,
 *  for the paths whose caller is not the player being placed (invite /
 *  refill). joinMatchSlot keeps its own first-person wordings. */
const PLACEMENT_IN_MATCH_ERR = "ဒီ player က ဒီ match ထဲမှာ ပါဝင်ပြီးသားပါ — တစ်ပွဲထဲ နှစ်ခါ ဝင်လို့ မရပါ (This player is already in this match)";
const PLACEMENT_BOTH_TEAMS_ERR = "ဒီ player က နှစ်ဖက်လုံးရဲ့ အဖွဲ့ထဲမှာ ပါနေပါတယ် — တစ်ဖက်တည်းမှာ ရှိနေမှ ဝင်လို့ရပါမယ် (This player is in both leaders' teams)";

/** Refund EVERY still-locked participant of a snapshot match (balance
 *  +stake, locked −stake, refund txn, participant state → refunded) and
 *  cancel the match's pending referral rows. Used by refundMatch's team
 *  branch and by kickParticipant's void path — money never moves twice
 *  for one participant because only state="locked" rows are refunded.
 *  `skipNotify` players (e.g. the kicked leader) get their own message. */
async function refundAllParticipants(
  db: Db,
  match: MatchRow,
  reason: string,
  skipNotify: number[] = [],
): Promise<void> {
  // Batch 46: runs as a money core (refundAllParticipantsCore, in the
  // settlement block below) — the refunds commit or roll back
  // together; notifications flush after the commit.
  const bag = newSettleBag();
  await runMoneyCore(db, () =>
    refundAllParticipantsCore({ match, reason, skipNotify, bag }),
  );
  await flushSettleFx(db, bag);
}

type PlayerRow = typeof schema.players.$inferSelect;

/** Presence — ONE shared definition for the whole app: a player is online
 *  when players.lastSeenAt is within the last 2 minutes. lastSeenAt is
 *  touched by the heartbeat action and by getBootstrap for the signed-in
 *  viewer. This helper backs the bootstrap online_players stat, the admin
 *  health stat, the Telegram stats line, and every is_online flag shipped
 *  in player payloads (friends, search, leaderboard, rooms) — do not
 *  re-derive the window anywhere else. */
const ONLINE_WINDOW_MS = 2 * 60 * 1000;
function isOnline(p: PlayerRow): boolean {
  return !!p.lastSeenAt && p.lastSeenAt.getTime() >= Date.now() - ONLINE_WINDOW_MS;
}

function playerOut(p: PlayerRow, avatarUrl = "") {
  const total = p.wins + p.losses;
  return {
    id: p.id,
    name: p.name,
    mlbb_id: p.mlbbId,
    server_id: p.serverId,
    game_name: p.gameName,
    game_name_locked: p.gameNameLocked === 1,
    rank: rankFromWins(p.wins),
    is_online: isOnline(p),
    avatar_color: p.avatarColor,
    avatar_url: avatarUrl,
    avatar_blob_key: (p as PlayerRow & { avatarBlobKey?: string }).avatarBlobKey ?? "",
    role: p.role,
    status: p.status,
    balance: p.balance,
    locked_coins: p.lockedCoins,
    held_coins: p.heldCoins,
    points: p.points,
    wins: p.wins,
    losses: p.losses,
    total_matches: total,
    win_rate: total > 0 ? Math.round((p.wins / total) * 100) : 0,
    win_streak: p.winStreak,
    best_streak: p.bestStreak,
    reputation: p.reputation,
    badges: p.badges,
    email: p.email,
    referral_code: p.referralCode,
    referred_by_id: p.referredById ?? null,
    has_google: p.googleSub !== "",
    // Batch 51: no totp_enabled field anymore — TOTP was removed
    // entirely; the Admin PIN (pin_set / pin_lock_minutes below) is
    // the only second-factor state any payload reports.
    // Batch 50: whether THIS player has an Admin PIN set, and how many
    // minutes of PIN lockout remain (0 = not locked). Only the flag
    // and a minute count ever ship — never the hash. playerOut is the
    // self/staff view; playerPublicOut forces both off for other
    // viewers. pin_lock_minutes is filled in by getBootstrap for the
    // signed-in viewer (it needs a rate_events read); other payloads
    // report 0.
    pin_set: (p.adminPinHash ?? "") !== "",
    pin_lock_minutes: 0,
    suspicious: p.suspicious === 1,
    suspicious_reason: p.suspiciousReason,
    // Batch 33: the player themself sees this (banner + Profile edit);
    // playerPublicOut forces it false for every other viewer.
    mlbb_flagged: p.mlbbFlaggedAt != null,
    // Batch 36: the player themself sees whether they have answered
    // the room-creation rules prompt; playerPublicOut forces it false
    // for every other viewer.
    rules_ack: p.rulesAck === 1,
    // Batch 43: the player themself sees when the Gmail-link warning
    // was first shown ("" = not warned yet) and whether the 7-day
    // gate is active for them; playerPublicOut forces both off for
    // every other viewer.
    gmail_warn_at: iso(p.gmailWarnAt) ?? "",
    gmail_gated: isGmailGated(p),
    // Batch 47: per-player minimum balance to keep after a withdrawal
    // (Owner/Admin-set via setPlayerMinKeep); null = the global
    // withdraw_min_coins rule applies. Self-view / staff-only —
    // playerPublicOut forces it null for every other viewer.
    min_keep_balance: p.minKeepBalance ?? null,
    created_at: iso(p.createdAt) ?? "",
  };
}

/** Sanitized view: balances, locked coins and email are private. Only the
 *  viewer themself sees them. NO email — including the fixed admin email —
 *  ever ships to another viewer (Batch 4/6 rule: zero admin traces in
 *  player/public payloads). */
function playerPublicOut(p: PlayerRow, viewerId: number | null, avatarUrl = "") {
  const full = playerOut(p, avatarUrl);
  if (viewerId !== null && viewerId === p.id) return full;
  return {
    ...full,
    balance: 0,
    locked_coins: 0,
    held_coins: 0,
    points: 0,
    email: "",
    // Internal moderation/security fields never leak to other players:
    // the suspicious reason is self-view / staff-only.
    // Batch 50: another player's PIN state is never public either.
    pin_set: false,
    pin_lock_minutes: 0,
    suspicious_reason: "",
    // Batch 33: another player's flagged status is never public.
    mlbb_flagged: false,
    // Batch 36: another player's rules-prompt state is never public.
    rules_ack: false,
    // Batch 43: another player's Gmail-warning / gate state is never
    // public either.
    gmail_warn_at: "",
    gmail_gated: false,
    // Batch 47: another player's per-player keep override is never
    // public either.
    min_keep_balance: null,
    role: effectiveRole(p),
  };
}

async function playerOutAsync(ctx: Ctx, p: PlayerRow) {
  return playerOut(p, await blobUrlSafe(ctx, (p as PlayerRow & { avatarBlobKey?: string }).avatarBlobKey ?? ""));
}
async function playerPublicOutAsync(ctx: Ctx, p: PlayerRow, viewerId: number | null) {
  return playerPublicOut(p, viewerId, await blobUrlSafe(ctx, (p as PlayerRow & { avatarBlobKey?: string }).avatarBlobKey ?? ""));
}
async function playersPublicOutAsync(ctx: Ctx, rows: PlayerRow[], viewerId: number | null) {
  const out = [];
  for (const pl of rows) out.push(await playerPublicOutAsync(ctx, pl, viewerId));
  return out;
}
const playerShape = z.object({
  id: z.number(),
  name: z.string(),
  mlbb_id: z.string(),
  server_id: z.string(),
  game_name: z.string(),
  game_name_locked: z.boolean(),
  rank: z.string(),
  is_online: z.boolean(),
  avatar_color: z.string(),
  avatar_url: z.string(),
  avatar_blob_key: z.string(),
  role: z.string(),
  status: z.string(),
  balance: z.number(),
  locked_coins: z.number(),
  held_coins: z.number(),
  points: z.number(),
  wins: z.number(),
  losses: z.number(),
  total_matches: z.number(),
  win_rate: z.number(),
  win_streak: z.number(),
  best_streak: z.number(),
  reputation: z.number(),
  badges: z.string(),
  email: z.string(),
  referral_code: z.string(),
  referred_by_id: z.number().nullable(),
  has_google: z.boolean(),
  pin_set: z.boolean(),
  pin_lock_minutes: z.number(),
  suspicious: z.boolean(),
  suspicious_reason: z.string(),
  mlbb_flagged: z.boolean(),
  rules_ack: z.boolean(),
  gmail_warn_at: z.string(),
  gmail_gated: z.boolean(),
  min_keep_balance: z.number().nullable(),
  created_at: z.string(),
});

/** Friend-search result card: PUBLIC profile fields only — the same set
 *  already shown in match rooms. Never email, balances, locked coins or
 *  session data. friend_state mirrors the one-directional friendsAction
 *  model (add is instant, there are no pending requests): "friend" = the
 *  player is already in the searcher's list; "added_you" = they have the
 *  searcher in theirs, so the button offers an add-back; "none" = no link. */
const searchPlayerShape = z.object({
  id: z.number(),
  name: z.string(),
  game_name: z.string(),
  mlbb_id: z.string(),
  server_id: z.string(),
  rank: z.string(),
  wins: z.number(),
  avatar_color: z.string(),
  avatar_url: z.string(),
  is_online: z.boolean(),
  friend_state: z.enum(["friend", "added_you", "none"]),
});

/** Batch 13 Add.2 — player-summary popup payload: EXACTLY the public
 *  field set and nothing else. No balance, locked_coins, email, phone,
 *  role, status or any session/admin field ever appears here — this
 *  shape is built field-by-field in getPlayerSummary, never by reusing
 *  playerShape / playerPublicOut. friend_state adds "self" for the
 *  viewer's own id on top of the searchAll states. */
const playerSummaryShape = z.object({
  id: z.number(),
  name: z.string(),
  game_name: z.string(),
  mlbb_id: z.string(),
  server_id: z.string(),
  rank: z.string(),
  wins: z.number(),
  losses: z.number(),
  total_matches: z.number(),
  win_rate: z.number(),
  reputation: z.number(),
  avatar_color: z.string(),
  avatar_url: z.string(),
  is_online: z.boolean(),
  friend_state: z.enum(["friend", "added_you", "none", "self"]),
});

/** Batch 14 (M7): SPECTATOR payload shapes for getLiveMatches — built
 *  field-by-field, never reused from playerShape / matchShape. The
 *  spectator player carries ONLY public identity fields (no email,
 *  balance, locked coins, role, status, PIN or moderation data), and the
 *  spectator match carries NO results, NO evidence, NO chat. */
const spectatorPlayerShape = z.object({
  id: z.number(),
  name: z.string(),
  game_name: z.string(),
  rank: z.string(),
  wins: z.number(),
  avatar_color: z.string(),
  avatar_url: z.string(),
});

const spectatorMatchShape = z.object({
  id: z.number(),
  code: z.string(),
  arena: z.string(),
  team_size: z.number(),
  hero_rule: z.string(),
  custom_rules: z.string(),
  stake: z.number(),
  fee_amount: z.number(),
  fee_label: z.string(),
  pot: z.number(),
  per_winner_share: z.number(),
  status: z.string(),
  started_at: z.string().nullable(),
  created_at: z.string(),
  player_a: spectatorPlayerShape,
  player_b: spectatorPlayerShape,
  participants: z.array(
    z.object({
      player_id: z.number(),
      side: z.string(),
      player: spectatorPlayerShape,
    }),
  ),
});

async function getPlayer(db: Db, id: number) {
  const rows = await db
    .select()
    .from(schema.players)
    .where(eq(schema.players.id, id))
    .limit(1);
  return rows[0] ?? null;
}

async function addTxn(
  db: Db,
  args: {
    playerId: number | null;
    type: string;
    amount: number;
    balanceAfter?: number | null;
    note?: string;
    matchId?: number | null;
  },
) {
  await db.insert(schema.transactions).values({
    code: uid("TXN"),
    playerId: args.playerId,
    type: args.type,
    amount: args.amount,
    balanceAfter: args.balanceAfter ?? null,
    note: args.note ?? "",
    matchId: args.matchId ?? null,
  });
}

async function notify(
  db: Db,
  args: {
    playerId: number | null;
    type: string;
    title: string;
    body?: string;
    matchId?: number | null;
    challengeId?: number | null;
  },
) {
  await db.insert(schema.notifications).values({
    playerId: args.playerId,
    type: args.type,
    title: args.title,
    body: args.body ?? "",
    matchId: args.matchId ?? null,
    challengeId: args.challengeId ?? null,
  });
  // Batch 20: real Web Push mirrors the in-app notification so it lands
  // even with the app closed. Fire-and-forget — never awaited, never
  // allowed to fail the notification write above.
  if (args.playerId !== null) {
    void sendPushToPlayer(db, args.playerId, {
      title: "Fight for Legendary",
      body: [args.title, args.body ?? ""].filter((x) => x !== "").join(" — "),
      tag: args.matchId ? `match-${args.matchId}` : undefined,
      url: args.matchId
        ? `/?push_match=${args.matchId}`
        : args.type === "invite" && args.challengeId
          ? `/?push_challenge=${args.challengeId}`
          : "/",
      match_id: args.matchId ?? null,
      challenge_id: args.challengeId ?? null,
      dm_partner_id: null,
    }).catch(() => {});
  }
}

/* ---------- F01: atomic, retry-safe wallet money cores ----------
 * Wallet decisions used to run as claim -> stale-read -> absolute
 * balance write -> separate ledger insert, all autocommitted: two
 * concurrent approvals could overwrite each other's increment, and a
 * crash between steps left a decided request with partial money.
 *
 * Every money-moving decision core below is a GENERATOR that yields
 * drizzle statement builders; a driver executes them:
 *   - bun:sqlite (standalone production): the native transaction is
 *     SYNCHRONOUS, so the driver runs the core inside
 *     db.transaction(...) executing each builder synchronously
 *     (.all()). Any fault — including an injected RAISE(ABORT) —
 *     rolls the whole decision back: claim, balance mutation and
 *     ledger commit together or not at all.
 *   - libsql (Muse artifact runtime): the same core is driven with
 *     awaited builders inside db.transaction(async ...), a real
 *     transaction on that surface too.
 *   - a hypothetical surface with no transaction API at all: the
 *     statements run in sequence (the atomic guarded arithmetic and
 *     the claim guard still apply) and the decide-entry RESUME RULE
 *     restores exactly-once: a decision that finds its request
 *     already claimed/decided but with NO ledger row for the
 *     request's txn_code completes the missing credit + ledger
 *     instead of refusing. Decision ledger rows carry the request's
 *     txn_code (migration 0024 makes transactions.code unique),
 *     which is what makes that lookup exact.
 * Notifications / logAct / Telegram always run AFTER the core
 * commits, so their failure can never undo or duplicate money. */

type MoneyGen<T> = Generator<(h: any) => any, T, any>;

type MoneyCoreResult =
  | { kind: "done"; nb: number | null }
  | { kind: "lost" }
  | { kind: "insufficient" }
  | { kind: "abort"; abort: string };

/** A core returns { abort } for a business refusal discovered only
 *  inside the core (e.g. the player row vanished). Transactional
 *  drivers throw this inside the transaction to force a rollback,
 *  then translate it back into the result outside. */
class MoneyAbort extends Error {
  result: MoneyCoreResult;
  constructor(result: MoneyCoreResult) {
    super("money core abort");
    this.result = result;
  }
}

function isAbortResult(r: unknown): r is { kind: "abort"; abort: string } {
  return (
    !!r &&
    typeof r === "object" &&
    (r as { kind?: unknown }).kind === "abort" &&
    typeof (r as { abort?: unknown }).abort === "string"
  );
}

type MoneySurface = "bun-tx" | "libsql-tx" | "plain";

function moneySurface(db: Db): MoneySurface {
  const anyDb = db as any;
  // bun:sqlite's Database client exposes prepare(); the libsql
  // client does not. That is the reliable discriminator between the
  // two runtimes this file executes on.
  if (
    anyDb.$client &&
    typeof anyDb.$client.prepare === "function" &&
    typeof anyDb.transaction === "function"
  )
    return "bun-tx";
  if (typeof anyDb.transaction === "function") return "libsql-tx";
  return "plain";
}

function driveMoneySync<T>(db: Db, core: MoneyGen<T>): T {
  try {
    return (db as any).transaction((tx: any) => {
      let r = core.next();
      while (!r.done) {
        const b = r.value(tx);
        // bun-sqlite builders are lazy: .all()/.run() execute them
        // synchronously, inside the native transaction.
        const out =
          b && typeof b.all === "function"
            ? b.all()
            : b && typeof b.run === "function"
              ? b.run()
              : b;
        r = core.next(out);
      }
      if (isAbortResult(r.value)) throw new MoneyAbort(r.value);
      return r.value;
    });
  } catch (e) {
    if (e instanceof MoneyAbort) return e.result as T;
    throw e;
  }
}

async function driveMoneyAsync<T>(
  db: Db,
  makeCore: () => MoneyGen<T>,
  useTx: boolean,
): Promise<T> {
  const step = async (h: any): Promise<T> => {
    const core = makeCore();
    let r = core.next();
    while (!r.done) r = core.next(await r.value(h));
    if (isAbortResult(r.value)) throw new MoneyAbort(r.value);
    return r.value;
  };
  try {
    if (!useTx) return await step(db);
    // libsql write transactions are single-writer: two money cores
    // racing on the artifact surface can meet SQLITE_BUSY at BEGIN,
    // before anything was applied. Re-drive a FRESH core after a
    // short backoff (bounded); any other error propagates at once.
    let lastErr: unknown;
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        return await (db as any).transaction(async (tx: any) => step(tx));
      } catch (e) {
        if (e instanceof MoneyAbort) throw e;
        lastErr = e;
        const tag =
          String((e as { code?: unknown })?.code ?? "") +
          " " +
          String((e as { message?: unknown })?.message ?? e);
        if (!/SQLITE_BUSY|database is locked/i.test(tag)) throw e;
        await new Promise((res) => setTimeout(res, 15 * (attempt + 1)));
      }
    }
    throw lastErr;
  } catch (e) {
    if (e instanceof MoneyAbort) return e.result as T;
    throw e;
  }
}

/** Run a money core atomically on whatever surface this process has. */
function runMoneyCore<T>(db: Db, makeCore: () => MoneyGen<T>): Promise<T> {
  const surface = moneySurface(db);
  if (surface === "bun-tx")
    return Promise.resolve(driveMoneySync(db, makeCore()));
  return withMoneyLock(() =>
    driveMoneyAsync(db, makeCore, surface === "libsql-tx"),
  );
}

// Money cores on the ASYNC surface are serialized process-wide:
// embedded libsql is single-writer, and concurrent write
// transactions on one client fail with SQLITE_BUSY (at BEGIN or
// COMMIT) instead of queueing. Money decisions are low-frequency,
// and the cores never call back into runMoneyCore, so a simple
// promise chain is a safe mutex. The bun surface needs no lock:
// its driver is fully synchronous and cannot interleave.
let moneyChain: Promise<unknown> = Promise.resolve();
function withMoneyLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = moneyChain.then(fn, fn);
  moneyChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}

/** The resume rule's lookup: does the ledger already carry this
 *  decision's operation key? */
async function txnExistsByCode(db: Db, code: string): Promise<boolean> {
  if (!code) return false;
  const rows = await db
    .select({ id: schema.transactions.id })
    .from(schema.transactions)
    .where(eq(schema.transactions.code, code))
    .limit(1);
  return rows.length > 0;
}

/** Purchase approval: claim (pending -> approved, stamping the
 *  operation code) + DB-arithmetic credit + ledger row carrying the
 *  same code — one atomic unit. With alreadyClaimed the claim step
 *  is skipped (resume of a decision whose claim already committed). */
function* purchaseApproveCore(args: {
  reqId: number;
  playerId: number;
  coins: number;
  code: string;
  decidedByName: string;
  note: string;
  alreadyClaimed?: boolean;
}): MoneyGen<MoneyCoreResult> {
  if (!args.alreadyClaimed) {
    const claimed: any[] = yield (h: any) =>
      h
        .update(schema.purchaseRequests)
        .set({
          status: "approved",
          decidedBy: args.decidedByName,
          decidedAt: new Date(),
          txnCode: args.code,
          rejectReason: "",
        })
        .where(
          and(
            eq(schema.purchaseRequests.id, args.reqId),
            eq(schema.purchaseRequests.status, "pending"),
          ),
        )
        .returning({ id: schema.purchaseRequests.id });
    if (claimed.length === 0) return { kind: "lost" };
  }
  const credited: any[] = yield (h: any) =>
    h
      .update(schema.players)
      .set({ balance: sql`${schema.players.balance} + ${args.coins}` })
      .where(eq(schema.players.id, args.playerId))
      .returning({ balance: schema.players.balance });
  if (credited.length === 0) return { kind: "abort", abort: "Buyer မတွေ့ပါ" };
  const nb = credited[0].balance as number;
  yield (h: any) =>
    h.insert(schema.transactions).values({
      code: args.code,
      playerId: args.playerId,
      type: "purchase",
      amount: args.coins,
      balanceAfter: nb,
      note: args.note,
    });
  return { kind: "done", nb };
}

/** Shared refund core for withdraw / diamond decisions and the 24h
 *  expiry sweep: claim (unless claimSet is null = already claimed)
 *  + DB-arithmetic re-credit + ledger row keyed by the request's own
 *  txn_code. A vanished player row keeps the legacy semantics: the
 *  claim stands, no money moves (done with nb = null). */
function* refundCore(args: {
  table: "withdraw" | "diamond";
  reqId: number;
  playerId: number;
  amount: number;
  claimSet: Record<string, unknown> | null;
  ledgerCode: string;
  ledgerType: string;
  ledgerNote: string;
}): MoneyGen<MoneyCoreResult> {
  const table: any =
    args.table === "withdraw"
      ? schema.withdrawRequests
      : schema.diamondOrders;
  if (args.claimSet) {
    const claimed: any[] = yield (h: any) =>
      h
        .update(table)
        .set(args.claimSet)
        .where(and(eq(table.id, args.reqId), eq(table.status, "pending")))
        .returning({ id: table.id });
    if (claimed.length === 0) return { kind: "lost" };
  }
  const credited: any[] = yield (h: any) =>
    h
      .update(schema.players)
      .set({ balance: sql`${schema.players.balance} + ${args.amount}` })
      .where(eq(schema.players.id, args.playerId))
      .returning({ balance: schema.players.balance });
  if (credited.length === 0) return { kind: "done", nb: null };
  const nb = credited[0].balance as number;
  yield (h: any) =>
    h.insert(schema.transactions).values({
      code: args.ledgerCode,
      playerId: args.playerId,
      type: args.ledgerType,
      amount: args.amount,
      balanceAfter: nb,
      note: args.ledgerNote,
    });
  return { kind: "done", nb };
}

/** Withdrawal creation: guarded atomic decrement + request insert +
 *  ledger row as one unit. The bag reports progress so the caller
 *  can run the legacy M1+L5 compensation on a non-transactional
 *  surface (on a transactional surface a failure rolls the debit
 *  back by itself and the bag is ignored). */
function* withdrawCreateCore(args: {
  playerId: number;
  coins: number;
  insertValues: Record<string, unknown>;
  ledgerCode: string;
  ledgerNote: string;
  bag: { debited: boolean; inserted: boolean; requestId: number };
}): MoneyGen<MoneyCoreResult> {
  const dec: any[] = yield (h: any) =>
    h
      .update(schema.players)
      .set({ balance: sql`${schema.players.balance} - ${args.coins}` })
      .where(
        and(
          eq(schema.players.id, args.playerId),
          gte(schema.players.balance, args.coins),
        ),
      )
      .returning({ balance: schema.players.balance });
  if (dec.length === 0) return { kind: "insufficient" };
  args.bag.debited = true;
  const nb = dec[0].balance as number;
  const ins: any[] = yield (h: any) =>
    h
      .insert(schema.withdrawRequests)
      .values(args.insertValues)
      .returning({ id: schema.withdrawRequests.id });
  args.bag.inserted = true;
  args.bag.requestId = ins[0]?.id ?? 0;
  yield (h: any) =>
    h.insert(schema.transactions).values({
      code: args.ledgerCode,
      playerId: args.playerId,
      type: "withdraw",
      amount: -args.coins,
      balanceAfter: nb,
      note: args.ledgerNote,
    });
  return { kind: "done", nb };
}

/* ---------- Batch 20: Web Push (VAPID + RFC 8291 aes128gcm) ----------
 * Hand-rolled Web Push sender on the global WebCrypto API only — no
 * node:crypto imports, no new dependencies, so this file runs unchanged
 * in the artifact runtime and the Bun standalone. The VAPID keypair is
 * generated ONCE, persisted in push_config (id = 1), and never
 * regenerated while a row exists. The private JWK never leaves the
 * server: it is not in any action response, settings, or backup export
 * (push_config / push_subscriptions are excluded from backups). */

type PushSubRow = typeof schema.pushSubscriptions.$inferSelect;

type PushPayload = {
  title: string;
  body: string;
  tag?: string;
  url: string;
  match_id: number | null;
  challenge_id: number | null;
  dm_partner_id: number | null;
};

function b64urlEncode(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

function b64urlDecode(s: string): Uint8Array {
  return new Uint8Array(Buffer.from(s, "base64url"));
}

function concatBytes(...parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

/** Detached ArrayBuffer copy — WebCrypto params accept BufferSource and
 *  a subarray view's backing buffer would leak neighbouring bytes. */
function toBuf(u8: Uint8Array): ArrayBuffer {
  return u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength) as ArrayBuffer;
}

async function hmacSha256(keyBytes: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    "raw",
    toBuf(keyBytes),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, toBuf(data));
  return new Uint8Array(sig);
}

async function hkdfSha256(
  salt: Uint8Array,
  ikm: Uint8Array,
  info: Uint8Array,
  len: number,
): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey("raw", toBuf(ikm), "HKDF", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: toBuf(salt), info: toBuf(info) },
    key,
    len * 8,
  );
  return new Uint8Array(bits);
}

type VapidJwk = { kty?: string; crv?: string; x?: string; y?: string; d?: string };
type VapidConfig = { publicKey: string; jwk: VapidJwk };

async function getVapidConfig(db: Db): Promise<VapidConfig | null> {
  try {
    const rows = await db
      .select()
      .from(schema.pushConfig)
      .where(eq(schema.pushConfig.id, 1))
      .limit(1);
    const existing = rows[0];
    if (existing && existing.publicKey && existing.privateJwk) {
      return {
        publicKey: existing.publicKey,
        jwk: JSON.parse(existing.privateJwk) as VapidJwk,
      };
    }
    const pair = await crypto.subtle.generateKey(
      { name: "ECDSA", namedCurve: "P-256" },
      true,
      ["sign", "verify"],
    );
    const pubJwk = await crypto.subtle.exportKey("jwk", pair.publicKey);
    const privJwk = await crypto.subtle.exportKey("jwk", pair.privateKey);
    if (!pubJwk.x || !pubJwk.y || !privJwk.d) return null;
    // VAPID public key = base64url(0x04 || x || y) — the uncompressed
    // P-256 point; JWK x/y are already base64url coordinate strings.
    const publicKey = b64urlEncode(
      concatBytes(new Uint8Array([0x04]), b64urlDecode(pubJwk.x), b64urlDecode(pubJwk.y)),
    );
    const stored = {
      kty: privJwk.kty,
      crv: privJwk.crv,
      x: privJwk.x,
      y: privJwk.y,
      d: privJwk.d,
    };
    await db
      .insert(schema.pushConfig)
      .values({ id: 1, publicKey, privateJwk: JSON.stringify(stored) })
      .onConflictDoNothing();
    const reread = await db
      .select()
      .from(schema.pushConfig)
      .where(eq(schema.pushConfig.id, 1))
      .limit(1);
    const row = reread[0];
    if (!row || !row.publicKey || !row.privateJwk) return null;
    return { publicKey: row.publicKey, jwk: JSON.parse(row.privateJwk) as VapidJwk };
  } catch {
    return null;
  }
}

async function getVapidPublicKey(db: Db): Promise<string> {
  try {
    const cfg = await getVapidConfig(db);
    return cfg?.publicKey ?? "";
  } catch {
    return "";
  }
}

const VAPID_SUBJECT = "https://fightforlegendary.com";

async function buildVapidJwt(cfg: VapidConfig, endpoint: string): Promise<string> {
  const enc = new TextEncoder();
  const header = b64urlEncode(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const claims = b64urlEncode(
    enc.encode(
      JSON.stringify({
        aud: new URL(endpoint).origin,
        exp: Math.floor(Date.now() / 1000) + 12 * 3600,
        sub: VAPID_SUBJECT,
      }),
    ),
  );
  const signingInput = `${header}.${claims}`;
  const key = await crypto.subtle.importKey(
    "jwk",
    cfg.jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign"],
  );
  // WebCrypto ES256 signatures are already the raw r||s form JWT needs.
  const sig = await crypto.subtle.sign(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    toBuf(enc.encode(signingInput)),
  );
  return `${signingInput}.${b64urlEncode(new Uint8Array(sig))}`;
}

/** RFC 8291 aes128gcm content encryption for one subscription. */
async function encryptPushPayload(
  p256dhB64: string,
  authB64: string,
  plaintext: Uint8Array,
): Promise<Uint8Array> {
  const enc = new TextEncoder();
  const uaPublic = b64urlDecode(p256dhB64);
  const authBytes = b64urlDecode(authB64);
  const ephPair = await crypto.subtle.generateKey(
    { name: "ECDH", namedCurve: "P-256" },
    true,
    ["deriveBits"],
  );
  const uaKey = await crypto.subtle.importKey(
    "raw",
    toBuf(uaPublic),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const ecdhSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: "ECDH", public: uaKey },
      ephPair.privateKey,
      256,
    ),
  );
  const ephPubJwk = await crypto.subtle.exportKey("jwk", ephPair.publicKey);
  const ephPublicRaw = concatBytes(
    new Uint8Array([0x04]),
    b64urlDecode(ephPubJwk.x ?? ""),
    b64urlDecode(ephPubJwk.y ?? ""),
  );
  const salt = cryptoRandomBytes(16);
  const keyInfo = concatBytes(enc.encode("WebPush: info\0"), uaPublic, ephPublicRaw);
  const ikm = await hkdfSha256(authBytes, ecdhSecret, keyInfo, 32);
  const prk = await hmacSha256(salt, ikm);
  const cek = (await hmacSha256(prk, concatBytes(enc.encode("Content-Encoding: aes128gcm\0"), new Uint8Array([0x01])))).slice(0, 16);
  const nonce = (await hmacSha256(prk, concatBytes(enc.encode("Content-Encoding: nonce\0"), new Uint8Array([0x01])))).slice(0, 12);
  // Single record: payload || 0x02 (last-record delimiter, no padding).
  const padded = concatBytes(plaintext, new Uint8Array([0x02]));
  const aesKey = await crypto.subtle.importKey("raw", toBuf(cek), { name: "AES-GCM" }, false, ["encrypt"]);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: toBuf(nonce), tagLength: 128 },
      aesKey,
      toBuf(padded),
    ),
  );
  const rs = new Uint8Array(4);
  new DataView(rs.buffer).setUint32(0, 4096, false);
  return concatBytes(salt, rs, new Uint8Array([ephPublicRaw.length]), ephPublicRaw, ciphertext);
}

async function deliverPush(
  db: Db,
  cfg: VapidConfig,
  sub: PushSubRow,
  payloadJson: string,
): Promise<void> {
  try {
    const jwt = await buildVapidJwt(cfg, sub.endpoint);
    const body = await encryptPushPayload(
      sub.p256dh,
      sub.auth,
      new TextEncoder().encode(payloadJson),
    );
    const timeoutSignal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(10000)
        : undefined;
    const res = await fetch(sub.endpoint, {
      method: "POST",
      ...(timeoutSignal ? { signal: timeoutSignal } : {}),
      headers: {
        Authorization: `vapid t=${jwt}, k=${cfg.publicKey}`,
        "Content-Encoding": "aes128gcm",
        "Content-Type": "application/octet-stream",
        TTL: "86400",
      },
      body: toBuf(body),
    });
    // Gone subscription (browser unsubscribed / endpoint expired):
    // prune the row. Every other outcome keeps it.
    if (res.status === 404 || res.status === 410) {
      await db
        .delete(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.id, sub.id))
        .catch(() => {});
    }
  } catch {
    // Push delivery is best-effort — it must never throw into callers.
  }
}

async function sendPushToPlayer(db: Db, playerId: number, payload: PushPayload): Promise<void> {
  try {
    const subs = await db
      .select()
      .from(schema.pushSubscriptions)
      .where(eq(schema.pushSubscriptions.playerId, playerId));
    if (subs.length === 0) return;
    const cfg = await getVapidConfig(db);
    if (!cfg) return;
    const payloadJson = JSON.stringify(payload);
    for (const sub of subs) {
      await deliverPush(db, cfg, sub, payloadJson);
    }
  } catch {
    // Never propagate: push is a side channel, not the source of truth.
  }
}

async function logAct(db: Db, actor: string, action: string) {
  await db.insert(schema.activityLog).values({ actor, action });
}

/* ---------- Batch 15: Gmail staff grants ----------
 * A grant maps a Gmail address to a staff role (admin / moderator /
 * support — NEVER owner). Grants are Owner-only data: they appear only
 * in getAdmin for the Owner and in staffGrantAction responses to the
 * Owner, never in any public/bootstrap payload. A grant confers a role
 * only after Google verifies the identity (googleLogin /
 * completeGoogleProfile), plus the immediate effect in staffGrantAction
 * for an already-Google-linked account. */
type StaffGrantRow = typeof schema.staffGrants.$inferSelect;

async function loadStaffGrants(db: Db): Promise<StaffGrantRow[]> {
  const rows = await db.select().from(schema.staffGrants);
  return rows.sort((a, b) => a.id - b.id);
}

function staffGrantsOut(rows: StaffGrantRow[]) {
  return rows.map((g) => ({
    email: g.email,
    role: g.role,
    granted_by: g.grantedBy,
    created_at: iso(g.createdAt) ?? "",
  }));
}

async function findStaffGrant(
  db: Db,
  emailRaw: string,
): Promise<StaffGrantRow | null> {
  const email = (emailRaw ?? "").trim().toLowerCase();
  if (!email || isFixedAdminEmail(email)) return null;
  const rows = await loadStaffGrants(db);
  return rows.find((g) => g.email === email) ?? null;
}

/** Create a staff account for a Google-verified granted identity:
 *  no MLBB pair (staff do not complete the player profile form),
 *  role = the grant role. Mirrors googleLogin path (a)'s insert. */
async function createStaffAccount(
  db: Db,
  all: PlayerRow[],
  args: { nameBase: string; email: string; sub: string; role: "admin" | "moderator" | "support" },
): Promise<PlayerRow | null> {
  const displayName = uniqueDisplayName(all, args.nameBase.slice(0, 60));
  const myCode = `${displayName.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "MLBB"}${1000 + cryptoInt(9000)}`;
  const inserted = await db
    .insert(schema.players)
    .values({
      name: displayName,
      rank: "Bronze",
      role: args.role,
      referralCode: myCode,
      googleSub: args.sub,
      email: args.email,
    })
    .returning();
  const np = inserted[0];
  if (!np) return null;
  await notify(db, {
    playerId: np.id,
    type: "info",
    title: "ကြိုဆိုပါတယ် 🎮",
    body: `Staff အကောင့် ဖွင့်ပြီးပါပြီ။ သင့်ကို ${args.role} role ပေးထားပါတယ်။`,
  });
  return np;
}

/* ---------- Integrations helpers (Google / Telegram / PIN / rate limit) ---------- */

async function telegramSend(
  s: Record<string, string>,
  text: string,
  replyMarkup?: unknown,
): Promise<{ sent: boolean; error: string }> {
  const token = (s["telegram_bot_token"] ?? "").trim();
  const chatId = (s["telegram_chat_id"] ?? "").trim();
  if (!token || !chatId)
    return { sent: false, error: "Telegram bot token / chat ID မထည့်ရသေးပါ (မချိတ်ရသေး)" };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: text.slice(0, 3900),
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    });
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; description?: string }
      | null;
    if (!res.ok || !data?.ok)
      return { sent: false, error: `Telegram API: ${data?.description ?? `HTTP ${res.status}`}` };
    return { sent: true, error: "" };
  } catch (e) {
    return { sent: false, error: `Telegram ချိတ်ဆက်မှု မအောင်မြင်ပါ: ${e instanceof Error ? e.message : "network error"}` };
  }
}

/** Generic Bot API call (JSON body). Fail-soft: never throws. */
async function telegramApi(
  token: string,
  method: string,
  payload: Record<string, unknown>,
): Promise<{ ok: boolean; error: string; result: unknown }> {
  if (!token) return { ok: false, error: "no token", result: null };
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/${method}`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; description?: string; result?: unknown }
      | null;
    if (!res.ok || !data?.ok)
      return { ok: false, error: `Telegram API: ${data?.description ?? `HTTP ${res.status}`}`, result: null };
    return { ok: true, error: "", result: data.result ?? null };
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "network error", result: null };
  }
}

/** Send a photo (raw bytes) with an optional inline keyboard. Fail-soft. */
async function telegramSendPhoto(
  s: Record<string, string>,
  bytes: Uint8Array,
  caption: string,
  replyMarkup?: unknown,
): Promise<{ sent: boolean; error: string }> {
  const token = (s["telegram_bot_token"] ?? "").trim();
  const chatId = (s["telegram_chat_id"] ?? "").trim();
  if (!token || !chatId) return { sent: false, error: "Telegram မချိတ်ရသေးပါ" };
  try {
    const form = new FormData();
    form.append("chat_id", chatId);
    form.append("caption", caption.slice(0, 1000));
    const photoAb = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    form.append("photo", new Blob([photoAb], { type: "image/jpeg" }), "proof.jpg");
    if (replyMarkup) form.append("reply_markup", JSON.stringify(replyMarkup));
    const res = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
      method: "POST",
      signal: AbortSignal.timeout(8000),
      body: form,
    });
    const data = (await res.json().catch(() => null)) as
      | { ok?: boolean; description?: string }
      | null;
    if (!res.ok || !data?.ok)
      return { sent: false, error: `Telegram API: ${data?.description ?? `HTTP ${res.status}`}` };
    return { sent: true, error: "" };
  } catch (e) {
    return { sent: false, error: e instanceof Error ? e.message : "network error" };
  }
}

/** Inline decision keyboard for money requests in Telegram. callback_data
 *  format: "<kind>:<id>:<decision>" — kind "pur" (top-up) or "wd" (withdraw). */
function moneyKeyboard(kind: "pur" | "wd", id: number) {
  const positive =
    kind === "pur"
      ? { text: "✅ Approve", callback_data: `pur:${id}:approve` }
      : { text: "💸 Paid", callback_data: `wd:${id}:paid` };
  const negative = { text: "❌ Reject", callback_data: `${kind}:${id}:reject` };
  return { inline_keyboard: [[positive, negative]] };
}

/** Inline decision keyboard for diamond orders in Telegram. callback_data
 *  format: "dd:<orderId>:<approve|reject>" — routed by telegramCallback to
 *  the same decision core as the admin dashboard. */
function diamondKeyboard(id: number) {
  return {
    inline_keyboard: [
      [
        { text: "✅ Fulfill", callback_data: `dd:${id}:approve` },
        { text: "❌ Reject", callback_data: `dd:${id}:reject` },
      ],
    ],
  };
}

/** Read raw blob bytes when the host provides them (the standalone host
 *  exposes ctx.blobBytes via its local-disk store). The portable BlobClient
 *  contract has no byte-read, so in other runtimes this returns null and
 *  callers fall back to text-only behaviour. Fail-soft by design. */
async function blobBytes(ctx: Ctx, key: string): Promise<Uint8Array | null> {
  if (!key) return null;
  const extra = (
    ctx as unknown as {
      blobBytes?: (k: string) => Promise<Uint8Array | null>;
    }
  ).blobBytes;
  if (typeof extra !== "function") return null;
  try {
    return await extra(key);
  } catch {
    return null;
  }
}

/** Host-secret check for host-only actions (C1). The standalone host
 *  generates a random secret at every boot and exposes it on the ctx of
 *  its INTERNAL dispatches only (its Telegram poller) — external /actions
 *  callers cannot set ctx fields, so they can never satisfy this. Hosts
 *  without the hook (the artifact runtime) fail closed. */
function hostSecretOk(ctx: Ctx): boolean {
  const extra = (ctx as unknown as { hostSecret?: unknown }).hostSecret;
  return typeof extra === "string" && extra.length >= 16;
}

/** SHA-256 hex of image bytes (WebCrypto — portable across runtimes). */
async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
  const digest = await crypto.subtle.digest("SHA-256", ab);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** Batch 27 (Job 1): a Telegram username is 5–32 chars of [A-Za-z0-9_].
 *  One validator shared by updateSettings and getBootstrap so the Recovery
 *  page renders exactly when the stored username is dialable. */
const RECOVERY_USERNAME_RE = /^[A-Za-z0-9_]{5,32}$/;
function validRecoveryUsername(u: string): boolean {
  return RECOVERY_USERNAME_RE.test((u ?? "").trim());
}

function telegramConfigured(s: Record<string, string>): boolean {
  return (
    (s["telegram_bot_token"] ?? "").trim() !== "" &&
    (s["telegram_chat_id"] ?? "").trim() !== ""
  );
}

/* ---------- Batch 50/51: Admin PIN (the ONLY second factor) ----------
 * A memorized 6-digit PIN is the sole second factor for sensitive
 * admin actions. Stored ONLY as a salted PBKDF2-HMAC-SHA256 hash
 * (WebCrypto — portable across runtimes):
 * "pbkdf2$<iterations>$<salt-b64>$<hash-b64>" with a fresh 16-byte
 * random salt per PIN. The plaintext PIN is never stored, returned,
 * logged, or included in any payload; backup exports redact the hash.
 * Batch 51 (owner: "လုံးဝ ဖြုတ် — PIN ပဲ သုံး"): TOTP / Authenticator
 * was removed ENTIRELY — no code path issues a TOTP secret or accepts
 * a TOTP code anymore, and migration 0036 cleared every stored
 * totp_secret / totp_enabled value (the columns remain, always empty).
 * The first PIN set needs only the security confirmation; a PIN
 * change additionally requires the current PIN (see adminPinAction).
 * There is NO self-service PIN recovery: a forgotten PIN is cleared
 * server-side by Muse at the owner's request. */
const PIN_PBKDF2_ITERATIONS = 120000;

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}
function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function pinHash(pin: string): Promise<string> {
  const salt = new Uint8Array(16);
  crypto.getRandomValues(salt);
  const subtle = crypto.subtle as unknown as {
    importKey: (f: string, d: unknown, a: unknown, e: boolean, u: string[]) => Promise<CryptoKey>;
    deriveBits: (a: unknown, k: CryptoKey, n: number) => Promise<ArrayBuffer>;
  };
  const key = await subtle.importKey("raw", new TextEncoder().encode(pin), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await subtle.deriveBits(
      { name: "PBKDF2", salt, iterations: PIN_PBKDF2_ITERATIONS, hash: "SHA-256" },
      key,
      256,
    ),
  );
  return `pbkdf2$${PIN_PBKDF2_ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(bits)}`;
}

async function pinValid(stored: string, pin: string): Promise<boolean> {
  const clean = (pin ?? "").replace(/\D/g, "");
  if (clean.length !== 6 || !stored) return false;
  const parts = stored.split("$");
  if (parts.length !== 4 || parts[0] !== "pbkdf2") return false;
  const iterations = Number(parts[1]);
  if (!Number.isFinite(iterations) || iterations < 1000 || iterations > 1000000) return false;
  let salt: Uint8Array;
  let expected: Uint8Array;
  try {
    salt = b64ToBytes(parts[2] ?? "");
    expected = b64ToBytes(parts[3] ?? "");
  } catch {
    return false;
  }
  if (salt.length === 0 || expected.length === 0) return false;
  const subtle = crypto.subtle as unknown as {
    importKey: (f: string, d: unknown, a: unknown, e: boolean, u: string[]) => Promise<CryptoKey>;
    deriveBits: (a: unknown, k: CryptoKey, n: number) => Promise<ArrayBuffer>;
  };
  const key = await subtle.importKey("raw", new TextEncoder().encode(clean), "PBKDF2", false, ["deriveBits"]);
  const bits = new Uint8Array(
    await subtle.deriveBits({ name: "PBKDF2", salt, iterations, hash: "SHA-256" }, key, expected.length * 8),
  );
  // Constant-time compare so the hash cannot be probed byte by byte.
  let diff = bits.length ^ expected.length;
  for (let i = 0; i < Math.min(bits.length, expected.length); i++)
    diff |= (bits[i] ?? 0) ^ (expected[i] ?? 0);
  return diff === 0;
}

/** Batch 50/51: PIN lockout state for one admin. Failures live in
 *  rate_events under `pin-fail:<playerId>`; the failure that reaches
 *  the threshold also writes a `pin-lock:<playerId>` marker row, and
 *  the PIN stays locked for exactly 30 minutes from that marker.
 *  Returns the remaining lock time in ms (0 = not locked). Batch 51:
 *  the lock expires ONLY by time — with TOTP removed there is no
 *  code that clears it early. This is an ACCOUNT lockout only —
 *  there is deliberately NO IP-based blocking anywhere in the PIN
 *  flow; IP protection stays the existing temporary per-IP rate
 *  limiters. */
const PIN_LOCK_WINDOW_MS = 30 * 60 * 1000;
const PIN_MAX_FAILS = 3;
async function pinLockRemainingMs(db: Db, playerId: number): Promise<number> {
  const rows = await db
    .select({ createdAt: schema.rateEvents.createdAt })
    .from(schema.rateEvents)
    .where(eq(schema.rateEvents.key, `pin-lock:${playerId}`))
    .orderBy(desc(schema.rateEvents.createdAt))
    .limit(1);
  const lock = rows[0];
  if (!lock) return 0;
  return Math.max(0, lock.createdAt.getTime() + PIN_LOCK_WINDOW_MS - Date.now());
}

/* ---------- Session auth (server-side authorization) ---------- */

/** M4 (2026-12-08): sessions live 7 days (was 30). playerBySession
 *  applies a sliding refresh — when less than 3 days remain, the expiry
 *  is extended back to a full 7 days, so active players stay signed in
 *  while idle sessions still die in a week. The refresh writes ONLY in
 *  that <3-days window, never on every action. */
const SESSION_TTL_MS = 7 * 24 * 3600 * 1000;
const SESSION_REFRESH_BELOW_MS = 3 * 24 * 3600 * 1000;

async function createSession(db: Db, playerId: number): Promise<string> {
  const token = newSessionToken();
  await db.insert(schema.sessions).values({
    token,
    playerId,
    expiresAt: new Date(Date.now() + SESSION_TTL_MS),
  });
  return token;
}

async function playerBySession(
  db: Db,
  playerId: number,
  token: string,
  opts?: { allowGated?: boolean },
): Promise<PlayerRow | null> {
  if (!token || !playerId) return null;
  const rows = await db
    .select()
    .from(schema.sessions)
    .where(eq(schema.sessions.token, token))
    .limit(1);
  const sess = rows[0];
  if (!sess || sess.playerId !== playerId) return null;
  const now = Date.now();
  if (sess.expiresAt.getTime() < now) return null;
  if (sess.expiresAt.getTime() - now < SESSION_REFRESH_BELOW_MS) {
    try {
      await db
        .update(schema.sessions)
        .set({ expiresAt: new Date(now + SESSION_TTL_MS) })
        .where(eq(schema.sessions.id, sess.id));
    } catch { /* refresh is best-effort — the session is still valid */ }
  }
  const p = await getPlayer(db, playerId);
  if (!p || p.status === "perm_banned") return null;
  // Batch 43: Gmail-link gate — a past-grace unlinked account's session
  // resolves ONLY for the exempt reads (getBootstrap, which renders the
  // link screen, and the googleLogin / completeGoogleProfile link
  // paths). Every other action that resolves its actor through here
  // rejects with the link-required error; the session itself stays
  // valid, so linking (which needs it as ownership proof) is never a
  // dead end. The error deliberately does NOT start with the AUTH_ERR
  // prefix — the client must not treat it as a dead session.
  if (!opts?.allowGated && isGmailGated(p)) throw new Error(GMAIL_GATE_ERR);
  return p;
}

const AUTH_ERR = "Login session မမှန်ပါ — ပြန် login ဝင်ပါ (သူများ အကောင့်ကို ပြောင်းသုံးခွင့် မရှိပါ)";

/** Batch 43: Gmail-link enforcement (owner-approved 2026-12-08).
 *  An account with no Google linked is warned in-app; 7 days after the
 *  warning was FIRST shown (players.gmail_warn_at, stamped by
 *  getBootstrap) the account is gated — it can only reach the
 *  Gmail-link screen until it links. Linking lifts the gate on the
 *  spot; no account is ever deleted over this. */
const GMAIL_GRACE_MS = 7 * 24 * 3600 * 1000;
const GMAIL_GATE_ERR = "Gmail ချိတ်ရန် လိုအပ်ပါတယ် — သတိပေးချက် ရပြီး 7 ရက် ကျော်သွားလို့ app သုံးခွင့် ယာယီ ပိတ်ထားပါတယ်။ Google နဲ့ ဝင်ပြီး Gmail ချိတ်လိုက်ရင် အကောင့် ပြန်ပွင့်ပါမယ် (အချက်အလက် ဘာမှ မပျက်ပါ)";
function isGmailGated(p: PlayerRow): boolean {
  return (
    p.googleSub === "" &&
    p.gmailWarnAt != null &&
    Date.now() - p.gmailWarnAt.getTime() >= GMAIL_GRACE_MS
  );
}
const TEMP_BAN_ERR = "Account ကို ယာယီ ban ထားပါတယ် — ban ကာလအတွင်း coin ရွှေ့/ရလဒ် တင်တာတွေ လုပ်လို့ မရပါ (temporarily banned)";

/** Resolve an admin actor from (actor_player_id, session_token) and check
 *  the DB role. The client-sent actor NAME is never trusted. Returns an
 *  error string, or null when authorized. */
async function requireRole(
  db: Db,
  actorPlayerId: number,
  token: string,
  allowed: string[],
): Promise<{ error: string | null; actor: PlayerRow | null }> {
  const actor = await playerBySession(db, actorPlayerId, token);
  if (!actor) return { error: AUTH_ERR, actor: null };
  const role = effectiveRole(actor);
  if (!allowed.includes(role))
    return { error: `ဒီ လုပ်ဆောင်ချက်ကို ${allowed.join("/")} role ရှိသူပဲ လုပ်နိုင်ပါတယ် (သင့်ရဲ့ role: ${role})`, actor: null };
  return { error: null, actor };
}

async function requireOwner(
  db: Db,
  actorPlayerId: number,
  token: string,
): Promise<{ error: string | null; actor: PlayerRow | null }> {
  const r = await requireRole(db, actorPlayerId, token, ["owner"]);
  if (r.error) return r;
  if (!r.actor || !isFixedAdminEmail(r.actor.email))
    return { error: "Owner လုပ်ဆောင်ချက်ကို fixed Admin Gmail နဲ့ ဝင်ထားသူပဲ လုပ်နိုင်ပါတယ်", actor: null };
  return r;
}

/** Batch 16: Owner-or-Admin gate for daily operations (money decisions,
 *  diamond shop, images, perm_ban). Admits the fixed-Gmail Owner and any
 *  player whose DB role is "admin"; a stored "owner" role without the
 *  fixed Gmail is rejected exactly as requireOwner rejects it. */
async function requireOwnerOrAdmin(
  db: Db,
  actorPlayerId: number,
  token: string,
): Promise<{ error: string | null; actor: PlayerRow | null }> {
  const r = await requireRole(db, actorPlayerId, token, ["owner", "admin"]);
  if (r.error) return r;
  if (r.actor && effectiveRole(r.actor) === "owner" && !isFixedAdminEmail(r.actor.email))
    return { error: "Owner လုပ်ဆောင်ချက်ကို fixed Admin Gmail နဲ့ ဝင်ထားသူပဲ လုပ်နိုင်ပါတယ်", actor: null };
  return r;
}

/** Team-ready gate: for team_size > 1 matches, every member of the player's
 *  team must exist and be marked ready in the Team section. */
async function teamGateFor(db: Db, playerId: number, teamSize: number): Promise<boolean> {
  if (teamSize <= 1) return true;
  const memberships = await db
    .select()
    .from(schema.teamMembers)
    .where(eq(schema.teamMembers.playerId, playerId));
  for (const ms of memberships) {
    const members = await db
      .select()
      .from(schema.teamMembers)
      .where(eq(schema.teamMembers.teamId, ms.teamId));
    if (members.length >= teamSize && members.every((mm) => mm.ready === 1)) return true;
  }
  return false;
}

/** Roster fill for one side of a match: how many of the side's team members
 *  are marked ready (the count the team gate builds on) — at least 1, since
 *  the side's player is in the match by definition — capped at teamSize. */
async function teamFillFor(db: Db, playerId: number, teamSize: number): Promise<number> {
  if (teamSize <= 1) return 1;
  let best = 1;
  const memberships = await db
    .select()
    .from(schema.teamMembers)
    .where(eq(schema.teamMembers.playerId, playerId));
  for (const ms of memberships) {
    const members = await db
      .select()
      .from(schema.teamMembers)
      .where(eq(schema.teamMembers.teamId, ms.teamId));
    const ready = members.filter((mm) => mm.ready === 1).length;
    best = Math.max(best, Math.min(ready, teamSize));
  }
  return best;
}

/** The UNCAPPED membership pool behind teamRosterFor: every member of
 *  the player's "best" team (most members first, most Team-section
 *  readies as tiebreak), the player themself first. This is the pool
 *  joinMatchSlot draws late slot-fillers from and the setReady union
 *  membership check reads — a snapshot member drawn from beyond the
 *  team_size cap must still read as a member here. */
async function teamPoolFor(
  db: Db,
  playerId: number,
): Promise<{ player: PlayerRow; ready: boolean }[]> {
  const memberships = await db
    .select()
    .from(schema.teamMembers)
    .where(eq(schema.teamMembers.playerId, playerId));
  let best: { player: PlayerRow; ready: boolean }[] = [];
  let bestScore = -1;
  for (const ms of memberships) {
    const members = await db
      .select()
      .from(schema.teamMembers)
      .where(eq(schema.teamMembers.teamId, ms.teamId));
    const score =
      members.length * 100 + members.filter((mm) => mm.ready === 1).length;
    if (score <= bestScore) continue;
    const ordered = [...members].sort(
      (x, y) =>
        (x.playerId === playerId ? 0 : 1) - (y.playerId === playerId ? 0 : 1) ||
        x.id - y.id,
    );
    const out: { player: PlayerRow; ready: boolean }[] = [];
    for (const mm of ordered) {
      const p = await getPlayer(db, mm.playerId);
      if (p) out.push({ player: p, ready: mm.ready === 1 });
    }
    best = out;
    bestScore = score;
  }
  return best;
}

/** Roster for one side of a team match: the members of the side player's
 *  "best" team — most members first, most Team-section readies as the
 *  tiebreak (the same membership pool the team gate/fill read) — with the
 *  side's match player first, capped at teamSize. Each entry carries the
 *  member's public profile + their own Team-section ready flag, so the
 *  match room can render a real profile card per filled slot. Empty for
 *  1v1 matches and when the player has no team at all. */
async function teamRosterFor(
  db: Db,
  playerId: number,
  teamSize: number,
): Promise<{ player: PlayerRow; ready: boolean }[]> {
  if (teamSize <= 1) return [];
  return (await teamPoolFor(db, playerId)).slice(0, teamSize);
}

/** Batch 45 (corrected): OPEN join — which sides `viewerId` may still
 *  join in this match: a ready_check team match (2v2–5v5), the viewer
 *  not already a leader or snapshot participant on EITHER side, and
 *  the side still holding an empty slot (locked participant count <
 *  team_size). NO team-pool membership is required any more — any
 *  signed-in player may take any open slot and chooses the side.
 *  getMatch ships this as viewer_join_sides (plus viewer_join_side =
 *  the first entry, for older clients); joinMatchSlot re-checks the
 *  same rules with per-reason errors before locking the stake. */
async function joinableSidesFor(
  db: Db,
  m: MatchRow,
  viewerId: number,
): Promise<("A" | "B")[]> {
  if (m.teamSize < 2 || m.status !== "ready_check") return [];
  if (viewerId === m.playerAId || viewerId === m.playerBId) return [];
  const parts = await participantsFor(db, m.id);
  if (parts.some((pt) => pt.playerId === viewerId)) return [];
  const out: ("A" | "B")[] = [];
  for (const side of ["A", "B"] as const) {
    const count = parts.filter(
      (pt) => pt.side === side && pt.state === "locked",
    ).length;
    if (count < m.teamSize) out.push(side);
  }
  return out;
}

async function joinableSideFor(
  db: Db,
  m: MatchRow,
  viewerId: number,
): Promise<"A" | "B" | null> {
  const sides = await joinableSidesFor(db, m, viewerId);
  return sides[0] ?? null;
}

/** FIXED result-timing rules (Owner decision, in code — not admin settings):
 *  results unlock exactly 6 minutes after the match starts; once the FIRST
 *  player submits, the other player has exactly 5 minutes to submit, after
 *  which the first submitter wins automatically (see the sweep below). */
const RESULT_UNLOCK_MS = 6 * 60 * 1000;
const SECOND_RESULT_MS = 5 * 60 * 1000;

/** Timeout sweep: ready-check warning -> cancel+refund; stale live matches;
 *  single-submission auto-settle. Runs lazily on reads (bootstrap/match/
 *  board) and via sweepTimeouts. `ctx` is optional — when present it is
 *  forwarded to settleMatch for query invalidation. */
/** Batch 21 (A) — 7-day retention sweep. Deletes:
 *   - notifications older than 7 days, together with their
 *     notification_reads markers;
 *   - DECIDED purchase_requests (status approved / rejected / expired)
 *     whose COALESCE(decidedAt, createdAt) is older than 7 days — the
 *     attached proof blob is deleted best-effort first;
 *   - DECIDED withdraw_requests (status paid / rejected / expired) on
 *     the same clock.
 *  "expired" is deliberately part of the decided set: it is a
 *  system-decided terminal state with decidedAt stamped, so it ages
 *  out exactly like an admin decision. PENDING rows are NEVER deleted,
 *  at any age. Transactions, balances, matches, reports, DMs and
 *  diamond_orders are untouched — the money ledger is permanent. */
async function sweepRetentionInternal(db: Db, ctx: Ctx | null): Promise<number> {
  const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000);
  const decidedAtOrCreated = (r: { decidedAt: Date | null; createdAt: Date }) =>
    (r.decidedAt ?? r.createdAt) < cutoff;
  let nCount = 0;
  const oldNotifs = (await db.select().from(schema.notifications))
    .filter((n) => n.createdAt < cutoff);
  if (oldNotifs.length > 0) {
    const ids = oldNotifs.map((n) => n.id);
    await db
      .delete(schema.notificationReads)
      .where(inArray(schema.notificationReads.notificationId, ids));
    await db
      .delete(schema.notifications)
      .where(inArray(schema.notifications.id, ids));
    nCount = ids.length;
  }
  let pCount = 0;
  const decidedPurchases = (await db.select().from(schema.purchaseRequests))
    .filter((r) => ["approved", "rejected", "expired"].includes(r.status) && decidedAtOrCreated(r));
  for (const r of decidedPurchases) {
    if (r.proofBlobKey && ctx) {
      try { await ctx.blobs.delete(r.proofBlobKey); } catch { /* best-effort */ }
    }
    await db.delete(schema.purchaseRequests).where(eq(schema.purchaseRequests.id, r.id));
    pCount++;
  }
  let wCount = 0;
  const decidedWithdrawals = (await db.select().from(schema.withdrawRequests))
    .filter((r) => ["paid", "rejected", "expired"].includes(r.status) && decidedAtOrCreated(r));
  for (const r of decidedWithdrawals) {
    await db.delete(schema.withdrawRequests).where(eq(schema.withdrawRequests.id, r.id));
    wCount++;
  }
  // Batch 27 (Job 7): COMPLETED matches older than 7 days by finished_at
  // are deleted WITH their evidence blobs, participant snapshots, room
  // chat and voice signals — EXCEPT a match with an OPEN report case
  // (status open/reviewing) linked to it; a later sweep deletes it once
  // the case is decided and it is past 7 days. Ledger rows (transactions),
  // player W/L counters and the persistent completed counter are NOT
  // touched, so no displayed aggregate changes when a row is deleted.
  let mCount = 0;
  const openCaseMatchIds = new Set(
    (await db.select().from(schema.reports))
      .filter((r) => r.matchId != null && (r.status === "open" || r.status === "reviewing"))
      .map((r) => r.matchId as number),
  );
  const oldMatches = (await db.select().from(schema.matches))
    .filter((m) => m.status === "completed" && m.completedAt != null && m.completedAt < cutoff && !openCaseMatchIds.has(m.id));
  for (const m of oldMatches) {
    if (ctx) {
      for (const key of [m.aEvidence, m.bEvidence]) {
        if (key && key.startsWith("evidence/")) {
          try { await ctx.blobs.delete(key); } catch { /* best-effort */ }
        }
      }
    }
    await db.delete(schema.matchParticipants).where(eq(schema.matchParticipants.matchId, m.id));
    await db.delete(schema.chatMessages).where(eq(schema.chatMessages.matchId, m.id));
    await db.delete(schema.voiceSignals).where(eq(schema.voiceSignals.matchId, m.id));
    await db.delete(schema.matches).where(eq(schema.matches.id, m.id));
    mCount++;
  }
  const total = nCount + pCount + wCount + mCount;
  if (total > 0) {
    await logAct(db, "system", `Retention sweep (>7d): notifications ${nCount}, purchases ${pCount}, withdrawals ${wCount}, matches ${mCount} deleted`);
  }
  return total;
}

async function sweepTimeoutsInternal(db: Db, ctx: Ctx | null = null): Promise<number> {
  let acted = 0;
  acted += await expireMoneyRequestsInternal(db);
  await sweepRetentionInternal(db, ctx).catch(() => 0);
  // Feature batch: strike housekeeping — prune rows that expired more
  // than 30 days ago. Active-strike reads are always computed live
  // from expiresAt (lazy), so this never changes any count.
  try {
    await db
      .delete(schema.playerStrikes)
      .where(sql`${schema.playerStrikes.expiresAt} < ${Date.now() - 30 * 24 * 3600 * 1000}`);
  } catch { /* housekeeping only */ }
  const now = Date.now();
  const s = await getSettingsMap(db);
  const matchTimeoutMs = numSetting(s, "match_timeout_min", 180) * 60 * 1000;
  const rows = await db.select().from(schema.matches);
  for (const m of rows) {
    // Batch 27 (Job 6): once first_ready_at is stamped, the FORFEIT
    // countdown owns this match — the legacy readyDeadline branch below
    // must not also fire. When the countdown (first_ready_at +
    // ready_timeout_min, read live) expires: exactly one side fully
    // ready wins by forfeit through the shared settleMatch core; no side
    // fully ready refunds everyone in full.
    if (m.status === "ready_check" && m.firstReadyAt) {
      const readyTimeoutMs = numSetting(s, "ready_timeout_min", 3) * 60 * 1000;
      if (now >= m.firstReadyAt.getTime() + readyTimeoutMs) {
        const fresh = (await db.select().from(schema.matches).where(eq(schema.matches.id, m.id)).limit(1))[0];
        if (fresh && fresh.status === "ready_check" && fresh.firstReadyAt) {
          const parts = await participantsFor(db, fresh.id);
          const sideReady = (side: "A" | "B"): boolean => {
            const leaderReady = side === "A" ? fresh.aReady === 1 : fresh.bReady === 1;
            if (!leaderReady) return false;
            if (parts.length === 0) return true;
            const rowsSide = parts.filter((pt) => pt.side === side);
            const lockedCount = rowsSide.filter((pt) => pt.state === "locked").length;
            if (lockedCount !== fresh.teamSize) return false;
            const leaderId = side === "A" ? fresh.playerAId : fresh.playerBId;
            return rowsSide
              .filter((pt) => pt.playerId !== leaderId)
              .every((pt) => pt.ready === 1);
          };
          const aR = sideReady("A");
          const bR = sideReady("B");
          if (aR !== bR) {
            const winnerId = aR ? fresh.playerAId : fresh.playerBId;
            const loserId = aR ? fresh.playerBId : fresh.playerAId;
            const settled = await settleMatch(ctx, db, fresh, winnerId, "forfeit_ready");
            if (settled) {
              await notify(db, {
                playerId: winnerId, type: "result",
                title: "🏆 Ready အချိန်ကိုက် အနိုင်ရပါပြီ",
                body: `${fresh.code} — သင့်ဘက်က Ready အပြည့် နှိပ်ထားပြီး တစ်ဖက်ဘက်က သတ်မှတ်ချိန်အတွင်း Ready မနှိပ်လို့ သင် အနိုင်ရပါပြီ။`,
                matchId: fresh.id,
              });
              await notify(db, {
                playerId: loserId, type: "result",
                title: "⏰ Ready မနှိပ်လို့ အရှုံးသတ်မှတ်ပါပြီ",
                body: `${fresh.code} — သတ်မှတ်ချိန်အတွင်း Ready မနှိပ်လို့ အရှုံးသတ်မှတ်ပြီး ကြေးငွေ ပြန်မအမ်းပါ။`,
                matchId: fresh.id,
              });
              await logAct(db, "system", `Ready forfeit sweep settled ${fresh.code} (winner ${winnerId}, loser not ready)`);
              acted++;
            }
          } else if (!aR && !bR) {
            await refundMatch(db, fresh, "Ready countdown expired — no side fully ready");
            await logAct(db, "system", `Ready countdown sweep refunded ${fresh.code} (no side fully ready)`);
            acted++;
          }
        }
      }
    } else if (m.status === "ready_check" && m.readyDeadline.getTime() < now) {
      if (m.readyWarned === 0) {
        await db
          .update(schema.matches)
          .set({ readyWarned: 1, readyDeadline: new Date(now + 2 * 60 * 1000) })
          .where(eq(schema.matches.id, m.id));
        for (const pid of [m.playerAId, m.playerBId]) {
          await notify(db, {
            playerId: pid, type: "match", title: "⚠️ Ready warning",
            body: `${m.code} — Ready မနှိပ်ရင် ၂ မိနစ်အတွင်း match cancel ဖြစ်ပြီး coin ပြန်အမ်းပါမယ်။`,
            matchId: m.id,
          });
        }
        acted++;
      } else {
        const fresh = (await db.select().from(schema.matches).where(eq(schema.matches.id, m.id)).limit(1))[0];
        if (fresh && fresh.status === "ready_check") {
          await refundMatch(db, fresh, "Ready timeout — auto cancel");
          for (const pid of [fresh.playerAId, fresh.playerBId]) {
            const pp = await getPlayer(db, pid);
            const ready = pid === fresh.playerAId ? fresh.aReady === 1 : fresh.bReady === 1;
            if (pp && !ready) {
              await db.update(schema.players)
                .set({ reputation: Math.max(0, pp.reputation - 5) })
                .where(eq(schema.players.id, pid));
            }
          }
          await logAct(db, "system", `Ready timeout sweep cancelled ${fresh.code}`);
          acted++;
        }
      }
    } else if (
      (m.status === "live") && m.startedAt &&
      now - m.startedAt.getTime() > matchTimeoutMs
    ) {
      const fresh = (await db.select().from(schema.matches).where(eq(schema.matches.id, m.id)).limit(1))[0];
      if (fresh && fresh.status === "live") {
        await refundMatch(db, fresh, "Match timeout — auto cancel");
        await logAct(db, "system", `Match timeout sweep cancelled ${fresh.code}`);
        acted++;
      }
    } else if (
      m.status === "result_pending" && m.firstResultAt &&
      now - m.firstResultAt.getTime() > SECOND_RESULT_MS
    ) {
      // Single-submission auto-settle: exactly one side submitted and the
      // 5-minute second-submission deadline has passed. The FIRST
      // submitter's claim decides: "win" → they win; "lose" → the opponent
      // wins. settleMatch claims the status atomically, so this pays out
      // exactly once even if several sweeps race.
      const fresh = (await db.select().from(schema.matches).where(eq(schema.matches.id, m.id)).limit(1))[0];
      if (fresh && fresh.status === "result_pending" && fresh.firstResultAt &&
          now - fresh.firstResultAt.getTime() > SECOND_RESULT_MS) {
        const aSub = fresh.aResult !== "";
        const bSub = fresh.bResult !== "";
        if (aSub !== bSub) {
          const submitterId = aSub ? fresh.playerAId : fresh.playerBId;
          const claim = aSub ? fresh.aResult : fresh.bResult;
          const winnerId = claim === "win"
            ? submitterId
            : (aSub ? fresh.playerBId : fresh.playerAId);
          const settled = await settleMatch(ctx, db, fresh, winnerId);
          if (settled) {
            for (const pid of [fresh.playerAId, fresh.playerBId]) {
              await notify(db, {
                playerId: pid, type: "result",
                title: "⏰ ရလဒ်တင်ချိန် ကုန်ပါပြီ — အလိုအလျောက် ဆုံးဖြတ်ပြီး",
                body: `${fresh.code} — ပထမ တင်သူ တင်ပြီး ၅ မိနစ်အတွင်း နောက်တစ်​ယောက် မတင်လို့ ပထမ တင်သူရဲ့ ရလဒ်အတိုင်း အနိုင်ရသူကို ဆုံးဖြတ်ပြီးပါပြီ။`,
                matchId: fresh.id,
              });
            }
            await logAct(db, "system", `Result deadline sweep auto-settled ${fresh.code} (winner ${winnerId})`);
            acted++;
          }
        }
      }
    }
  }
  return acted;
}

/** Money request expiry: pending top-ups and withdrawals older than 24h
 *  expire exactly once (atomic pending->expired claim). Expired top-ups
 *  never credit; expired withdrawals refund the deducted coins in full.
 *  The player is notified once — the status flip IS the notification gate.
 *  Runs inside the regular timeout sweep (invoked on bootstrap/app load)
 *  and lazily from the money actions themselves. */
async function expireMoneyRequestsInternal(db: Db): Promise<number> {
  let acted = 0;
  const cutoff = new Date(Date.now() - 24 * 3600 * 1000);
  const stalePurchases = await db
    .select()
    .from(schema.purchaseRequests)
    .where(eq(schema.purchaseRequests.status, "pending"));
  for (const r of stalePurchases) {
    if (r.createdAt >= cutoff) continue;
    const upd = await db
      .update(schema.purchaseRequests)
      .set({ status: "expired", decidedBy: "system (24h expiry)", decidedAt: new Date() })
      .where(
        and(
          eq(schema.purchaseRequests.id, r.id),
          eq(schema.purchaseRequests.status, "pending"),
        ),
      )
      .returning({ id: schema.purchaseRequests.id });
    if (upd.length === 0) continue;
    await notify(db, {
      playerId: r.playerId,
      type: "wallet",
      title: "Coin တောင်းဆိုချက် သက်တမ်းကုန်ပါပြီ ⏰",
      body: `${r.coins} coins တောင်းဆိုချက် (#${r.id}) ကို ၂၄ နာရီအတွင်း admin မဆုံးဖြတ်လို့ သက်တမ်းကုန်ပါပြီ — လိုအပ်ရင် အသစ် ပြန်တောင်းဆိုပါ။`,
    });
    await logAct(db, "system", `Purchase request #${r.id} expired after 24h (${r.coins} coins)`);
    acted++;
  }
  const staleWithdrawals = await db
    .select()
    .from(schema.withdrawRequests)
    .where(eq(schema.withdrawRequests.status, "pending"));
  for (const w of staleWithdrawals) {
    if (w.createdAt >= cutoff) continue;
    // F01: claim + refund + ledger as one atomic money core.
    const res = await runMoneyCore(db, () =>
      refundCore({
        table: "withdraw",
        reqId: w.id,
        playerId: w.playerId,
        amount: w.coins,
        claimSet: {
          status: "expired",
          decidedBy: "system (24h expiry)",
          decidedAt: new Date(),
        },
        ledgerCode: w.txnCode || uid("TXN"),
        ledgerType: "withdraw_refund",
        ledgerNote: `Withdraw #${w.id} expired (24h) — coins refunded`,
      }),
    );
    if (res.kind === "lost") continue;
    await notify(db, {
      playerId: w.playerId,
      type: "wallet",
      title: "ငွေထုတ် တောင်းဆိုချက် သက်တမ်းကုန်ပါပြီ ⏰",
      body: `Withdraw #${w.id} (${w.coins} coins) ၂၄ နာရီ ကျော်လို့ သက်တမ်းကုန်ပြီး coin အပြည့် ပြန်အမ်းပြီးပါပြီ။`,
    });
    await logAct(db, "system", `Withdraw request #${w.id} expired after 24h — refunded ${w.coins} coins`);
    acted++;
  }
  const staleDiamond = await db
    .select()
    .from(schema.diamondOrders)
    .where(eq(schema.diamondOrders.status, "pending"));
  for (const o of staleDiamond) {
    if (o.createdAt >= cutoff) continue;
    // The charged currency was deducted at order time — an expired
    // order refunds it in full, in the SAME currency. Coin orders go
    // through the F01 money core; points orders through
    // refundDiamondPoints (same claim-first discipline).
    if (o.paymentType === "points") {
      const donePts = await refundDiamondPoints(
        db, o,
        { status: "expired", decidedBy: "system (24h expiry)" },
        `Diamond order #${o.id} expired (24h) — points refunded`,
      );
      if (donePts === "lost") continue;
      await notify(db, {
        playerId: o.playerId,
        type: "wallet",
        title: "💎 Diamond order သက်တမ်းကုန်ပါပြီ ⏰",
        body: `Diamond order #${o.id} (${o.packageName} — ${o.diamonds} 💎) ကို ၂၄ နာရီအတွင်း admin မဆုံးဖြတ်လို့ သက်တမ်းကုန်ပြီး ⭐ ${o.priceCoins} Point အပြည့် ပြန်အမ်းပြီးပါပြီ။`,
      });
      await logAct(db, "system", `Diamond order #${o.id} expired after 24h — refunded ${o.priceCoins} points`);
      acted++;
      continue;
    }
    const res = await runMoneyCore(db, () =>
      refundCore({
        table: "diamond",
        reqId: o.id,
        playerId: o.playerId,
        amount: o.priceCoins,
        claimSet: {
          status: "expired",
          decidedBy: "system (24h expiry)",
          decidedAt: new Date(),
        },
        ledgerCode: o.txnCode || uid("TXN"),
        ledgerType: "diamond_refund",
        ledgerNote: `Diamond order #${o.id} expired (24h) — coins refunded`,
      }),
    );
    if (res.kind === "lost") continue;
    await notify(db, {
      playerId: o.playerId,
      type: "wallet",
      title: "💎 Diamond order သက်တမ်းကုန်ပါပြီ ⏰",
      body: `Diamond order #${o.id} (${o.packageName} — ${o.diamonds} 💎) ကို ၂၄ နာရီအတွင်း admin မဆုံးဖြတ်လို့ သက်တမ်းကုန်ပြီး 🪙 ${o.priceCoins} coin အပြည့် ပြန်အမ်းပြီးပါပြီ။`,
    });
    await logAct(db, "system", `Diamond order #${o.id} expired after 24h — refunded ${o.priceCoins} coins`);
    acted++;
  }
  return acted;
}

/** Batch 51: the second-factor gate for sensitive admin actions.
 *  The acting admin's 6-digit PIN is the ONLY accepted factor —
 *  TOTP / Authenticator was removed entirely, so a TOTP code never
 *  works here. An admin with NO PIN set is blocked outright (no
 *  bypass, no grace) with the set-a-PIN-first message. 3 wrong PINs
 *  lock the account's PIN for 30 minutes; the lock expires ONLY by
 *  time. (The function keeps its Batch ≤50 name — every sensitive
 *  action already calls it; only the factor changed. The request
 *  field at the call sites is still named `totp_code` for wire
 *  compatibility — it now carries the PIN.) The old `totp-fail:`
 *  rate_events rows are inert history: nothing reads or writes that
 *  key anymore. */
async function checkAdmin2fa(
  db: Db,
  actorPlayerId: number,
  pinInput: string,
): Promise<string | null> {
  if (!actorPlayerId) return "Admin actor မသိပါ — ပြန် login ဝင်ပါ";
  const actor = await getPlayer(db, actorPlayerId);
  if (!actor) return "Admin actor မတွေ့ပါ";
  const pinSet = (actor.adminPinHash ?? "") !== "";
  if (!pinSet)
    return "PIN မသတ်မှတ်ရသေးပါ — အရေးကြီး action တွေ မလုပ်ခင် Admin → Admin PIN card မှာ PIN (၆ လုံး) အရင် သတ်မှတ်ပါ (no PIN set — set your 6-digit PIN in the Admin PIN card first)";
  const pinKey = `pin-fail:${actor.id}`;
  const pinLockKey = `pin-lock:${actor.id}`;
  const pinLockMs = await pinLockRemainingMs(db, actor.id);
  if (pinLockMs > 0)
    return `PIN lock ကျထားပါတယ် — နောက် ${Math.ceil(pinLockMs / 60000)} မိနစ် (30 မိနစ် စောင့်ရမယ်) ကြာမှ ပြန်ကြိုးစားပါ (PIN is locked — wait 30 minutes)`;
  if (await pinValid(actor.adminPinHash, pinInput)) {
    await clearRateEvents(db, pinKey);
    return null;
  }
  // Wrong PIN: record the failure; the 3rd failure inside the window
  // writes the `pin-lock:` marker and locks the PIN for 30 minutes.
  const pinFails = await countRateEvents(db, pinKey, PIN_LOCK_WINDOW_MS);
  await db.insert(schema.rateEvents).values({ key: pinKey });
  if (pinFails + 1 >= PIN_MAX_FAILS) {
    await db.insert(schema.rateEvents).values({ key: pinLockKey });
    await logAct(db, actor.name, `PIN LOCKOUT: ${PIN_MAX_FAILS} wrong PIN attempts — PIN locked for 30 minutes`);
    return "PIN ၃ ကြိမ် မှားသွားလို့ PIN ကို ၃၀ မိနစ် lock လုပ်ထားပါတယ် — 30 မိနစ် စောင့်ရမယ် (PIN locked for 30 minutes after 3 wrong attempts)";
  }
  return "PIN မှားနေပါတယ် — PIN (၆ လုံး) မှန်အောင် ထည့်ပါ";
}

/** Count rate_events rows for one key inside a window WITHOUT recording
 *  a new event — the read half shared by rateLimit and the PIN-failure
 *  lockout. Uses the (key, created_at) index from migration 0024
 *  instead of the old full-table scan (H6). */
async function countRateEvents(db: Db, key: string, windowMs: number): Promise<number> {
  const since = new Date(Date.now() - windowMs);
  const rows = await db
    .select({ id: schema.rateEvents.id })
    .from(schema.rateEvents)
    .where(and(eq(schema.rateEvents.key, key), gte(schema.rateEvents.createdAt, since)));
  return rows.length;
}

/** Delete every rate_events row for one key (e.g. clearing a PIN
 *  failure record after a successful PIN). */
async function clearRateEvents(db: Db, key: string): Promise<void> {
  await db.delete(schema.rateEvents).where(eq(schema.rateEvents.key, key));
}

/** Batch 46 (audit Part 1 §7): atomic rate-slot claim. The count check
 *  and the event insert run as ONE MoneyGen core through runMoneyCore,
 *  so a parallel burst can no longer overshoot the bucket the way the
 *  old check-then-insert rateLimit could (count, await, insert — every
 *  racer saw the same stale count). The core never calls rateLimit or
 *  runMoneyCore itself — no nesting. */
function* rateClaimCore(args: { key: string; limit: number; since: Date }): MoneyGen<boolean> {
  const rows: any[] = yield (h: any) =>
    h.select({ id: schema.rateEvents.id }).from(schema.rateEvents)
      .where(and(eq(schema.rateEvents.key, args.key), gte(schema.rateEvents.createdAt, args.since)));
  if (rows.length >= args.limit) return false;
  yield (h: any) => h.insert(schema.rateEvents).values({ key: args.key });
  return true;
}

async function claimRateSlot(db: Db, key: string, limit: number, windowMs: number): Promise<boolean> {
  const since = new Date(Date.now() - windowMs);
  return runMoneyCore(db, () => rateClaimCore({ key, limit, since }));
}

/** Simple DB-backed rate limit. Returns an error string when over the limit.
 *  H6 (2026-12-08): the count is an indexed (key, created_at >= since)
 *  query — no more full-table SELECT + in-memory filter — and rows older
 *  than 24h are pruned on every call so the table stays bounded.
 *  Batch 46: the claim itself is atomic via claimRateSlot (see above);
 *  the 24h pruning stays best-effort housekeeping AFTER the claim. */
async function rateLimit(
  db: Db,
  key: string,
  limit: number,
  windowMs: number,
): Promise<string | null> {
  const claimed = await claimRateSlot(db, key, limit, windowMs);
  if (!claimed)
    return "ခဏခဏ လုပ်ဆောင်နေပါတယ် — ခဏစောင့်ပြီး ပြန်ကြိုးစားပါ (spam protection)";
  // Housekeeping: nothing reads rate_events older than 24h (the longest
  // window in use is 1h), so drop them to keep the table small.
  try {
    await db
      .delete(schema.rateEvents)
      .where(lt(schema.rateEvents.createdAt, new Date(Date.now() - 24 * 3600 * 1000)));
  } catch { /* housekeeping only — never fail the caller's action */ }
  return null;
}

/* ---------- Batch 19: per-source registration rate limiting ---------- */

function clientSource(ctx: Ctx): string | null {
  // The standalone host attaches ctx.clientIp only on external dispatches
  // from the trustworthy proxy hop; the managed runtime does not provide
  // it, so null means "fall back to the global backstop alone"; the value
  // is re-sanitized here, never trusted raw.
  const raw = (ctx as unknown as { clientIp?: unknown }).clientIp;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64) return null;
  if (!/^[0-9a-zA-Z:.\/]+$/.test(trimmed)) return null;
  return trimmed;
}

async function registerRateLimit(db: Db, ctx: Ctx): Promise<string | null> {
  // Per-source 40/hour is generous for Myanmar carrier CGNAT (many real
  // players share one public IP); the global bucket is now only a raised
  // backstop (300/hour) so no single abusive source can exhaust
  // registration for everyone (the old design was one global bucket of
  // 10 per 10 minutes).
  const src = clientSource(ctx);
  if (src !== null) {
    // Batch 33: at most 3 new accounts per IP per day. A daily cap, not
    // a ban — carrier CGNAT shares one public IP across many real
    // players, so the cap is per-day and the error says so. Checked
    // FIRST so a fake-account run stops before the hourly buckets.
    // Batch 46: the claim is atomic via claimRateSlot (no generic spam
    // error — this limit gets its own polite message). Null source (no
    // client IP) skips this bucket entirely and falls through to the
    // backstops below.
    const ipKey = "register:ip:" + src;
    const ipClaimed = await claimRateSlot(db, ipKey, 3, 24 * 3600 * 1000);
    if (!ipClaimed)
      return "ဒီ IP ကနေ ဒီနေ့ အကောင့် 3 ခု ဖွင့်ပြီးပါပြီ — မနက်ဖြန် ပြန်ကြိုးစားပါ (3 accounts per IP per day)";
    const srcErr = await rateLimit(db, "register:src:" + src, 40, 60 * 60 * 1000);
    if (srcErr) return srcErr;
  }
  return await rateLimit(db, "register", 300, 60 * 60 * 1000);
}

/* ---------- Batch 6 shared validators (single source of truth) ----------
 * MLBB ID + Server ID live ONLY on players.mlbbId / players.serverId —
 * registration, Profile edit, the create/accept gate, match-room copy
 * buttons, the duplicate-ID fraud flag and the IGN lookup all read/write
 * these same two columns through these same validators. */

/** Plausible MLBB ID + Server ID: both present, digits only. Returns a
 *  Myanmar error string, or null when valid. */
function validMlbbIds(mlbbId: string, serverId: string): string | null {
  const id = (mlbbId ?? "").trim();
  const zone = (serverId ?? "").trim();
  if (!id || !zone)
    return "MLBB ID နဲ့ Server ID ထည့်ပါ — ပွဲတွေ ထောင်/လက်ခံ နိုင်ဖို့ လိုပါတယ် (MLBB ID and Server ID are required)";
  if (!/^\d{5,12}$/.test(id))
    return "MLBB ID မမှန်ပါ — ဂဏန်း ၅ လုံးမှ ၁၂ လုံး အတွင်း ဖြစ်ရပါမယ် (MLBB ID must be 5–12 digits)";
  if (!/^\d{3,8}$/.test(zone))
    return "Server ID မမှန်ပါ — ဂဏန်း ၃ လုံးမှ ၈ လုံး အတွင်း ဖြစ်ရပါမယ် (Server ID must be 3–8 digits)";
  return null;
}

/** Batch 46 (audit §4): avatar_color is interpolated into inline CSS
 *  (linear-gradient backgrounds), so it must be a strict #RRGGBB hex —
 *  anything else (url(...), expression, extra CSS) is a stored CSS
 *  injection / beacon vector. Same rule as setLeaderboardFrameColor.
 *  Returns the colour to store ("" → the default), or null when invalid. */
const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
function validAvatarColor(c: string): string | null {
  const v = (c ?? "").trim();
  if (v === "") return "#7c3aed";
  if (!HEX_COLOR_RE.test(v)) return null;
  return v;
}

function idsComplete(p: PlayerRow): boolean {
  return (p.mlbbId ?? "").trim() !== "" && (p.serverId ?? "").trim() !== "";
}

const IDS_GATE_ERR =
  "အရင် Profile မှာ MLBB ID နဲ့ Server ID ဖြည့်ပါ — ပြီးမှ ပွဲတွေ ထောင်/လက်ခံ လို့ရပါမယ် (Complete your MLBB ID + Server ID in Profile first)";

/* Item 8: the Owner account is ADMIN-ONLY. Player actions called with
 * an Owner session are rejected SERVER-SIDE (not merely hidden in the
 * UI), and Owner balances never move through player flows. Admin verbs
 * and shared reads are unaffected. Classification of every action:
 *  PLAYER (owner-blocked): updateProfile, createChallenge,
 *    acceptChallenge, cancelChallenge, saveRule, deleteSavedRule,
 *    sendChat, setReady, submitResult, cancelMatch, buyCoins,
 *    uploadPurchaseProof, requestWithdraw, buyDiamonds, createTeam,
 *    teamMemberAction, friendsAction, registerTournament (as player),
 *    createReport, ticketsAction (create), uploadAvatar, deleteAvatar,
 *    uploadTeamLogo, deleteTeamLogo, voiceSignalSend
 *  ADMIN (role-gated separately): decidePurchase, decideWithdraw,
 *    decideDiamondOrder, saveDiamondPackage, deleteDiamondPackage,
 *    uploadPaymentQr, deletePaymentQr, uploadSlideImage,
 *    deleteSlideImage, resolveDispute, listDisputes, createTournament,
 *    generateBracket, setBracketWinner, listReports, resolveReport,
 *    getAdmin, updateSettings, adminPlayerAction, telegramPost,
 *    telegramTest, telegramCallback, totpAction, backupAction,
 *    listPurchaseRequests, listWithdrawRequests, listDiamondOrders
 *  SHARED / READ / AUTH (keep working for Owner): getBootstrap,
 *    registerPlayer, googleLogin, heartbeat, searchAll, listChallenges,
 *    listSavedRules, myMatches, getMatch, getWallet, feePreview,
 *    sweepTimeouts, listTournaments, leaderboard, matchHistory,
 *    listTeams, getReferral, listNotifications, markNotificationsRead,
 *    voiceSignalPoll, lookupMlbbName */
const OWNER_PLAYER_ERR =
  "Admin အကောင့်ဖြင့် ကစားသမား လုပ်ဆောင်ချက် မလုပ်နိုင်ပါ — Admin dashboard ပဲ သုံးပါ (The admin account cannot perform player actions)";

function ownerPlayerBlock(p: PlayerRow | null | undefined): string | null {
  return p && effectiveRole(p) === "owner" ? OWNER_PLAYER_ERR : null;
}

/** Arena ↔ team-size matrix (FINAL, user 2026-10-28 — supersedes the
 *  Batch 6 coupling): the create wizard, the board filters, the
 *  fixed-rules stamping and this server check all use the SAME rule —
 *  size 1v1 offers ALL THREE modes (1v1 Room / Classic / Brawl); sizes
 *  2v2–5v5 offer Classic ONLY. Allowed creation combos (7 of 15):
 *  (1v1,1), (classic,1), (brawl,1), (classic,2–5). (classic,1) is newly
 *  allowed (stamps rules_classic_1); (brawl,2–5) is newly rejected.
 *  CREATION-ONLY: legacy rows are never re-validated — accept/render/
 *  play paths do not call this. Display labels come from the client's
 *  single ARENAS mapping ('1v1' → "1v1 Room"); keys unchanged. */
function arenaSizeError(arena: string, teamSize: number): string | null {
  if (arena === "1v1" && teamSize !== 1)
    return "1v1 Room မှာ team size က 1v1 ပဲ ရပါတယ် — တခြား size မရှိပါ (1v1 Room allows only the 1v1 size)";
  if (arena === "brawl" && teamSize !== 1)
    return "Brawl မှာ team size က 1v1 ပဲ ရပါတယ် — 2v2–5v5 မှာ Classic ပဲ ရပါတယ် (Brawl allows only the 1v1 size — at 2v2–5v5 only Classic is available)";
  if (arena === "classic" && (teamSize < 1 || teamSize > 5))
    return "Classic မှာ team size က 1v1 ကနေ 5v5 အထိ ရပါတယ် (Classic allows sizes 1v1 to 5v5)";
  return null;
}

/** Brawl simply has NO hero restriction (user, 2026-10-28 Batch 10,
 *  correcting Batch 9's Mage-only forcing) — ONE shared constant: the
 *  create wizard auto-stamps exactly this value for Brawl (its hero
 *  step is skipped entirely — there is no hero-selection step for
 *  Brawl), this server check enforces it, and the shared match
 *  descriptor renders hero_rule "any" as "Any Hero", so the three can
 *  never diverge. CREATION-ONLY: legacy brawl rows stored with other
 *  hero rules still display and play. */
const BRAWL_HERO_RULE = "any";
const BRAWL_HERO_RULE_ERR = "Brawl မှာ hero role မရှိပါ (Brawl has no hero role)";

/** FINAL hero-rule table (user, 2026-10-28 Batch 7 B + Batch 10) —
 *  the wizard and this server check enforce exactly the same table:
 *  Brawl (size 1) → no hero rule at all, FIXED to "any" (any other
 *  hero_rule rejected — Brawl has no hero-selection step);
 *  1v1 Room / Classic at size 1 → Fighter / Assassin / Mage / Marksman /
 *  Same Hero ("same" / "same:<Name>"); Classic at sizes 2–5 → Fighter /
 *  Assassin / Mage / Marksman / Any Hero / 💬 Discuss; "open" and
 *  anything else rejected everywhere. CREATION-ONLY: legacy rows
 *  (incl. legacy same:* at sizes ≥2 and legacy brawl rules) are never
 *  re-validated — accept / render / play paths do not call this. */
function heroRuleSizeError(heroRule: string, teamSize: number, arena: string): string | null {
  if (arena === "brawl") {
    return heroRule === BRAWL_HERO_RULE ? null : BRAWL_HERO_RULE_ERR;
  }
  const isSame = heroRule === "same" || heroRule.startsWith("same:");
  if (heroRule === "open")
    return "\"Open\" hero role ကို ဖယ်ရှားထားပါတယ် — size 1v1 မှာ Fighter / Assassin / Mage / Marksman / Same Hero, size 2v2–5v5 မှာ Fighter / Assassin / Mage / Marksman / Any Hero / 💬 Chatbox မှာ ဆွေးနွေးမည် ထဲက ရွေးပါ";
  if (isSame) {
    if (teamSize !== 1)
      return "Same Hero ကို 1v1 မှာပဲ ရွေးလို့ရပါတယ် — 2v2–5v5 မှာ Fighter / Assassin / Mage / Marksman / Any Hero / 💬 Chatbox မှာ ဆွေးနွေးမည် ထဲက ရွေးပါ (Same Hero is only available at 1v1)";
    // Feature batch (2026-11-30): the hero NAME is mandatory for Same
    // Hero — a bare "same" (or an empty "same:") is rejected; only
    // "same:<Name>" with a non-empty name is valid at size 1.
    const sameName = heroRule.startsWith("same:") ? heroRule.slice(5).trim() : "";
    if (sameName === "")
      return "Same Hero ရွေးရင် Hero နာမည် ရေးရပါမယ် — နာမည် မပါဘဲ lobby ထောင်လို့ မရပါ (Same Hero requires the hero name)";
    return null;
  }
  if (heroRule === "any" || heroRule === "discuss") {
    if (teamSize < 2)
      return `${heroRule === "any" ? "Any Hero" : "💬 Chatbox မှာ ဆွေးနွေးမည်"} ကို 2v2–5v5 မှာပဲ ရွေးလို့ရပါတယ် — 1v1 မှာ Fighter / Assassin / Mage / Marksman / Same Hero ထဲက ရွေးပါ`;
    return null;
  }
  if (["fighter", "assassin", "mage", "marksman"].includes(heroRule)) return null;
  return "Hero role မမှန်ပါ — size 1v1 မှာ Fighter / Assassin / Mage / Marksman / Same Hero, size 2v2–5v5 မှာ Fighter / Assassin / Mage / Marksman / Any Hero / 💬 Chatbox မှာ ဆွေးနွေးမည် ထဲက ရွေးပါ";
}

/** Payout ACCOUNT NAME (Batch 6): the KPay/Wave account holder's name.
 *  Required, ≥3 chars, letters (incl. Myanmar) + spaces; symbols are
 *  rejected and a mostly-digits value is not a name. Admin-only data. */
function validPayoutAccountName(raw: string): string | null {
  const n = (raw ?? "").trim();
  if (n.length < 3)
    return "ငွေလက်ခံမယ့် အကောင့် နာမည် ထည့်ပါ — အနည်းဆုံး စာလုံး ၃ လုံး ရှိရပါမယ် (Payout account name is required — at least 3 characters)";
  if (/[^\p{L}\p{M}\d\s.'-]/u.test(n))
    return "အကောင့် နာမည်မှာ စာလုံးနဲ့ space ပဲ ပါရပါမယ် — သင်္ကေတ မထည့်ပါနဲ့ (Account name: letters and spaces only, no symbols)";
  const letters = (n.match(/\p{L}/gu) ?? []).length;
  const digits = (n.match(/\d/g) ?? []).length;
  if (letters < 3 || digits > letters)
    return "အကောင့် နာမည် အမှန် ရေးပါ — KPay/Wave အကောင့်ပိုင်ရှင် နာမည် ဖြစ်ရပါမယ် (Enter the real account holder name)";
  return null;
}

/** Flag (never auto-ban) accounts that look like multi-account / referral fraud. */
function suspiciousCheck(
  all: PlayerRow[],
  cand: { name: string; mlbbId: string; serverId: string; referredById: number | null },
): string {
  const reasons: string[] = [];
  if (cand.mlbbId) {
    const dup = all.find(
      (p) => p.mlbbId && p.mlbbId === cand.mlbbId && p.serverId === cand.serverId,
    );
    if (dup) reasons.push(`MLBB ID + Server ID က ${dup.name} နဲ့ ထပ်နေပါတယ်`);
  }
  if (cand.referredById) {
    const ref = all.find((p) => p.id === cand.referredById);
    if (ref && cand.mlbbId && ref.mlbbId === cand.mlbbId)
      reasons.push("Referrer နဲ့ MLBB ID တူနေပါတယ် (self-referral သံသယ)");
    if (ref && ref.suspicious === 1) reasons.push("သံသယရှိ အကောင့်က ဖိတ်ခေါ်ထားပါတယ်");
  }
  const recent = all.filter(
    (p) => Date.now() - p.createdAt.getTime() < 10 * 60 * 1000,
  ).length;
  if (recent >= 5) reasons.push("ခဏအတွင်း အကောင့် အများကြီး ဖွင့်နေပါတယ်");
  return reasons.join(" • ");
}

/** Player display names are unique platform-wide, compared
 * case-insensitively after trimming. */
const normName = (n: string) => n.trim().toLowerCase();
function nameTaken(
  all: PlayerRow[],
  name: string,
  exceptId?: number,
): boolean {
  const wanted = normName(name);
  return all.some((p) => p.id !== exceptId && normName(p.name) === wanted);
}
/** A free display name: the base itself, or base + " #2", " #3", …
 * (kept within the 60-char name limit). */
function uniqueDisplayName(all: PlayerRow[], base: string): string {
  if (!nameTaken(all, base)) return base;
  for (let i = 2; ; i++) {
    const suffix = ` #${i}`;
    const cand = base.slice(0, 60 - suffix.length).trimEnd() + suffix;
    if (!nameTaken(all, cand)) return cand;
  }
}

const NAME_TAKEN_ERR =
  "ဒီနာမည် သုံးပြီးသား ဖြစ်နေပါတယ် — တခြားနာမည် တစ်ခု ရွေးပါ (This name is already taken — please choose a different name)";

/** Batch 14 (M6): ONE game account = ONE app account. Finds the player
 *  who owns the trimmed (mlbbId, serverId) pair, or null. An empty pair
 *  never matches (pair uniqueness only applies to filled pairs).
 *  Uniqueness is enforced at the application level by this check on
 *  every write path (registerPlayer / completeGoogleProfile /
 *  updateProfile); there is intentionally NO database unique index —
 *  legacy duplicate pairs already exist in production data, so an index
 *  can never be created (and a deploy attempting it crash-loops on
 *  boot). Legacy duplicates are surfaced read-only via getAdmin's
 *  duplicate_pairs for the Owner to resolve manually. */
function pairOwner(
  all: PlayerRow[],
  mlbbId: string,
  serverId: string,
  exceptId?: number,
): PlayerRow | null {
  const id = (mlbbId ?? "").trim();
  const zone = (serverId ?? "").trim();
  if (!id || !zone) return null;
  return (
    all.find(
      (p) =>
        p.id !== exceptId &&
        (p.mlbbId ?? "").trim() === id &&
        (p.serverId ?? "").trim() === zone,
    ) ?? null
  );
}

const PAIR_TAKEN_ERR =
  "ဒီ MLBB ID + Server ID က အကောင့် ရှိပြီးသားပါ — ဂိမ်း အကောင့် တစ်ခုကို app အကောင့် တစ်ခုပဲ ဖွင့်လို့ ရပါတယ်";

/* ---------- Batch 46 (item 1): transactional match settlement ----------
 * settleMatch / settleDrawMatch / refundMatch / refundAllParticipants
 * used to claim the match atomically and then pay out with a plain
 * autocommitted loop of stale-read absolute balance writes: a parallel
 * request could silently overwrite a concurrent credit/debit (lost
 * update), and a crash mid-payout left winners permanently underpaid
 * (the match was already terminal, so a re-settle returned false).
 * They now run as MoneyGen cores through runMoneyCore — the same
 * discipline as the wallet money cores: the claim is the FIRST yield,
 * every balance/points/counter mutation is guarded sql arithmetic
 * with RETURNING, participant flips are guarded on state='locked',
 * and ledger inserts are yields inside the same transaction.
 * Notifications and audit-log entries are collected in a SettleBag
 * during the core and flushed with the real notify()/logAct() only
 * AFTER the core commits.
 *
 * RESUME: when a core loses its claim but the match is already in the
 * matching terminal state, the outer function runs a payout-only
 * resume core (participants / unpaid rows only — no claim, no counter
 * bump, no platform-fee insert, no referral, no cashback) so a payout
 * interrupted on a non-transactional surface can still complete; the
 * guarded participant flips (and, for 1v1, the payout/refund ledger
 * lookup) keep it exactly-once. */

type NotifyArgs = {
  playerId: number | null;
  type: string;
  title: string;
  body?: string;
  matchId?: number | null;
  challengeId?: number | null;
};

type SettleFx =
  | { kind: "notify"; args: NotifyArgs }
  | { kind: "log"; actor: string; action: string };

/** Side-effect collector for the settlement cores: everything the core
 *  wants to say (notifications, audit-log lines) plus how many
 *  participants it actually paid / refunded (the resume signal). */
type SettleBag = { fx: SettleFx[]; paidCount: number };

function newSettleBag(): SettleBag {
  return { fx: [], paidCount: 0 };
}

async function flushSettleFx(db: Db, bag: SettleBag): Promise<void> {
  for (const fx of bag.fx) {
    if (fx.kind === "notify") await notify(db, fx.args);
    else await logAct(db, fx.actor, fx.action);
  }
}

/** Fresh match row for the outer functions' RESUME check. */
async function getMatchRow(db: Db, matchId: number): Promise<MatchRow | null> {
  const rows = await db
    .select()
    .from(schema.matches)
    .where(eq(schema.matches.id, matchId))
    .limit(1);
  return rows[0] ?? null;
}

/** lockedCoins release as guarded sql arithmetic — the transactional
 *  form of Math.max(0, lockedCoins - stake). */
const unlockCoinsSql = (stake: number) =>
  sql`CASE WHEN ${schema.players.lockedCoins} >= ${stake} THEN ${schema.players.lockedCoins} - ${stake} ELSE 0 END`;

function* yieldPlayerRow(playerId: number): MoneyGen<PlayerRow | null> {
  const rows: any[] = yield (h: any) =>
    h
      .select()
      .from(schema.players)
      .where(eq(schema.players.id, playerId))
      .limit(1);
  return (rows[0] as PlayerRow | undefined) ?? null;
}

/** The participantsFor select, as a core yield (same ordering). */
function* yieldParticipants(matchId: number): MoneyGen<ParticipantRow[]> {
  const rows: any[] = yield (h: any) =>
    h
      .select()
      .from(schema.matchParticipants)
      .where(eq(schema.matchParticipants.matchId, matchId))
      .orderBy(schema.matchParticipants.id);
  return rows as ParticipantRow[];
}

/** The addTxn ledger insert, as a core yield. */
function* yieldTxn(args: {
  playerId: number | null;
  type: string;
  amount: number;
  balanceAfter?: number | null;
  note?: string;
  matchId?: number | null;
}): MoneyGen<void> {
  yield (h: any) =>
    h.insert(schema.transactions).values({
      code: uid("TXN"),
      playerId: args.playerId,
      type: args.type,
      amount: args.amount,
      balanceAfter: args.balanceAfter ?? null,
      note: args.note ?? "",
      matchId: args.matchId ?? null,
    });
}

/** The addPointsTxn ledger insert, as a core yield. */
function* yieldPointsTxn(args: {
  playerId: number | null;
  type: string;
  amount: number;
  balanceAfter?: number | null;
  note?: string;
  matchId?: number | null;
}): MoneyGen<void> {
  yield (h: any) =>
    h.insert(schema.pointsTransactions).values({
      code: uid("PTS"),
      playerId: args.playerId,
      type: args.type,
      amount: args.amount,
      balanceAfter: args.balanceAfter ?? null,
      note: args.note ?? "",
      matchId: args.matchId ?? null,
    });
}

function* yieldCancelPendingReferrals(matchId: number): MoneyGen<void> {
  yield (h: any) =>
    h
      .update(schema.referralCommissions)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(schema.referralCommissions.matchId, matchId),
          eq(schema.referralCommissions.status, "pending"),
        ),
      );
}

/** bumpCompletedMatchesTotal as core yields: the read-then-write of
 *  the persistent completed-match counter, atomic inside the
 *  settlement transaction (the claim guarantees it runs at most once
 *  per match). Same seed semantics as completedMatchesTotal: an unset
 *  counter seeds from the live completed-row count. */
function* yieldBumpCompleted(): MoneyGen<void> {
  const rows: any[] = yield (h: any) =>
    h
      .select()
      .from(schema.settings)
      .where(eq(schema.settings.key, STAT_COMPLETED_KEY))
      .limit(1);
  const raw = rows[0]?.value as string | undefined;
  let cur: number;
  if (raw !== undefined && raw !== "" && Number.isFinite(Number(raw))) {
    cur = Number(raw);
  } else {
    const all: any[] = yield (h: any) => h.select().from(schema.matches);
    cur = all.filter((m: any) => m.status === "completed").length;
  }
  const next = String(cur + 1);
  yield (h: any) =>
    h
      .insert(schema.settings)
      .values({ key: STAT_COMPLETED_KEY, value: next })
      .onConflictDoUpdate({
        target: schema.settings.key,
        set: { value: next },
      });
}

/** Cashback (generator form of the old awardCashback): on a settlement
 *  where a fee was actually charged, return cashback_percent of the
 *  fee as Points. The pool is split between the two sides by
 *  cashback_winner_share_percent: that % of the pool goes to the
 *  WINNING side, the rest to the losing side; within a side the share
 *  splits equally among its players (floor per player; indivisible
 *  remainders stay with the platform). pct / winPct are read from
 *  settings by the outer function BEFORE runMoneyCore and passed in
 *  as plain numbers — no settings reads inside generators. */
function* yieldCashback(args: {
  match: MatchRow;
  winners: number[];
  losers: number[];
  pct: number;
  winPct: number;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const fee = Math.max(0, Math.floor(match.feeAmount));
  if (fee <= 0) return;
  const pct = Math.max(0, Math.min(100, args.pct));
  const pool = Math.floor((fee * pct) / 100);
  if (pool <= 0) return;
  const winPct = Math.max(0, Math.min(100, args.winPct));
  const winPool = Math.floor((pool * winPct) / 100);
  const groups: { ids: number[]; amount: number; tag: string }[] = [
    { ids: [...new Set(args.winners)], amount: winPool, tag: "winner" },
    { ids: [...new Set(args.losers)], amount: pool - winPool, tag: "loser" },
  ];
  for (const g of groups) {
    if (g.ids.length === 0 || g.amount <= 0) continue;
    const each = Math.floor(g.amount / g.ids.length);
    if (each <= 0) continue;
    for (const pid of g.ids) {
      const upd: any[] = yield (h: any) =>
        h
          .update(schema.players)
          .set({ points: sql`${schema.players.points} + ${each}` })
          .where(eq(schema.players.id, pid))
          .returning({ points: schema.players.points });
      if (upd.length === 0) continue;
      yield* yieldPointsTxn({
        playerId: pid,
        type: "cashback",
        amount: each,
        balanceAfter: upd[0].points as number,
        note: `Cashback ${pct}% (${g.tag} share ${g.tag === "winner" ? winPct : 100 - winPct}%) — match ${match.code}`,
        matchId: match.id,
      });
      bag.fx.push({
        kind: "notify",
        args: {
          playerId: pid,
          type: "points",
          title: `⭐ Point +${each}`,
          body: `Match ${match.code} ရဲ့ Cashback Point ${each} ရရှိပါတယ် — Diamond ဝယ်ရန် / ပြိုင်ပွဲ ဝင်ကြေး အတွက် သုံးနိုင်ပါတယ်။`,
          matchId: match.id,
        },
      });
    }
  }
}

/** Draw cashback (generator form of the old awardCashbackDraw): the
 *  pool splits equally among ALL participants (no winner side on a
 *  draw). Same crediting discipline as yieldCashback. */
function* yieldCashbackDraw(args: {
  match: MatchRow;
  participantIds: number[];
  pct: number;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const fee = Math.max(0, Math.floor(match.feeAmount));
  if (fee <= 0 || args.participantIds.length === 0) return;
  const pct = Math.max(0, Math.min(100, args.pct));
  const pool = Math.floor((fee * pct) / 100);
  const uniq = [...new Set(args.participantIds)];
  const each = Math.floor(pool / uniq.length);
  if (each <= 0) return;
  for (const pid of uniq) {
    const upd: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({ points: sql`${schema.players.points} + ${each}` })
        .where(eq(schema.players.id, pid))
        .returning({ points: schema.players.points });
    if (upd.length === 0) continue;
    yield* yieldPointsTxn({
      playerId: pid,
      type: "cashback",
      amount: each,
      balanceAfter: upd[0].points as number,
      note: `Cashback ${pct}% (draw — equal split) — match ${match.code}`,
      matchId: match.id,
    });
    bag.fx.push({
      kind: "notify",
      args: {
        playerId: pid,
        type: "points",
        title: `⭐ Point +${each}`,
        body: `Match ${match.code} ရဲ့ Cashback Point ${each} ရရှိပါတယ် — Diamond ဝယ်ရန် / ပြိုင်ပွဲ ဝင်ကြေး အတွက် သုံးနိုင်ပါတယ်။`,
        matchId: match.id,
      },
    });
  }
}

/** Referral commission for ONE referred winning participant — the
 *  team branch's per-winner rule and the 1v1 winner rule share it.
 *  The % is LOCKED at match-accept time (the pending row's percent,
 *  else the match snapshot) — current settings are never re-read.
 *  Suspicious winners earn nothing: their pending row is cancelled
 *  and the hold is audit-logged (via the bag, flushed after commit).
 *  Losers never reach here. The 1v1 SUSPICIOUS case is NOT handled
 *  here: settleMatchCore cancels ALL of the match's pending rows for
 *  it, exactly as the old code did. */
function* yieldReferralPayout(args: {
  match: MatchRow;
  winner: PlayerRow;
  fee: number;
  snapshotPctX100: number;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, winner, fee, bag } = args;
  if (!winner.referredById) return;
  const pending: any[] = yield (h: any) =>
    h
      .select()
      .from(schema.referralCommissions)
      .where(
        and(
          eq(schema.referralCommissions.matchId, match.id),
          eq(schema.referralCommissions.status, "pending"),
        ),
      );
  const ownPending = pending.find((c: any) => c.referredId === winner.id);
  if (winner.suspicious === 1) {
    if (ownPending) {
      yield (h: any) =>
        h
          .update(schema.referralCommissions)
          .set({ status: "cancelled" })
          .where(eq(schema.referralCommissions.id, ownPending.id));
    }
    bag.fx.push({
      kind: "log",
      actor: "system",
      action: `Referral commission held/cancelled for suspicious winner ${winner.name} (${match.code})`,
    });
    return;
  }
  const referrer = yield* yieldPlayerRow(winner.referredById);
  const pctX100 = ownPending?.percent ?? args.snapshotPctX100;
  const commission = Math.floor((fee * pctX100) / 10000);
  if (referrer && commission > 0) {
    if (ownPending) {
      yield (h: any) =>
        h
          .update(schema.referralCommissions)
          .set({ status: "completed", commission, feeAmount: fee, percent: pctX100 })
          .where(eq(schema.referralCommissions.id, ownPending.id));
    } else {
      yield (h: any) =>
        h.insert(schema.referralCommissions).values({
          referrerId: referrer.id,
          referredId: winner.id,
          matchId: match.id,
          feeAmount: fee,
          percent: pctX100,
          commission,
          status: "completed",
        });
    }
    const credited: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({ balance: sql`${schema.players.balance} + ${commission}` })
        .where(eq(schema.players.id, referrer.id))
        .returning({ balance: schema.players.balance });
    if (credited.length > 0) {
      yield* yieldTxn({
        playerId: referrer.id,
        type: "referral_commission",
        amount: commission,
        balanceAfter: credited[0].balance as number,
        note: `Referral commission from ${match.code} (${pctX100 / 100}% of fee ${fee})`,
        matchId: match.id,
      });
      bag.fx.push({
        kind: "notify",
        args: {
          playerId: referrer.id,
          type: "referral",
          title: "Referral commission ရရှိပါတယ်",
          body: `${match.code} မှ ${commission} coins commission ရရှိပါတယ်။`,
          matchId: match.id,
        },
      });
    }
  } else if (ownPending) {
    yield (h: any) =>
      h
        .update(schema.referralCommissions)
        .set({ status: "cancelled" })
        .where(eq(schema.referralCommissions.id, ownPending.id));
  }
}

/** Team payout steps, shared by settleMatchCore (full = true:
 *  platform fee + leftover referral cancellation + cashback) and the
 *  settle RESUME core (full = false: participants only). The winning
 *  side is the side the winning LEADER's participant row sits on NOW
 *  (Batch 11 team swap), falling back to the playerAId/playerBId
 *  column mapping only when the leader holds no participant row.
 *  share = floor((pot − fee) / winning-side count) to EVERY winning
 *  participant; the indivisible remainder joins the platform fee take
 *  so winners×share + fee + remainder = pot exactly. Losers lose their
 *  lock, nothing more. */
function* yieldTeamPayout(args: {
  match: MatchRow;
  parts: ParticipantRow[];
  winnerId: number;
  cashbackPct: number;
  cashbackWinPct: number;
  full: boolean;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, parts, bag } = args;
  const winLeaderRow = parts.find((pt) => pt.playerId === args.winnerId);
  const winSide = winLeaderRow
    ? winLeaderRow.side
    : args.winnerId === match.playerAId
      ? "A"
      : "B";
  const feeT = match.feeAmount;
  const potT = match.stake * parts.length;
  const winners = parts.filter((pt) => pt.side === winSide);
  const losers = parts.filter((pt) => pt.side !== winSide);
  const share = winners.length > 0 ? Math.floor((potT - feeT) / winners.length) : 0;
  const remainder = potT - feeT - share * winners.length;
  const pctXT = match.referralPercentX100 ?? 100;
  for (const pt of winners) {
    if (pt.state !== "locked") continue;
    const p = yield* yieldPlayerRow(pt.playerId);
    const flipped: any[] = yield (h: any) =>
      h
        .update(schema.matchParticipants)
        .set({ state: "paid", payoutAmount: share })
        .where(
          and(
            eq(schema.matchParticipants.id, pt.id),
            eq(schema.matchParticipants.state, "locked"),
          ),
        )
        .returning({ id: schema.matchParticipants.id });
    if (flipped.length === 0) continue;
    bag.paidCount++;
    if (!p) continue;
    const credited: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({
          balance: sql`${schema.players.balance} + ${share}`,
          lockedCoins: unlockCoinsSql(pt.stake),
          wins: sql`${schema.players.wins} + 1`,
          winStreak: sql`${schema.players.winStreak} + 1`,
          bestStreak: sql`max(${schema.players.bestStreak}, ${schema.players.winStreak} + 1)`,
        })
        .where(eq(schema.players.id, pt.playerId))
        .returning({ balance: schema.players.balance });
    yield* yieldTxn({
      playerId: pt.playerId,
      type: "payout",
      amount: share,
      balanceAfter: (credited[0]?.balance as number | undefined) ?? null,
      note: `Match ${match.code} team prize — your share (pot ${potT} − fee ${feeT}) ÷ ${winners.length}`,
      matchId: match.id,
    });
    bag.fx.push({
      kind: "notify",
      args: {
        playerId: pt.playerId,
        type: "result",
        title: "Match အနိုင်ရပါတယ် 🏆",
        body: `${match.code} — အသင်းလိုက် အနိုင်ရလို့ သင့်ဝေစု ${share} coins ရရှိပါတယ်။`,
        matchId: match.id,
      },
    });
    // Referral — counted PER referred WINNING participant, exactly
    // once, under the same rules as 1v1 (full settlements only).
    if (args.full) {
      yield* yieldReferralPayout({
        match,
        winner: p,
        fee: feeT,
        snapshotPctX100: pctXT,
        bag,
      });
    }
  }
  for (const pt of losers) {
    if (pt.state !== "locked") continue;
    const p = yield* yieldPlayerRow(pt.playerId);
    const flipped: any[] = yield (h: any) =>
      h
        .update(schema.matchParticipants)
        .set({ state: "lost", payoutAmount: 0 })
        .where(
          and(
            eq(schema.matchParticipants.id, pt.id),
            eq(schema.matchParticipants.state, "locked"),
          ),
        )
        .returning({ id: schema.matchParticipants.id });
    if (flipped.length === 0) continue;
    if (!p) continue;
    yield (h: any) =>
      h
        .update(schema.players)
        .set({
          lockedCoins: unlockCoinsSql(pt.stake),
          losses: sql`${schema.players.losses} + 1`,
          winStreak: 0,
        })
        .where(eq(schema.players.id, pt.playerId));
    bag.fx.push({
      kind: "notify",
      args: {
        playerId: pt.playerId,
        type: "result",
        title: "Match ပြီးဆုံးပါပြီ",
        body: `${match.code} — နောက်ပွဲမှာ ပြန်ကြိုးစားပါ။`,
        matchId: match.id,
      },
    });
  }
  if (args.full) {
    yield* yieldTxn({
      playerId: null,
      type: "platform_fee",
      amount: feeT + remainder,
      note: `Platform fee from ${match.code} (${match.feeLabel})${remainder > 0 ? ` + split remainder ${remainder}` : ""}`,
      matchId: match.id,
    });
    // Any pending referral rows left (losing participants') are closed.
    yield* yieldCancelPendingReferrals(match.id);
    // Feature batch: Cashback Points — a fee was charged on this
    // settlement; the pool splits winner-side / loser-side by the
    // admin-set winner share, equally within each side.
    yield* yieldCashback({
      match,
      winners: winners.map((pt) => pt.playerId),
      losers: losers.map((pt) => pt.playerId),
      pct: args.cashbackPct,
      winPct: args.cashbackWinPct,
      bag,
    });
  }
}

/** 1v1 money steps, shared by settleMatchCore and the settle RESUME
 *  core: winner credit + win/streak counters, loser lock release +
 *  loss counters, winner payout ledger row. The result notifications
 *  are pushed by the caller (in the full core they are sent after the
 *  referral step, as before); platform fee, referral and cashback
 *  stay with the full core. */
function* yieldOneVOnePayout(args: {
  match: MatchRow;
  winner: PlayerRow;
  loser: PlayerRow;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, winner, loser, bag } = args;
  const pot = match.stake * 2;
  const fee = match.feeAmount;
  const payout = pot - fee;
  const credited: any[] = yield (h: any) =>
    h
      .update(schema.players)
      .set({
        balance: sql`${schema.players.balance} + ${payout}`,
        lockedCoins: unlockCoinsSql(match.stake),
        wins: sql`${schema.players.wins} + 1`,
        winStreak: sql`${schema.players.winStreak} + 1`,
        bestStreak: sql`max(${schema.players.bestStreak}, ${schema.players.winStreak} + 1)`,
      })
      .where(eq(schema.players.id, winner.id))
      .returning({ balance: schema.players.balance });
  bag.paidCount++;
  yield (h: any) =>
    h
      .update(schema.players)
      .set({
        lockedCoins: unlockCoinsSql(match.stake),
        losses: sql`${schema.players.losses} + 1`,
        winStreak: 0,
      })
      .where(eq(schema.players.id, loser.id));
  yield* yieldTxn({
    playerId: winner.id,
    type: "payout",
    amount: payout,
    balanceAfter: (credited[0]?.balance as number | undefined) ?? null,
    note: `Match ${match.code} prize (pot ${pot} − fee ${fee})`,
    matchId: match.id,
  });
}

/** The 1v1 result notifications (winner first, then loser), collected
 *  into the bag in the same order the old code sent them. */
function pushResultNotifies(
  bag: SettleBag,
  match: MatchRow,
  winnerId: number,
  loserId: number,
): void {
  const payout = match.stake * 2 - match.feeAmount;
  bag.fx.push({
    kind: "notify",
    args: {
      playerId: winnerId,
      type: "result",
      title: "Match အနိုင်ရပါတယ် 🏆",
      body: `${match.code} — ${payout} coins ရရှိပါတယ်။`,
      matchId: match.id,
    },
  });
  bag.fx.push({
    kind: "notify",
    args: {
      playerId: loserId,
      type: "result",
      title: "Match ပြီးဆုံးပါပြီ",
      body: `${match.code} — နောက်ပွဲမှာ ပြန်ကြိုးစားပါ။`,
      matchId: match.id,
    },
  });
}

function* settleMatchCore(args: {
  match: MatchRow;
  winnerId: number;
  finishReason: string;
  cashbackPct: number;
  cashbackWinPct: number;
  bag: SettleBag;
}): MoneyGen<MoneyCoreResult> {
  const { match, winnerId, bag } = args;
  // CLAIM FIRST (money-core discipline): atomically flip the match to
  // "completed" from any non-terminal state BEFORE any balance moves.
  // Whoever loses this race is a clean no-op — so one match can only
  // ever pay out once, however many settle paths fire concurrently.
  const claimed: any[] = yield (h: any) =>
    h
      .update(schema.matches)
      .set({
        status: "completed",
        winnerId,
        completedAt: new Date(),
        finishReason: args.finishReason,
      })
      .where(
        and(
          eq(schema.matches.id, match.id),
          inArray(schema.matches.status, ["ready_check", "live", "result_pending", "disputed"]),
        ),
      )
      .returning({ id: schema.matches.id });
  if (claimed.length === 0) return { kind: "lost" };
  // Batch 27: the claim succeeded, so this match completes exactly
  // once — bump the persistent all-time completed counter (Job 7).
  yield* yieldBumpCompleted();

  // TEAM BRANCH (Batch 8): a match with a participant snapshot settles
  // per-member. winnerId is one of the two leaders; their SIDE wins.
  const snapParts = yield* yieldParticipants(match.id);
  if (match.teamSize > 1 && snapParts.length > 0) {
    yield* yieldTeamPayout({
      match,
      parts: snapParts,
      winnerId,
      cashbackPct: args.cashbackPct,
      cashbackWinPct: args.cashbackWinPct,
      full: true,
      bag,
    });
    return { kind: "done", nb: null };
  }

  const loserId = winnerId === match.playerAId ? match.playerBId : match.playerAId;
  const winner = yield* yieldPlayerRow(winnerId);
  const loser = yield* yieldPlayerRow(loserId);
  if (!winner || !loser) return { kind: "abort", abort: "players missing" };
  const fee = match.feeAmount;
  yield* yieldOneVOnePayout({ match, winner, loser, bag });
  yield* yieldTxn({
    playerId: null,
    type: "platform_fee",
    amount: fee,
    note: `Platform fee from ${match.code} (${match.feeLabel})`,
    matchId: match.id,
  });

  // Referral: direct only, % of the admin fee, only when the referred
  // user wins. Fraud guard: suspicious accounts (admin review pending)
  // earn no commission — ALL of the match's pending rows are cancelled
  // and the hold is audit-logged. The % is LOCKED at match-accept time
  // (pending row / match snapshot); settings are never re-read here.
  if (winner.referredById && winner.suspicious === 1) {
    yield* yieldCancelPendingReferrals(match.id);
    bag.fx.push({
      kind: "log",
      actor: "system",
      action: `Referral commission held/cancelled for suspicious winner ${winner.name} (${match.code})`,
    });
  } else {
    yield* yieldReferralPayout({
      match,
      winner,
      fee,
      snapshotPctX100: match.referralPercentX100 ?? 100,
      bag,
    });
  }

  // (status/winner/completedAt were already written by the claim above.)
  pushResultNotifies(bag, match, winnerId, loserId);
  // Feature batch: Cashback Points for both players (fee was charged);
  // the winner takes the admin-set winner share of the pool.
  yield* yieldCashback({
    match,
    winners: [winnerId],
    losers: [loserId],
    pct: args.cashbackPct,
    winPct: args.cashbackWinPct,
    bag,
  });
  return { kind: "done", nb: null };
}

/** RESUME core for settleMatch: the match is already "completed" —
 *  pay out ONLY what an interrupted settlement left behind (locked
 *  participants, or the 1v1 winner when no payout ledger row exists
 *  yet). No claim, no counter bump, no platform fee, no referral, no
 *  cashback. The winner side comes from the STORED winnerId. */
function* settleResumeCore(args: {
  match: MatchRow;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const winnerId = match.winnerId;
  if (winnerId === null || winnerId === undefined) return;
  const parts = yield* yieldParticipants(match.id);
  if (match.teamSize > 1 && parts.length > 0) {
    yield* yieldTeamPayout({
      match,
      parts,
      winnerId,
      cashbackPct: 0,
      cashbackWinPct: 0,
      full: false,
      bag,
    });
    return;
  }
  const existing: any[] = yield (h: any) =>
    h
      .select({ id: schema.transactions.id })
      .from(schema.transactions)
      .where(
        and(
          eq(schema.transactions.type, "payout"),
          eq(schema.transactions.matchId, match.id),
          eq(schema.transactions.playerId, winnerId),
        ),
      )
      .limit(1);
  if (existing.length > 0) return;
  const loserId = winnerId === match.playerAId ? match.playerBId : match.playerAId;
  const winner = yield* yieldPlayerRow(winnerId);
  const loser = yield* yieldPlayerRow(loserId);
  if (!winner || !loser) return;
  yield* yieldOneVOnePayout({ match, winner, loser, bag });
  pushResultNotifies(bag, match, winnerId, loserId);
}

/** Settle a match: payout winner, platform fee, referral commission. */
async function settleMatch(
  ctx: Ctx | null,
  db: Db,
  match: typeof schema.matches.$inferSelect,
  winnerId: number,
  finishReason = "",
): Promise<boolean> {
  // Cashback settings are read BEFORE the core (no settings reads
  // inside generators) and passed in as plain numbers.
  const s = await getSettingsMap(db);
  const bag = newSettleBag();
  const res = await runMoneyCore(db, () =>
    settleMatchCore({
      match,
      winnerId,
      finishReason,
      cashbackPct: numSetting(s, "cashback_percent", 10),
      cashbackWinPct: numSetting(s, "cashback_winner_share_percent", 50),
      bag,
    }),
  );
  if (res.kind === "abort") throw new Error(res.abort);
  if (res.kind === "done") {
    await flushSettleFx(db, bag);
    if (ctx) ctx.invalidateQueries();
    return true;
  }
  if (res.kind !== "lost") return false;
  // RESUME: the claim was lost — if the match is already completed
  // (an earlier settlement was interrupted mid-payout on a
  // non-transactional surface), finish the payout for whoever is
  // still locked / unpaid and report that as the settlement.
  const fresh = await getMatchRow(db, match.id);
  if (!fresh || fresh.status !== "completed" || fresh.winnerId === null)
    return false;
  const resumeBag = newSettleBag();
  await runMoneyCore(db, () => settleResumeCore({ match: fresh, bag: resumeBag }));
  if (resumeBag.paidCount === 0) return false;
  await flushSettleFx(db, resumeBag);
  if (ctx) ctx.invalidateQueries();
  return true;
}

/** Draw payout steps for a snapshot match, shared by
 *  settleDrawMatchCore (withFee = true) and the draw RESUME core
 *  (withFee = false). Participant rows are stamped state "paid" with
 *  payoutAmount = share — deliberately NOT a new state value: the
 *  receivedFromMatch fallback, the recent-winners team branch and the
 *  client's per-player payout line all key on "paid", and draw payees
 *  DID receive a payout. */
function* yieldDrawTeamPayout(args: {
  match: MatchRow;
  parts: ParticipantRow[];
  withFee: boolean;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const fee = match.feeAmount;
  const payees = args.parts.filter((pt) => pt.state === "locked");
  const pot = match.stake * payees.length;
  const share = payees.length > 0 ? Math.floor((pot - fee) / payees.length) : 0;
  const remainder = pot - fee - share * payees.length;
  for (const pt of payees) {
    const p = yield* yieldPlayerRow(pt.playerId);
    const flipped: any[] = yield (h: any) =>
      h
        .update(schema.matchParticipants)
        .set({ state: "paid", payoutAmount: share })
        .where(
          and(
            eq(schema.matchParticipants.id, pt.id),
            eq(schema.matchParticipants.state, "locked"),
          ),
        )
        .returning({ id: schema.matchParticipants.id });
    if (flipped.length === 0) continue;
    bag.paidCount++;
    if (!p) continue;
    const credited: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({
          balance: sql`${schema.players.balance} + ${share}`,
          lockedCoins: unlockCoinsSql(pt.stake),
        })
        .where(eq(schema.players.id, pt.playerId))
        .returning({ balance: schema.players.balance });
    yield* yieldTxn({
      playerId: pt.playerId,
      type: "payout",
      amount: share,
      balanceAfter: (credited[0]?.balance as number | undefined) ?? null,
      note: `Match ${match.code} draw — သရေ share (pot ${pot} − fee ${fee}) ÷ ${payees.length}`,
      matchId: match.id,
    });
    bag.fx.push({
      kind: "notify",
      args: {
        playerId: pt.playerId,
        type: "result",
        title: "Match သရေ ဖြစ်ပါတယ် 🤝",
        body: `${match.code} — သရေ ဖြစ်လို့ သင့်ဝေစု ${share} coins ရရှိပါတယ်။`,
        matchId: match.id,
      },
    });
  }
  if (args.withFee) {
    yield* yieldTxn({
      playerId: null,
      type: "platform_fee",
      amount: fee + remainder,
      note: `Platform fee from ${match.code} (${match.feeLabel}) — draw${remainder > 0 ? ` + split remainder ${remainder}` : ""}`,
      matchId: match.id,
    });
  }
}

/** Draw payout steps for a two-player match, shared by
 *  settleDrawMatchCore (withFee = true) and the draw RESUME core
 *  (withFee = false, resumeGuard = true: skip a player who already
 *  has a payout ledger row for this match — a 1v1 match has no
 *  participant rows to guard on). */
function* yieldDrawOneVOnePayout(args: {
  match: MatchRow;
  withFee: boolean;
  resumeGuard: boolean;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const fee = match.feeAmount;
  const pot = match.stake * 2;
  const share = Math.floor((pot - fee) / 2);
  const remainder = pot - fee - share * 2;
  for (const pid of [match.playerAId, match.playerBId]) {
    if (args.resumeGuard) {
      const existing: any[] = yield (h: any) =>
        h
          .select({ id: schema.transactions.id })
          .from(schema.transactions)
          .where(
            and(
              eq(schema.transactions.type, "payout"),
              eq(schema.transactions.matchId, match.id),
              eq(schema.transactions.playerId, pid),
            ),
          )
          .limit(1);
      if (existing.length > 0) continue;
    }
    const p = yield* yieldPlayerRow(pid);
    if (!p) continue;
    const credited: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({
          balance: sql`${schema.players.balance} + ${share}`,
          lockedCoins: unlockCoinsSql(match.stake),
        })
        .where(eq(schema.players.id, pid))
        .returning({ balance: schema.players.balance });
    bag.paidCount++;
    yield* yieldTxn({
      playerId: pid,
      type: "payout",
      amount: share,
      balanceAfter: (credited[0]?.balance as number | undefined) ?? null,
      note: `Match ${match.code} draw — သရေ share (pot ${pot} − fee ${fee}) ÷ 2`,
      matchId: match.id,
    });
    bag.fx.push({
      kind: "notify",
      args: {
        playerId: pid,
        type: "result",
        title: "Match သရေ ဖြစ်ပါတယ် 🤝",
        body: `${match.code} — သရေ ဖြစ်လို့ သင့်ဝေစု ${share} coins ရရှိပါတယ်။`,
        matchId: match.id,
      },
    });
  }
  if (args.withFee) {
    yield* yieldTxn({
      playerId: null,
      type: "platform_fee",
      amount: fee + remainder,
      note: `Platform fee from ${match.code} (${match.feeLabel}) — draw${remainder > 0 ? ` + split remainder ${remainder}` : ""}`,
      matchId: match.id,
    });
  }
}

function* settleDrawMatchCore(args: {
  match: MatchRow;
  cashbackPct: number;
  bag: SettleBag;
}): MoneyGen<MoneyCoreResult> {
  const { match, bag } = args;
  // CLAIM FIRST, exactly like settleMatch: atomically flip to
  // "completed" with winnerId NULL and finishReason "draw" from the
  // same non-terminal states; the race loser is a clean no-op.
  const claimed: any[] = yield (h: any) =>
    h
      .update(schema.matches)
      .set({ status: "completed", winnerId: null, completedAt: new Date(), finishReason: "draw" })
      .where(
        and(
          eq(schema.matches.id, match.id),
          inArray(schema.matches.status, ["ready_check", "live", "result_pending", "disputed"]),
        ),
      )
      .returning({ id: schema.matches.id });
  if (claimed.length === 0) return { kind: "lost" };
  yield* yieldBumpCompleted();

  // The pot minus the platform fee is split EQUALLY among ALL
  // participants (both sides) — every player gets the same share, the
  // indivisible remainder joins the platform fee take, and nobody's
  // win/loss record moves.
  const snapParts = yield* yieldParticipants(match.id);
  if (match.teamSize > 1 && snapParts.length > 0) {
    yield* yieldDrawTeamPayout({ match, parts: snapParts, withFee: true, bag });
  } else {
    yield* yieldDrawOneVOnePayout({ match, withFee: true, resumeGuard: false, bag });
  }
  // No referral commissions on a draw — cancel every pending row,
  // mirroring the team branch's leftover cancellation.
  yield* yieldCancelPendingReferrals(match.id);
  // Feature batch: a draw still charges the fee, so Cashback Points
  // are awarded here too — equal split among all participants (no
  // winner side on a draw).
  yield* yieldCashbackDraw({
    match,
    participantIds:
      snapParts.length > 0
        ? snapParts.map((pt) => pt.playerId)
        : [match.playerAId, match.playerBId],
    pct: args.cashbackPct,
    bag,
  });
  return { kind: "done", nb: null };
}

/** RESUME core for settleDrawMatch: the match is already "completed"
 *  as a draw — pay only the shares an interrupted draw settlement
 *  left behind. No claim, no counter bump, no platform fee, no
 *  referral handling, no cashback. */
function* drawResumeCore(args: {
  match: MatchRow;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const parts = yield* yieldParticipants(match.id);
  if (match.teamSize > 1 && parts.length > 0) {
    yield* yieldDrawTeamPayout({ match, parts, withFee: false, bag });
  } else {
    yield* yieldDrawOneVOnePayout({ match, withFee: false, resumeGuard: true, bag });
  }
}

/** Draw settlement (dispute outcome): the pot minus the platform fee is
 *  split EQUALLY among ALL participants (both sides) — every player gets
 *  the same share, the indivisible remainder joins the platform fee take,
 *  and nobody's win/loss record moves. Runs as a money core
 *  (settleDrawMatchCore) — claim + payout + ledger commit or roll back
 *  together; see the Batch 46 block above. */
async function settleDrawMatch(
  ctx: Ctx | null,
  db: Db,
  match: typeof schema.matches.$inferSelect,
): Promise<boolean> {
  // Cashback settings are read BEFORE the core and passed in.
  const s = await getSettingsMap(db);
  const bag = newSettleBag();
  const res = await runMoneyCore(db, () =>
    settleDrawMatchCore({
      match,
      cashbackPct: numSetting(s, "cashback_percent", 10),
      bag,
    }),
  );
  if (res.kind === "done") {
    await flushSettleFx(db, bag);
    if (ctx) ctx.invalidateQueries();
    return true;
  }
  if (res.kind !== "lost") return false;
  // RESUME: already completed AS A DRAW — finish the shares an
  // interrupted draw settlement left unpaid.
  const fresh = await getMatchRow(db, match.id);
  if (!fresh || fresh.status !== "completed" || fresh.finishReason !== "draw")
    return false;
  const resumeBag = newSettleBag();
  await runMoneyCore(db, () => drawResumeCore({ match: fresh, bag: resumeBag }));
  if (resumeBag.paidCount === 0) return false;
  await flushSettleFx(db, resumeBag);
  if (ctx) ctx.invalidateQueries();
  return true;
}

/** Refund EVERY still-locked participant of a snapshot match, as a
 *  core generator (the generator form of refundAllParticipants):
 *  guarded flip to "refunded", balance +stake, locked −stake, refund
 *  ledger row — and cancel the match's pending referral rows. Only
 *  state="locked" rows are refunded, so money never moves twice for
 *  one participant; that is also what makes this core its own resume.
 *  `skipNotify` players (e.g. the kicked leader) get their own
 *  message from the caller. */
function* refundAllParticipantsCore(args: {
  match: MatchRow;
  reason: string;
  skipNotify: number[];
  parts?: ParticipantRow[];
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const parts = args.parts ?? (yield* yieldParticipants(match.id));
  for (const pt of parts) {
    if (pt.state !== "locked") continue;
    const p = yield* yieldPlayerRow(pt.playerId);
    const flipped: any[] = yield (h: any) =>
      h
        .update(schema.matchParticipants)
        .set({ state: "refunded" })
        .where(
          and(
            eq(schema.matchParticipants.id, pt.id),
            eq(schema.matchParticipants.state, "locked"),
          ),
        )
        .returning({ id: schema.matchParticipants.id });
    if (flipped.length === 0) continue;
    bag.paidCount++;
    if (!p) continue;
    const credited: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({
          balance: sql`${schema.players.balance} + ${pt.stake}`,
          lockedCoins: unlockCoinsSql(pt.stake),
        })
        .where(eq(schema.players.id, pt.playerId))
        .returning({ balance: schema.players.balance });
    yield* yieldTxn({
      playerId: pt.playerId,
      type: "refund",
      amount: pt.stake,
      balanceAfter: (credited[0]?.balance as number | undefined) ?? null,
      note: `${args.reason} — ${match.code}`,
      matchId: match.id,
    });
    if (!args.skipNotify.includes(pt.playerId)) {
      bag.fx.push({
        kind: "notify",
        args: {
          playerId: pt.playerId,
          type: "match",
          title: "Match cancel ဖြစ်သွားပါတယ်",
          body: `${match.code} — ${pt.stake} coins ပြန်အမ်းပြီးပါပြီ။`,
          matchId: match.id,
        },
      });
    }
  }
  yield* yieldCancelPendingReferrals(match.id);
}

/** Two-player refund steps (pre-snapshot matches), shared by
 *  refundMatchCore and the refund RESUME core. resumeGuard: skip a
 *  player who already has a refund ledger row for this match. */
function* yieldRefundOneVOne(args: {
  match: MatchRow;
  reason: string;
  resumeGuard: boolean;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  for (const pid of [match.playerAId, match.playerBId]) {
    if (args.resumeGuard) {
      const existing: any[] = yield (h: any) =>
        h
          .select({ id: schema.transactions.id })
          .from(schema.transactions)
          .where(
            and(
              eq(schema.transactions.type, "refund"),
              eq(schema.transactions.matchId, match.id),
              eq(schema.transactions.playerId, pid),
            ),
          )
          .limit(1);
      if (existing.length > 0) continue;
    }
    const p = yield* yieldPlayerRow(pid);
    if (!p) continue;
    const credited: any[] = yield (h: any) =>
      h
        .update(schema.players)
        .set({
          balance: sql`${schema.players.balance} + ${match.stake}`,
          lockedCoins: unlockCoinsSql(match.stake),
        })
        .where(eq(schema.players.id, pid))
        .returning({ balance: schema.players.balance });
    bag.paidCount++;
    yield* yieldTxn({
      playerId: pid,
      type: "refund",
      amount: match.stake,
      balanceAfter: (credited[0]?.balance as number | undefined) ?? null,
      note: `${args.reason} — ${match.code}`,
      matchId: match.id,
    });
    bag.fx.push({
      kind: "notify",
      args: {
        playerId: pid,
        type: "match",
        title: "Match cancel ဖြစ်သွားပါတယ်",
        body: `${match.code} — ${match.stake} coins ပြန်အမ်းပြီးပါပြီ။`,
        matchId: match.id,
      },
    });
  }
}

function* refundMatchCore(args: {
  match: MatchRow;
  reason: string;
  bag: SettleBag;
}): MoneyGen<MoneyCoreResult> {
  const { match, bag } = args;
  // CLAIM FIRST, same discipline as settleMatch: atomically flip to
  // "cancelled" from a non-terminal state before refunding anyone. The
  // race loser no-ops — a match yields exactly one payout OR one refund.
  const claimed: any[] = yield (h: any) =>
    h
      .update(schema.matches)
      .set({ status: "cancelled" })
      .where(
        and(
          eq(schema.matches.id, match.id),
          inArray(schema.matches.status, ["ready_check", "live", "result_pending", "disputed"]),
        ),
      )
      .returning({ id: schema.matches.id });
  if (claimed.length === 0) return { kind: "lost" };
  // TEAM BRANCH (Batch 8): a snapshot match refunds EVERY participant's
  // own lock — not just the two leaders. Pre-change matches (no
  // snapshot) fall through to the original two-player refund below.
  const refundParts = yield* yieldParticipants(match.id);
  if (refundParts.length > 0) {
    yield* refundAllParticipantsCore({
      match,
      reason: args.reason,
      skipNotify: [],
      parts: refundParts,
      bag,
    });
    return { kind: "done", nb: null };
  }
  yield* yieldRefundOneVOne({ match, reason: args.reason, resumeGuard: false, bag });
  yield* yieldCancelPendingReferrals(match.id);
  // (status was already set to "cancelled" by the claim above.)
  return { kind: "done", nb: null };
}

/** RESUME core for refundMatch: the match is already "cancelled" —
 *  refund only what an interrupted refund left behind.
 *  refundAllParticipantsCore is already locked-row-guarded, so for
 *  snapshot matches it IS the resume. */
function* refundResumeCore(args: {
  match: MatchRow;
  reason: string;
  bag: SettleBag;
}): MoneyGen<void> {
  const { match, bag } = args;
  const parts = yield* yieldParticipants(match.id);
  if (parts.length > 0) {
    yield* refundAllParticipantsCore({
      match,
      reason: args.reason,
      skipNotify: [],
      parts,
      bag,
    });
    return;
  }
  yield* yieldRefundOneVOne({ match, reason: args.reason, resumeGuard: true, bag });
  yield* yieldCancelPendingReferrals(match.id);
}

async function refundMatch(
  db: Db,
  match: typeof schema.matches.$inferSelect,
  reason: string,
): Promise<boolean> {
  const bag = newSettleBag();
  const res = await runMoneyCore(db, () => refundMatchCore({ match, reason, bag }));
  if (res.kind === "done") {
    await flushSettleFx(db, bag);
    return true;
  }
  if (res.kind !== "lost") return false;
  // RESUME: already cancelled — refund whoever an interrupted refund
  // left locked / unrefunded.
  const fresh = await getMatchRow(db, match.id);
  if (!fresh || fresh.status !== "cancelled") return false;
  const resumeBag = newSettleBag();
  await runMoneyCore(db, () =>
    refundResumeCore({ match: fresh, reason, bag: resumeBag }),
  );
  if (resumeBag.paidCount === 0) return false;
  await flushSettleFx(db, resumeBag);
  return true;
}

/** Batch 21 (B): dispute resolution core — the post-gate logic of the
 *  resolveDispute action, shared verbatim with the Telegram dsp
 *  callback. Callers own their gates (the action: role + confirm +
 *  PIN; the callback: host secret + configured chat id). A match that
 *  is no longer disputed returns !ok with ZERO money movement, so a
 *  second tap / double delivery can never settle or refund twice —
 *  settleMatch / refundMatch are themselves claim-guarded as well. */
type DisputePenalty = {
  playerId: number;
  fine: number;
  ban: boolean;
  /** Feature batch: also record one strike against the penalized
   *  player (3 active strikes = automatic perm ban + forfeiture). */
  strike?: boolean;
};

async function resolveDisputeInternal(
  ctx: Ctx | null,
  db: Db,
  matchId: number,
  winnerId: number,
  actorName: string,
  penalty?: DisputePenalty | null,
): Promise<{ ok: boolean; error: string }> {
  const rows = await db
    .select()
    .from(schema.matches)
    .where(eq(schema.matches.id, matchId))
    .limit(1);
  const m = rows[0];
  if (!m || m.status !== "disputed")
    return { ok: false, error: "Dispute match မဟုတ်ပါ" };
  const hasPenalty = !!penalty && (penalty.fine > 0 || penalty.ban || !!penalty.strike || penalty.playerId !== 0);
  if (hasPenalty) {
    // Penalty rides ONLY on a win award to side A or B — never on a
    // refund (winnerId 0) or a draw (winnerId −1). Validated BEFORE any
    // settlement so a rejected penalty moves no money at all.
    if (winnerId !== m.playerAId && winnerId !== m.playerBId)
      return { ok: false, error: "Penalty ကို အနိုင်ပေးတဲ့ အခါမှသာ ထည့်လို့ ရပါတယ် (refund/draw မှာ မရပါ)" };
    if (!penalty || penalty.playerId === 0)
      return { ok: false, error: "Penalty player ရွေးပါ" };
    if (penalty.fine < 0 || !Number.isFinite(penalty.fine))
      return { ok: false, error: "Fine ပမာဏ မမှန်ပါ" };
    const parts = await participantsFor(db, m.id);
    const isParticipant =
      penalty.playerId === m.playerAId ||
      penalty.playerId === m.playerBId ||
      parts.some((pt) => pt.playerId === penalty.playerId);
    if (!isParticipant)
      return { ok: false, error: "Penalty player က match ထဲမှာ ပါဝင်သူ ဖြစ်ရပါမယ်" };
    const targetPre = await getPlayer(db, penalty.playerId);
    if (!targetPre) return { ok: false, error: "Penalty player မတွေ့ပါ" };
    // Hard guard (same as adminPlayerAction): the fixed Owner account
    // can never be fined/banned through a dispute — reject the WHOLE
    // resolve before settling, so nothing moves.
    if (isFixedAdminEmail(targetPre.email))
      return { ok: false, error: "Fixed Owner အကောင့်ကို ပြင်/ ban လို့ မရပါ" };
  }
  let settled = false;
  if (winnerId === 0) {
    await refundMatch(db, m, "Dispute — admin refund");
  } else if (winnerId === -1) {
    await settleDrawMatch(ctx, db, m);
  } else {
    if (winnerId !== m.playerAId && winnerId !== m.playerBId)
      return { ok: false, error: "Winner က match ထဲက player ဖြစ်ရပါမယ်" };
    settled = await settleMatch(ctx, db, m, winnerId);
  }
  // Penalty applies ONLY when the win settle actually happened. The
  // not-disputed early return above already makes a replayed resolve a
  // no-op, and the penalty stays strictly behind it (and behind the
  // settle claim), so a penalty can never land twice or on its own.
  let penaltyNote = "";
  if (hasPenalty && settled && penalty) {
    const target = await getPlayer(db, penalty.playerId);
    if (target) {
      let applied = 0;
      if (penalty.fine > 0) {
        // Race-safe guarded debit (placeReportHold pattern): cap at the
        // target's CURRENT post-settlement balance and debit only while
        // the balance still covers the amount — never negative.
        const want = Math.min(Math.floor(penalty.fine), Math.max(0, target.balance));
        if (want > 0) {
          const r = await db
            .update(schema.players)
            .set({ balance: sql`${schema.players.balance} - ${want}` })
            .where(
              and(
                eq(schema.players.id, target.id),
                gte(schema.players.balance, want),
              ),
            )
            .returning({ balance: schema.players.balance });
          if (r[0]) {
            applied = want;
            await addTxn(db, {
              playerId: target.id,
              type: "admin_adjust",
              amount: -applied,
              balanceAfter: r[0].balance,
              note: `Dispute penalty — Match ${m.code}`,
              matchId: m.id,
            });
          }
        }
      }
      if (penalty.ban) {
        await db
          .update(schema.players)
          .set({ status: "perm_banned" })
          .where(eq(schema.players.id, target.id));
      }
      // Feature batch: the optional strike rides the same win-award
      // penalty — addStrike notifies the player with their count and
      // auto-bans + forfeits at the limit.
      let strikeCount = 0;
      if (penalty.strike) {
        strikeCount = await addStrike(db, target, "dispute", `Match ${m.code} dispute penalty`);
      }
      if (applied > 0 || penalty.ban) {
        await notify(db, {
          playerId: target.id,
          type: "penalty",
          title: "Dispute ပြစ်ဒဏ် ⚖️",
          body:
            `Match ${m.code} dispute ဆုံးဖြတ်ချက်အရ ` +
            [
              applied > 0 ? `🪙 ${applied} coin ဒဏ်ငွေ ဖြတ်ထားပါတယ်` : "",
              penalty.ban ? "အကောင့်ကို အပြီးတိုင် ပိတ်ထားပါတယ်" : "",
            ].filter(Boolean).join(" • ") +
            ` (Dispute penalty for match ${m.code}.)`,
          matchId: m.id,
        });
      }
      penaltyNote = ` — penalty: ${target.name} (#${target.id}) fine ${applied}${penalty.ban ? " + perm_ban" : ""}${strikeCount > 0 ? ` + strike ${strikeCount}/${STRIKE_LIMIT}` : ""}`;
    }
  }
  await logAct(
    db,
    actorName,
    `Dispute ${m.code} resolved (winner: ${winnerId === -1 ? "draw" : winnerId || "refund"})${penaltyNote}`,
  );
  return { ok: true, error: "" };
}

/** Batch 21 (B): inline resolve keyboard for a dispute in Telegram.
 *  callback_data format: "dsp:<matchId>:<winnerId>" — ids only; the
 *  names ride in the button text (truncated to keep buttons sane). */
function disputeKeyboard(matchId: number, aId: number, bId: number, aName: string, bName: string) {
  const short = (n: string) => (n.length > 20 ? `${n.slice(0, 20)}…` : n);
  return {
    inline_keyboard: [
      [{ text: `🏆 ${short(aName)} အနိုင်`, callback_data: `dsp:${matchId}:${aId}` }],
      [{ text: `🏆 ${short(bName)} အနိုင်`, callback_data: `dsp:${matchId}:${bId}` }],
      [{ text: "🤝 Draw — 50/50 ခွဲပေး", callback_data: `dsp:${matchId}:-1` }],
      [{ text: "↩️ နှစ်ဖက်စလုံး ပြန်အမ်း", callback_data: `dsp:${matchId}:0` }],
    ],
  };
}

/** Feature batch: the result-flow dispute filings of one match, with
 *  filer identity + screenshot URLs resolved. Callers own the privacy
 *  gate (participants / staff only) — this helper does no gating. */
async function disputesForMatch(
  ctx: Ctx,
  db: Db,
  matchId: number,
): Promise<{ id: number; filer_id: number; filer_name: string; side: string; reason: string; evidence_urls: string[]; created_at: string }[]> {
  const rows = await db
    .select()
    .from(schema.matchDisputes)
    .where(eq(schema.matchDisputes.matchId, matchId))
    .orderBy(schema.matchDisputes.id);
  const out = [];
  for (const d of rows) {
    const filer = await getPlayer(db, d.filerId);
    let keys: string[] = [];
    try {
      const parsed = JSON.parse(d.evidenceKeys) as unknown;
      if (Array.isArray(parsed)) keys = parsed.filter((k): k is string => typeof k === "string");
    } catch { /* stored JSON is server-written; a bad row yields no urls */ }
    const urls: string[] = [];
    for (const k of keys) {
      try {
        urls.push(await ctx.blobs.getUrl(k));
      } catch {
        urls.push(k);
      }
    }
    out.push({
      id: d.id,
      filer_id: d.filerId,
      filer_name: filer?.name ?? `#${d.filerId}`,
      side: d.side,
      reason: d.reason,
      evidence_urls: urls,
      created_at: iso(d.createdAt) ?? "",
    });
  }
  return out;
}

/** English label mirrors of the client's ARENAS / heroRuleLabel maps
 *  (client/src/App.tsx) — used ONLY for the Telegram dispute summary,
 *  which is an admin-facing English descriptor. Keep in step with the
 *  client maps: arena en labels 1v1→"1v1 Room", classic→"Classic",
 *  brawl→"Brawl"; hero rules render exactly as heroRuleLabel does in
 *  English, including "Same Hero: <name>" for "same:<name>" and ""
 *  (no label) for the removed "open" rule. */
const ARENA_EN: Record<string, string> = { "1v1": "1v1 Room", classic: "Classic", brawl: "Brawl" };
const HERO_RULE_EN: Record<string, string> = {
  fighter: "Fighter only",
  assassin: "Assassin only",
  mage: "Mage only",
  marksman: "Marksman only",
  same: "Same Hero",
  any: "Any Hero",
  discuss: "💬 Chatbox မှာ ဆွေးနွေးမည်",
  tank: "Tank only",
  support: "Support only",
  random: "Random Hero",
  same_hero: "Same Hero",
  no_duplicate: "No Duplicate Hero",
};
function heroRuleEn(id: string): string {
  if (id === "open") return "";
  if (id.startsWith("same:")) {
    const name = id.slice(5).trim();
    return name ? `Same Hero: ${name}` : "Same Hero";
  }
  return HERO_RULE_EN[id] ?? id;
}
function matchDescriptorEn(m: { teamSize: number; arena: string; heroRule: string }): string {
  const size = m.teamSize === 1 ? "1v1" : `${m.teamSize}vs${m.teamSize}`;
  return [size, ARENA_EN[m.arena] ?? m.arena, heroRuleEn(m.heroRule)].filter(Boolean).join(" · ");
}

/** Batch 21 (B): best-effort Telegram dispatch for a NEW dispute —
 *  summary + resolve buttons first, then each side's evidence photo.
 *  Every send is individually fail-soft; a Telegram failure can never
 *  affect the dispute flow. Silent when Telegram is not configured. */
async function notifyTelegramDispute(ctx: Ctx, db: Db, m: MatchRow): Promise<void> {
  try {
    const s = await getSettingsMap(db);
    if (!telegramConfigured(s)) return;
    const pa = await getPlayer(db, m.playerAId);
    const pb = await getPlayer(db, m.playerBId);
    const aName = pa?.name ?? `#${m.playerAId}`;
    const bName = pb?.name ?? `#${m.playerBId}`;
    const pot = payoutCalc(m.stake, m.teamSize, m.feeAmount).pot;
    const text =
      `⚠️ Dispute အသစ် — Match ${m.code} (#${m.id})\n` +
      `${matchDescriptorEn(m)}\n` +
      `Stake 🪙 ${m.stake} • Pot 🪙 ${pot} • Fee 🪙 ${m.feeAmount}\n` +
      `${aName} (${pa?.gameName ?? ""}): ${m.aResult}\n` +
      `${bName} (${pb?.gameName ?? ""}): ${m.bResult}`;
    try {
      await telegramSend(s, text, disputeKeyboard(m.id, m.playerAId, m.playerBId, aName, bName));
    } catch { /* summary send is best-effort */ }
    const sides = [
      { key: m.aEvidence, name: aName, result: m.aResult },
      { key: m.bEvidence, name: bName, result: m.bResult },
    ];
    for (const side of sides) {
      if (!side.key) continue;
      try {
        const bytes = await blobBytes(ctx, side.key);
        if (bytes) await telegramSendPhoto(s, bytes, `${side.name} — evidence (${side.result})`);
      } catch { /* each photo is best-effort */ }
    }
  } catch { /* dispatch is best-effort by design */ }
}

const matchShape = z.object({
  id: z.number(),
  code: z.string(),
  challenge_id: z.number(),
  arena: z.string(),
  team_size: z.number(),
  hero_rule: z.string(),
  custom_rules: z.string(),
  stake: z.number(),
  fee_amount: z.number(),
  fee_label: z.string(),
  fee_breakdown: z.string(),
  pot: z.number(),
  payout_preview: z.number(),
  status: z.string(),
  a_ready: z.boolean(),
  b_ready: z.boolean(),
  ready_deadline: z.string(),
  // Batch 27 (Job 6): forfeit countdown basis. first_ready_at is null
  // before anyone readies; finish_reason is "" except "forfeit_ready".
  first_ready_at: z.string().nullable(),
  finish_reason: z.string(),
  completed_at: z.string().nullable(),
  started_at: z.string().nullable(),
  a_result: z.string(),
  b_result: z.string(),
  first_result_at: z.string().nullable(),
  second_result_deadline: z.string().nullable(),
  a_hero: z.string(),
  b_hero: z.string(),
  banned_heroes: z.string(),
  team_gate_required: z.boolean(),
  team_a_ready: z.boolean(),
  team_b_ready: z.boolean(),
  team_a_fill: z.number(),
  team_b_fill: z.number(),
  per_winner_share: z.number(),
  participants: z.array(
    z.object({
      player_id: z.number(),
      side: z.string(),
      stake: z.number(),
      ready: z.boolean(),
      state: z.string(),
      payout_amount: z.number(),
    }),
  ),
  team_a_roster: z.array(z.object({ player: playerShape, ready: z.boolean() })),
  team_b_roster: z.array(z.object({ player: playerShape, ready: z.boolean() })),
  a_evidence_url: z.string(),
  b_evidence_url: z.string(),
  winner_id: z.number().nullable(),
  created_at: z.string(),
  player_a: playerShape,
  player_b: playerShape,
});

/** Feature batch: one result-flow dispute filing (match_disputes row)
 *  as shipped to participants (getMatch) and staff (listDisputes). */
const disputeFilingShape = z.object({
  id: z.number(),
  filer_id: z.number(),
  filer_name: z.string(),
  side: z.string(),
  reason: z.string(),
  evidence_urls: z.array(z.string()),
  created_at: z.string(),
});

type MatchRow = typeof schema.matches.$inferSelect;

async function matchOut(
  ctx: Ctx,
  db: Db,
  m: MatchRow,
  viewerId: number | null = null,
  // Evidence screenshots are PRIVATE: their blob URLs are handed out only
  // when priv is true (match participants and staff). Spectator surfaces
  // (public live lists) always get empty evidence fields.
  priv = false,
) {
  const a = await getPlayer(db, m.playerAId);
  const b = await getPlayer(db, m.playerBId);
  const evUrl = async (key: string) => {
    if (!key) return "";
    if (key.startsWith("evidence/")) {
      try {
        return await ctx.blobs.getUrl(key);
      } catch {
        return "";
      }
    }
    return key;
  };
  const fallback = (id: number): PlayerRow => ({
    id,
    name: "Unknown",
    mlbbId: "",
    serverId: "",
    gameName: "",
    gameNameLocked: 0,
    rank: "",
    avatarColor: "#475569",
    avatarBlobKey: "",
    role: "player",
    status: "active",
    balance: 0,
    lockedCoins: 0,
    heldCoins: 0,
    minKeepBalance: null,
    points: 0,
    wins: 0,
    losses: 0,
    winStreak: 0,
    bestStreak: 0,
    reputation: 0,
    badges: "",
    referralCode: "",
    referredById: null,
    googleSub: "",
    email: "",
    totpSecret: "",
    totpEnabled: 0,
    adminPinHash: "",
    suspicious: 0,
    suspiciousReason: "",
    mlbbVerified: 0,
    mlbbVerifiedAt: null,
    mlbbFlaggedAt: null,
    registerIp: "",
    rulesAck: 0,
    gmailWarnAt: null,
    // Unknown/deleted player placeholder is never "online".
    lastSeenAt: new Date(0),
    createdAt: new Date(),
  });
  // Batch 8: with a participant snapshot the pot is stake × every
  // staking participant and the payout preview is the PER-MEMBER winning
  // share (shared calculator). Without a snapshot (1v1 or pre-change
  // in-flight team match) the old two-player figures stand byte-for-byte.
  const snap = await participantsFor(db, m.id);
  const hasSnap = snap.length > 0;
  const calc = payoutCalc(m.stake, m.teamSize, m.feeAmount);
  const potOut = hasSnap ? m.stake * snap.length : m.stake * 2;
  const snapSide = (side: "A" | "B") => snap.filter((pt) => pt.side === side);
  const snapReady = (side: "A" | "B") => {
    const rows = snapSide(side);
    return rows.length > 0 && rows.every((pt) => pt.ready === 1);
  };
  const snapFill = (side: "A" | "B") =>
    snapSide(side).filter((pt) => pt.ready === 1).length;
  const snapRoster = async (side: "A" | "B") => {
    const out = [];
    for (const pt of snapSide(side)) {
      const p = await getPlayer(db, pt.playerId);
      if (p) out.push({ player: await playerPublicOutAsync(ctx, p, viewerId), ready: pt.ready === 1 });
    }
    return out;
  };
  return {
    id: m.id,
    code: m.code,
    challenge_id: m.challengeId,
    arena: m.arena,
    team_size: m.teamSize,
    hero_rule: m.heroRule,
    custom_rules: m.customRules,
    stake: m.stake,
    fee_amount: m.feeAmount,
    fee_label: m.feeLabel,
    fee_breakdown: m.feeBreakdown ?? "",
    pot: potOut,
    payout_preview: hasSnap ? calc.share : m.stake * 2 - m.feeAmount,
    per_winner_share: hasSnap ? calc.share : m.stake * 2 - m.feeAmount,
    participants: snap.map((pt) => ({
      player_id: pt.playerId,
      side: pt.side,
      stake: pt.stake,
      ready: pt.ready === 1,
      state: pt.state,
      payout_amount: pt.payoutAmount,
    })),
    status: m.status,
    a_ready: m.aReady === 1,
    b_ready: m.bReady === 1,
    // Batch 27 (Job 6): once first_ready_at is stamped, ready_deadline is
    // the FORFEIT countdown deadline (first_ready_at + ready_timeout_min,
    // read live from settings); before that it stays the legacy
    // ready-check deadline, so every existing consumer is unchanged.
    ready_deadline: m.firstReadyAt
      ? new Date(m.firstReadyAt.getTime() + numSetting(await getSettingsMap(db), "ready_timeout_min", 3) * 60 * 1000).toISOString()
      : m.readyDeadline.toISOString(),
    first_ready_at: iso(m.firstReadyAt),
    finish_reason: m.finishReason ?? "",
    completed_at: iso(m.completedAt),
    started_at: iso(m.startedAt),
    a_result: m.aResult,
    b_result: m.bResult,
    first_result_at: iso(m.firstResultAt),
    second_result_deadline: m.firstResultAt
      ? new Date(m.firstResultAt.getTime() + SECOND_RESULT_MS).toISOString()
      : null,
    a_hero: m.aHero,
    b_hero: m.bHero,
    banned_heroes: m.bannedHeroes,
    team_gate_required: m.teamSize > 1,
    // Snapshot matches read gate/fill/roster from the FROZEN participant
    // rows (Batch 8); pre-change matches keep reading the live teams.
    team_a_ready: hasSnap ? snapReady("A") : await teamGateFor(db, m.playerAId, m.teamSize),
    team_b_ready: hasSnap ? snapReady("B") : await teamGateFor(db, m.playerBId, m.teamSize),
    team_a_fill: hasSnap ? snapFill("A") : await teamFillFor(db, m.playerAId, m.teamSize),
    team_b_fill: hasSnap ? snapFill("B") : await teamFillFor(db, m.playerBId, m.teamSize),
    team_a_roster: hasSnap
      ? await snapRoster("A")
      : await (async () => {
          const out = [];
          for (const e of await teamRosterFor(db, m.playerAId, m.teamSize))
            out.push({ player: await playerPublicOutAsync(ctx, e.player, viewerId), ready: e.ready });
          return out;
        })(),
    team_b_roster: hasSnap
      ? await snapRoster("B")
      : await (async () => {
          const out = [];
          for (const e of await teamRosterFor(db, m.playerBId, m.teamSize))
            out.push({ player: await playerPublicOutAsync(ctx, e.player, viewerId), ready: e.ready });
          return out;
        })(),
    a_evidence_url: priv ? await evUrl(m.aEvidence) : "",
    b_evidence_url: priv ? await evUrl(m.bEvidence) : "",
    winner_id: m.winnerId ?? null,
    created_at: iso(m.createdAt) ?? "",
    player_a: await playerPublicOutAsync(ctx, a ?? fallback(m.playerAId), viewerId),
    player_b: await playerPublicOutAsync(ctx, b ?? fallback(m.playerBId), viewerId),
  };
}

/** base64(HMAC-SHA1(secret, message)) — the coturn REST / time-limited
 *  credential signature (M1). Uses WebCrypto like pinHash above. */
async function hmacSha1Base64(secret: string, message: string): Promise<string> {
  const subtle = crypto.subtle as unknown as {
    importKey: (f: string, d: unknown, a: unknown, e: boolean, u: string[]) => Promise<CryptoKey>;
    sign: (a: unknown, k: CryptoKey, d: unknown) => Promise<ArrayBuffer>;
  };
  const enc = new TextEncoder();
  const key = await subtle.importKey(
    "raw",
    enc.encode(secret),
    { name: "HMAC", hash: "SHA-1" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await subtle.sign("HMAC", key, enc.encode(message)));
  let bin = "";
  for (const b of sig) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** ICE servers for voice: public STUN for everyone; the admin-configured
 *  TURN relay ONLY for match participants/staff (priv) — TURN is what lets
 *  two phones behind symmetric/carrier-grade NAT actually connect, and its
 *  credential is handed out only to the two players in the room.
 *  M1 (2026-12-08): when the OWNER_ONLY `turn_rest_secret` setting exists,
 *  priv callers get a TIME-LIMITED credential instead of the shared static
 *  one — username `<expiryEpoch>:m<matchId>p<playerId>` (expiry = now +
 *  2h), credential = base64(HMAC-SHA1(secret, username)), the coturn
 *  use-auth-secret scheme. When no secret is configured, the static
 *  turn_username / turn_credential pair is used exactly as before — the
 *  static path is kept as a permanent fallback so voice never breaks. */
async function iceServersFor(
  s: Record<string, string>,
  priv: boolean,
  matchId?: number,
  playerId?: number,
) {
  const list: { urls: string[]; username: string; credential: string }[] = [
    {
      urls: [
        "stun:stun.l.google.com:19302",
        "stun:stun1.l.google.com:19302",
        "stun:stun2.l.google.com:19302",
        "stun:stun3.l.google.com:19302",
        "stun:stun4.l.google.com:19302",
      ],
      username: "",
      credential: "",
    },
    { urls: ["stun:stun.cloudflare.com:3478"], username: "", credential: "" },
  ];
  const turnUrl = (s["turn_url"] ?? "").trim();
  if (priv && turnUrl) {
    const restSecret = (s["turn_rest_secret"] ?? "").trim();
    if (restSecret) {
      const expiry = Math.floor(Date.now() / 1000) + 2 * 3600;
      const username = `${expiry}:m${matchId ?? 0}p${playerId ?? 0}`;
      let credential = "";
      try {
        credential = await hmacSha1Base64(restSecret, username);
      } catch { credential = ""; }
      if (credential) {
        list.push({ urls: [turnUrl], username, credential });
        return list;
      }
      // Signing failed (should not happen) — fall through to the static
      // credential rather than handing out a broken one.
    }
    list.push({
      urls: [turnUrl],
      username: (s["turn_username"] ?? "").trim(),
      credential: s["turn_credential"] ?? "",
    });
  }
  return list;
}

const settingsShape = z.object({
  announcement_my: z.string(),
  announcement_en: z.string(),
  banner_title: z.string(),
  banner_subtitle: z.string(),
  fee_1v1_type: z.string(),
  fee_1v1_value: z.string(),
  fee_classic_type: z.string(),
  fee_classic_value: z.string(),
  fee_brawl_type: z.string(),
  fee_brawl_value: z.string(),
  referral_percent: z.number(),
  packages: z.array(z.object({ coins: z.number(), price: z.number() })),
  banned_heroes: z.string(),
  custom_hero_rules: z.string(),
  maintenance: z.boolean(),
  emergency: z.boolean(),
  ready_timeout_min: z.number(),
  result_delay_min: z.number(),
  accent: z.string(),
  rules_version: z.string(),
  telegram_bot: z.string(),
  telegram_configured: z.boolean(),
  turn_url: z.string(),
  turn_configured: z.boolean(),
  telegram_chat_id: z.string(),
  telegram_channel_url: z.string(),
  recovery_enabled: z.boolean(),
  recovery_telegram_username: z.string(),
  google_client_id: z.string(),
  google_enabled: z.boolean(),
  google_setup_state: z.string(),
  google_pending_client_id: z.string(),
  google_setup_by_name: z.string(),
  google_setup_at: z.string(),
  google_effective_client_id: z.string(),
  google_effective_enabled: z.boolean(),
  terms_version: z.string(),
  terms_text: z.string(),
  rules_text: z.string(),
  // Optional: present ONLY in the gated admin payload (adminView). The
  // public/player settings object omits the key entirely so the public
  // payload contains neither the address nor the key name.
  fixed_admin_email: z.string().optional(),
  match_timeout_min: z.number(),
  kpay_phone: z.string(),
  kpay_name: z.string(),
  kpay_qr: z.string(),
  wave_phone: z.string(),
  wave_name: z.string(),
  wave_qr: z.string(),
  coin_rate_kyat: z.number(),
  withdraw_fee_percent: z.number(),
  withdraw_min_coins: z.number(),
  topup_min_coins: z.number(),
  topup_max_coins: z.number(),
  withdraw_max_coins_per_day: z.number(),
  slide_image_1: z.string(),
  slide_image_2: z.string(),
  slide_image_3: z.string(),
  slide_image_4: z.string(),
  slide_image_5: z.string(),
  slide_image_6: z.string(),
  slide_image_7: z.string(),
  slide_image_8: z.string(),
  slide_image_9: z.string(),
  slide_image_10: z.string(),
  // Wizard art slots (Batch 10): URL only — the wizard_art_<slot>_key
  // fields stay server-side, exactly like slide_image_N_key.
  wizard_art_mode_1v1: z.string(),
  wizard_art_mode_classic: z.string(),
  wizard_art_mode_brawl: z.string(),
  wizard_art_role_fighter: z.string(),
  wizard_art_role_assassin: z.string(),
  wizard_art_role_mage: z.string(),
  wizard_art_role_marksman: z.string(),
  // Home art slots (Feature batch): URL only, same treatment.
  home_art_header: z.string(),
  home_art_tile_challenge: z.string(),
  home_art_tile_tournament: z.string(),
  home_art_tile_leaderboard: z.string(),
  home_art_tile_diamond: z.string(),
  home_art_tile_wallet: z.string(),
  home_art_tile_team: z.string(),
  // Page art slots (Batch 31): URL only, same treatment — the other
  // pages' backgrounds + banner, plus the leaderboard board's
  // background image. The _key fields stay server-side.
  page_art_challenge_bg: z.string(),
  page_art_tournament_bg: z.string(),
  page_art_diamond_banner: z.string(),
  page_art_diamond_bg: z.string(),
  page_art_wallet_bg: z.string(),
  page_art_chat_bg: z.string(),
  page_art_leaderboard_bg: z.string(),
  page_art_leaderboard_frame_bg: z.string(),
  // Batch 31: leaderboard board frame color (#rrggbb, or "" = default).
  leaderboard_frame_color: z.string(),
  // Feature batch: Cashback + VIP fee settings (numbers).
  cashback_percent: z.number(),
  cashback_winner_share_percent: z.number(),
  vip_pro_matches: z.number(),
  vip_elite_matches: z.number(),
  vip_basic_rate: z.number(),
  vip_pro_rate: z.number(),
  vip_elite_rate: z.number(),
  // Background music: enabled flag + playlist ({name, url} only — the
  // blob key never ships, like slide_image_N_key).
  bgm_enabled: z.boolean(),
  bgm_tracks: z.array(z.object({ name: z.string(), url: z.string() })),
  preset_rules: z.array(z.string()),
  fixed_rules: z.object({
    classic_1: z.array(z.string()),
    classic_2: z.array(z.string()),
    classic_3: z.array(z.string()),
    classic_4: z.array(z.string()),
    classic_5: z.array(z.string()),
    classic_2_3: z.array(z.string()),
    classic_4_5: z.array(z.string()),
    brawl: z.array(z.string()),
    mode_1v1: z.array(z.string()),
  }),
  challenge_min_stake_coins: z.number(),
});

function settingsOut(s: Record<string, string>, adminView = false) {
  let packages: { coins: number; price: number }[] = [];
  try {
    const parsed = JSON.parse(s["packages"] ?? "[]") as {
      coins: number;
      price: number;
    }[];
    if (Array.isArray(parsed)) packages = parsed;
  } catch {
    packages = [];
  }
  const fixedRules = parseFixedRules(s);
  return {
    announcement_my: s["announcement_my"] ?? "",
    announcement_en: s["announcement_en"] ?? "",
    banner_title: s["banner_title"] ?? "",
    banner_subtitle: s["banner_subtitle"] ?? "",
    fee_1v1_type: s["fee_1v1_type"] ?? "percent",
    fee_1v1_value: s["fee_1v1_value"] ?? "5",
    fee_classic_type: s["fee_classic_type"] ?? "percent",
    fee_classic_value: s["fee_classic_value"] ?? "5",
    fee_brawl_type: s["fee_brawl_type"] ?? "percent",
    fee_brawl_value: s["fee_brawl_value"] ?? "5",
    referral_percent: (Number(s["referral_percent_x100"] ?? "100") || 0) / 100,
    packages,
    banned_heroes: s["banned_heroes"] ?? "",
    custom_hero_rules: s["custom_hero_rules"] ?? "",
    maintenance: s["maintenance"] === "1",
    emergency: s["emergency"] === "1",
    ready_timeout_min: numSetting(s, "ready_timeout_min", 3),
    result_delay_min: numSetting(s, "result_delay_min", 5),
    accent: s["accent"] ?? "#e9c767",
    rules_version: s["rules_version"] ?? "1",
    telegram_bot: s["telegram_bot"] ?? "",
    telegram_configured:
      (s["telegram_bot_token"] ?? "").trim() !== "" &&
      (s["telegram_chat_id"] ?? "").trim() !== "",
    // Voice TURN relay: the URL is not a secret; the credential NEVER
    // ships in settings output — it is handed only to match participants
    // inside getMatch (ice_servers), who need it to place a voice call.
    turn_url: s["turn_url"] ?? "",
    turn_configured: (s["turn_url"] ?? "").trim() !== "",
    // C1: the admin chat id is a CREDENTIAL for Telegram decisions — it
    // must never ship in the public bootstrap settings. Only the gated
    // getAdmin payload (Owner's own dashboard) reveals it.
    telegram_chat_id: adminView ? (s["telegram_chat_id"] ?? "") : "",
    // Batch 12: the channel link is PUBLIC by design — it is the target
    // of the header "Channel Join" button, so it ships in every view.
    telegram_channel_url: s["telegram_channel_url"] ?? "",
    // Batch 27 (Job 1): Recovery control ships like the channel URL — the
    // username is public by design (it is the contact target).
    recovery_enabled: s["recovery_enabled"] !== "0",
    recovery_telegram_username: s["recovery_telegram_username"] ?? "",
    google_client_id: s["google_client_id"] ?? "",
    google_enabled:
      s["google_enabled"] === "1" && (s["google_client_id"] ?? "").trim() !== "",
    google_setup_state: googleState(s).state,
    google_pending_client_id: googleState(s).pendingId,
    google_setup_by_name: s["google_setup_by_name"] ?? "",
    google_setup_at: s["google_setup_at"] ?? "",
    google_effective_client_id: googleState(s).effectiveId,
    google_effective_enabled: googleState(s).effectiveEnabled,
    terms_version: s["terms_version"] ?? "1",
    terms_text: s["terms_text"] ?? "",
    rules_text: s["rules_text"] ?? "",
    // The fixed admin email is an ADMIN IDENTIFIER: it must NEVER ship
    // in the public/player payload in ANY setup state (Batch 4 rule:
    // players/public see zero admin traces) — the key is OMITTED
    // entirely there. Only the gated admin payload (adminView) carries
    // it, for the Owner's own dashboard. Owner determination never
    // reads this field — it compares against the server-side
    // FIXED_ADMIN_EMAIL constant in googleLogin.
    ...(adminView ? { fixed_admin_email: FIXED_ADMIN_EMAIL } : {}),
    match_timeout_min: numSetting(s, "match_timeout_min", 180),
    kpay_phone: s["kpay_phone"] ?? "",
    // Receiving account names are PUBLIC by design (shown with the phone
    // on the top-up screen so players can verify the transfer target).
    kpay_name: s["kpay_name"] ?? "",
    kpay_qr: s["kpay_qr"] ?? "",
    wave_phone: s["wave_phone"] ?? "",
    wave_name: s["wave_name"] ?? "",
    wave_qr: s["wave_qr"] ?? "",
    coin_rate_kyat: numSetting(s, "coin_rate_kyat", 8),
    withdraw_fee_percent: numSetting(s, "withdraw_fee_percent", 0),
    withdraw_min_coins: numSetting(s, "withdraw_min_coins", 1000),
    topup_min_coins: numSetting(s, "topup_min_coins", 10),
    topup_max_coins: numSetting(s, "topup_max_coins", 1000000),
    withdraw_max_coins_per_day: numSetting(s, "withdraw_max_coins_per_day", 100000),
    slide_image_1: s["slide_image_1"] ?? "",
    slide_image_2: s["slide_image_2"] ?? "",
    slide_image_3: s["slide_image_3"] ?? "",
    slide_image_4: s["slide_image_4"] ?? "",
    slide_image_5: s["slide_image_5"] ?? "",
    slide_image_6: s["slide_image_6"] ?? "",
    slide_image_7: s["slide_image_7"] ?? "",
    slide_image_8: s["slide_image_8"] ?? "",
    slide_image_9: s["slide_image_9"] ?? "",
    slide_image_10: s["slide_image_10"] ?? "",
    // Wizard art (Batch 10): players need the URL to render the create
    // wizard, so it ships in BOTH the public bootstrap and the admin
    // view — same treatment as slide_image_N.
    wizard_art_mode_1v1: s["wizard_art_mode_1v1"] ?? "",
    wizard_art_mode_classic: s["wizard_art_mode_classic"] ?? "",
    wizard_art_mode_brawl: s["wizard_art_mode_brawl"] ?? "",
    wizard_art_role_fighter: s["wizard_art_role_fighter"] ?? "",
    wizard_art_role_assassin: s["wizard_art_role_assassin"] ?? "",
    wizard_art_role_mage: s["wizard_art_role_mage"] ?? "",
    wizard_art_role_marksman: s["wizard_art_role_marksman"] ?? "",
    // Home art (Feature batch): players need the URLs to render Home,
    // so they ship in every view — the blob keys stay server-side.
    home_art_header: s["home_art_header"] ?? "",
    home_art_tile_challenge: s["home_art_tile_challenge"] ?? "",
    home_art_tile_tournament: s["home_art_tile_tournament"] ?? "",
    home_art_tile_leaderboard: s["home_art_tile_leaderboard"] ?? "",
    home_art_tile_diamond: s["home_art_tile_diamond"] ?? "",
    home_art_tile_wallet: s["home_art_tile_wallet"] ?? "",
    home_art_tile_team: s["home_art_tile_team"] ?? "",
    // Page art (Batch 31): players need the URLs to render the other
    // pages, so they ship in every view — the blob keys stay server-side.
    page_art_challenge_bg: s["page_art_challenge_bg"] ?? "",
    page_art_tournament_bg: s["page_art_tournament_bg"] ?? "",
    page_art_diamond_banner: s["page_art_diamond_banner"] ?? "",
    page_art_diamond_bg: s["page_art_diamond_bg"] ?? "",
    page_art_wallet_bg: s["page_art_wallet_bg"] ?? "",
    page_art_chat_bg: s["page_art_chat_bg"] ?? "",
    page_art_leaderboard_bg: s["page_art_leaderboard_bg"] ?? "",
    page_art_leaderboard_frame_bg: s["page_art_leaderboard_frame_bg"] ?? "",
    // Batch 31: leaderboard board frame color ships in every view so
    // the board renders its admin-chosen frame color.
    leaderboard_frame_color: s["leaderboard_frame_color"] ?? "",
    cashback_percent: numSetting(s, "cashback_percent", 10),
    cashback_winner_share_percent: numSetting(s, "cashback_winner_share_percent", 50),
    vip_pro_matches: numSetting(s, "vip_pro_matches", 5),
    vip_elite_matches: numSetting(s, "vip_elite_matches", 10),
    vip_basic_rate: numSetting(s, "vip_basic_rate", 5),
    vip_pro_rate: numSetting(s, "vip_pro_rate", 4),
    vip_elite_rate: numSetting(s, "vip_elite_rate", 3),
    // Background music: players need the track urls to play the
    // playlist, so {name, url} ships in every view — the blob key
    // stays server-side.
    bgm_enabled: s["bgm_enabled"] !== "0",
    bgm_tracks: parseBgmTracks(s["bgm_tracks"]).map((t) => ({ name: t.name, url: t.url })),
    // Back-compat alias: preset_rules mirrors the Classic 4–5 fixed list
    // (the tournament pick-list; challenges use fixed_rules via the server).
    // NOTE (2026-10-28): this flat tournament pick-list intentionally stays
    // the GROUPED classic_4_5 set — it is not per-size, so the per-size
    // Classic resolution (classic_2..5) does not apply to it.
    preset_rules: fixedRules.classic_4_5,
    fixed_rules: fixedRules,
    challenge_min_stake_coins: numSetting(s, "challenge_min_stake_coins", 100),
  };
}

/* ---------- Money decision core (shared by dashboard + Telegram) ----------
 * Authorization lives in the CALLERS (dashboard actions verify Owner +
 * confirmation + PIN; the Telegram callback verifies the configured chat
 * id). These helpers own the state machine only: atomic pending->decided
 * claims make every money movement happen exactly once, whichever surface
 * decides first. */

async function decidePurchaseInternal(
  ctx: Ctx,
  db: Db,
  requestId: number,
  decision: "approve" | "reject",
  decidedByName: string,
  reason: string,
): Promise<{ ok: boolean; error: string; txn_code: string }> {
  const fail = (error: string) => ({ ok: false, error, txn_code: "" });
  const rows = await db
    .select()
    .from(schema.purchaseRequests)
    .where(eq(schema.purchaseRequests.id, requestId))
    .limit(1);
  const req = rows[0];
  if (!req) return fail("Request မတွေ့ပါ");
  // Post-commit side effects of an approval, shared by the fresh path
  // and the resume path below. Runs only after the money core has
  // committed, so a failure here can never undo or duplicate money.
  const finishApprove = async (buyerName: string, nb: number, code: string) => {
    await notify(db, { playerId: req.playerId, type: "wallet", title: "Coin ရောက်ပါပြီ 🪙", body: `${req.coins} coins ထည့်ပြီးပါပြီ။ Balance: ${nb} (Txn ${code})` });
    await logAct(db, decidedByName, `Purchase request #${req.id} approved: +${req.coins} coins to ${buyerName} (${code})`);
    ctx.invalidateQueries();
    return { ok: true, error: "", txn_code: code };
  };
  if (req.status === "expired")
    return fail("ဒီ request က သက်တမ်းကုန်ပြီးသားပါ — ဆုံးဖြတ်လို့ မရပါ");
  if (req.status !== "pending") {
    // F01 resume rule: an approval whose claim committed but whose
    // credit + ledger never landed (only possible off the
    // transactional surfaces, or from a pre-F01 crash) is completed
    // exactly once here instead of refused — keyed by the ledger
    // lookup on the request's txn_code. If the ledger row exists the
    // decision fully landed and the refusal below stands.
    if (
      decision === "approve" &&
      req.status === "approved" &&
      req.txnCode &&
      !(await txnExistsByCode(db, req.txnCode))
    ) {
      const buyer = await getPlayer(db, req.playerId);
      if (!buyer) return fail("Buyer မတွေ့ပါ");
      const res = await runMoneyCore(db, () =>
        purchaseApproveCore({
          reqId: req.id,
          playerId: req.playerId,
          coins: req.coins,
          code: req.txnCode,
          decidedByName,
          note: `${req.label} — အတည်ပြုပြီး (request #${req.id}, by ${decidedByName})`,
          alreadyClaimed: true,
        }),
      );
      if (isAbortResult(res)) return fail(res.abort);
      if (res.kind === "done" && res.nb !== null)
        return finishApprove(buyer.name, res.nb, req.txnCode);
    }
    return fail("ဒီ request ကို ဆုံးဖြတ်ပြီးသားပါ — နှစ်ခါ credit မဖြစ်ပါ");
  }
  if (decision === "reject") {
    const upd = await db
      .update(schema.purchaseRequests)
      .set({
        status: "rejected",
        decidedBy: decidedByName,
        decidedAt: new Date(),
        rejectReason: (reason ?? "").slice(0, 300),
      })
      .where(
        and(
          eq(schema.purchaseRequests.id, req.id),
          eq(schema.purchaseRequests.status, "pending"),
        ),
      )
      .returning({ id: schema.purchaseRequests.id });
    if (upd.length === 0) return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ");
    await notify(db, {
      playerId: req.playerId,
      type: "wallet",
      title: "Coin ဝယ်ယူမှု ပယ်ချခံရပါတယ်",
      body: `${req.coins} coins တောင်းဆိုမှုကို admin က ပယ်ချပါတယ်။${reason ? `\nအကြောင်းရင်း: ${reason}` : ""}`,
    });
    await logAct(db, decidedByName, `Purchase request #${req.id} rejected (${req.coins} coins)${reason ? ` — ${reason}` : ""}`);
    ctx.invalidateQueries();
    return { ok: true, error: "", txn_code: "" };
  }
  // F01: claim + DB-arithmetic credit + ledger as ONE atomic money
  // core, so a double-click, a second admin, or a Telegram tap can
  // never credit twice, concurrent approvals can never overwrite
  // each other, and a crash can never leave partial money behind.
  // The buyer existence check stays BEFORE the claim (a missing
  // buyer must not leave a claimed-but-unpaid request behind).
  const buyer = await getPlayer(db, req.playerId);
  if (!buyer) return fail("Buyer မတွေ့ပါ");
  const code = uid("TXN");
  const res = await runMoneyCore(db, () =>
    purchaseApproveCore({
      reqId: req.id,
      playerId: req.playerId,
      coins: req.coins,
      code,
      decidedByName,
      note: `${req.label} — အတည်ပြုပြီး (request #${req.id}, by ${decidedByName})`,
    }),
  );
  if (isAbortResult(res)) return fail(res.abort);
  if (res.kind === "lost")
    return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ — နှစ်ခါ credit မဖြစ်ပါ");
  if (res.kind !== "done" || res.nb === null) return fail("Buyer မတွေ့ပါ");
  return finishApprove(buyer.name, res.nb, code);
}

async function decideWithdrawInternal(
  ctx: Ctx,
  db: Db,
  requestId: number,
  decision: "paid" | "reject",
  decidedByName: string,
  reason: string,
): Promise<{ ok: boolean; error: string }> {
  const fail = (error: string) => ({ ok: false, error });
  const rows = await db
    .select()
    .from(schema.withdrawRequests)
    .where(eq(schema.withdrawRequests.id, requestId))
    .limit(1);
  const w = rows[0];
  if (!w) return fail("Withdraw request မတွေ့ပါ");
  if (w.status === "expired")
    return fail("ဒီ withdraw က သက်တမ်းကုန်ပြီး coin ပြန်အမ်းပြီးသားပါ");
  if (w.status !== "pending") {
    // F01 resume rule: a rejection whose claim committed but whose
    // refund + ledger never landed (only possible off the
    // transactional surfaces, or from a pre-F01 crash) is completed
    // exactly once here instead of refused — keyed by the ledger
    // lookup on the request's txn_code. If the ledger row exists the
    // refund fully landed and the refusal below stands.
    if (
      decision === "reject" &&
      w.status === "rejected" &&
      w.txnCode &&
      !(await txnExistsByCode(db, w.txnCode))
    ) {
      const res = await runMoneyCore(db, () =>
        refundCore({
          table: "withdraw",
          reqId: w.id,
          playerId: w.playerId,
          amount: w.coins,
          claimSet: null,
          ledgerCode: w.txnCode,
          ledgerType: "withdraw_refund",
          ledgerNote: `Withdraw #${w.id} rejected — coins refunded${w.reason ? ` (${w.reason})` : ""}`,
        }),
      );
      if (res.kind === "done") {
        await notify(db, {
          playerId: w.playerId,
          type: "wallet",
          title: "ငွေထုတ် တောင်းဆိုချက် ပယ်ချခံရပါတယ်",
          body: `Withdraw #${w.id} (${w.coins} coins) ကို admin က ပယ်ချပြီး coin အပြည့် ပြန်အမ်းပြီးပါပြီ။${w.reason ? `\nအကြောင်းရင်း: ${w.reason}` : ""}`,
        });
        await logAct(db, decidedByName, `Withdraw #${w.id} rejected — refunded ${w.coins} coins${w.reason ? ` — ${w.reason}` : ""}`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
    }
    return fail("ဒီ withdraw ကို ဆုံးဖြတ်ပြီးသားပါ — နှစ်ခါ ရွှေ့လို့ မရပါ");
  }
  if (decision === "paid") {
    const upd = await db
      .update(schema.withdrawRequests)
      .set({ status: "paid", decidedBy: decidedByName, decidedAt: new Date() })
      .where(
        and(
          eq(schema.withdrawRequests.id, w.id),
          eq(schema.withdrawRequests.status, "pending"),
        ),
      )
      .returning({ id: schema.withdrawRequests.id });
    if (upd.length === 0) return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ");
    await notify(db, {
      playerId: w.playerId,
      type: "wallet",
      title: "ငွေ ထုတ်ပေးပြီးပါပြီ 💸",
      body: `Withdraw #${w.id}: ${w.netKyat.toLocaleString()} ကျပ် ကို ${w.method === "wave" ? "Wave Pay" : "KBZPay"} (${w.payoutPhone}) ထဲ ပို့ပြီးပါပြီ။`,
    });
    await logAct(db, decidedByName, `Withdraw #${w.id} PAID: ${w.netKyat} kyat (${w.coins} coins) via ${w.method}`);
    ctx.invalidateQueries();
    return { ok: true, error: "" };
  }
  // Reject: claim + refund + ledger as ONE atomic money core (F01) —
  // the deducted coins are refunded exactly once, or not at all.
  const res = await runMoneyCore(db, () =>
    refundCore({
      table: "withdraw",
      reqId: w.id,
      playerId: w.playerId,
      amount: w.coins,
      claimSet: {
        status: "rejected",
        decidedBy: decidedByName,
        decidedAt: new Date(),
        reason: (reason ?? "").slice(0, 300),
      },
      ledgerCode: w.txnCode || uid("TXN"),
      ledgerType: "withdraw_refund",
      ledgerNote: `Withdraw #${w.id} rejected — coins refunded${reason ? ` (${reason})` : ""}`,
    }),
  );
  if (res.kind === "lost") return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ");
  await notify(db, {
    playerId: w.playerId,
    type: "wallet",
    title: "ငွေထုတ် တောင်းဆိုချက် ပယ်ချခံရပါတယ်",
    body: `Withdraw #${w.id} (${w.coins} coins) ကို admin က ပယ်ချပြီး coin အပြည့် ပြန်အမ်းပြီးပါပြီ။${reason ? `\nအကြောင်းရင်း: ${reason}` : ""}`,
  });
  await logAct(db, decidedByName, `Withdraw #${w.id} rejected — refunded ${w.coins} coins${reason ? ` — ${reason}` : ""}`);
  ctx.invalidateQueries();
  return { ok: true, error: "" };
}

/* ---------- Diamond order decision core (dashboard + Telegram) ----------
 * Same contract as the money cores: callers own authorization, this owns
 * the state machine. Coins were deducted at order time, so "fulfill" only
 * flips the status (the admin delivers the diamonds in-game), while
 * "reject" claims pending->rejected atomically and refunds exactly once. */
/** Feature batch: refund a POINTS-paid diamond order — the points
 *  twin of the F01 refundCore path used for coin-paid orders. Claim
 *  first (guarded status flip from "pending"); the points credit +
 *  ledger row (keyed by the order's txn code) land only behind a won
 *  claim — or, resume rule, behind an already-claimed order whose
 *  ledger row never landed. Returns "done" | "lost". */
async function refundDiamondPoints(
  db: Db,
  o: DiamondOrderRow,
  claimSet: { status: "rejected" | "expired"; decidedBy: string; rejectReason?: string } | null,
  note: string,
): Promise<"done" | "lost"> {
  if (claimSet) {
    const claim = await db
      .update(schema.diamondOrders)
      .set({
        status: claimSet.status,
        decidedBy: claimSet.decidedBy,
        decidedAt: new Date(),
        ...(claimSet.rejectReason !== undefined
          ? { rejectReason: claimSet.rejectReason }
          : {}),
      })
      .where(
        and(
          eq(schema.diamondOrders.id, o.id),
          eq(schema.diamondOrders.status, "pending"),
        ),
      )
      .returning({ id: schema.diamondOrders.id });
    if (claim.length === 0) return "lost";
  } else {
    const existing = await db
      .select()
      .from(schema.pointsTransactions)
      .where(
        and(
          eq(schema.pointsTransactions.code, o.txnCode),
          eq(schema.pointsTransactions.type, "diamond_refund"),
        ),
      )
      .limit(1);
    if (existing.length > 0) return "lost";
  }
  const upd = await db
    .update(schema.players)
    .set({ points: sql`${schema.players.points} + ${o.priceCoins}` })
    .where(eq(schema.players.id, o.playerId))
    .returning({ points: schema.players.points });
  await addPointsTxn(db, {
    playerId: o.playerId,
    type: "diamond_refund",
    amount: o.priceCoins,
    balanceAfter: upd[0]?.points ?? null,
    note,
    code: o.txnCode || undefined,
  });
  return "done";
}

async function decideDiamondOrderInternal(
  ctx: Ctx,
  db: Db,
  orderId: number,
  decision: "fulfill" | "reject",
  decidedByName: string,
  reason: string,
): Promise<{ ok: boolean; error: string }> {
  const fail = (error: string) => ({ ok: false, error });
  const rows = await db
    .select()
    .from(schema.diamondOrders)
    .where(eq(schema.diamondOrders.id, orderId))
    .limit(1);
  const o = rows[0];
  if (!o) return fail("Diamond order မတွေ့ပါ");
  if (o.status === "expired")
    return fail("ဒီ order က သက်တမ်းကုန်ပြီး coin ပြန်အမ်းပြီးသားပါ");
  if (o.status !== "pending") {
    // Feature batch: the same resume rule for a POINTS-paid order —
    // complete the points refund exactly once if its ledger row never
    // landed (keyed by the order's txn code in points_transactions).
    if (
      decision === "reject" &&
      o.status === "rejected" &&
      o.paymentType === "points" &&
      o.txnCode
    ) {
      const donePts = await refundDiamondPoints(
        db, o, null,
        `Diamond order #${o.id} rejected — points refunded${o.rejectReason ? ` (${o.rejectReason})` : ""}`,
      );
      if (donePts === "done") {
        await notify(db, {
          playerId: o.playerId,
          type: "wallet",
          title: "💎 Diamond order ပယ်ချခံရပါတယ်",
          body: `Diamond order #${o.id} (${o.packageName} — ${o.diamonds} 💎) ကို admin က ပယ်ချပြီး ⭐ ${o.priceCoins} Point အပြည့် ပြန်အမ်းပြီးပါပြီ။${o.rejectReason ? `\nအကြောင်းရင်း: ${o.rejectReason}` : ""}`,
        });
        await logAct(db, decidedByName, `Diamond order #${o.id} rejected — refunded ${o.priceCoins} points${o.rejectReason ? ` — ${o.rejectReason}` : ""}`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
    }
    // F01 resume rule: a rejection whose claim committed but whose
    // refund + ledger never landed (only possible off the
    // transactional surfaces, or from a pre-F01 crash) is completed
    // exactly once here instead of refused — keyed by the ledger
    // lookup on the order's txn_code. If the ledger row exists the
    // refund fully landed and the refusal below stands.
    if (
      decision === "reject" &&
      o.status === "rejected" &&
      o.txnCode &&
      !(await txnExistsByCode(db, o.txnCode))
    ) {
      const res = await runMoneyCore(db, () =>
        refundCore({
          table: "diamond",
          reqId: o.id,
          playerId: o.playerId,
          amount: o.priceCoins,
          claimSet: null,
          ledgerCode: o.txnCode,
          ledgerType: "diamond_refund",
          ledgerNote: `Diamond order #${o.id} rejected — coins refunded${o.rejectReason ? ` (${o.rejectReason})` : ""}`,
        }),
      );
      if (res.kind === "done") {
        await notify(db, {
          playerId: o.playerId,
          type: "wallet",
          title: "💎 Diamond order ပယ်ချခံရပါတယ်",
          body: `Diamond order #${o.id} (${o.packageName} — ${o.diamonds} 💎) ကို admin က ပယ်ချပြီး 🪙 ${o.priceCoins} coin အပြည့် ပြန်အမ်းပြီးပါပြီ။${o.rejectReason ? `\nအကြောင်းရင်း: ${o.rejectReason}` : ""}`,
        });
        await logAct(db, decidedByName, `Diamond order #${o.id} rejected — refunded ${o.priceCoins} coins${o.rejectReason ? ` — ${o.rejectReason}` : ""}`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
    }
    return fail("ဒီ order ကို ဆုံးဖြတ်ပြီးသားပါ — နှစ်ခါ ရွှေ့လို့ မရပါ");
  }
  if (decision === "fulfill") {
    const upd = await db
      .update(schema.diamondOrders)
      .set({ status: "fulfilled", decidedBy: decidedByName, decidedAt: new Date(), rejectReason: "" })
      .where(
        and(
          eq(schema.diamondOrders.id, o.id),
          eq(schema.diamondOrders.status, "pending"),
        ),
      )
      .returning({ id: schema.diamondOrders.id });
    if (upd.length === 0) return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ");
    await notify(db, {
      playerId: o.playerId,
      type: "wallet",
      title: "💎 Diamond ရောက်ပါပြီ",
      body: `${o.packageName} — ${o.diamonds.toLocaleString()} 💎 ကို သင့် MLBB account ထဲ ထည့်ပေးပြီးပါပြီ။ (Order #${o.id}, ${o.txnCode})`,
    });
    await logAct(db, decidedByName, `Diamond order #${o.id} FULFILLED: ${o.diamonds} diamonds (${o.packageName}) for player ${o.playerId}`);
    ctx.invalidateQueries();
    return { ok: true, error: "" };
  }
  // Feature batch: a points-paid order refunds POINTS, never coins —
  // same claim-first discipline via refundDiamondPoints.
  if (o.paymentType === "points") {
    const donePts = await refundDiamondPoints(
      db, o,
      { status: "rejected", decidedBy: decidedByName, rejectReason: (reason ?? "").slice(0, 300) },
      `Diamond order #${o.id} rejected — points refunded${reason ? ` (${reason})` : ""}`,
    );
    if (donePts === "lost") return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ");
    await notify(db, {
      playerId: o.playerId,
      type: "wallet",
      title: "💎 Diamond order ပယ်ချခံရပါတယ်",
      body: `Diamond order #${o.id} (${o.packageName} — ${o.diamonds} 💎) ကို admin က ပယ်ချပြီး ⭐ ${o.priceCoins} Point အပြည့် ပြန်အမ်းပြီးပါပြီ။${reason ? `\nအကြောင်းရင်း: ${reason}` : ""}`,
    });
    await logAct(db, decidedByName, `Diamond order #${o.id} rejected — refunded ${o.priceCoins} points${reason ? ` — ${reason}` : ""}`);
    ctx.invalidateQueries();
    return { ok: true, error: "" };
  }
  // Reject: claim + refund + ledger as ONE atomic money core (F01) —
  // the deducted coins are refunded exactly once, or not at all.
  const res = await runMoneyCore(db, () =>
    refundCore({
      table: "diamond",
      reqId: o.id,
      playerId: o.playerId,
      amount: o.priceCoins,
      claimSet: {
        status: "rejected",
        decidedBy: decidedByName,
        decidedAt: new Date(),
        rejectReason: (reason ?? "").slice(0, 300),
      },
      ledgerCode: o.txnCode || uid("TXN"),
      ledgerType: "diamond_refund",
      ledgerNote: `Diamond order #${o.id} rejected — coins refunded${reason ? ` (${reason})` : ""}`,
    }),
  );
  if (res.kind === "lost") return fail("တခြားသူ အရင် ဆုံးဖြတ်သွားပါပြီ");
  await notify(db, {
    playerId: o.playerId,
    type: "wallet",
    title: "💎 Diamond order ပယ်ချခံရပါတယ်",
    body: `Diamond order #${o.id} (${o.packageName} — ${o.diamonds} 💎) ကို admin က ပယ်ချပြီး 🪙 ${o.priceCoins} coin အပြည့် ပြန်အမ်းပြီးပါပြီ။${reason ? `\nအကြောင်းရင်း: ${reason}` : ""}`,
  });
  await logAct(db, decidedByName, `Diamond order #${o.id} rejected — refunded ${o.priceCoins} coins${reason ? ` — ${reason}` : ""}`);
  ctx.invalidateQueries();
  return { ok: true, error: "" };
}

type PurchaseRow = typeof schema.purchaseRequests.$inferSelect;
type WithdrawRow = typeof schema.withdrawRequests.$inferSelect;

async function purchaseOut(ctx: Ctx, r: PurchaseRow, playerName: string) {
  return {
    id: r.id,
    player_id: r.playerId,
    player_name: playerName,
    coins: r.coins,
    label: r.label,
    sender_name: r.senderName,
    status: r.status,
    txn_code: r.txnCode,
    proof_url: r.proofBlobKey ? await blobUrlSafe(ctx, r.proofBlobKey) : "",
    has_proof: r.proofBlobKey !== "",
    reject_reason: r.rejectReason,
    decided_by: r.decidedBy,
    created_at: iso(r.createdAt) ?? "",
    decided_at: iso(r.decidedAt),
  };
}

function withdrawOut(r: WithdrawRow, playerName: string) {
  return {
    id: r.id,
    player_id: r.playerId,
    player_name: playerName,
    coins: r.coins,
    rate_kyat: r.rateKyat,
    gross_kyat: r.grossKyat,
    fee_percent: r.feePercent,
    fee_kyat: r.feeKyat,
    net_kyat: r.netKyat,
    method: r.method,
    payout_phone: r.payoutPhone,
    status: r.status,
    reason: r.reason,
    txn_code: r.txnCode,
    decided_by: r.decidedBy,
    created_at: iso(r.createdAt) ?? "",
    decided_at: iso(r.decidedAt),
  };
}

/** ADMIN-ONLY withdraw view: the base row PLUS the payout account name.
 *  Used solely by listWithdrawRequests (role-gated). The player's own
 *  wallet payload (getWallet → withdrawOut) and the public payouts feed
 *  never carry payout_account_name. */
function withdrawAdminOut(r: WithdrawRow, playerName: string) {
  return { ...withdrawOut(r, playerName), payout_account_name: r.payoutAccountName };
}

const purchaseReqShape = z.object({
  id: z.number(),
  player_id: z.number(),
  player_name: z.string(),
  coins: z.number(),
  label: z.string(),
  sender_name: z.string(),
  status: z.string(),
  txn_code: z.string(),
  proof_url: z.string(),
  has_proof: z.boolean(),
  reject_reason: z.string(),
  decided_by: z.string(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
});

const withdrawReqShape = z.object({
  id: z.number(),
  player_id: z.number(),
  player_name: z.string(),
  coins: z.number(),
  rate_kyat: z.number(),
  gross_kyat: z.number(),
  fee_percent: z.number(),
  fee_kyat: z.number(),
  net_kyat: z.number(),
  method: z.string(),
  payout_phone: z.string(),
  status: z.string(),
  reason: z.string(),
  txn_code: z.string(),
  decided_by: z.string(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
});

const withdrawAdminShape = withdrawReqShape.extend({
  payout_account_name: z.string(),
});

type DiamondPackageRow = typeof schema.diamondPackages.$inferSelect;
type DiamondOrderRow = typeof schema.diamondOrders.$inferSelect;

function diamondPackageOut(r: DiamondPackageRow) {
  return {
    id: r.id,
    name: r.name,
    diamonds: r.diamonds,
    bonus_text: r.bonusText,
    price_coins: r.priceCoins,
    enabled: r.enabled === 1,
    sort: r.sort,
  };
}

function diamondOrderOut(
  r: DiamondOrderRow,
  playerName: string,
  mlbbId: string,
  serverId: string,
) {
  return {
    id: r.id,
    player_id: r.playerId,
    player_name: playerName,
    player_mlbb_id: mlbbId,
    player_server_id: serverId,
    package_id: r.packageId,
    package_name: r.packageName,
    diamonds: r.diamonds,
    price_coins: r.priceCoins,
    payment_type: r.paymentType ?? "coins",
    status: r.status,
    txn_code: r.txnCode,
    reject_reason: r.rejectReason,
    decided_by: r.decidedBy,
    created_at: iso(r.createdAt) ?? "",
    decided_at: iso(r.decidedAt),
  };
}

const diamondPackageShape = z.object({
  id: z.number(),
  name: z.string(),
  diamonds: z.number(),
  bonus_text: z.string(),
  price_coins: z.number(),
  enabled: z.boolean(),
  sort: z.number(),
});

const diamondOrderShape = z.object({
  id: z.number(),
  player_id: z.number(),
  player_name: z.string(),
  player_mlbb_id: z.string(),
  player_server_id: z.string(),
  package_id: z.number(),
  package_name: z.string(),
  diamonds: z.number(),
  price_coins: z.number(),
  payment_type: z.string(),
  status: z.string(),
  txn_code: z.string(),
  reject_reason: z.string(),
  decided_by: z.string(),
  created_at: z.string(),
  decided_at: z.string().nullable(),
});

/* ---------- Batch 12 — Friend Chat (DM) helpers ----------
 * Friendship uses the EXISTING one-directional friends table: a pair is
 * "friends" when a row exists in EITHER direction (A added B, or B added
 * A) — the same rows friendsAction writes. Removing BOTH directions ends
 * the friendship: history stays readable, sending is blocked. */
async function dmAreFriends(db: Db, a: number, b: number): Promise<boolean> {
  const rows = await db.select().from(schema.friends);
  return rows.some(
    (r) =>
      (r.playerId === a && r.friendId === b) ||
      (r.playerId === b && r.friendId === a),
  );
}

const dmMessageShape = z.object({
  id: z.number(),
  sender_id: z.number(),
  recipient_id: z.number(),
  text: z.string(),
  mine: z.boolean(),
  created_at: z.string(),
});

/** Batch 14 (M7): SINGLE SOURCE for "currently playing" — matches with
 *  status EXACTLY "live". Used by getBootstrap's stats.live_matches count
 *  AND by the public getLiveMatches spectator list, so the Home count
 *  line and the spectator view can never disagree. */
function liveMatchRows<T extends { status: string }>(allMatches: T[]): T[] {
  return allMatches.filter((m) => m.status === "live");
}

/** Batch 14 (M2): the IGN resolution core, factored out of the
 *  lookupMlbbName action so registration / profile / Google-completion
 *  can adopt the looked-up name through the SAME upstream logic (proxy
 *  primary, Codashop fallback, identical outcome mapping). The caller
 *  validates the pair first (validMlbbIds) and picks the rate-limit key:
 *  the public action uses ign:<player_id> / ign:anon; internal adoption
 *  calls use ignadopt:<playerId|"new"> — same 10-per-10-min budget,
 *  separate bucket. Returns { found, name, reason } with reason "" when
 *  found, else invalid | not_found | rate_limited | unavailable. */
async function resolveMlbbName(
  db: Db,
  userId: string,
  zoneId: string,
  rlKey: string,
): Promise<{ found: boolean; name: string; reason: string }> {
  const fail = (reason: string) => ({ found: false, name: "", reason });
  const rl = await rateLimit(db, rlKey, 10, 10 * 60 * 1000);
  if (rl) return fail("rate_limited");
  const uidTrim = userId.trim();
  const zoneTrim = zoneId.trim();
  // PRIMARY — proxy GET (mlbb-api.isan.eu.org/find). Only the numeric
  // id + zone are sent; no session tokens, emails, or other user data.
  try {
    const proxyRes = await fetch(
      `https://mlbb-api.isan.eu.org/find?id=${encodeURIComponent(uidTrim)}&zone=${encodeURIComponent(zoneTrim)}`,
      { method: "GET", signal: AbortSignal.timeout(8000) },
    );
    if (proxyRes.status === 200 || proxyRes.status === 404) {
      let proxyData: { success?: unknown; name?: unknown; message?: unknown } | null = null;
      try {
        proxyData = (await proxyRes.json()) as {
          success?: unknown;
          name?: unknown;
          message?: unknown;
        };
      } catch {
        proxyData = null;
      }
      if (proxyData) {
        if (
          proxyRes.status === 200 &&
          proxyData.success === true &&
          typeof proxyData.name === "string" &&
          proxyData.name.trim()
        ) {
          let name = proxyData.name.replace(/\\u002B/g, "%20");
          if (name.includes("%")) {
            try { name = decodeURIComponent(name); } catch { /* keep raw */ }
          }
          if (!name.includes(" ") && name.includes("+")) {
            name = name.replace(/\+/g, " ");
          }
          name = name.trim();
          if (name) return { found: true, name, reason: "" };
          // Empty after decoding — treat as not resolved, fall through.
        } else if (
          proxyRes.status === 404 &&
          proxyData.success === false &&
          proxyData.message === "Not found"
        ) {
          // The proxy demonstrably resolves real accounts and agrees
          // with Codashop on nonexistent pairs — authoritative.
          return fail("not_found");
        }
      }
    }
    // Any other proxy outcome (network error, timeout, non-JSON,
    // 429/5xx, other success:false, missing/empty name) falls through
    // to the Codashop fallback below.
  } catch {
    // Proxy unreachable / timed out — fall through to fallback.
  }
  // FALLBACK — Codashop initPayment, unchanged precise mapping.
  try {
    // The exact validation request the maintained check-ign libraries
    // (CodashopProvider) use: a JSON body WITH a voucher price point.
    // Without the price-point fields Codashop answers errorCode -32602
    // "Invalid Request Parameter(s)" for every pair — real IDs too.
    const res = await fetch("https://order-sg.codashop.com/initPayment.action", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Origin": "https://www.codashop.com",
        "Referer": "https://www.codashop.com/",
        "User-Agent": "Mozilla/5.0 (Linux; Android 6.0; Nexus 5 Build/MRA58N) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/102.0.5005.63 Mobile Safari/537.36",
      },
      body: JSON.stringify({
        "voucherPricePoint.id": 27684,
        "voucherPricePoint.price": 527250,
        "voucherPricePoint.variablePrice": 0,
        "user.userId": uidTrim,
        "user.zoneId": zoneTrim,
        "voucherTypeName": "MOBILE_LEGENDS",
        "lvtId": "",
        "shopLang": "id_ID",
        "dynamicSkuToken": "",
        "pricePointDynamicSkuToken": "",
        "voucherTypeId": "",
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (res.status === 429) return fail("rate_limited");
    if (!res.ok) return fail("unavailable");
    const data = (await res.json()) as {
      success?: boolean;
      errorCode?: number | string;
      RESULT_CODE?: number | string;
      confirmationFields?: { username?: string };
    };
    // Codashop-level throttle (RESULT_CODE 10001) → rate_limited.
    if (data.RESULT_CODE !== undefined && String(data.RESULT_CODE) === "10001") {
      return fail("rate_limited");
    }
    const rawName = data.confirmationFields?.username ?? "";
    if (rawName.trim()) {
      // Decode like PHP urldecode: "+" → " ", then percent-decode.
      let name = rawName.replace(/\+/g, " ");
      try { name = decodeURIComponent(name); } catch { /* keep raw */ }
      name = name.trim();
      if (name) return { found: true, name, reason: "" };
    }
    const errNum =
      data.errorCode === undefined ||
      (typeof data.errorCode === "string" && data.errorCode.trim() === "")
        ? NaN
        : Number(data.errorCode);
    // -32602 means OUR request was malformed — never report not_found.
    if (errNum === -32602) return fail("unavailable");
    // A well-formed request for a nonexistent pair is rejected with
    // success:false + a numeric errorCode (e.g. 1003 "Error_Role_Null",
    // -100, -200) — that is the only true not_found signal.
    if (data.success === false && !Number.isNaN(errNum)) return fail("not_found");
    // Everything else (unknown RESULT_CODE, success without a username,
    // missing fields) is an upstream oddity — unavailable, not a verdict
    // on the player's ID.
    return fail("unavailable");
  } catch {
    // Network error / timeout / non-JSON body — service unavailable.
    return fail("unavailable");
  }
}

const dmConversationShape = z.object({
  partner: playerShape,
  is_friend: z.boolean(),
  last_text: z.string(),
  last_at: z.string(),
  last_mine: z.boolean(),
  unread: z.number(),
});

/* ---------- Batch 33: MLBB ID verification audit ----------
 * getMlbbAudit / runMlbbAudit / listDeletedAccounts share these shapes.
 * The flagged list is admin-only; players never see each other's
 * verification status (their own flag rides on playerOut.mlbb_flagged).
 * Nothing here auto-deletes anyone — deletion stays the existing
 * deletePlayer action, driven by hand from the admin list. */
const mlbbFlaggedShape = z.object({
  id: z.number(),
  name: z.string(),
  game_name: z.string(),
  mlbb_id: z.string(),
  server_id: z.string(),
  register_ip: z.string(),
  created_at: z.string(),
  flagged_at: z.string(),
  grace_ends_at: z.string(),
  balance: z.number(),
  wins: z.number(),
  losses: z.number(),
  status: z.string(),
});

/** One flagged player as the admin audit list renders it.
 *  grace_ends_at is flagged_at + 2 days. */
function mlbbFlaggedOut(p: PlayerRow) {
  const flaggedAt = p.mlbbFlaggedAt ?? p.createdAt;
  return {
    id: p.id,
    name: p.name,
    game_name: p.gameName,
    mlbb_id: p.mlbbId,
    server_id: p.serverId,
    register_ip: p.registerIp ?? "",
    created_at: iso(p.createdAt) ?? "",
    flagged_at: iso(p.mlbbFlaggedAt) ?? "",
    grace_ends_at: new Date(flaggedAt.getTime() + 2 * 24 * 3600 * 1000).toISOString(),
    balance: p.balance ?? 0,
    wins: p.wins,
    losses: p.losses,
    status: p.status,
  };
}

/** Flagged list, oldest flag first (nearest grace deadline on top). */
function mlbbFlaggedList(all: PlayerRow[]) {
  return all
    .filter((p) => p.mlbbFlaggedAt != null)
    .sort((a, b) => (a.mlbbFlaggedAt?.getTime() ?? 0) - (b.mlbbFlaggedAt?.getTime() ?? 0))
    .map(mlbbFlaggedOut);
}

/** Audit candidates: a complete MLBB ID + Server ID pair, not verified,
 *  never an Owner account. Owner accounts and accounts with empty IDs
 *  are skipped — never flagged. Oldest-unchecked first: never checked
 *  (no verified_at) before the longest-unchecked, id as tiebreak. */
function mlbbAuditCandidates(all: PlayerRow[]) {
  return all
    .filter((p) => effectiveRole(p) !== "owner" && idsComplete(p) && p.mlbbVerified !== 1)
    .sort(
      (a, b) =>
        (a.mlbbVerifiedAt?.getTime() ?? 0) - (b.mlbbVerifiedAt?.getTime() ?? 0) || a.id - b.id,
    );
}

/** Part D (D2): the decision-summary block listReports attaches to a
 *  match-linked report — the match's own frozen facts (stamped rule
 *  snapshot, rosters, results, evidence) plus the pair's Batch 28 hold
 *  figures, so staff decide from ONE view. Staff payload only. */
const reportSideShape = z.object({
  // Batch 35: the side leader's player id — the Report detail's winner
  // buttons pass it as resolveReportWinner's winner_id (the same id
  // resolveDispute would receive for this side).
  leader_id: z.number(),
  leader_name: z.string(),
  leader_game_name: z.string(),
  members: z.array(z.object({ name: z.string(), game_name: z.string() })),
});
const reportMatchSummaryShape = z.object({
  match_id: z.number(),
  code: z.string(),
  arena: z.string(),
  team_size: z.number(),
  status: z.string(),
  stake_coins: z.number(),
  pot_coins: z.number(),
  fee_coins: z.number(),
  held_amount: z.number(),
  hold_received: z.number(),
  hold_status: z.string(),
  winner_name: z.string(),
  side_a: reportSideShape,
  side_b: reportSideShape,
  rules: z.array(z.string()),
  a_result: z.string(),
  b_result: z.string(),
  a_evidence_url: z.string(),
  b_evidence_url: z.string(),
});
type ReportMatchSummary = z.infer<typeof reportMatchSummaryShape>;

/* ---------- Batch 39: Admin monthly summary (လချုပ်) ----------
 * getMonthlySummary computes one calendar month's figures live from
 * the DB and upserts a monthly_reports snapshot so the Admin card
 * always has saved entries to list; deleteMonthlyReport removes a
 * snapshot only once it is older than 10 days (owner retention rule).
 * The month window is the calendar month in Asia/Yangon (UTC+6:30,
 * no DST): start = 1st 00:00 Yangon, end = 1st of next month 00:00
 * Yangon, converted to UTC ms for the queries. */
const YANGON_OFFSET_MS = (6 * 60 + 30) * 60 * 1000;
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const monthlyNewPlayerShape = z.object({
  id: z.number(),
  name: z.string(),
  joined_at: z.string(),
  mlbb_id: z.string(),
  server_id: z.string(),
  game_name: z.string(),
});
const monthlySummaryPayloadShape = z.object({
  new_players: z.object({
    count: z.number(),
    probe_count: z.number(),
    list: z.array(monthlyNewPlayerShape),
  }),
  matches_played: z.number(),
  fee_total_coins: z.number(),
  stake_total_coins: z.number(),
});
const savedReportShape = z.object({
  id: z.number(),
  month: z.string(),
  created_by: z.string(),
  created_at: z.string(),
  updated_at: z.string(),
  deletable: z.boolean(),
  summary: monthlySummaryPayloadShape,
});

/** The "YYYY-MM" key of the current calendar month in Asia/Yangon. */
function yangonMonthKey(nowMs: number): string {
  const d = new Date(nowMs + YANGON_OFFSET_MS);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
}

/** UTC-ms window [start, end) of a validated "YYYY-MM" month key in
 *  Asia/Yangon. Returns null for a malformed key. */
function yangonMonthWindow(month: string): { start: Date; end: Date } | null {
  if (!MONTH_KEY_RE.test(month)) return null;
  const [y = 0, m = 0] = month.split("-").map(Number);
  const startUtc = Date.UTC(y, m - 1, 1) - YANGON_OFFSET_MS;
  const endUtc = Date.UTC(y, m, 1) - YANGON_OFFSET_MS;
  return { start: new Date(startUtc), end: new Date(endUtc) };
}

type MonthlySummaryPayload = z.infer<typeof monthlySummaryPayloadShape>;
type SavedReportRow = typeof schema.monthlyReports.$inferSelect;

/** A saved monthly_reports row as the Admin card renders it. The
 *  payload is parsed defensively — a corrupt snapshot degrades to a
 *  zeroed summary instead of failing the whole read. deletable is the
 *  server's own 10-day retention verdict, so the client only shows
 *  the delete button where the server would accept it. */
function savedReportOut(r: SavedReportRow) {
  let summary: MonthlySummaryPayload = {
    new_players: { count: 0, probe_count: 0, list: [] },
    matches_played: 0,
    fee_total_coins: 0,
    stake_total_coins: 0,
  };
  try {
    const parsed = monthlySummaryPayloadShape.safeParse(JSON.parse(r.payload || "{}"));
    if (parsed.success) summary = parsed.data;
  } catch { /* keep the zeroed summary */ }
  return {
    id: r.id,
    month: r.month,
    created_by: r.createdBy ?? "",
    created_at: iso(r.createdAt) ?? "",
    updated_at: iso(r.updatedAt) ?? "",
    deletable: Date.now() - r.createdAt.getTime() > 10 * 24 * 3600 * 1000,
    summary,
  };
}

/* Standing rule: this action list ships ONLY production actions.
 * Verification harnesses used during a batch's sandbox testing are
 * temporary by construction and are removed from this file before the
 * batch's final build — no test/funding/setup action is ever part of
 * the published surface. */

/** Batch 53: scriptless Google redirect login (ported from LegendDub
 *  Builds 255/256 — the GSI-script button never renders on the
 *  owner's slow connection, so login goes through a plain top-level
 *  redirect instead). The flow is bound by a server-side single-use
 *  `state`: googleRedirectStart mints a fresh random state + nonce
 *  per attempt and stores them here with the return context (where
 *  the user started: login / signup / link) and a 600 s expiry;
 *  googleLogin pops the state BEFORE the nonce comparison so it can
 *  never be replayed. Module-level in-memory map: the server is a
 *  single Bun process, so no cross-process store is needed; expired
 *  entries are swept on every start and every state-carrying login.
 *  NO cookies — the webview/browser-context split that broke the
 *  cookie variant in LegendDub applies here too. No client_secret
 *  is involved anywhere (implicit flow, id_token only). */
export type GoogleRedirectContext = "login" | "signup" | "link";
const GOOGLE_REDIRECT_TTL_MS = 600 * 1000;
/** MUST match the Authorized redirect URI registered in Google Cloud
 *  Console (project "Do or Die", Web client 1). Google rejects any
 *  other redirect_uri, so this is a fixed production constant — the
 *  artifact preview origin is deliberately NOT used. */
const GOOGLE_REDIRECT_URI = "https://fightforlegendary.com/auth/google-landing";
const GOOGLE_REDIRECT_FLOWS = new Map<
  string,
  { nonce: string; exp: number; context: GoogleRedirectContext }
>();
function sweepGoogleRedirectFlows(now: number) {
  for (const [state, rec] of GOOGLE_REDIRECT_FLOWS) {
    if (rec.exp <= now) GOOGLE_REDIRECT_FLOWS.delete(state);
  }
}
function randomFlowToken(): string {
  const bytes = cryptoRandomBytes(32);
  return Array.from(bytes)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
/** Mint a fresh redirect-flow state + nonce for one login attempt
 *  (googleRedirectStart's only write path). The state goes in the
 *  Google authorization URL; the nonce must come back as the
 *  verified token's nonce claim. */
function mintGoogleRedirectFlow(context: GoogleRedirectContext): { state: string; nonce: string } {
  const now = Date.now();
  sweepGoogleRedirectFlows(now);
  const nonce = randomFlowToken();
  const state = randomFlowToken();
  GOOGLE_REDIRECT_FLOWS.set(state, { nonce, exp: now + GOOGLE_REDIRECT_TTL_MS, context });
  return { state, nonce };
}
/** Consume a redirect-flow state exactly once (googleLogin's only
 *  read path): the entry is deleted BEFORE the expiry / nonce
 *  checks, so a state can never be replayed — not even after a
 *  failed nonce comparison. Unknown, expired, and nonce-mismatched
 *  states are all refused identically. */
function consumeGoogleRedirectState(
  state: string,
  nonce: string | undefined,
  now: number,
): { ok: true; context: GoogleRedirectContext } | { ok: false } {
  sweepGoogleRedirectFlows(now);
  const entry = GOOGLE_REDIRECT_FLOWS.get(state);
  GOOGLE_REDIRECT_FLOWS.delete(state);
  if (!entry || entry.exp <= now || nonce !== entry.nonce) return { ok: false };
  return { ok: true, context: entry.context };
}

/* ================= Batch 54: Hook Duel (in-app hook game) =================
 * Stake PvP only here; free practice vs AI is client-only (no coins).
 * Server-authoritative: clients send move Y / throw angle+power / tug
 * taps ONLY. Hit, score, winner and coin settlement are decided here.
 * Lobby rules (owner 2026-12-24): one account = one active place
 * (partial unique indexes + lobbyBlockReason cross-check), anyone may
 * join the EXACT lobby clicked (atomic guest-slot claim — a race has
 * exactly one winner, the rest get "full"), host may kick the guest
 * before start, guest may leave / host may cancel before start with
 * full refunds, first to 3 wins, pot - 5% fee to the winner.
 * Load/bot guards: capped lobby list, per-player rate limits, move /
 * tap minimum intervals enforced server-side, stale lobby/live sweeps
 * refund locked coins, forfeit claim after 60s opponent inactivity. */
type HookRow = typeof schema.hookGames.$inferSelect;
type HookSide = "host" | "guest";
interface HookState {
  phase: string; round: number;
  hostY: number; guestY: number; hostSeen: number; guestSeen: number;
  hookBy: string; hookX: number; hookY: number; hookTx: number; hookTy: number;
  hookAt: number; resolveAt: number;
  tugBy: string; tugMeter: number; tugEndsAt: number;
  cdHost: number; cdGuest: number;
  lastTapHost: number; lastTapGuest: number;
  lastMoveHost: number; lastMoveGuest: number;
  phaseEndsAt: number; msg: string; seq: number;
}
const HOOK_WIN_SCORE = 3;
const HOOK_HOST_X = 0.18;
const HOOK_GUEST_X = 0.82;
/* Batch 56 latch geometry — IDENTICAL helper in client App.tsx
 * (practice mirror). The hook latches whenever its swept flight
 * segment, or the live rope segment, comes within the character hit
 * radius of the victim centre: crossing through the character,
 * grazing/touching the hit circle, landing on them, or the victim
 * running into the rope mid-flight all count. Same y*0.62 metric and
 * same 0.085 radius as the old endpoint-only test — balance unchanged.
 * Server remains authoritative for stake hits. */
const HOOK_HIT_RADIUS = 0.085;
const HOOK_Y_SCALE = 0.62;
function hookSegmentDistance(
  ax: number, ay: number, bx: number, by: number, px: number, py: number,
): number {
  const ay2 = ay * HOOK_Y_SCALE, by2 = by * HOOK_Y_SCALE, py2 = py * HOOK_Y_SCALE;
  const dx = bx - ax, dy = by2 - ay2;
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0
    : Math.min(1, Math.max(0, ((px - ax) * dx + (py2 - ay2) * dy) / len2));
  return Math.hypot(px - (ax + t * dx), py2 - (ay2 + t * dy));
}
function hookSegmentTouches(
  ax: number, ay: number, bx: number, by: number, px: number, py: number,
): boolean {
  // +1e-9 so a path grazing EXACTLY at the radius edge latches despite
  // floating-point rounding in the y-scaled metric.
  return hookSegmentDistance(ax, ay, bx, by, px, py) <= HOOK_HIT_RADIUS + 1e-9;
}
/** Live rope check: while hook_flying, does the rope segment —
 *  thrower position (current) to the interpolated hook head right
 *  now — touch the victim centre? Latches the victim running into
 *  the rope, and the head/rope reaching them before resolveAt. The
 *  thrower touching their OWN rope never latches: the tested point
 *  is always the victim centre. */
function hookRopeTouchesVictim(st: HookState, now: number): boolean {
  if (st.phase !== "hook_flying" || !st.hookBy) return false;
  const throwerIsHost = st.hookBy === "host";
  const tx = throwerIsHost ? HOOK_HOST_X : HOOK_GUEST_X;
  const ty = throwerIsHost ? st.hostY : st.guestY;
  const vx = throwerIsHost ? HOOK_GUEST_X : HOOK_HOST_X;
  const vy = throwerIsHost ? st.guestY : st.hostY;
  const t = Math.min(1, Math.max(0,
    (now - st.hookAt) / Math.max(1, st.resolveAt - st.hookAt)));
  const headX = st.hookX + (st.hookTx - st.hookX) * t;
  const headY = st.hookY + (st.hookTy - st.hookY) * t;
  return hookSegmentTouches(tx, ty, headX, headY, vx, vy);
}
/** Transition hook_flying -> tug exactly as a normal hit always did
 *  (same message, same 6s tug timer). Callers guard phase/version so
 *  a latch can never double-fire or fire after resolution. */
function hookLatchNow(st: HookState, now: number): void {
  st.phase = "tug"; st.tugBy = st.hookBy; st.tugMeter = 0;
  st.tugEndsAt = now + 6000; st.msg = "ချိတ်မိပြီ! ဆွဲပါ / လွတ်အောင် နှိပ်ပါ";
}
function hookDefaultState(now: number): HookState {
  return {
    phase: "aim", round: 1, hostY: 0.5, guestY: 0.5,
    hostSeen: now, guestSeen: now,
    hookBy: "", hookX: 0, hookY: 0, hookTx: 0, hookTy: 0, hookAt: 0, resolveAt: 0,
    tugBy: "", tugMeter: 0, tugEndsAt: 0, cdHost: 0, cdGuest: 0,
    lastTapHost: 0, lastTapGuest: 0, lastMoveHost: 0, lastMoveGuest: 0,
    phaseEndsAt: 0, msg: "", seq: 0,
  };
}
function hookParseState(raw: string): HookState {
  const base = hookDefaultState(Date.now());
  try {
    const o = JSON.parse(raw || "{}") as Partial<HookState>;
    return { ...base, ...o };
  } catch { return base; }
}
function hookSideOf(row: HookRow, playerId: number): HookSide | null {
  if (row.hostId === playerId) return "host";
  if (row.guestId === playerId) return "guest";
  return null;
}
async function hookActiveFor(db: Db, playerId: number): Promise<HookRow | null> {
  const rows = await db.select().from(schema.hookGames).where(
    and(
      inArray(schema.hookGames.status, ["open", "full", "live"]),
      or(eq(schema.hookGames.hostId, playerId), eq(schema.hookGames.guestId, playerId)),
    ),
  ).limit(1);
  return rows[0] ?? null;
}
async function hookRowById(db: Db, id: number): Promise<HookRow | null> {
  const rows = await db.select().from(schema.hookGames)
    .where(eq(schema.hookGames.id, id)).limit(1);
  return rows[0] ?? null;
}
function hookOut(row: HookRow, hostName: string, guestName: string) {
  return {
    id: row.id, host_id: row.hostId, guest_id: row.guestId ?? 0,
    host_name: hostName, guest_name: guestName,
    stake: row.stake, status: row.status,
    host_score: row.hostScore, guest_score: row.guestScore,
    winner_id: row.winnerId ?? 0, fee_amount: row.feeAmount,
    finish_reason: row.finishReason, state_json: row.state,
    version: row.version,
    created_at: iso(row.createdAt) ?? "",
  };
}
const hookGameShape = z.object({
  id: z.number(), host_id: z.number(), guest_id: z.number(),
  host_name: z.string(), guest_name: z.string(),
  stake: z.number(), status: z.string(),
  host_score: z.number(), guest_score: z.number(),
  winner_id: z.number(), fee_amount: z.number(),
  finish_reason: z.string(), state_json: z.string(),
  version: z.number(), created_at: z.string(),
});
async function hookOutFull(db: Db, row: HookRow) {
  const host = await getPlayer(db, row.hostId);
  const guest = row.guestId ? await getPlayer(db, row.guestId) : null;
  return hookOut(row, host?.name ?? "Player", guest?.name ?? "");
}
/** Guarded atomic stake lock: balance -> locked only while balance
 *  still covers it. Returns new balance, or null (nothing moved). */
async function hookLockStake(db: Db, playerId: number, stake: number): Promise<number | null> {
  const r = await db.update(schema.players).set({
    balance: sql`${schema.players.balance} - ${stake}`,
    lockedCoins: sql`${schema.players.lockedCoins} + ${stake}`,
  }).where(and(eq(schema.players.id, playerId), gte(schema.players.balance, stake)))
    .returning({ balance: schema.players.balance });
  return r[0]?.balance ?? null;
}
/** Guarded atomic refund of a locked stake + ledger row. Only fires
 *  while locked still covers it, so a stake can never refund twice. */
async function hookRefundStake(db: Db, playerId: number, stake: number, _gameId: number, note: string): Promise<boolean> {
  const r = await db.update(schema.players).set({
    balance: sql`${schema.players.balance} + ${stake}`,
    lockedCoins: sql`${schema.players.lockedCoins} - ${stake}`,
  }).where(and(eq(schema.players.id, playerId), gte(schema.players.lockedCoins, stake)))
    .returning({ balance: schema.players.balance });
  if (!r[0]) return false;
  await addTxn(db, { playerId, type: "hook_refund", amount: stake, balanceAfter: r[0].balance, note, matchId: null });
  return true;
}
/** Claim-first cancel: exactly one caller flips open/full -> cancelled
 *  and refunds whoever is locked in. Live games never cancel here. */
async function hookCancelLobby(db: Db, row: HookRow, reason: string): Promise<boolean> {
  const claimed = await db.update(schema.hookGames).set({
    status: "cancelled", finishReason: reason, completedAt: new Date(), updatedAt: new Date(),
    version: sql`${schema.hookGames.version} + 1`,
  }).where(and(eq(schema.hookGames.id, row.id), inArray(schema.hookGames.status, ["open", "full"])))
    .returning({ id: schema.hookGames.id });
  if (claimed.length === 0) return false;
  await hookRefundStake(db, row.hostId, row.stake, row.id, `Hook Duel lobby #${row.id} refund (${reason})`);
  if (row.guestId) await hookRefundStake(db, row.guestId, row.stake, row.id, `Hook Duel lobby #${row.id} refund (${reason})`);
  return true;
}
/** Settle a live game exactly once (claim-first money core): winner
 *  receives pot - fee, both locked stakes are released, fee + win/loss
 *  ledger rows and W/L counters commit atomically with the claim. */
async function hookSettle(db: Db, row: HookRow, winnerId: number, reason: string): Promise<boolean> {
  if (!row.guestId) return false;
  const s = await getSettingsMap(db);
  const pot = row.stake * 2;
  const { fee } = feeFor(s, "hook", pot);
  const loserId = winnerId === row.hostId ? row.guestId : row.hostId;
  const res = await runMoneyCore(db, function* (): MoneyGen<MoneyCoreResult> {
    const claimed: any[] = yield (h: any) => h.update(schema.hookGames).set({
      status: "completed", winnerId, feeAmount: fee, finishReason: reason,
      completedAt: new Date(), updatedAt: new Date(),
      version: sql`${schema.hookGames.version} + 1`,
    }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live")))
      .returning({ id: schema.hookGames.id });
    if (claimed.length === 0) return { kind: "lost" };
    const winUpd: any[] = yield (h: any) => h.update(schema.players).set({
      balance: sql`${schema.players.balance} + ${pot - fee}`,
      lockedCoins: sql`${schema.players.lockedCoins} - ${row.stake}`,
      wins: sql`${schema.players.wins} + 1`,
    }).where(and(eq(schema.players.id, winnerId), gte(schema.players.lockedCoins, row.stake)))
      .returning({ balance: schema.players.balance });
    if (winUpd.length === 0) return { kind: "abort", abort: "winner locked stake missing" };
    const loseUpd: any[] = yield (h: any) => h.update(schema.players).set({
      lockedCoins: sql`${schema.players.lockedCoins} - ${row.stake}`,
      losses: sql`${schema.players.losses} + 1`,
    }).where(and(eq(schema.players.id, loserId), gte(schema.players.lockedCoins, row.stake)))
      .returning({ balance: schema.players.balance });
    if (loseUpd.length === 0) return { kind: "abort", abort: "loser locked stake missing" };
    yield* yieldTxn({ playerId: winnerId, type: "hook_win", amount: pot - fee - row.stake, balanceAfter: winUpd[0].balance as number, note: `Hook Duel #${row.id} won (pot ${pot}, fee ${fee})`, matchId: null });
    yield* yieldTxn({ playerId: loserId, type: "hook_loss", amount: -row.stake, balanceAfter: loseUpd[0].balance as number, note: `Hook Duel #${row.id} lost`, matchId: null });
    yield* yieldTxn({ playerId: null, type: "platform_fee", amount: fee, note: `Platform fee from Hook Duel #${row.id}`, matchId: null });
    return { kind: "done", nb: null };
  });
  if (res.kind !== "done") return false;
  await notify(db, { playerId: winnerId, type: "hook", title: "🪝 Hook Duel နိုင်ပါတယ်!", body: `Coin ${pot - fee} ရရှိပါတယ် (fee ${fee} နှုတ်ပြီး)`, matchId: null });
  await notify(db, { playerId: loserId, type: "hook", title: "🪝 Hook Duel ရှုံးပါတယ်", body: `Stake ${row.stake} coins ဆုံးရှုံးပါတယ်`, matchId: null });
  return true;
}
/** Refund both sides of an abandoned live game (both inactive). */
async function hookRefundLive(db: Db, row: HookRow, reason: string): Promise<boolean> {
  const claimed = await db.update(schema.hookGames).set({
    status: "cancelled", finishReason: reason, completedAt: new Date(), updatedAt: new Date(),
    version: sql`${schema.hookGames.version} + 1`,
  }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live")))
    .returning({ id: schema.hookGames.id });
  if (claimed.length === 0) return false;
  await hookRefundStake(db, row.hostId, row.stake, row.id, `Hook Duel #${row.id} refund (${reason})`);
  if (row.guestId) await hookRefundStake(db, row.guestId, row.stake, row.id, `Hook Duel #${row.id} refund (${reason})`);
  return true;
}
/** Lazy time-based resolution, run on every read/action of a live
 *  game: hook arrival (hit test vs CURRENT opponent position), tug
 *  timeout, round-end reset, both-inactive refund. Returns the fresh
 *  row. Score changes persist here; match end settles via hookSettle. */
async function hookResolve(db: Db, rowIn: HookRow): Promise<HookRow> {
  let row = rowIn;
  if (row.status !== "live" || !row.guestId) return row;
  const now = Date.now();
  const st = hookParseState(row.state);
  // Both players gone for 10 minutes: refund both, never trap coins.
  if (now - Math.max(st.hostSeen, st.guestSeen) > 10 * 60 * 1000) {
    await hookRefundLive(db, row, "abandoned");
    return (await hookRowById(db, row.id)) ?? row;
  }
  let dirty = false;
  let hostScore = row.hostScore;
  let guestScore = row.guestScore;
  const scoreRound = (side: HookSide, msg: string) => {
    if (side === "host") hostScore += 1; else guestScore += 1;
    st.phase = "round_end"; st.phaseEndsAt = now + 2200; st.msg = msg;
    st.hookBy = ""; st.tugBy = ""; st.tugMeter = 0; dirty = true;
  };
  if (st.phase === "hook_flying" && now >= st.resolveAt) {
    const victimSide: HookSide = st.hookBy === "host" ? "guest" : "host";
    const vx = victimSide === "host" ? HOOK_HOST_X : HOOK_GUEST_X;
    const vy = victimSide === "host" ? st.hostY : st.guestY;
    // Batch 56 swept path: whole flight segment origin -> target (not
    // just the landing point), plus the live rope segment — crossing
    // through, grazing, or landing on the victim all latch.
    if (hookRopeTouchesVictim(st, now)
      || hookSegmentTouches(st.hookX, st.hookY, st.hookTx, st.hookTy, vx, vy)) {
      hookLatchNow(st, now);
    } else {
      st.phase = "aim"; st.msg = "လွဲသွားပြီ";
      if (st.hookBy === "host") st.cdHost = now + 2000; else st.cdGuest = now + 2000;
      st.hookBy = "";
    }
    dirty = true;
  } else if (st.phase === "hook_flying" && hookRopeTouchesVictim(st, now)) {
    // Batch 56: rope/head touched the victim mid-flight (poll/read
    // path) — latch now instead of waiting for resolveAt.
    hookLatchNow(st, now);
    dirty = true;
  }
  if (st.phase === "tug" && now >= st.tugEndsAt) {
    const thrower = st.tugBy as HookSide;
    if (st.tugMeter > 0) scoreRound(thrower, "မြစ်ထဲ ဆွဲချလိုက်ပြီ! 💦");
    else { st.phase = "aim"; st.msg = "လွတ်သွားပြီ!"; st.hookBy = ""; st.tugBy = ""; st.tugMeter = 0; dirty = true; }
  }
  if (st.phase === "round_end" && now >= st.phaseEndsAt) {
    if (hostScore >= HOOK_WIN_SCORE || guestScore >= HOOK_WIN_SCORE) {
      // Persist final score first, then settle (claim-first inside).
      const upd = await db.update(schema.hookGames).set({
        hostScore, guestScore, state: JSON.stringify({ ...st, phase: "finished", seq: st.seq + 1 }),
        updatedAt: new Date(), version: sql`${schema.hookGames.version} + 1`,
      }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live"), eq(schema.hookGames.version, row.version)))
        .returning({ id: schema.hookGames.id });
      const fresh = (await hookRowById(db, row.id)) ?? row;
      // Conflict: a concurrent action won — do NOT settle from stale
      // local score; the next poll re-evaluates fresh state.
      if (upd.length === 0) return fresh;
      await hookSettle(db, fresh, hostScore >= HOOK_WIN_SCORE ? row.hostId : row.guestId, "score");
      return (await hookRowById(db, row.id)) ?? fresh;
    }
    st.phase = "aim"; st.round += 1; st.hostY = 0.5; st.guestY = 0.5;
    st.cdHost = 0; st.cdGuest = 0; st.msg = ""; dirty = true;
  }
  if (dirty) {
    st.seq += 1;
    const upd = await db.update(schema.hookGames).set({
      hostScore, guestScore, state: JSON.stringify(st),
      updatedAt: new Date(), version: sql`${schema.hookGames.version} + 1`,
    }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live"), eq(schema.hookGames.version, row.version)))
      .returning({ id: schema.hookGames.id });
    // Conflict: concurrent action won; return fresh row, next poll
    // re-resolves from current state (nothing silently advanced).
    void upd;
    row = (await hookRowById(db, row.id)) ?? row;
  }
  return row;
}
/** Sweep stale open/full lobbies (30 min) with refunds. Bounded. */
async function hookSweepStale(db: Db): Promise<void> {
  const cutoff = new Date(Date.now() - 30 * 60 * 1000);
  const stale = await db.select().from(schema.hookGames).where(
    and(inArray(schema.hookGames.status, ["open", "full"]), lt(schema.hookGames.createdAt, cutoff)),
  ).limit(20);
  for (const r of stale) await hookCancelLobby(db, r, "expired");
}
async function hookActor(db: Db, playerId: number, token: string) {
  const p = await playerBySession(db, playerId, token);
  if (!p) return { p: null as PlayerRow | null, error: AUTH_ERR };
  const ob = ownerPlayerBlock(p);
  if (ob) return { p: null as PlayerRow | null, error: ob };
  if (p.status === "perm_banned" || p.status === "temp_banned")
    return { p: null as PlayerRow | null, error: "Account ban ခံထားရပါတယ်" };
  return { p, error: "" };
}


export const Actions = {
  getBootstrap: defineAction({
    description: "Load the initial app state: public settings, player list, current player, home stats, and the next tournament.",
    request: z.object({
      player_id: z.number().nullable().default(null),
      session_token: z.string().default(""),
    }),
    response: z.object({
      settings: settingsShape,
      players: z.array(playerShape),
      current_player: playerShape.nullable(),
      stats: z.object({
        online_players: z.number(),
        total_players: z.number(),
        active_matches: z.number(),
        // Batch 13 Add.3 (Item 8): matches with status EXACTLY "live" —
        // drives Home's compact "currently playing · N" count line.
        // Computed from the same allMatches list as active_matches.
        live_matches: z.number(),
        completed_matches: z.number(),
        open_challenges: z.number(),
      }),
      next_tournament: z
        .object({
          id: z.number(),
          name: z.string(),
          prize: z.number(),
          starts_at: z.string(),
          status: z.string(),
        })
        .nullable(),
      live_matches: z.array(matchShape),
      top_players: z.array(playerShape),
      // Batch 27 (Job 1): public-safe Recovery contact config — the page
      // renders only when enabled is true AND the username is valid.
      recovery: z.object({ enabled: z.boolean(), username: z.string() }),
      // Batch 27 (Job 3): full display name + avatar for the tap-through
      // list of the last 30; the Home preview masks the name client-side.
      // PUBLIC-SAFE: never a payout phone or account name.
      recent_payouts: z.array(
        z.object({
          name: z.string(),
          avatar: z.string(),
          method: z.string(),
          amount_kyat: z.number(),
          decided_at: z.string(),
        }),
      ),
      // Batch 11: public recent-winners feed — public-safe fields only
      // (winner display names, per-winner amount, match descriptor
      // fields, completion time). Never balances, phones or locks.
      recent_winners: z.array(
        z.object({
          winner_names: z.array(z.string()),
          // Batch 13 Add.2: winner player ids, parallel to winner_names,
          // so a winner's name on Home can open the player-summary popup.
          winner_ids: z.array(z.number()),
          // Batch 27 (Job 5): detail fields for the tap-through list —
          // avatars parallel to winner_ids, the opposing side, stake.
          match_id: z.number(),
          winner_avatars: z.array(z.string()),
          opponent_names: z.array(z.string()),
          opponent_ids: z.array(z.number()),
          opponent_avatars: z.array(z.string()),
          stake: z.number(),
          amount: z.number(),
          team_size: z.number(),
          arena: z.string(),
          hero_rule: z.string(),
          completed_at: z.string(),
        }),
      ),
      total_paid_kyat: z.number(),
      diamond_packages: z.array(diamondPackageShape),
      diamond_orders: z.array(diamondOrderShape),
      // Batch 20: the VAPID PUBLIC key only ("" when push config is
      // unavailable) — the private key never appears in any response.
      vapid_public_key: z.string(),
      // Feature batch: the signed-in viewer's own VIP status + active
      // strike count (null when signed out). Drives the Home/Profile
      // VIP chip and the player's own strike display.
      my_vip: z
        .object({
          tier: z.string(),
          rate: z.number(),
          matches_7d: z.number(),
          next_at: z.number().nullable(),
          strikes: z.number(),
        })
        .nullable(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      await sweepTimeoutsInternal(db, ctx).catch(() => 0);
      // Enforce the fixed-admin rule on every load: the fixed Gmail is owner,
      // any other stored "owner" is demoted to a normal player.
      const rawPlayers = await db.select().from(schema.players);
      for (const rp of rawPlayers) {
        const want = effectiveRole(rp);
        if (want !== rp.role) {
          await db.update(schema.players).set({
            role: want as "player" | "owner" | "admin" | "moderator" | "support",
          }).where(eq(schema.players.id, rp.id));
        }
      }
      const allPlayers = await db
        .select()
        .from(schema.players)
        .orderBy(desc(schema.players.wins));
      // The viewer is only "logged in" with a valid server session; a bare
      // player_id from the client is never trusted on its own.
      // Batch 43: allowGated — the bootstrap is the read that renders
      // the Gmail-link screen for a gated account, so it must resolve
      // even then (its payload below is zeroed instead).
      const viewerRaw = args.player_id
        ? await playerBySession(db, args.player_id, args.session_token, { allowGated: true })
        : null;
      // Batch 43: the 7-day Gmail-warning clock starts the FIRST time
      // an unlinked account loads the app (this bootstrap drives both
      // the post-login landing and Home, where the warning renders).
      // Stamped once, never reset; linking is what clears the warning.
      let viewer = viewerRaw;
      if (viewer && viewer.googleSub === "" && viewer.gmailWarnAt == null) {
        const warnAt = new Date();
        await db
          .update(schema.players)
          .set({ gmailWarnAt: warnAt })
          .where(eq(schema.players.id, viewer.id));
        viewer = { ...viewer, gmailWarnAt: warnAt };
      }
      const gmailGated = viewer ? isGmailGated(viewer) : false;
      // A gated viewer keeps current_player (the link screen needs to
      // know who they are) but receives the anonymous zeroed payload
      // for everything else — exactly like Batch 38's signed-out gate.
      const dataViewer = gmailGated ? null : viewer;
      if (viewer) {
        await db
          .update(schema.players)
          .set({ lastSeenAt: new Date() })
          .where(eq(schema.players.id, viewer.id));
      }
      const online = allPlayers.filter((p) => isOnline(p)).length;
      const allMatches = await db.select().from(schema.matches);
      const active = allMatches.filter((m) =>
        ["ready_check", "live", "result_pending", "disputed"].includes(m.status),
      );
      const openCh = await db
        .select()
        .from(schema.challenges)
        .where(eq(schema.challenges.status, "open"));
      // Batch 45 (corrected): the Active count covers EVERY findable
      // open lobby — open challenges PLUS ready_check team matches
      // (2v2–5v5) that still hold an empty slot on either side. A
      // matched challenge drops off the open board, but its lobby is
      // still open for joins until it is full or started, and the
      // count (and the board, via listChallenges) must say so.
      let openLobbyCount = openCh.length;
      {
        const readyTeam = allMatches.filter(
          (m) => m.status === "ready_check" && m.teamSize >= 2,
        );
        for (const m of readyTeam) {
          const parts = await participantsFor(db, m.id);
          const cA = parts.filter((pt) => pt.side === "A" && pt.state === "locked").length;
          const cB = parts.filter((pt) => pt.side === "B" && pt.state === "locked").length;
          if (cA < m.teamSize || cB < m.teamSize) openLobbyCount++;
        }
      }
      const tours = await db
        .select()
        .from(schema.tournaments)
        .orderBy(schema.tournaments.startsAt);
      const next =
        tours.find((t) => t.status !== "completed") ?? null;
      const liveOut = [];
      // Batch 38: anonymous viewers get the zeroed payload below, so
      // the live-match expansion only runs for a signed-in viewer.
      // Batch 43: a Gmail-gated viewer gets the same zeroed payload.
      if (dataViewer) {
        for (const m of active.slice(0, 10)) liveOut.push(await matchOut(ctx, db, m));
      }
      const currentRaw = viewer
        ? (allPlayers.find((p) => p.id === viewer.id) ?? null)
        : null;
      // Batch 43: allPlayers was loaded before the warn stamp above —
      // carry the fresh stamp into the current_player row so playerOut
      // reports the warning (and gate) state of THIS load.
      const current =
        currentRaw && viewer && currentRaw.id === viewer.id
          ? { ...currentRaw, gmailWarnAt: viewer.gmailWarnAt }
          : currentRaw;
      // Batch 50: the signed-in viewer's own PIN lockout countdown —
      // playerOut can only report the static pin_set flag, so the
      // remaining lock minutes (a rate_events read) are patched in
      // here for current_player only.
      const currentOut = current ? await playerOutAsync(ctx, current) : null;
      if (currentOut && current && (current.adminPinHash ?? "") !== "") {
        const lockMs = await pinLockRemainingMs(db, current.id);
        currentOut.pin_lock_minutes = lockMs > 0 ? Math.ceil(lockMs / 60000) : 0;
      }
      const viewerId = viewer?.id ?? null;
      return {
        settings: settingsOut(s),
        // Batch 38 (gated signup): with NO valid session the bootstrap
        // returns the ZEROED payload — settings + public config only,
        // no players, stats, matches, winners, payouts or shop data.
        // The app UI sits behind signup/login, so anonymous callers
        // learn nothing about the inside of the app from this endpoint.
        // Public player lists exclude the admin-only Owner account (it
        // is not a playable opponent / teammate); current_player above
        // still resolves the Owner's own session for the admin shell.
        players: dataViewer
          ? await playersPublicOutAsync(ctx, allPlayers.filter((p) => effectiveRole(p) !== "owner"), viewerId)
          : [],
        current_player: currentOut,
        my_vip: current && !gmailGated
          ? {
              ...(await vipTierFor(db, current.id, s)),
              strikes: (await activeStrikes(db, current.id)).length,
            }
          : null,
        stats: dataViewer
          ? {
              online_players: online,
              total_players: allPlayers.length,
              active_matches: active.length,
              live_matches: liveMatchRows(allMatches).length,
              // Batch 27 (Job 7 clarification): PERSISTENT counter, not a
              // match-row count — the 7-day sweep must never shrink it.
              completed_matches: await completedMatchesTotal(db),
              open_challenges: openLobbyCount,
            }
          : {
              online_players: 0,
              total_players: 0,
              active_matches: 0,
              live_matches: 0,
              completed_matches: 0,
              open_challenges: 0,
            },
        next_tournament: dataViewer && next
          ? {
              id: next.id,
              name: next.name,
              prize: next.prize,
              starts_at: next.startsAt.toISOString(),
              status: next.status,
            }
          : null,
        live_matches: dataViewer ? liveOut : [],
        top_players: dataViewer
          ? await playersPublicOutAsync(ctx, allPlayers.filter((p) => effectiveRole(p) !== "owner").slice(0, 5), viewerId)
          : [],
        recent_payouts: !dataViewer ? [] : await (async () => {
          // Batch 27 (Job 3): last 30 PAID withdrawals with FULL display
          // name + avatar (the Home preview masks client-side; the
          // tap-through list shows full names). Payment method is public
          // (KPay / Wave) — the payout PHONE / account name is NEVER in
          // this payload.
          const paid = await db
            .select()
            .from(schema.withdrawRequests)
            .where(eq(schema.withdrawRequests.status, "paid"))
            .orderBy(desc(schema.withdrawRequests.decidedAt))
            .limit(30);
          const out = [];
          for (const w of paid) {
            const p = allPlayers.find((x) => x.id === w.playerId);
            out.push({
              name: p?.name ?? "Player",
              avatar: p ? await blobUrlSafe(ctx, p.avatarBlobKey ?? "") : "",
              method: w.method,
              amount_kyat: w.netKyat,
              decided_at: iso(w.decidedAt) ?? iso(w.createdAt) ?? "",
            });
          }
          return out;
        })(),
        total_paid_kyat: !dataViewer ? 0 : await (async () => {
          const paidAll = await db
            .select()
            .from(schema.withdrawRequests)
            .where(eq(schema.withdrawRequests.status, "paid"));
          return paidAll.reduce((a, w) => a + w.netKyat, 0);
        })(),
        recent_winners: !dataViewer ? [] : await (async () => {
          // Batch 27 (Job 5): latest 30 completed matches WITH a winner,
          // newest first (scan up to 120 rows). Snapshot (team) matches:
          // the winning side is the winning LEADER's participant-row side
          // (post-swap correct, same rule as settleMatch); winner_names
          // are that side's PAID rows — falling back to the side's rows
          // when none are marked paid — and amount is the per-winner
          // payout share. Opponents are the OTHER side's participant
          // rows. Non-snapshot matches: the single winner, the other
          // leader as opponent, and pot − fee. Public-safe fields only.
          const done = await db
            .select()
            .from(schema.matches)
            .where(eq(schema.matches.status, "completed"))
            .orderBy(desc(schema.matches.completedAt))
            .limit(120);
          const nameOf = (id: number) =>
            allPlayers.find((x) => x.id === id)?.name ?? "Player";
          const avatarOf = async (id: number) => {
            const p = allPlayers.find((x) => x.id === id);
            return p ? await blobUrlSafe(ctx, p.avatarBlobKey ?? "") : "";
          };
          const out: {
            winner_names: string[];
            winner_ids: number[];
            match_id: number;
            winner_avatars: string[];
            opponent_names: string[];
            opponent_ids: number[];
            opponent_avatars: string[];
            stake: number;
            amount: number;
            team_size: number;
            arena: string;
            hero_rule: string;
            completed_at: string;
          }[] = [];
          for (const cm of done) {
            if (out.length >= 30) break;
            if (cm.winnerId == null) continue;
            const parts = await participantsFor(db, cm.id);
            if (parts.length > 0) {
              const leaderRow = parts.find((pt) => pt.playerId === cm.winnerId);
              const winSide = leaderRow
                ? leaderRow.side
                : cm.winnerId === cm.playerAId
                  ? "A"
                  : "B";
              const sideRows = parts.filter((pt) => pt.side === winSide);
              const paidRows = sideRows.filter((pt) => pt.state === "paid");
              const winRows = paidRows.length > 0 ? paidRows : sideRows;
              if (winRows.length === 0) continue;
              const oppRows = parts.filter((pt) => pt.side !== winSide);
              out.push({
                winner_names: winRows.map((pt) => nameOf(pt.playerId)),
                winner_ids: winRows.map((pt) => pt.playerId),
                match_id: cm.id,
                winner_avatars: await Promise.all(winRows.map((pt) => avatarOf(pt.playerId))),
                opponent_names: oppRows.map((pt) => nameOf(pt.playerId)),
                opponent_ids: oppRows.map((pt) => pt.playerId),
                opponent_avatars: await Promise.all(oppRows.map((pt) => avatarOf(pt.playerId))),
                stake: cm.stake,
                amount: winRows[0]!.payoutAmount,
                team_size: cm.teamSize,
                arena: cm.arena,
                hero_rule: cm.heroRule,
                completed_at: iso(cm.completedAt) ?? iso(cm.createdAt) ?? "",
              });
            } else {
              const oppId = cm.winnerId === cm.playerAId ? cm.playerBId : cm.playerAId;
              out.push({
                winner_names: [nameOf(cm.winnerId)],
                winner_ids: [cm.winnerId],
                match_id: cm.id,
                winner_avatars: [await avatarOf(cm.winnerId)],
                opponent_names: [nameOf(oppId)],
                opponent_ids: [oppId],
                opponent_avatars: [await avatarOf(oppId)],
                stake: cm.stake,
                amount: cm.stake * 2 - cm.feeAmount,
                team_size: cm.teamSize,
                arena: cm.arena,
                hero_rule: cm.heroRule,
                completed_at: iso(cm.completedAt) ?? iso(cm.createdAt) ?? "",
              });
            }
          }
          return out;
        })(),
        recovery: {
          enabled:
            (s["recovery_enabled"] ?? "1") === "1" &&
            validRecoveryUsername(s["recovery_telegram_username"] ?? ""),
          username: (s["recovery_telegram_username"] ?? "").trim(),
        },
        // Diamond shop: enabled packages (sorted) for signed-in
        // viewers; the viewer's own orders only (empty when logged
        // out). Batch 38: the catalog is internal content too — the
        // anonymous bootstrap carries none of it.
        diamond_packages: !dataViewer ? [] : await (async () => {
          const pkgs = await db
            .select()
            .from(schema.diamondPackages)
            .where(eq(schema.diamondPackages.enabled, 1))
            .orderBy(schema.diamondPackages.sort, schema.diamondPackages.id);
          return pkgs.map(diamondPackageOut);
        })(),
        diamond_orders: await (async () => {
          if (!dataViewer) return [];
          const rows = await db
            .select()
            .from(schema.diamondOrders)
            .where(eq(schema.diamondOrders.playerId, dataViewer.id))
            .orderBy(desc(schema.diamondOrders.id))
            .limit(30);
          return rows.map((o) =>
            diamondOrderOut(o, dataViewer.name, dataViewer.mlbbId, dataViewer.serverId),
          );
        })(),
        vapid_public_key: await getVapidPublicKey(db).catch(() => ""),
      };
    },
  }),

  registerPlayer: defineAction({
    description: "Register a new player account with name, MLBB ID, and server ID, optionally with a referral code.",
    request: z.object({
      name: z.string().min(1).max(60),
      mlbb_id: z.string().max(30).default(""),
      server_id: z.string().max(30).default(""),
      game_name: z.string().max(60).default(""),
      rank: z.string().default("Bronze"),
      referral_code: z.string().max(30).default(""),
      avatar_color: z.string().default("#7c3aed"),
    }),
    response: z.object({
      ok: z.boolean(),
      player: playerShape.nullable(),
      error: z.string(),
      session_token: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rl = await registerRateLimit(db, ctx);
      if (rl) return { ok: false, player: null, error: rl, session_token: "" };
      // MLBB ID + Server ID are REQUIRED from registration (Batch 6) —
      // plausible digits only; the same columns the match room copies.
      const idErr = validMlbbIds(args.mlbb_id, args.server_id);
      if (idErr) return { ok: false, player: null, error: idErr, session_token: "" };
      // Batch 46 (audit §4): avatar colour must be strict #RRGGBB hex.
      const avatarColor = validAvatarColor(args.avatar_color);
      if (avatarColor === null)
        return { ok: false, player: null, error: "Avatar အရောင် မမှန်ပါ", session_token: "" };
      const existing = await db.select().from(schema.players);
      if (nameTaken(existing, args.name))
        return { ok: false, player: null, error: NAME_TAKEN_ERR, session_token: "" };
      // Batch 14 (M6): one game account = one app account.
      if (pairOwner(existing, args.mlbb_id, args.server_id))
        return { ok: false, player: null, error: PAIR_TAKEN_ERR, session_token: "" };
      // Batch 14 (M5): the looked-up in-game name is AUTHORITATIVE — a
      // successful lookup overrides whatever name was typed.
      const adopt = await resolveMlbbName(db, args.mlbb_id, args.server_id, "ignadopt:new");
      // Batch 33: verify at signup. A lookup that positively says the
      // pair does NOT exist blocks registration — no account is created.
      // A lookup that could not answer (service down / throttled /
      // malformed) FAILS OPEN: register exactly as before, unverified,
      // so a lookup outage never blocks every real player.
      if (adopt.reason === "not_found")
        return { ok: false, player: null, error: "MLBB ID / Server ID မရှိပါ — MLBB app ထဲမှာ စစ်ပြီး မှန်တဲ့ ID နဲ့ Server ID ထည့်ပါ (ဒီ MLBB အကောင့် မရှိပါ)", session_token: "" };
      const finalGameName = adopt.found ? adopt.name : args.game_name.trim();
      const finalGameNameLocked = adopt.found ? 1 : 0;
      let referredById: number | null = null;
      const code = args.referral_code.trim().toUpperCase();
      if (code) {
        const ref = existing.find((p) => p.referralCode.toUpperCase() === code);
        if (ref) referredById = ref.id;
      }
      const myCode = `${args.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "MLBB"}${1000 + cryptoInt(9000)}`;
      const suspicion = suspiciousCheck(existing, {
        name: args.name.trim(),
        mlbbId: args.mlbb_id.trim(),
        serverId: args.server_id.trim(),
        referredById,
      });
      const inserted = await db
        .insert(schema.players)
        .values({
          name: args.name.trim(),
          mlbbId: args.mlbb_id.trim(),
          serverId: args.server_id.trim(),
          gameName: finalGameName,
          gameNameLocked: finalGameNameLocked,
          // Rank is earned from wins (rankFromWins) — new accounts start at
          // the bottom of the ladder; the stored column is never displayed.
          rank: "Bronze",
          avatarColor,
          // No first-registrant bootstrap any more: normal signup is ALWAYS a
          // plain player. Owner exists only via the fixed admin Gmail.
          role: "player",
          referralCode: myCode,
          referredById,
          suspicious: suspicion ? 1 : 0,
          suspiciousReason: suspicion,
          // Batch 33: verified only when the lookup just confirmed the
          // pair; fail-open registrations stay unverified (0 / NULL).
          mlbbVerified: adopt.found ? 1 : 0,
          mlbbVerifiedAt: adopt.found ? new Date() : null,
          registerIp: clientSource(ctx) ?? "",
        })
        .returning();
      const p = inserted[0];
      if (!p) return { ok: false, player: null, error: "create failed", session_token: "" };
      await notify(db, {
        playerId: p.id,
        type: "info",
        title: "ကြိုဆိုပါတယ် 🎮",
        body: "Profile ဆောက်ပြီးပါပြီ။ Challenge စတင်နိုင်ပါပြီ။",
      });
      const token = await createSession(db, p.id);
      ctx.invalidateQueries();
      return { ok: true, player: await playerOutAsync(ctx, p), error: "", session_token: token };
    },
  }),

  updateProfile: defineAction({
    description: "Update the signed-in player's profile details such as name, MLBB ID, server ID, and game name.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      name: z.string().min(1).max(60),
      mlbb_id: z.string().max(30),
      server_id: z.string().max(30),
      game_name: z.string().max(60).default(""),
      rank: z.string().default("Bronze"),
      avatar_color: z.string(),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obU = ownerPlayerBlock(me);
      if (obU) return { ok: false, error: obU };
      // IDs may stay empty here (the create/accept gate then applies),
      // but a half-filled or non-numeric pair is never stored — the same
      // validator registration uses, writing the same two columns.
      if (args.mlbb_id.trim() !== "" || args.server_id.trim() !== "") {
        const idErr = validMlbbIds(args.mlbb_id, args.server_id);
        if (idErr) return { ok: false, error: idErr };
      }
      // Batch 46 (audit §4): avatar colour must be strict #RRGGBB hex.
      const avatarColor = validAvatarColor(args.avatar_color);
      if (avatarColor === null) return { ok: false, error: "Avatar အရောင် မမှန်ပါ" };
      const allPlayers = await db.select().from(schema.players);
      if (nameTaken(allPlayers, args.name, me.id)) return { ok: false, error: NAME_TAKEN_ERR };
      const newMlbb = args.mlbb_id.trim();
      const newServer = args.server_id.trim();
      // Batch 14 (M6): one game account = one app account.
      if (pairOwner(allPlayers, newMlbb, newServer, me.id))
        return { ok: false, error: PAIR_TAKEN_ERR };
      // Batch 14 (M5): game-name adoption. A changed (or newly filled)
      // pair re-resolves the in-game name and a successful lookup is
      // authoritative; an unchanged pair with a locked name keeps the
      // locked name no matter what was submitted.
      const newPair = newMlbb !== "" && newServer !== "" ? `${newMlbb}|${newServer}` : "";
      const storedMlbb = (me.mlbbId ?? "").trim();
      const storedServer = (me.serverId ?? "").trim();
      const storedPair =
        storedMlbb !== "" && storedServer !== "" ? `${storedMlbb}|${storedServer}` : "";
      let finalGameName = args.game_name.trim();
      let finalLocked = 0;
      // Batch 33: verification state follows the (changed) pair. A
      // successful lookup verifies the account AND clears any audit flag
      // — that is how a flagged player fixes their ID. A lookup that
      // positively says the pair does not exist is rejected and NOTHING
      // is saved (the fix must be a real account). An unanswered lookup
      // (service down / throttled) saves as today, marks unverified,
      // and leaves any existing flag untouched.
      let verifyPatch: {
        mlbbVerified?: number;
        mlbbVerifiedAt?: Date | null;
        mlbbFlaggedAt?: Date | null;
      } = {};
      if (newPair !== "" && (newPair !== storedPair || me.gameName === "")) {
        const adopt = await resolveMlbbName(db, newMlbb, newServer, `ignadopt:${me.id}`);
        if (adopt.found) {
          finalGameName = adopt.name;
          finalLocked = 1;
          verifyPatch = { mlbbVerified: 1, mlbbVerifiedAt: new Date(), mlbbFlaggedAt: null };
        } else if (adopt.reason === "not_found") {
          return { ok: false, error: "MLBB ID / Server ID မရှိပါ — MLBB app ထဲမှာ စစ်ပြီး မှန်တဲ့ ID နဲ့ Server ID ထည့်ပါ (ဒီ MLBB အကောင့် မရှိပါ)" };
        } else {
          verifyPatch = { mlbbVerified: 0 };
        }
      } else if (newPair !== "" && newPair === storedPair && me.gameNameLocked === 1) {
        finalGameName = me.gameName;
        finalLocked = 1;
      }
      await db
        .update(schema.players)
        .set({
          name: args.name.trim(),
          mlbbId: newMlbb,
          serverId: newServer,
          gameName: finalGameName,
          gameNameLocked: finalLocked,
          // Rank is NOT editable — it is earned from wins (rankFromWins).
          avatarColor,
          ...verifyPatch,
        })
        .where(eq(schema.players.id, args.player_id));
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  heartbeat: defineAction({
    description: "Record that the signed-in player is currently online.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false };
      await db
        .update(schema.players)
        .set({ lastSeenAt: new Date() })
        .where(eq(schema.players.id, args.player_id));
      return { ok: true };
    },
  }),

  acknowledgeRules: defineAction({
    description: "Record that the signed-in player answered 'already read' on the room-creation rules prompt, so it is never shown to them at lobby creation again.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      // Idempotent: re-answering simply keeps the flag set.
      if (me.rulesAck !== 1) {
        await db
          .update(schema.players)
          .set({ rulesAck: 1 })
          .where(eq(schema.players.id, args.player_id));
      }
      return { ok: true, error: "" };
    },
  }),

  logout: defineAction({
    description: "Sign out: delete the caller's own current session so its token stops working immediately.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Delete by (token, player) pair — a caller can only ever kill a
      // session that is genuinely theirs; an unknown/expired token is a
      // no-op success so the client can always finish signing out.
      if (args.session_token && args.player_id) {
        await db
          .delete(schema.sessions)
          .where(
            and(
              eq(schema.sessions.token, args.session_token),
              eq(schema.sessions.playerId, args.player_id),
            ),
          );
      }
      return { ok: true };
    },
  }),

  logoutAll: defineAction({
    description: "Sign out everywhere: delete ALL of the caller's sessions (every device) after verifying the current one.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      await db.delete(schema.sessions).where(eq(schema.sessions.playerId, me.id));
      await logAct(db, me.name, "Logged out of ALL sessions (logoutAll)");
      return { ok: true, error: "" };
    },
  }),

  searchAll: defineAction({
    description: "Search players, teams, and tournaments by name or ID for the global search box.",
    request: z.object({
      q: z.string().min(1).max(60),
      player_id: z.number().default(0),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      players: z.array(searchPlayerShape),
      challenges: z.array(
        z.object({
          id: z.number(),
          arena: z.string(),
          team_size: z.number(),
          stake: z.number(),
          creator_name: z.string(),
        }),
      ),
      tournaments: z.array(
        z.object({ id: z.number(), name: z.string(), prize: z.number() }),
      ),
      error: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Player directory search is session-gated: anonymous callers get an
      // error and NO directory data (the player list is not public).
      const searcherId = args.player_id || args.actor_player_id;
      const viewer = searcherId
        ? await playerBySession(db, searcherId, args.session_token)
        : null;
      if (!viewer)
        return { players: [], challenges: [], tournaments: [], error: AUTH_ERR };
      const obSearch = ownerPlayerBlock(viewer);
      if (obSearch)
        return { players: [], challenges: [], tournaments: [], error: obSearch };
      // Spam guard, same DB-backed pattern as chat/report: 30 searches
      // per minute per player.
      const rlSearch = await rateLimit(db, `search:${viewer.id}`, 30, 60 * 1000);
      if (rlSearch)
        return { players: [], challenges: [], tournaments: [], error: rlSearch };
      const q = args.q.trim().toLowerCase();
      const all = await db.select().from(schema.players);
      const friendRows = await db.select().from(schema.friends);
      const myFriendIds = new Set(
        friendRows.filter((f) => f.playerId === viewer.id).map((f) => f.friendId),
      );
      const addedMeIds = new Set(
        friendRows.filter((f) => f.friendId === viewer.id).map((f) => f.playerId),
      );
      // Match by display name, in-game name, or MLBB ID — the ID match is a
      // substring match, so exact IDs and partial (prefix/substring) IDs
      // both hit. The Owner (admin-only) never appears, and the searcher
      // never gets their own card.
      const matched = all.filter(
        (p) =>
          p.id !== viewer.id &&
          effectiveRole(p) !== "owner" &&
          (p.name.toLowerCase().includes(q) ||
            p.gameName.toLowerCase().includes(q) ||
            p.mlbbId.toLowerCase().includes(q)),
      );
      // Exact MLBB ID first, then partial-ID hits, then name-only hits;
      // wins break ties inside a group. One page: at most 20 results.
      const idRank = (p: PlayerRow) =>
        p.mlbbId.toLowerCase() === q ? 0 : p.mlbbId.toLowerCase().includes(q) ? 1 : 2;
      matched.sort((a, b) => idRank(a) - idRank(b) || b.wins - a.wins);
      const players = [];
      for (const p of matched.slice(0, 20)) {
        players.push({
          id: p.id,
          name: p.name,
          game_name: p.gameName,
          mlbb_id: p.mlbbId,
          server_id: p.serverId,
          rank: rankFromWins(p.wins),
          wins: p.wins,
          avatar_color: p.avatarColor,
          avatar_url: await blobUrlSafe(ctx, p.avatarBlobKey ?? ""),
          is_online: isOnline(p),
          friend_state: (myFriendIds.has(p.id)
            ? "friend"
            : addedMeIds.has(p.id)
              ? "added_you"
              : "none") as "friend" | "added_you" | "none",
        });
      }
      const chs = await db
        .select()
        .from(schema.challenges)
        .where(eq(schema.challenges.status, "open"));
      const nameOf = (id: number) => all.find((p) => p.id === id)?.name ?? "?";
      const challenges = chs
        .filter((c) => nameOf(c.creatorId).toLowerCase().includes(q))
        .map((c) => ({
          id: c.id,
          arena: c.arena,
          team_size: c.teamSize,
          stake: c.stake,
          creator_name: nameOf(c.creatorId),
        }));
      const tours = await db.select().from(schema.tournaments);
      return {
        players,
        challenges,
        tournaments: tours
          .filter((t) => t.name.toLowerCase().includes(q))
          .map((t) => ({ id: t.id, name: t.name, prize: t.prize })),
        error: "",
      };
    },
  }),

  listChallenges: defineAction({
    description: "List open challenges and still-filling team lobbies visible to the signed-in player, including friend-directed invites.",
    request: z.object({
      player_id: z.number().default(0),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      arena: z.string().default("all"),
      hero_rule: z.string().default("all"),
      rank: z.string().default("all"),
      max_stake: z.number().default(0),
      team_size: z.number().default(0),
    }),
    response: z.object({
      challenges: z.array(
        z.object({
          id: z.number(),
          creator: playerShape,
          arena: z.string(),
          team_size: z.number(),
          hero_rule: z.string(),
          rank_restriction: z.string(),
          custom_rules: z.string(),
          stake: z.number(),
          fee_amount: z.number(),
          fee_label: z.string(),
          pot: z.number(),
          payout_preview: z.number(),
          status: z.string(),
          created_at: z.string(),
          creator_friend_state: z.enum(["friend", "added_you", "none"]),
          // Batch 13 Add.3 (Item 10): directed-challenge target (null
          // for public challenges) — the client badges directed cards.
          invited_player_id: z.number().nullable(),
          // Batch 45: live occupancy for team challenges — the
          // creator's side as it stands NOW (creator first, then their
          // qualifying team roster, capped at team_size): exactly the
          // players acceptChallenge would snapshot onto side A. The
          // board card + lobby overlay render names + filled counts
          // from this; side B is empty by definition while the
          // challenge is open. [] for 1v1 (creator only).
          team_a_roster: z.array(
            z.object({ player: playerShape, ready: z.boolean() }),
          ),
          // Batch 45 (corrected): lobby discoverability — entries for
          // a still-filling MATCH lobby (challenge already matched,
          // match in ready_check with an empty slot) carry the match
          // id, both sides' live rosters from the participant
          // snapshot, and is_match_lobby=true. Plain open challenges
          // carry match_id=null, team_b_roster=[] and false. The
          // board renders per-side Join buttons (joinMatchSlot) for
          // match lobbies and the accept button for open challenges.
          team_b_roster: z.array(
            z.object({ player: playerShape, ready: z.boolean() }),
          ),
          match_id: z.number().nullable(),
          is_match_lobby: z.boolean(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      const rows = await db
        .select()
        .from(schema.challenges)
        .where(eq(schema.challenges.status, "open"))
        .orderBy(desc(schema.challenges.id));
      const all = await db.select().from(schema.players);
      // Batch 13: viewer-relative friendship state for each creator —
      // same one-directional sets as searchAll; "none" when anonymous.
      const lcViewer = (args.player_id || args.actor_player_id)
        ? await playerBySession(db, args.player_id || args.actor_player_id, args.session_token)
        : null;
      // Batch 38-fix: the challenge board is internal data — anonymous
      // callers get an empty board, exactly like the gated bootstrap.
      // (Directed challenges were already hidden from non-participants;
      // this closes the remaining public-challenge rows + creator
      // payloads for logged-out callers.)
      if (!lcViewer) return { challenges: [] };
      const lcFriendRows = lcViewer ? await db.select().from(schema.friends) : [];
      const lcMyFriendIds = new Set(
        lcFriendRows.filter((f) => f.playerId === lcViewer?.id).map((f) => f.friendId),
      );
      const lcAddedMeIds = new Set(
        lcFriendRows.filter((f) => f.friendId === lcViewer?.id).map((f) => f.playerId),
      );
      const out = [];
      for (const c of rows) {
        if (args.arena !== "all" && c.arena !== args.arena) continue;
        if (args.hero_rule !== "all") {
          // The "same" filter matches "same", "same:<HeroName>" and the
          // legacy "same_hero" value by prefix.
          const sameMatch = args.hero_rule === "same" &&
            (c.heroRule === "same" || c.heroRule === "same_hero" || c.heroRule.startsWith("same:"));
          if (!sameMatch && c.heroRule !== args.hero_rule) continue;
        }
        // Rank restrictions were removed — anyone may challenge anyone, so
        // the board never filters by rank any more (args.rank is ignored).
        if (args.max_stake > 0 && c.stake > args.max_stake) continue;
        if (args.team_size > 0 && c.teamSize !== args.team_size) continue;
        const creator = all.find((p) => p.id === c.creatorId);
        if (!creator) continue;
        // The Owner is admin-only — never a playable opponent on the board.
        if (effectiveRole(creator) === "owner") continue;
        // Friend-directed 1v1 (Batch 13 Add.3 Item 10): a directed
        // challenge is visible ONLY to its creator and its invitee. It
        // never appears in anonymous or third-party payloads.
        if (
          c.invitedPlayerId &&
          (!lcViewer ||
            (lcViewer.id !== c.creatorId && lcViewer.id !== c.invitedPlayerId))
        )
          continue;
        // Batch 8 shared calculator: for team sizes the pot is
        // stake × 2 × team_size (every roster player stakes) and the
        // preview is the PER-MEMBER winning share. Size 1 is unchanged.
        const calc = payoutCalc(c.stake, c.teamSize, 0);
        const { fee, label } = feeFor(s, c.arena, calc.pot);
        const calcF = payoutCalc(c.stake, c.teamSize, fee);
        // Batch 45: side-A occupancy for the board card — the same
        // leader-first roster acceptChallenge snapshots (creator
        // always present, even with no Team-section team at all).
        let teamARoster: { player: PlayerRow; ready: boolean }[] = [];
        if (c.teamSize >= 2) {
          const r = await teamRosterFor(db, creator.id, c.teamSize);
          teamARoster = r.some((e) => e.player.id === creator.id)
            ? r
            : [{ player: creator, ready: false }, ...r].slice(0, c.teamSize);
        }
        out.push({
          id: c.id,
          creator: await playerPublicOutAsync(ctx, creator, null),
          arena: c.arena,
          team_size: c.teamSize,
          hero_rule: c.heroRule,
          rank_restriction: "",
          custom_rules: c.customRules,
          stake: c.stake,
          fee_amount: fee,
          fee_label: label,
          pot: calcF.pot,
          payout_preview: calcF.share,
          status: c.status,
          created_at: iso(c.createdAt) ?? "",
          creator_friend_state: (lcViewer
            ? lcMyFriendIds.has(c.creatorId)
              ? "friend"
              : lcAddedMeIds.has(c.creatorId)
                ? "added_you"
                : "none"
            : "none") as "friend" | "added_you" | "none",
          invited_player_id: c.invitedPlayerId ?? null,
          team_a_roster: await Promise.all(
            teamARoster.map(async (e) => ({
              player: await playerPublicOutAsync(ctx, e.player, lcViewer?.id ?? null),
              ready: e.ready,
            })),
          ),
          team_b_roster: [],
          match_id: null,
          is_match_lobby: false,
        });
      }
      // Batch 45 (corrected): LOBBY DISCOVERABILITY — a matched
      // challenge used to vanish from this list the moment someone
      // accepted it, so a 2v2–5v5 lobby that was still filling could
      // only be reached through the participants' own "my matches".
      // Every ready_check team match that still holds an empty slot
      // on either side is listed here as a match lobby, visible to
      // ALL signed-in players until it is full or started, with live
      // occupancy (both rosters from the participant snapshot) and a
      // match_id the board's per-side Join buttons use. Directed
      // (1v1) challenges never reach this path (team_size >= 2 only),
      // and the anonymous gate above already returned for signed-out
      // callers, so the Batch 38 gate is unchanged.
      {
        const readyMatches = await db
          .select()
          .from(schema.matches)
          .where(eq(schema.matches.status, "ready_check"))
          .orderBy(desc(schema.matches.id));
        for (const m of readyMatches) {
          if (m.teamSize < 2) continue;
          if (args.arena !== "all" && m.arena !== args.arena) continue;
          if (args.hero_rule !== "all") {
            const sameMatchM = args.hero_rule === "same" &&
              (m.heroRule === "same" || m.heroRule === "same_hero" || m.heroRule.startsWith("same:"));
            if (!sameMatchM && m.heroRule !== args.hero_rule) continue;
          }
          if (args.max_stake > 0 && m.stake > args.max_stake) continue;
          if (args.team_size > 0 && m.teamSize !== args.team_size) continue;
          const partsM = await participantsFor(db, m.id);
          const lockedM = partsM.filter((pt) => pt.state === "locked");
          const cA = lockedM.filter((pt) => pt.side === "A").length;
          const cB = lockedM.filter((pt) => pt.side === "B").length;
          // Batch 45 (20:22): a FULL lobby leaves the board entirely —
          // board lobby entries are only for still-filling lobbies;
          // the full match is listed under current/live matches
          // (getLiveMatches) from the moment it stops accepting joins.
          if (cA >= m.teamSize && cB >= m.teamSize) continue;
          const creatorM = all.find((p) => p.id === m.playerAId);
          if (!creatorM) continue;
          if (effectiveRole(creatorM) === "owner") continue;
          const rosterFor = async (side: "A" | "B") => {
            const outR: { player: Awaited<ReturnType<typeof playerPublicOutAsync>>; ready: boolean }[] = [];
            for (const pt of lockedM.filter((x) => x.side === side)) {
              const pp = all.find((x) => x.id === pt.playerId);
              if (!pp) continue;
              outR.push({
                player: await playerPublicOutAsync(ctx, pp, lcViewer?.id ?? null),
                ready: pt.ready === 1,
              });
            }
            return outR;
          };
          const calcM = payoutCalc(m.stake, m.teamSize, m.feeAmount);
          out.push({
            id: m.challengeId,
            creator: await playerPublicOutAsync(ctx, creatorM, null),
            arena: m.arena,
            team_size: m.teamSize,
            hero_rule: m.heroRule,
            rank_restriction: "",
            custom_rules: m.customRules,
            stake: m.stake,
            fee_amount: m.feeAmount,
            fee_label: m.feeLabel,
            pot: calcM.pot,
            payout_preview: calcM.share,
            status: "ready_check",
            created_at: iso(m.createdAt) ?? "",
            creator_friend_state: (lcMyFriendIds.has(creatorM.id)
              ? "friend"
              : lcAddedMeIds.has(creatorM.id)
                ? "added_you"
                : "none") as "friend" | "added_you" | "none",
            invited_player_id: null,
            team_a_roster: await rosterFor("A"),
            team_b_roster: await rosterFor("B"),
            match_id: m.id,
            is_match_lobby: true,
          });
        }
      }
      return { challenges: out };
    },
  }),

  createChallenge: defineAction({
    description: "Create a new challenge (arena, team size, hero rule, stake) and lock the creator's stake.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      arena: z.enum(["1v1", "classic", "brawl"]),
      team_size: z.number().int().min(1).max(5),
      hero_rule: z.string().max(40),
      rank_restriction: z.string().max(30).default(""),
      // Accepted for API compatibility but IGNORED: the server stamps the
      // challenge's rules from the arena's fixed terms in settings.
      custom_rules: z.string().max(2000).default(""),
      stake: z.number().int().min(1).max(1000000),
      // Batch 13 Add.3 (Item 10): friend-directed 1v1 challenge target.
      // 0 / omitted = a normal public challenge.
      invited_player_id: z.number().int().default(0),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), challenge_id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1")
        return { ok: false, error: "Emergency mode — challenge အသစ် ယာယီပိတ်ထားပါတယ်", challenge_id: 0 };
      if (s["maintenance"] === "1")
        return { ok: false, error: "Maintenance လုပ်နေပါတယ်", challenge_id: 0 };
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error: AUTH_ERR, challenge_id: 0 };
      const obC = ownerPlayerBlock(p);
      if (obC) return { ok: false, error: obC, challenge_id: 0 };
      if (p.status === "perm_banned" || p.status === "temp_banned")
        return { ok: false, error: "Account ban ခံထားရပါတယ်", challenge_id: 0 };
      // MLBB ID gate (Batch 6): no profile IDs → no creating. The same
      // two profile columns registration/Profile write and the match
      // room copies — one single source.
      if (!idsComplete(p))
        return { ok: false, error: IDS_GATE_ERR, challenge_id: 0 };
      // Batch 46 (audit Part 1 §7): per-user quota — at most 30 lobby
      // creations per player per hour, claimed atomically before any
      // row insert below.
      const rlCh = await rateLimit(db, `create-ch:${p.id}`, 30, 60 * 60 * 1000);
      if (rlCh) return { ok: false, error: rlCh, challenge_id: 0 };
      // Batch 36: the room-creation rules prompt must have been
      // answered "ဖတ်ပြီးပြီ" once (acknowledgeRules) before a lobby
      // can be created — enforced here so no client can skip it.
      if (p.rulesAck !== 1)
        return { ok: false, error: "စည်းကမ်းတွေ ဖတ်ပြီးကြောင်း အရင် အတည်ပြုပါ — 'ဖတ်ပြီးပြီ' နှိပ်ပြီးမှ lobby ထောင်လို့ရပါမယ် (Confirm you have read the rules first)", challenge_id: 0 };
      // Arena ↔ size matrix (FINAL 2026-10-28): same rule the wizard and
      // the board filters enforce — a combo outside the 7 allowed ones
      // can never be created, so the fixed rules stamped below always
      // match a legal combo. Creation-only; legacy rows unaffected.
      const sizeErr = arenaSizeError(args.arena, args.team_size);
      if (sizeErr) return { ok: false, error: sizeErr, challenge_id: 0 };
      // Hero-rule table (FINAL Batch 7 B + Batch 10): Brawl REQUIRES
      // hero_rule "any" exactly (BRAWL_HERO_RULE — Brawl has no hero
      // rule at all) — anything else is
      // rejected before any state change; 1v1 Room / Classic at size 1
      // allow same:*; Classic sizes 2–5 allow any/discuss; "open" and
      // anything else rejected. Pure validation, checked up front with
      // the arena/size matrix. Legacy rows already stored are never
      // re-validated here.
      const heroErr = heroRuleSizeError(args.hero_rule, args.team_size, args.arena);
      if (heroErr) return { ok: false, error: heroErr, challenge_id: 0 };
      // One lobby at a time (Batch 13 Add.3 Item 9: THE shared guard —
      // lobbyBlockReason, also used by acceptChallenge / joinMatchSlot):
      // a creator may hold at most ONE open challenge, and may not open
      // a new lobby while participating in an unfinished match
      // (ready_check / live / result_pending — DISPUTED never blocks).
      // They must cancel the open lobby (cancelChallenge) or finish the
      // current match first. The two messages are create's own.
      const blockC = await lobbyBlockReason(db, p.id);
      if (blockC === "OWN_LOBBY")
        return { ok: false, error: "သင့်မှာ ဖွင့်ထားတဲ့ lobby တစ်ခု ရှိနေပါတယ် — အရင် အဲ့ဒီ lobby ကို ဖျက်ပြီးမှ အသစ် ထောင်လို့ရပါမယ် (You already have an open lobby — cancel it first)", challenge_id: 0 };
      if (blockC === "IN_MATCH")
        return { ok: false, error: UNFINISHED_MATCH_ERR, challenge_id: 0 };
      // Friend-directed 1v1 (Batch 13 Add.3 Item 10): when a target is
      // given, the challenge is a private 1v1 for that ONE friend —
      // size must be 1, the target must be a real non-Owner player other
      // than the creator, and the creator must hold an OUTGOING friends
      // row to them (checked ONLY here, at creation: unfriending later
      // does not revoke the challenge). All other validations above and
      // below apply unchanged, and a directed challenge counts as the
      // creator's one open lobby via the shared guard.
      let invitee: PlayerRow | null = null;
      if (args.invited_player_id > 0) {
        if (args.team_size !== 1)
          return { ok: false, error: "တိုက်ရိုက် စိန်ခေါ်မှုက 1v1 ပဲ ရပါတယ် (Direct challenges are 1v1 only)", challenge_id: 0 };
        if (args.invited_player_id === p.id)
          return { ok: false, error: "ကိုယ့်ကိုယ်ကို စိန်ခေါ်လို့ မရပါ", challenge_id: 0 };
        invitee = await getPlayer(db, args.invited_player_id);
        if (!invitee || effectiveRole(invitee) === "owner")
          return { ok: false, error: "စိန်ခေါ်မယ့် player မတွေ့ပါ", challenge_id: 0 };
        const frD = await db
          .select()
          .from(schema.friends)
          .where(
            and(
              eq(schema.friends.playerId, p.id),
              eq(schema.friends.friendId, invitee.id),
            ),
          );
        if (frD.length === 0)
          return { ok: false, error: "သူငယ်ချင်း မဟုတ်သူကို တိုက်ရိုက် စိန်ခေါ်လို့ မရပါ — အရင် Add Friend လုပ်ပါ", challenge_id: 0 };
      }
      // Admin-set minimum stake (challenge_min_stake_coins) — enforced here
      // so no client can undercut it.
      const minStake = numSetting(s, "challenge_min_stake_coins", 100);
      if (args.stake < minStake)
        return { ok: false, error: `လောင်းကြေး နည်းလွန်းပါတယ် — အနည်းဆုံး ${minStake.toLocaleString()} coins လောင်းရပါမယ် (Admin သတ်မှတ်ထား)`, challenge_id: 0 };
      if (p.balance < args.stake)
        return { ok: false, error: "Coin မလုံလောက်ပါ — Wallet မှာ အရင်ဝယ်ပါ", challenge_id: 0 };
      const ins = await db
        .insert(schema.challenges)
        .values({
          creatorId: args.player_id,
          arena: args.arena,
          teamSize: args.team_size,
          heroRule: args.hero_rule,
          // Rank restrictions removed: anyone can challenge anyone. The arg
          // is still accepted for API compatibility but never stored.
          rankRestriction: "",
          // Rules are the Admin's FIXED terms for this mode × team size:
          // any custom_rules a client submits are ignored and the challenge
          // is stamped from settings, so no tampered client can inject rules.
          customRules: fixedRulesFor(s, args.arena, args.team_size).join("\n"),
          // Snapshot of the admin hero-ban list at creation time — enforced
          // later in the match room, not just displayed.
          bannedHeroes: s["banned_heroes"] ?? "",
          stake: args.stake,
          invitedPlayerId: invitee ? invitee.id : null,
        })
        .returning({ id: schema.challenges.id });
      const newChallengeId = ins[0]?.id ?? 0;
      // Directed challenge: the invitee gets the SAME invite
      // notification shape as a lobby invite (type "invite",
      // challenge_id set, match_id null), so listNotifications produces
      // invite_info and the existing one-time popup fires and opens the
      // open-lobby view for this challenge. The body makes clear this
      // is a direct 1v1 challenge, not a general lobby invite.
      if (invitee && newChallengeId) {
        await notify(db, {
          playerId: invitee.id,
          type: "invite",
          title: "⚔️ တိုက်ရိုက် 1v1 စိန်ခေါ်ချက်",
          body: `${p.name} က သင့်ကို 1v1 တိုက်ရိုက် စိန်ခေါ်ထားပါတယ် — Lobby ထဲ ဝင်ကြည့်ရန် နှိပ်ပါ`,
          challengeId: newChallengeId,
          matchId: null,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", challenge_id: newChallengeId };
    },
  }),

  acceptChallenge: defineAction({
    description: "Accept an open challenge, locking stakes for both sides and creating the match room.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      challenge_id: z.number(),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), match_id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1")
        return { ok: false, error: "Emergency mode — match လက်ခံခြင်း ယာယီပိတ်ထားပါတယ်", match_id: 0 };
      const chRows = await db
        .select()
        .from(schema.challenges)
        .where(eq(schema.challenges.id, args.challenge_id))
        .limit(1);
      const ch = chRows[0];
      if (!ch || ch.status !== "open")
        return { ok: false, error: "ဒီ challenge ကို တခြားသူ လက်ခံပြီးပါပြီ", match_id: 0 };
      if (ch.creatorId === args.player_id)
        return { ok: false, error: "ကိုယ့် challenge ကို ကိုယ် လက်ခံလို့ မရပါ", match_id: 0 };
      const acceptor = await playerBySession(db, args.player_id, args.session_token);
      if (!acceptor)
        return { ok: false, error: AUTH_ERR, match_id: 0 };
      const obA = ownerPlayerBlock(acceptor);
      if (obA) return { ok: false, error: obA, match_id: 0 };
      const creator = await getPlayer(db, ch.creatorId);
      if (!acceptor || !creator)
        return { ok: false, error: "Player မတွေ့ပါ", match_id: 0 };
      if (acceptor.status === "perm_banned" || acceptor.status === "temp_banned")
        return { ok: false, error: "Account ban ခံထားရပါတယ်", match_id: 0 };
      // MLBB ID gate (Batch 6): no profile IDs → no accepting either.
      if (!idsComplete(acceptor))
        return { ok: false, error: IDS_GATE_ERR, match_id: 0 };
      // Batch 46 (audit Part 1 §7): per-user quota — at most 60 accepts
      // per player per hour, claimed atomically before any stake lock
      // or match insert below.
      const rlAcc = await rateLimit(db, `accept:${acceptor.id}`, 60, 60 * 60 * 1000);
      if (rlAcc) return { ok: false, error: rlAcc, match_id: 0 };
      // Friend-directed 1v1 (Batch 13 Add.3 Item 10): a directed
      // challenge can be accepted ONLY by its invited player. Anyone
      // else is rejected here — before any guard, balance or lock
      // change — with zero state change. Friendship is NOT re-checked:
      // it was verified at creation, and unfriending afterwards does
      // not revoke the challenge. The invitee's accept runs every
      // normal gate below unchanged, including the shared lobby guard.
      if (ch.invitedPlayerId && ch.invitedPlayerId !== acceptor.id)
        return { ok: false, error: "ဒီ challenge က တခြား player တစ်ယောက်ကို တိုက်ရိုက် စိန်ခေါ်ထားတာပါ — စိန်ခေါ်ခံရသူပဲ လက်ခံနိုင်ပါတယ် (This challenge was directed at another player)", match_id: 0 };
      // Lobby guard (Batch 13 Add.3 Item 9: THE shared guard —
      // lobbyBlockReason, also used by createChallenge / joinMatchSlot):
      // an open lobby of your own blocks accepting, and so does
      // participating in an unfinished match (ready_check / live /
      // result_pending — DISPUTED never blocks).
      const blockA = await lobbyBlockReason(db, acceptor.id);
      if (blockA === "OWN_LOBBY") return { ok: false, error: OWN_LOBBY_JOIN_ERR, match_id: 0 };
      if (blockA === "IN_MATCH") return { ok: false, error: UNFINISHED_MATCH_ERR, match_id: 0 };
      // No rank gate on accepting: rank restrictions were removed, so any
      // player may accept any open challenge regardless of rank.
      if (acceptor.balance < ch.stake || creator.balance < ch.stake)
        return { ok: false, error: "Coin မလုံလောက်ပါ (နှစ်ဖက်လုံး stake ရှိရပါမယ်)", match_id: 0 };

      // TEAM SNAPSHOT (Batch 8, progressive fill per Batch 11 item 5):
      // for team_size ≥ 2, freeze both rosters from each leader's
      // qualifying team pool (the same team teamRosterFor selects — most
      // members, most Team-section readies as tiebreak). Each roster is
      // LEADER-FIRST: the leader is ALWAYS snapshotted, even with no
      // Team-section team at all, then that leader's pool members in
      // order, capped at team_size. The snapshot may be PARTIAL — there
      // is NO fill-order gate: a short side fills later through
      // joinMatchSlot while the match sits in ready_check. The only
      // roster rejection left is a player appearing on BOTH sides.
      let rosterA: { player: PlayerRow; ready: boolean }[] = [];
      let rosterB: { player: PlayerRow; ready: boolean }[] = [];
      if (ch.teamSize >= 2) {
        const leaderFirst = async (leader: PlayerRow) => {
          const pool = await teamPoolFor(db, leader.id);
          const out: { player: PlayerRow; ready: boolean }[] = [];
          const lead = pool.find((e) => e.player.id === leader.id);
          out.push({ player: leader, ready: lead?.ready ?? false });
          for (const e of pool) {
            if (out.length >= ch.teamSize) break;
            if (e.player.id === leader.id) continue;
            out.push(e);
          }
          return out;
        };
        rosterA = await leaderFirst(creator);
        rosterB = await leaderFirst(acceptor);
        const idsA = new Set(rosterA.map((e) => e.player.id));
        if (rosterB.some((e) => idsA.has(e.player.id)))
          return {
            ok: false,
            error: "ကစားသမား တစ်ယောက်တည်း နှစ်ဖက်လုံးမှာ ပါနေပါတယ် — အဖွဲ့တွေ ပြန်စစ်ပါ (A player cannot be on both teams)",
            match_id: 0,
          };
      }

      // Atomic claim: only succeeds while still open (double-accept prevention).
      const claimed = await db
        .update(schema.challenges)
        .set({ status: "matched" })
        .where(
          and(
            eq(schema.challenges.id, ch.id),
            eq(schema.challenges.status, "open"),
          ),
        )
        .returning({ id: schema.challenges.id });
      if (claimed.length === 0)
        return { ok: false, error: "တခြားသူ အရင် လက်ခံသွားပါပြီ", match_id: 0 };

      // Lock coins on both sides with GUARDED atomic updates: balance and
      // locked move together, only while the CURRENT balance still covers
      // the stake (a stale read can never over-lock). If the second lock
      // fails, the first is compensated and the challenge claim released —
      // no half-locked state survives.
      const lockSide = async (p: PlayerRow) => {
        const r = await db
          .update(schema.players)
          .set({
            balance: sql`${schema.players.balance} - ${ch.stake}`,
            lockedCoins: sql`${schema.players.lockedCoins} + ${ch.stake}`,
          })
          .where(
            and(
              eq(schema.players.id, p.id),
              gte(schema.players.balance, ch.stake),
            ),
          )
          .returning({ balance: schema.players.balance });
        return r[0]?.balance;
      };
      const unlockSide = async (p: PlayerRow) => {
        await db
          .update(schema.players)
          .set({
            balance: sql`${schema.players.balance} + ${ch.stake}`,
            lockedCoins: sql`${schema.players.lockedCoins} - ${ch.stake}`,
          })
          .where(eq(schema.players.id, p.id));
      };
      // PER-MEMBER LOCKS (Batch 8): the staking set is the two leaders
      // for size 1, and EVERY snapshotted roster member for team sizes.
      // Locks are the same guarded atomic updates; if ANY member cannot
      // cover the stake, every lock already taken is compensated and
      // the challenge claim released — no lock survives a failed accept.
      const lockList: PlayerRow[] =
        ch.teamSize >= 2
          ? [...rosterA.map((e) => e.player), ...rosterB.map((e) => e.player)]
          : [creator, acceptor];
      const lockedOk: { p: PlayerRow; nb: number }[] = [];
      let lockFailed = false;
      for (const p of lockList) {
        const nb = await lockSide(p);
        if (nb === undefined) {
          lockFailed = true;
          break;
        }
        lockedOk.push({ p, nb });
      }
      if (lockFailed) {
        for (const { p } of lockedOk) await unlockSide(p);
        await db
          .update(schema.challenges)
          .set({ status: "open" })
          .where(
            and(
              eq(schema.challenges.id, ch.id),
              eq(schema.challenges.status, "matched"),
            ),
          );
        return {
          ok: false,
          error:
            ch.teamSize >= 2
              ? "Coin မလုံလောက်ပါ — အဖွဲ့သား အားလုံး stake ဖိုး coin ရှိရပါမယ် (Every team member must cover the stake)"
              : "Coin မလုံလောက်ပါ (နှစ်ဖက်လုံး stake ရှိရပါမယ်)",
          match_id: 0,
        };
      }
      for (const { p, nb } of lockedOk) {
        await addTxn(db, {
          playerId: p.id,
          type: "lock",
          amount: -ch.stake,
          balanceAfter: nb,
          note: `Coin lock — challenge #${ch.id}`,
        });
      }

      // Batch 8: the pot counts EVERY staking player (stake × 2 ×
      // team_size for team matches; stake × 2 for 1v1 — unchanged), and
      // the fee is computed on that FULL pot, snapshotted onto the
      // match as before.
      // Feature batch (2026-11-30): in PERCENT mode the fee is now
      // PER-PLAYER — each staking player's share is their own stake ×
      // their own VIP tier rate (Basic/Pro/Elite by completed matches
      // in the last 7 days), and the match fee is the SUM of the
      // shares. The per-player breakdown is stamped as JSON for Admin
      // audit. FIXED-fee mode keeps the historical feeFor behaviour
      // exactly (a flat arena fee, no per-player split).
      const pot = payoutCalc(ch.stake, ch.teamSize, 0).pot;
      let fee: number;
      let label: string;
      let feeBreakdownJson = "";
      if ((s[`fee_${ch.arena}_type`] ?? "percent") === "fixed") {
        ({ fee, label } = feeFor(s, ch.arena, pot));
      } else {
        const parts: { player_id: number; stake: number; rate: number; fee: number }[] = [];
        let total = 0;
        for (const p of lockList) {
          const vip = await vipTierFor(db, p.id, s);
          const shareFee = Math.max(
            0,
            Math.min(Math.round((ch.stake * vip.rate) / 100), ch.stake),
          );
          parts.push({ player_id: p.id, stake: ch.stake, rate: vip.rate, fee: shareFee });
          total += shareFee;
        }
        fee = Math.max(0, Math.min(total, pot));
        const rates = [...new Set(parts.map((x) => x.rate))];
        label =
          rates.length === 1
            ? `VIP ${rates[0]}% per player`
            : `VIP per-player (${rates.map((r) => `${r}%`).join("/")})`;
        feeBreakdownJson = JSON.stringify(parts);
      }
      const readyTimeout = numSetting(s, "ready_timeout_min", 3);
      const lockedRefPct = Number(s["referral_percent_x100"] ?? "100") || 0;
      const ins = await db
        .insert(schema.matches)
        .values({
          code: uid("M"),
          challengeId: ch.id,
          playerAId: ch.creatorId,
          playerBId: args.player_id,
          arena: ch.arena,
          teamSize: ch.teamSize,
          heroRule: ch.heroRule,
          customRules: ch.customRules,
          bannedHeroes: ch.bannedHeroes || (s["banned_heroes"] ?? ""),
          referralPercentX100: lockedRefPct,
          stake: ch.stake,
          feeAmount: fee,
          feeLabel: label,
          feeBreakdown: feeBreakdownJson,
          readyDeadline: new Date(Date.now() + readyTimeout * 60 * 1000),
        })
        .returning({ id: schema.matches.id });
      const matchId = ins[0]?.id ?? 0;
      // Freeze the participant snapshot (Batch 8): one row per staking
      // roster member, leader first per side, each carrying their own
      // stake and their Team-section ready flag at accept time.
      const allParts: { player: PlayerRow; side: "A" | "B"; ready: boolean }[] =
        ch.teamSize >= 2
          ? [
              ...rosterA.map((e) => ({ player: e.player, side: "A" as const, ready: e.ready })),
              ...rosterB.map((e) => ({ player: e.player, side: "B" as const, ready: e.ready })),
            ]
          : [];
      for (const pt of allParts) {
        await db.insert(schema.matchParticipants).values({
          matchId,
          playerId: pt.player.id,
          side: pt.side,
          stake: ch.stake,
          ready: pt.ready ? 1 : 0,
          state: "locked",
        });
      }
      // Pending referral commission if any staking player was referred
      // (settled at result — per winning participant in team matches).
      for (const side of ch.teamSize >= 2 ? allParts.map((x) => x.player) : [creator, acceptor]) {
        if (side.referredById) {
          await db.insert(schema.referralCommissions).values({
            referrerId: side.referredById,
            referredId: side.id,
            matchId,
            feeAmount: fee,
            percent: lockedRefPct,
            commission: 0,
            status: "pending",
          });
        }
      }
      await notify(db, {
        playerId: ch.creatorId,
        type: "challenge_accepted",
        title: "Challenge လက်ခံလိုက်ပါပြီ ⚔️",
        body: `${acceptor.name} က သင့် challenge ကို လက်ခံပါတယ်။ Match Room ထဲ ဝင်ပါ။`,
        matchId,
      });
      await notify(db, {
        playerId: args.player_id,
        type: "challenge_accepted",
        title: "Match Room ပွင့်ပါပြီ ⚔️",
        body: `${creator.name} နဲ့ ပွဲစရန် Ready နှိပ်ပါ။`,
        matchId,
      });
      // Team matches: every other snapshotted roster member is told
      // they are in the match and that their own stake was locked.
      for (const pt of allParts) {
        if (pt.player.id === ch.creatorId || pt.player.id === args.player_id) continue;
        await notify(db, {
          playerId: pt.player.id,
          type: "challenge_accepted",
          title: "အသင်းလိုက် Match မှာ ပါဝင်ထားပါတယ် ⚔️",
          body: `${creator.name} vs ${acceptor.name} ပွဲမှာ သင် ပါဝင်ပြီး stake ${ch.stake} coins lock လုပ်ထားပါတယ် — Team section မှာ Ready နှိပ်ပေးပါ။`,
          matchId,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", match_id: matchId };
    },
  }),

  // Batch 7 D.2: the creator may cancel ONLY an OPEN lobby. Once the
  // lobby is accepted/full (status no longer "open") this action rejects
  // with a Myanmar error and changes no state — the match then resolves
  // only through the match-room rules. The UI mirrors this: the cancel
  // button exists only on open-lobby cards.
  cancelChallenge: defineAction({
    description: "Cancel the creator's own open challenge and refund the locked stake.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      challenge_id: z.number(),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obX = ownerPlayerBlock(me);
      if (obX) return { ok: false, error: obX };
      const chRows = await db
        .select()
        .from(schema.challenges)
        .where(eq(schema.challenges.id, args.challenge_id))
        .limit(1);
      const ch = chRows[0];
      if (!ch) return { ok: false, error: "Challenge မတွေ့ပါ" };
      if (ch.creatorId !== me.id)
        return { ok: false, error: "ဒီ lobby က သင့်ဟာ မဟုတ်ပါ — ကိုယ်ထောင်ထားတဲ့ lobby ပဲ ဖျက်လို့ရပါတယ်" };
      if (ch.status !== "open")
        return { ok: false, error: "ဒီ lobby က ပွင့်နေတာ မဟုတ်တော့ပါ — ဖျက်လို့ မရပါ" };
      await db
        .update(schema.challenges)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(schema.challenges.id, args.challenge_id),
            eq(schema.challenges.creatorId, me.id),
            eq(schema.challenges.status, "open"),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  saveRule: defineAction({
    description: "Save a named custom rules preset for reuse when creating challenges.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      name: z.string().min(1).max(60),
      arena: z.string(),
      team_size: z.number().int().min(1).max(5),
      hero_rule: z.string(),
      custom_rules: z.string().max(500).default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obS = ownerPlayerBlock(me);
      if (obS) return { ok: false, error: obS };
      await db.insert(schema.savedRules).values({
        playerId: args.player_id,
        name: args.name,
        arena: args.arena,
        teamSize: args.team_size,
        heroRule: args.hero_rule,
        customRules: args.custom_rules,
      });
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  listSavedRules: defineAction({
    description: "List the signed-in player's saved rules presets.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({
      rules: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          arena: z.string(),
          team_size: z.number(),
          hero_rule: z.string(),
          custom_rules: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { rules: [] };
      const rows = await db
        .select()
        .from(schema.savedRules)
        .where(eq(schema.savedRules.playerId, args.player_id))
        .orderBy(desc(schema.savedRules.id));
      return {
        rules: rows.map((r) => ({
          id: r.id,
          name: r.name,
          arena: r.arena,
          team_size: r.teamSize,
          hero_rule: r.heroRule,
          custom_rules: r.customRules,
        })),
      };
    },
  }),

  deleteSavedRule: defineAction({
    description: "Delete one of the signed-in player's saved rules presets.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      rule_id: z.number(),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obD = ownerPlayerBlock(me);
      if (obD) return { ok: false, error: obD };
      await db
        .delete(schema.savedRules)
        .where(
          and(
            eq(schema.savedRules.id, args.rule_id),
            eq(schema.savedRules.playerId, args.player_id),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  myMatches: defineAction({
    description: "List the signed-in player's current and recent matches.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ matches: z.array(matchShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { matches: [] };
      await sweepTimeoutsInternal(db, ctx).catch(() => 0);
      const rows = await db
        .select()
        .from(schema.matches)
        .orderBy(desc(schema.matches.id))
        .limit(100);
      // Batch 45 (corrected): "my matches" also covers matches the
      // player joined as a SLOT participant (open join) — not only the
      // two leaders — so a joiner can always find their lobby again
      // from the Challenge tab sections and the rejoin ball.
      const myPartMatchIds = new Set(
        (
          await db
            .select()
            .from(schema.matchParticipants)
            .where(eq(schema.matchParticipants.playerId, args.player_id))
        ).map((pt) => pt.matchId),
      );
      const mine = rows.filter(
        (m) =>
          m.playerAId === args.player_id ||
          m.playerBId === args.player_id ||
          myPartMatchIds.has(m.id),
      );
      const out = [];
      for (const m of mine) out.push(await matchOut(ctx, db, m, args.player_id, true));
      return { matches: out };
    },
  }),

  getMatch: defineAction({
    description: "Load one match room in full: players, participants, chat, and state.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      match: matchShape.nullable(),
      chat: z.array(
        z.object({
          id: z.number(),
          sender_id: z.number(),
          sender_name: z.string(),
          sender_avatar_url: z.string(),
          sender_avatar_color: z.string(),
          text: z.string(),
          created_at: z.string(),
        }),
      ),
      result_unlocked: z.boolean(),
      unlock_at: z.string().nullable(),
      // Feature batch: result-flow dispute filings (participants and
      // staff only — the same priv gate as evidence/chat).
      disputes: z.array(disputeFilingShape),
      // Batch 11: the side the session viewer may still join via
      // joinMatchSlot right now (progressive fill), or null.
      viewer_join_side: z.enum(["A", "B"]).nullable(),
      // Batch 45 (corrected): ALL sides the viewer may join (open
      // joins — the viewer picks the side; per-side Join buttons in
      // the room read this). viewer_join_side stays as the first
      // entry for older clients.
      viewer_join_sides: z.array(z.enum(["A", "B"])),
      friend_states: z.record(z.string(), z.enum(["friend", "added_you", "none"])),
      heroes: z.array(z.object({ name: z.string(), role: z.string(), banned: z.boolean() })),
      ice_servers: z.array(
        z.object({ urls: z.array(z.string()), username: z.string(), credential: z.string() }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await sweepTimeoutsInternal(db, ctx).catch(() => 0);
      const s = await getSettingsMap(db);
      const viewer = args.player_id
        ? await playerBySession(db, args.player_id, args.session_token)
        : null;
      const heroesFor = (bannedRaw: string) =>
        HERO_NAMES.map((name) => ({
          name,
          role: HERO_CATALOG[name]!,
          banned: isHeroBanned(name, bannedRaw) || isHeroBanned(name, s["banned_heroes"] ?? ""),
        }));
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m)
        return { match: null, chat: [], result_unlocked: false, unlock_at: null, disputes: [], viewer_join_side: null, viewer_join_sides: [], friend_states: {}, heroes: heroesFor(""), ice_servers: await iceServersFor(s, false) };
      // Batch 38-fix: anonymous callers get NO match payload at any
      // status — a match room (players, stake, state) is internal data
      // behind the login gate. Signed-in non-participants keep the
      // existing spectator behaviour below.
      if (!viewer)
        return { match: null, chat: [], result_unlocked: false, unlock_at: null, disputes: [], viewer_join_side: null, viewer_join_sides: [], friend_states: {}, heroes: heroesFor(m.bannedHeroes), ice_servers: await iceServersFor(s, false) };
      // Privacy gate (M3): chat history and evidence URLs go ONLY to the
      // match's participants or staff. Match ids are sequential, so an
      // ungated read would leak every room's chat + screenshots to anyone.
      // Batch 11: snapshot participants (joinMatchSlot fillers included)
      // count as participants, not just the two leaders.
      const isParticipant =
        !!viewer &&
        (viewer.id === m.playerAId ||
          viewer.id === m.playerBId ||
          (await participantsFor(db, m.id)).some((pt) => pt.playerId === viewer.id));
      const isStaff =
        !!viewer &&
        ["owner", "admin", "moderator", "support"].includes(effectiveRole(viewer));
      const priv = isParticipant || isStaff;
      // Batch 27 (Job 7): a COMPLETED match's detail is participant-scoped
      // — a non-participant (including a logged-out caller) gets no match
      // payload at all, so finished rooms can't be enumerated by id.
      if (m.status === "completed" && !priv)
        return { match: null, chat: [], result_unlocked: false, unlock_at: null, disputes: [], viewer_join_side: null, viewer_join_sides: [], friend_states: {}, heroes: heroesFor(m.bannedHeroes), ice_servers: await iceServersFor(s, false) };
      const chat = priv
        ? await db
            .select()
            .from(schema.chatMessages)
            .where(eq(schema.chatMessages.matchId, m.id))
            .orderBy(schema.chatMessages.id)
            .limit(200)
        : [];
      const chatPlayers = await db.select().from(schema.players);
      const chatAvatarMap = new Map<number, string>();
      const chatColorMap = new Map<number, string>();
      for (const cp of chatPlayers) { chatAvatarMap.set(cp.id, await blobUrlSafe(ctx, cp.avatarBlobKey ?? "")); chatColorMap.set(cp.id, cp.avatarColor); }
      // Fixed rule (in code): results unlock exactly 6 minutes after start.
      const unlockAt = m.startedAt ? new Date(m.startedAt.getTime() + RESULT_UNLOCK_MS) : null;
      // Batch 13: viewer-relative friendship states for every OTHER
      // player in the room (leaders + snapshot participants) — same
      // one-directional sets as searchAll. No viewer → empty record.
      const friendStates: Record<string, "friend" | "added_you" | "none"> = {};
      if (viewer) {
        const gmParts = await participantsFor(db, m.id);
        const gmIds = new Set<number>([m.playerAId, m.playerBId, ...gmParts.map((pt) => pt.playerId)]);
        gmIds.delete(viewer.id);
        if (gmIds.size > 0) {
          const gmFriendRows = await db.select().from(schema.friends);
          const gmMy = new Set(gmFriendRows.filter((f) => f.playerId === viewer.id).map((f) => f.friendId));
          const gmAddedMe = new Set(gmFriendRows.filter((f) => f.friendId === viewer.id).map((f) => f.playerId));
          for (const pid of gmIds) {
            friendStates[String(pid)] = gmMy.has(pid) ? "friend" : gmAddedMe.has(pid) ? "added_you" : "none";
          }
        }
      }
      return {
        friend_states: friendStates,
        heroes: heroesFor(m.bannedHeroes),
        match: await matchOut(ctx, db, m, viewer?.id ?? null, priv),
        chat: chat.map((c) => ({
          id: c.id,
          sender_id: c.senderId,
          sender_name: c.senderName,
          sender_avatar_url: chatAvatarMap.get(c.senderId) ?? "",
          sender_avatar_color: chatColorMap.get(c.senderId) ?? "#7c3aed",
          text: c.text,
          created_at: iso(c.createdAt) ?? "",
        })),
        result_unlocked: unlockAt ? Date.now() >= unlockAt.getTime() : false,
        unlock_at: unlockAt ? unlockAt.toISOString() : null,
        disputes: priv ? await disputesForMatch(ctx, db, m.id) : [],
        viewer_join_side: viewer ? await joinableSideFor(db, m, viewer.id) : null,
        viewer_join_sides: viewer ? await joinableSidesFor(db, m, viewer.id) : [],
        ice_servers: await iceServersFor(s, priv, m.id, viewer?.id ?? 0),
      };
    },
  }),

  sendChat: defineAction({
    description: "Send a message to a match room's chat.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
      text: z.string().min(1).max(500),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error: AUTH_ERR };
      const obChat = ownerPlayerBlock(p);
      if (obChat) return { ok: false, error: obChat };
      const mRows = await db.select().from(schema.matches)
        .where(eq(schema.matches.id, args.match_id)).limit(1);
      const mm = mRows[0];
      // Batch 11: snapshot participants (not only the two leaders) may
      // chat — they hold a locked slot in this room. Pre-snapshot legacy
      // matches have no participant rows, so leaders keep working as
      // before and nobody else gains access.
      if (
        !mm ||
        (mm.playerAId !== p.id &&
          mm.playerBId !== p.id &&
          !(await participantsFor(db, mm.id)).some((pt) => pt.playerId === p.id))
      )
        return { ok: false, error: "ဒီ match မှာ မပါဝင်ပါ" };
      const rl = await rateLimit(db, `chat:${args.player_id}`, 40, 60 * 1000);
      if (rl) return { ok: false, error: rl };
      await db.insert(schema.chatMessages).values({
        matchId: args.match_id,
        senderId: args.player_id,
        senderName: p?.name ?? "",
        text: args.text.trim(),
      });
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  setReady: defineAction({
    description: "Mark the signed-in player ready (or unready) in a match room's ready check.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), started: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meReady = await playerBySession(db, args.player_id, args.session_token);
      if (!meReady) return { ok: false, error: AUTH_ERR, started: false };
      const obR = ownerPlayerBlock(meReady);
      if (obR) return { ok: false, error: obR, started: false };
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m || m.status !== "ready_check")
        return { ok: false, error: "Match က ready အဆင့် မဟုတ်တော့ပါ", started: false };
      const isA = m.playerAId === args.player_id;
      const isB = m.playerBId === args.player_id;
      // Batch 45 (corrected): a NON-LEADER locked participant (an open
      // slot joiner — they may have no Team-section team at all) readies
      // through this same action: it marks THEIR participant row ready
      // and re-evaluates the start below. Leaders keep the flow after.
      const myPartRows = await participantsFor(db, m.id);
      const myPart = myPartRows.find(
        (pt) => pt.playerId === args.player_id && pt.state === "locked",
      );
      if (!isA && !isB && !myPart) return { ok: false, error: "ဒီ match မှာ မပါဝင်ပါ", started: false };
      // Batch 27 (Job 6): any participant pressing Ready starts the
      // forfeit countdown — stamp first_ready_at before any gate can return.
      await stampFirstReady(db, m.id);
      if (myPart && myPart.ready !== 1) {
        await db
          .update(schema.matchParticipants)
          .set({ ready: 1 })
          .where(eq(schema.matchParticipants.id, myPart.id));
      }
      if (!isA && !isB) {
        // Non-leader participant: the start still needs BOTH leaders'
        // room Ready + a full lobby + every participant ready. If all
        // of that already holds, this Ready was the last one — flip
        // the match live exactly like the leaders' flow does.
        const freshParts = await participantsFor(db, m.id);
        const lockedN = (side: "A" | "B") =>
          freshParts.filter((pt) => pt.side === side && pt.state === "locked").length;
        const full = m.teamSize <= 1 || (lockedN("A") === m.teamSize && lockedN("B") === m.teamSize);
        const allReady = freshParts.every(
          (pt) => pt.playerId === m.playerAId || pt.playerId === m.playerBId || pt.ready === 1,
        );
        const canStart = m.aReady === 1 && m.bReady === 1 && full && allReady;
        if (canStart) {
          await db
            .update(schema.matches)
            .set({ status: "live", startedAt: new Date() })
            .where(eq(schema.matches.id, m.id));
          for (const pid of [m.playerAId, m.playerBId]) {
            await notify(db, {
              playerId: pid,
              type: "ready",
              title: "Match စပါပြီ 🎮",
              body: `${m.code} စတင်ပါပြီ။ ရလဒ်ကို ပွဲစပြီး သတ်မှတ်ချိန်ကျော်မှ တင်နိုင်ပါတယ်။`,
              matchId: m.id,
            });
          }
        }
        ctx.invalidateQueries();
        return { ok: true, error: "", started: canStart };
      }
      const aReady = isA ? 1 : m.aReady;
      const bReady = isB ? 1 : m.bReady;
      // TEAM READY GATE: in 2v2-5v5 every team member must be ready (Team
      // section) before the match may start — individual Ready is not enough.
      let gateNote = "";
      if (m.teamSize > 1) {
        // Batch 8 snapshot matches: the start gate reads the FROZEN
        // participant rows (ready state synced from the Team section by
        // teamMemberAction, or set directly in this room by setReady
        // for open joiners; the two leaders are covered by this room's
        // own Ready flow).
        const gateParts = await participantsFor(db, m.id);
        if (gateParts.length > 0) {
          // Batch 45 (corrected): there is NO team-membership invariant
          // at start any more. Open joins mean a locked participant
          // may belong to NEITHER leader's team — the participant row
          // (and its stake lock) IS the commitment, so team membership
          // changes after joining can never block or alter the start.
          // The fullness + everyone-ready gates below are the start
          // conditions now.
          // FULLNESS GATE (Batch 11 item 5d): progressive filling means
          // a snapshot may still be short at Ready time — the match may
          // only go live once EACH side's locked participant count
          // equals team_size. The leaders' Ready flags are still saved.
          const lockedCount = (side: "A" | "B") =>
            gateParts.filter((pt) => pt.side === side && pt.state === "locked").length;
          if (lockedCount("A") !== m.teamSize || lockedCount("B") !== m.teamSize) {
            gateNote = `အသင်းလိုက် ပွဲမှာ နှစ်ဖက်လုံး လူ အပြည့် (${m.teamSize} ယောက် စီ) ဖြစ်မှ ပွဲစနိုင်ပါတယ် — လက်ရှိ A: ${lockedCount("A")}/${m.teamSize}, B: ${lockedCount("B")}/${m.teamSize}။ လိုနေတဲ့ နေရာတွေကို အဖွဲ့သားတွေ ဝင်ဖြည့်ပြီးမှ Ready နှိပ်ပါ (Both sides must be full before the match can start)`;
            await db
              .update(schema.matches)
              .set({ aReady, bReady })
              .where(eq(schema.matches.id, m.id));
            ctx.invalidateQueries();
            return { ok: true, error: gateNote, started: false };
          }
          const allMembersReady = gateParts.every(
            (pt) =>
              pt.playerId === m.playerAId || pt.playerId === m.playerBId || pt.ready === 1,
          );
          if (!allMembersReady) {
            gateNote = "အဖွဲ့လိုက် ပွဲမှာ အဖွဲ့သား အားလုံး Ready ဖြစ်မှ ပွဲစနိုင်ပါတယ် — အဖွဲ့သားတွေကို Match Room (သို့) Team section မှာ Ready နှိပ်ခိုင်းပါ။";
            await db
              .update(schema.matches)
              .set({ aReady, bReady })
              .where(eq(schema.matches.id, m.id));
            ctx.invalidateQueries();
            return { ok: true, error: gateNote, started: false };
          }
        } else {
          const gA = await teamGateFor(db, m.playerAId, m.teamSize);
          const gB = await teamGateFor(db, m.playerBId, m.teamSize);
          if (!(gA && gB)) {
            gateNote = "အဖွဲ့လိုက် ပွဲမှာ Team section မှာ အဖွဲ့သား အားလုံး Ready ဖြစ်မှ ပွဲစနိုင်ပါတယ် — ကိုယ့် အဖွဲ့ကို အရင် ဖွဲ့ပြီး member အားလုံး Ready နှိပ်ခိုင်းပါ။";
            await db
              .update(schema.matches)
              .set({ aReady, bReady })
              .where(eq(schema.matches.id, m.id));
            ctx.invalidateQueries();
            return { ok: true, error: gateNote, started: false };
          }
        }
      }
      const both = aReady === 1 && bReady === 1;
      await db
        .update(schema.matches)
        .set({
          aReady,
          bReady,
          status: both ? "live" : "ready_check",
          startedAt: both ? new Date() : m.startedAt,
        })
        .where(eq(schema.matches.id, m.id));
      const otherId = isA ? m.playerBId : m.playerAId;
      await notify(db, {
        playerId: otherId,
        type: "ready",
        title: "Opponent Ready ဖြစ်ပါပြီ ✅",
        body: `${m.code} — opponent ready နှိပ်ပြီးပါပြီ။`,
        matchId: m.id,
      });
      if (both) {
        for (const pid of [m.playerAId, m.playerBId]) {
          await notify(db, {
            playerId: pid,
            type: "ready",
            title: "Match စပါပြီ 🎮",
            body: `${m.code} စတင်ပါပြီ။ ရလဒ်ကို ပွဲစပြီး သတ်မှတ်ချိန်ကျော်မှ တင်နိုင်ပါတယ်။`,
            matchId: m.id,
          });
        }
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", started: both };
    },
  }),

  submitResult: defineAction({
    description: "Submit a match result with hero and evidence; matching results settle the match, a mismatch opens a dispute.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
      result: z.enum(["win", "lose"]),
      evidence_base64: z.string().max(8_000_000).default(""),
      evidence_mime: z.string().default("image/png"),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), outcome: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ", outcome: "" };
      const meSub = await playerBySession(db, args.player_id, args.session_token);
      if (!meSub) return { ok: false, error: AUTH_ERR, outcome: "" };
      const obSub = ownerPlayerBlock(meSub);
      if (obSub) return { ok: false, error: obSub, outcome: "" };
      if (meSub.status === "temp_banned") return { ok: false, error: TEMP_BAN_ERR, outcome: "" };
      if (m.status !== "live" && m.status !== "result_pending")
        return { ok: false, error: "ရလဒ် တင်လို့ မရသေးပါ", outcome: "" };
      if (!m.startedAt) return { ok: false, error: "Match မစသေးပါ", outcome: "" };
      // Fixed rule (in code): results unlock exactly 6 minutes after start.
      if (Date.now() - m.startedAt.getTime() < RESULT_UNLOCK_MS)
        return {
          ok: false,
          error: "ရလဒ်တင်ခွင့် မပွင့်သေးပါ — ပွဲစပြီး ၆ မိနစ် ပြည့်မှ တင်နိုင်ပါတယ်",
          outcome: "",
        };
      const isA = m.playerAId === args.player_id;
      const isB = m.playerBId === args.player_id;
      if (!isA && !isB) return { ok: false, error: "ဒီ match မှာ မပါဝင်ပါ", outcome: "" };

      // Batch 46 (audit Part 1 §7): per-user quota — at most 20 result
      // submissions per player per hour, claimed atomically BEFORE any
      // evidence validation or blob write below.
      const rlRes = await rateLimit(db, `result:${meSub.id}`, 20, 60 * 60 * 1000);
      if (rlRes) return { ok: false, error: rlRes, outcome: "" };

      // Feature batch (2026-11-30): a Victory/Defeat submission now
      // REQUIRES exactly one screenshot — either uploaded with this
      // call or already stored for the submitter's side (a
      // resubmission keeps the stored one). No screenshot, no result.
      const storedEv = isA ? m.aEvidence : m.bEvidence;
      if (!args.evidence_base64 && !storedEv)
        return {
          ok: false,
          error: "Screenshot သက်သေ ၁ ပုံ တင်ရပါမယ် — screenshot မပါဘဲ ရလဒ် တင်လို့ မရပါ (A result needs exactly one screenshot)",
          outcome: "",
        };

      let evKey = isA ? m.aEvidence : m.bEvidence;
      if (args.evidence_base64) {
        // Evidence goes through the SAME image validation as every other
        // upload (JPG/PNG/WebP magic bytes, ≤3MB). An invalid "screenshot"
        // rejects the WHOLE submission — no result, no evidence recorded.
        const v = validateImage(args.evidence_base64, args.evidence_mime);
        if (v.error || !v.bytes)
          return { ok: false, error: `ရလဒ် screenshot မမှန်ပါ — ${v.error || "ပုံ မမှန်ပါ"}`, outcome: "" };
        try {
          evKey = `evidence/${m.id}/${args.player_id}-${Date.now()}.${v.ext}`;
          await ctx.blobs.put(evKey, v.bytes, { contentType: v.mime });
        } catch {
          return { ok: false, error: "Screenshot သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ", outcome: "" };
        }
      }
      // Write ONLY the submitter's own columns, then re-read: two players
      // submitting at the same moment must never overwrite each other.
      // The write is status-guarded: if a settle/refund claim already
      // finished the match, this submit is a no-op error, never a revive.
      // The FIRST submission starts the fixed 5-minute clock for the other
      // player (first_result_at) — the sweep auto-settles from this single
      // submission if the deadline passes with no second one.
      const isFirstSubmission = !m.aResult && !m.bResult;
      const wrote = await db
        .update(schema.matches)
        .set(
          isA
            ? { aResult: args.result, aEvidence: evKey, status: "result_pending", ...(isFirstSubmission ? { firstResultAt: new Date() } : {}) }
            : { bResult: args.result, bEvidence: evKey, status: "result_pending", ...(isFirstSubmission ? { firstResultAt: new Date() } : {}) },
        )
        .where(
          and(
            eq(schema.matches.id, m.id),
            inArray(schema.matches.status, ["live", "result_pending"]),
          ),
        )
        .returning({ id: schema.matches.id });
      if (wrote.length === 0)
        return { ok: false, error: "Match ပြီးဆုံးသွားပါပြီ", outcome: "" };
      const freshRows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, m.id))
        .limit(1);
      const fresh = freshRows[0] ?? m;
      const aResult = fresh.aResult;
      const bResult = fresh.bResult;

      if (aResult && bResult) {
        const updated = { ...m, aResult, bResult };
        if (
          (aResult === "win" && bResult === "lose") ||
          (aResult === "lose" && bResult === "win")
        ) {
          const winnerId = aResult === "win" ? m.playerAId : m.playerBId;
          await settleMatch(ctx, db, updated, winnerId);
          return { ok: true, error: "", outcome: "confirmed" };
        }
        // Only a still-pending match can become disputed — never flip a
        // match a concurrent settle already completed. The guarded flip
        // doubles as the exactly-once gate for the Telegram dispute
        // dispatch (Batch 21): only the caller that actually flipped
        // the row dispatches.
        const flipped = await db
          .update(schema.matches)
          .set({ status: "disputed" })
          .where(
            and(
              eq(schema.matches.id, m.id),
              eq(schema.matches.status, "result_pending"),
            ),
          )
          .returning({ id: schema.matches.id });
        if (flipped.length === 1) {
          // Best-effort: a Telegram failure must never affect the
          // dispute flow or this response.
          try {
            await notifyTelegramDispute(ctx, db, fresh);
          } catch { /* dispatch is best-effort */ }
        }
        for (const pid of [m.playerAId, m.playerBId]) {
          await notify(db, {
            playerId: pid,
            type: "dispute",
            title: "Dispute ပွင့်ပါပြီ ⚠️",
            body: `${m.code} — နှစ်ဖက် ရလဒ် မတူပါ။ Admin စစ်ဆေးပါမယ်။ Coin တွေ lock ထားဆဲပါ။`,
            matchId: m.id,
          });
        }
        ctx.invalidateQueries();
        return { ok: true, error: "", outcome: "disputed" };
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", outcome: "waiting_opponent" };
    },
  }),

  submitDispute: defineAction({
    description: "File a dispute with a required reason and 1–10 screenshots: from the result step (Batch 40 restored the Dispute button) it opens the dispute and flips a live/result-pending match to disputed; on an already-disputed match it attaches this side's filing. One filing per player per match.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
      // Batch 40: the filer's reason — REQUIRED (non-empty after trim)
      // on every filing; the anti-accidental-tap rule for the
      // restored result-step Dispute button.
      reason: z.string().max(500).default(""),
      // 1–10 screenshots, each {base64, mime} — every image goes
      // through validateImage (JPG/PNG/WebP, ≤3MB).
      images: z
        .array(z.object({ base64: z.string().max(8_000_000), mime: z.string().default("image/png") }))
        .default([]),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      const meD = await playerBySession(db, args.player_id, args.session_token);
      if (!meD) return { ok: false, error: AUTH_ERR };
      const obD = ownerPlayerBlock(meD);
      if (obD) return { ok: false, error: obD };
      if (meD.status === "temp_banned") return { ok: false, error: TEMP_BAN_ERR };
      const isA = m.playerAId === args.player_id;
      const isB = m.playerBId === args.player_id;
      if (!isA && !isB) return { ok: false, error: "ဒီ match မှာ မပါဝင်ပါ" };
      // Same 6-minute unlock window as result submission.
      if (!m.startedAt) return { ok: false, error: "Match မစသေးပါ" };
      if (Date.now() - m.startedAt.getTime() < RESULT_UNLOCK_MS)
        return { ok: false, error: "Dispute တင်ခွင့် မပွင့်သေးပါ — ပွဲစပြီး ၆ မိနစ် ပြည့်မှ တင်နိုင်ပါတယ်" };
      // Batch 40: the result-step Dispute button is back — a dispute
      // may be opened directly from a live / result-pending match
      // (the guarded flip below then moves it to "disputed"), and a
      // second side may still file on an already-disputed match.
      // Mismatched results in submitResult also flip to "disputed"
      // automatically, unchanged. Completed / cancelled matches are
      // closed to new filings.
      if (m.status !== "live" && m.status !== "result_pending" && m.status !== "disputed")
        return { ok: false, error: "ဒီ match အတွက် Dispute တင်လို့ မရတော့ပါ — ပွဲ မစသေးပါ သို့မဟုတ် ပြီးဆုံးသွားပါပြီ (This match cannot be disputed — it has not started or is already finished)" };
      // Batch 40: a reason is REQUIRED on every filing — the
      // owner-agreed guard against accidental Dispute taps.
      const disputeReason = args.reason.trim();
      if (!disputeReason)
        return { ok: false, error: "Dispute အကြောင်းပြချက် ရေးရပါမယ် (A dispute reason is required)" };
      if (args.images.length < 1 || args.images.length > 10)
        return { ok: false, error: "Dispute အတွက် Screenshot ၁ ပုံ မှ ၁၀ ပုံ အထိ တင်ရပါမယ် (1–10 screenshots)" };
      // One filing per player per match — a second side may file its
      // own while the match is already disputed, but never twice.
      const existing = await db
        .select()
        .from(schema.matchDisputes)
        .where(
          and(
            eq(schema.matchDisputes.matchId, m.id),
            eq(schema.matchDisputes.filerId, args.player_id),
          ),
        );
      if (existing.length > 0)
        return { ok: false, error: "သင့် Dispute တင်ပြီးသားပါ — Admin ဆုံးဖြတ်တာကို စောင့်ပါ" };
      // Validate EVERY image before storing any of them.
      const validated: { bytes: Uint8Array; mime: string; ext: string }[] = [];
      for (const img of args.images) {
        const v = validateImage(img.base64, img.mime);
        if (v.error || !v.bytes)
          return { ok: false, error: `Dispute screenshot မမှန်ပါ — ${v.error || "ပုံ မမှန်ပါ"}` };
        validated.push({ bytes: v.bytes, mime: v.mime, ext: v.ext });
      }
      const keys: string[] = [];
      try {
        for (let i = 0; i < validated.length; i++) {
          // H2 (2026-12-08): random suffix (>= 8 hex chars from 8 random
          // bytes) so dispute evidence keys cannot be guessed from the
          // timestamp alone — the old key was matchId/playerId/index/time
          // only, all enumerable.
          const randHex = Array.from(cryptoRandomBytes(8), (b) => b.toString(16).padStart(2, "0")).join("");
          const key = `dispute/${m.id}/${args.player_id}-${i}-${Date.now()}-${randHex}.${validated[i]!.ext}`;
          await ctx.blobs.put(key, validated[i]!.bytes, { contentType: validated[i]!.mime });
          keys.push(key);
        }
      } catch {
        return { ok: false, error: "Screenshot သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ" };
      }
      await db.insert(schema.matchDisputes).values({
        matchId: m.id,
        filerId: args.player_id,
        side: isA ? "A" : "B",
        evidenceKeys: JSON.stringify(keys),
        reason: disputeReason,
      });
      // Flip to disputed (guarded — a concurrent settle wins and this
      // filing then simply stays on record for the admin). Only the
      // caller that actually flips dispatches the Telegram alert.
      const flipped = await db
        .update(schema.matches)
        .set({ status: "disputed" })
        .where(
          and(
            eq(schema.matches.id, m.id),
            inArray(schema.matches.status, ["live", "result_pending"]),
          ),
        )
        .returning({ id: schema.matches.id });
      if (flipped.length === 1) {
        try {
          await notifyTelegramDispute(ctx, db, m);
        } catch { /* dispatch is best-effort */ }
      }
      for (const pid of [m.playerAId, m.playerBId]) {
        await notify(db, {
          playerId: pid,
          type: "dispute",
          title: "Dispute ပွင့်ပါပြီ ⚠️",
          body: `${m.code} — ${meD.name} က Dispute တင်ပါတယ်။ Admin စစ်ဆေးပါမယ်။ Coin တွေ lock ထားဆဲပါ။`,
          matchId: m.id,
        });
      }
      await logAct(db, meD.name, `Filed dispute on match ${m.code} with ${keys.length} screenshot(s)`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  cancelMatch: defineAction({
    description: "Cancel a match before it starts and refund all locked stakes.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      const meCan = await playerBySession(db, args.player_id, args.session_token);
      if (!meCan) return { ok: false, error: AUTH_ERR };
      const obCan = ownerPlayerBlock(meCan);
      if (obCan) return { ok: false, error: obCan };
      if (meCan.status === "temp_banned") return { ok: false, error: TEMP_BAN_ERR };
      if (m.status === "completed" || m.status === "cancelled")
        return { ok: false, error: "ပြီးဆုံးပြီး match ပါ" };
      if (m.playerAId !== args.player_id && m.playerBId !== args.player_id)
        return { ok: false, error: "ဒီ match မှာ မပါဝင်ပါ" };
      // HOST-ONLY CANCEL (Batch 45, owner 20:30 — ALL sizes, lobby
      // phase only): while the match is still filling (ready_check),
      // ONLY the challenge creator (host = playerA) may cancel/delete
      // it. The other leader and every participant are rejected here;
      // their exit is Leave (leaveMatchSlot — full refund, slot
      // reopens). Live matches are NOT touched by this rule: the
      // pre-result live cancel below keeps its existing behaviour.
      if (m.status === "ready_check" && args.player_id !== m.playerAId)
        return { ok: false, error: "ပွဲကို ဖျက်ခွင့် ပွဲထောင်သူ (host) မှာပဲ ရှိပါတယ် — ကိုယ် ထွက်ချင်ရင် Lobby မှ ထွက်ပါ (Only the host can cancel this match — use Leave to exit)" };
      // READY = COMMITMENT (Owner rule): once EITHER player has pressed
      // Ready, the match must be played — participant cancel is closed.
      // The only remaining exit is the ready-timeout sweep (opponent never
      // readies before the deadline → sweep cancels and refunds both).
      if (m.aReady === 1 || m.bReady === 1)
        return { ok: false, error: "Ready နှိပ်ပြီးသား ပွဲကို ဖျက်လို့ မရပါ — Ready နှိပ်ပြီးရင် ဆော့ကို ဆော့ရပါမယ် (Once either player presses Ready, the match must be played — cancel is closed)" };
      // H2 (loss-escape fix): participants may cancel ONLY before any
      // result exists — lobby / ready / live with neither side submitted.
      // result_pending and disputed matches resolve via admin alone.
      if (
        (m.status !== "ready_check" && m.status !== "live") ||
        m.aResult !== "" ||
        m.bResult !== ""
      )
        return { ok: false, error: "ရလဒ် တင်ပြီးသား match ကို player က cancel လို့ မရပါ — Admin ပဲ ဆုံးဖြတ်နိုင်ပါတယ် (A match with a submitted result can only be resolved by an admin)" };
      const refunded = await refundMatch(db, m, "Match cancel — refund");
      if (!refunded) return { ok: false, error: "ပြီးဆုံးပြီး match ပါ" };
      // Batch 45 (20:30): a HOST cancel in the lobby phase handles the
      // challenge exactly like the kick-void path — every lock has been
      // refunded by refundMatch above, and the challenge returns to
      // "open" so the lobby can form again. Logged like the kick path.
      // Live cancels never reopen (the match had already started).
      if (m.status === "ready_check") {
        await db
          .update(schema.challenges)
          .set({ status: "open" })
          .where(
            and(
              eq(schema.challenges.id, m.challengeId),
              eq(schema.challenges.status, "matched"),
            ),
          );
        await logAct(db, meCan.name, `Host-cancelled ${m.code} in the lobby; all locks refunded, challenge reopened`);
      }
      // Reputation hit for the cancelling side when match had started.
      if (m.status === "live") {
        const p = await getPlayer(db, args.player_id);
        if (p) {
          await db
            .update(schema.players)
            .set({ reputation: Math.max(0, p.reputation - 5) })
            .where(eq(schema.players.id, p.id));
        }
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  // Batch 7 E + Batch 8: kicking while the match is in ready_check.
  // Two shapes: (1) kicking the ACCEPTING LEADER (playerB, creator
  // only) cancels the match via an atomic ready_check -> cancelled
  // claim (exactly-once), releases EVERY lock placed for the match —
  // all snapshot participants in a team match — cancels pending
  // referral rows, and returns the challenge to "open". (2) Kicking a
  // NON-LEADER snapshot participant (creator or that side's leader)
  // refunds just that member and removes their row; the match
  // continues only if a team member outside the snapshot refills the
  // slot with their own lock, otherwise the match is voided exactly
  // like (1). No punishment or ban state is ever written, and every
  // guard rejects with zero state change.
  kickParticipant: defineAction({
    description: "Remove a participant from a team match room before it starts (not available in 1v1).",
    request: z.object({
      match_id: z.number(),
      // The player to remove (the brief's { match_id, player_id }). The
      // CALLER is the session actor: actor_player_id is injected by the
      // client proxy and validated against session_token, exactly like
      // every other action — player_id here is never trusted as caller.
      player_id: z.number(),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.actor_player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obK = ownerPlayerBlock(me);
      if (obK) return { ok: false, error: obK };
      if (me.status === "temp_banned") return { ok: false, error: TEMP_BAN_ERR };
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      // Batch 11: kick does NOT exist in 1v1 — team matches (2v2–5v5) only.
      if (m.teamSize === 1)
        return { ok: false, error: "1v1 ပွဲမှာ ကန်ထုတ်တာ မရှိပါ — Kick ကို အသင်းလိုက် ပွဲ (2v2–5v5) မှာပဲ သုံးလို့ရပါတယ် (Kick is not available in 1v1)" };
      if (args.player_id === me.id)
        return { ok: false, error: "ကိုယ့်ကိုယ်ကို ကန်ထုတ်လို့ မရပါ" };
      if (m.status !== "ready_check")
        return { ok: false, error: "ကန်ထုတ်တာကို Ready အဆင့် (ready_check) မှာပဲ လုပ်လို့ရပါတယ် — ပွဲစပြီးရင် မရပါ" };
      if (args.player_id === m.playerAId)
        return { ok: false, error: "Lobby ထောင်သူကို ကန်ထုတ်လို့ မရပါ" };
      const target = await getPlayer(db, args.player_id);
      if (!target) return { ok: false, error: "Player မတွေ့ပါ" };
      // Batch 8: the kickable set is the accepting leader (playerB —
      // the original Batch 7 kick) PLUS, in a snapshot team match, any
      // non-leader participant row. Anyone else is not in this match.
      const kickParts = await participantsFor(db, m.id);
      const targetPart = kickParts.find((pt) => pt.playerId === args.player_id);
      if (args.player_id !== m.playerBId && (!targetPart || targetPart.state !== "locked"))
        return { ok: false, error: "ဒီ player က ဒီ match ထဲမှာ မပါဝင်ပါ" };
      // ── LEADER KICK (target = the accepting leader, playerB) ──────
      // The proven Batch 7 semantics, extended to the snapshot: claim
      // ready_check -> cancelled atomically (exactly-once), refund
      // EVERY lock placed for the match (all participants when a
      // snapshot exists, otherwise the two leaders), cancel pending
      // referral rows, reopen the challenge. Only the lobby creator
      // may kick the accepting leader.
      if (args.player_id === m.playerBId) {
        if (m.playerAId !== me.id)
          return { ok: false, error: "Lobby ထောင်သူပဲ ကန်ထုတ်လို့ရပါတယ် (Only the lobby creator can kick)" };
        const claim = await db
          .update(schema.matches)
          .set({ status: "cancelled" })
          .where(
            and(
              eq(schema.matches.id, m.id),
              eq(schema.matches.status, "ready_check"),
            ),
          )
          .returning({ id: schema.matches.id });
        if (claim.length === 0)
          return { ok: false, error: "Match အခြေအနေ ပြောင်းသွားပါပြီ — ပြန်စစ်ပါ" };
        if (kickParts.length > 0) {
          await refundAllParticipants(db, m, "Kick — lobby reopened, lock released", [target.id]);
        } else {
          for (const pid of [m.playerBId, m.playerAId]) {
            const p = await getPlayer(db, pid);
            if (!p) continue;
            const nb = p.balance + m.stake;
            await db
              .update(schema.players)
              .set({
                balance: nb,
                lockedCoins: Math.max(0, p.lockedCoins - m.stake),
              })
              .where(eq(schema.players.id, pid));
            await addTxn(db, {
              playerId: pid,
              type: "refund",
              amount: m.stake,
              balanceAfter: nb,
              note: `Kick — lobby reopened, lock released — ${m.code}`,
              matchId: m.id,
            });
          }
          await db
            .update(schema.referralCommissions)
            .set({ status: "cancelled" })
            .where(
              and(
                eq(schema.referralCommissions.matchId, m.id),
                eq(schema.referralCommissions.status, "pending"),
              ),
            );
        }
        // Re-list the challenge as an open lobby.
        await db
          .update(schema.challenges)
          .set({ status: "open" })
          .where(
            and(
              eq(schema.challenges.id, m.challengeId),
              eq(schema.challenges.status, "matched"),
            ),
          );
        await notify(db, {
          playerId: target.id,
          type: "match",
          title: "🚪 Lobby မှ ကန်ထုတ်ခံရပါတယ်",
          body: `${me.name} (lobby ထောင်သူ) က သင့်ကို ${m.code} lobby မှ ကန်ထုတ်ပါတယ် — lock ထားတဲ့ ${m.stake} coins အပြည့် ပြန်အမ်းပြီးပါပြီ။ Lobby ပြန်ပွင့်နေပါတယ် — ပြန်ဝင်ချင်ရင် ပြန် accept လို့ရပါတယ်။`,
        });
        await logAct(db, me.name, `Kicked ${target.name} from ${m.code}; locks released, lobby reopened`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }

      // ── ROSTER KICK (target = a non-leader snapshot participant) ──
      // Caller: the lobby creator, or the leader of the target's own
      // side. The kicked member's lock is refunded exactly once and
      // their participant row removed. The match then continues ONLY
      // if the side still fields team_size staking players: a team
      // member outside the snapshot who can cover the stake refills
      // the slot (and locks). Otherwise the match is void — everyone
      // else is refunded and the challenge reopens, like a leader kick.
      if (!targetPart) return { ok: false, error: "ဒီ player က ဒီ match ထဲမှာ မပါဝင်ပါ" };
      const sideLeaderId = targetPart.side === "A" ? m.playerAId : m.playerBId;
      if (me.id !== m.playerAId && me.id !== sideLeaderId)
        return { ok: false, error: "Lobby ထောင်သူ (သို့) အသင်းခေါင်းဆောင်ပဲ ကန်ထုတ်လို့ရပါတယ်" };
      {
        const nb = target.balance + targetPart.stake;
        await db
          .update(schema.players)
          .set({
            balance: nb,
            lockedCoins: Math.max(0, target.lockedCoins - targetPart.stake),
          })
          .where(eq(schema.players.id, target.id));
        await addTxn(db, {
          playerId: target.id,
          type: "refund",
          amount: targetPart.stake,
          balanceAfter: nb,
          note: `Kick — lock released — ${m.code}`,
          matchId: m.id,
        });
        await db
          .delete(schema.matchParticipants)
          .where(eq(schema.matchParticipants.id, targetPart.id));
        await db
          .update(schema.referralCommissions)
          .set({ status: "cancelled" })
          .where(
            and(
              eq(schema.referralCommissions.matchId, m.id),
              eq(schema.referralCommissions.status, "pending"),
              eq(schema.referralCommissions.referredId, target.id),
            ),
          );
      }
      // Batch 45: refill candidates go through THE shared placement
      // guard (matchPlacementBlock) — the old filter excluded only
      // current participants + the kicked target, so a refill could
      // pull the OPPOSING side's leader (or a member of both teams)
      // into the slot and show one player on both teams. Blocked
      // candidates are skipped, never errors: the first CLEAN
      // candidate refills; if none is clean the void path below runs.
      const candidates: { player: PlayerRow; ready: boolean }[] = [];
      for (const e of await teamRosterFor(db, sideLeaderId, 5)) {
        if (e.player.id === target.id) continue;
        if (await matchPlacementBlock(db, m, e.player.id)) continue;
        candidates.push(e);
      }
      let refilled = false;
      for (const cand of candidates) {
        const lock = await db
          .update(schema.players)
          .set({
            balance: sql`${schema.players.balance} - ${m.stake}`,
            lockedCoins: sql`${schema.players.lockedCoins} + ${m.stake}`,
          })
          .where(
            and(
              eq(schema.players.id, cand.player.id),
              gte(schema.players.balance, m.stake),
            ),
          )
          .returning({ balance: schema.players.balance });
        const nbC = lock[0]?.balance;
        if (nbC === undefined) continue;
        await db.insert(schema.matchParticipants).values({
          matchId: m.id,
          playerId: cand.player.id,
          side: targetPart.side,
          stake: m.stake,
          ready: cand.ready ? 1 : 0,
          state: "locked",
        });
        await addTxn(db, {
          playerId: cand.player.id,
          type: "lock",
          amount: -m.stake,
          balanceAfter: nbC,
          note: `Coin lock — match ${m.code} (slot refill)`,
        });
        await notify(db, {
          playerId: cand.player.id,
          type: "challenge_accepted",
          title: "အသင်းလိုက် Match မှာ နေရာ ရပါတယ် ⚔️",
          body: `${m.code} မှာ လစ်လပ်နေတဲ့ နေရာကို သင် ဝင်ပြီး stake ${m.stake} coins lock လုပ်ထားပါတယ် — Team section မှာ Ready နှိပ်ပေးပါ။`,
          matchId: m.id,
        });
        refilled = true;
        break;
      }
      if (refilled) {
        await notify(db, {
          playerId: target.id,
          type: "match",
          title: "🚪 Lobby မှ ကန်ထုတ်ခံရပါတယ်",
          body: `${me.name} က သင့်ကို ${m.code} lobby မှ ကန်ထုတ်ပါတယ် — lock ထားတဲ့ ${m.stake} coins အပြည့် ပြန်အမ်းပြီးပါပြီ။`,
        });
        await logAct(db, me.name, `Kicked roster member ${target.name} from ${m.code}; slot refilled`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
      // No refill: void the match (exactly-once claim), refund every
      // remaining participant, reopen the challenge.
      const claim2 = await db
        .update(schema.matches)
        .set({ status: "cancelled" })
        .where(
          and(
            eq(schema.matches.id, m.id),
            eq(schema.matches.status, "ready_check"),
          ),
        )
        .returning({ id: schema.matches.id });
      if (claim2.length === 0)
        return { ok: false, error: "Match အခြေအနေ ပြောင်းသွားပါပြီ — ပြန်စစ်ပါ" };
      await refundAllParticipants(db, m, "Kick — lobby reopened, lock released", [target.id]);
      await db
        .update(schema.challenges)
        .set({ status: "open" })
        .where(
          and(
            eq(schema.challenges.id, m.challengeId),
            eq(schema.challenges.status, "matched"),
          ),
        );
      await notify(db, {
        playerId: target.id,
        type: "match",
        title: "🚪 Lobby မှ ကန်ထုတ်ခံရပါတယ်",
        body: `${me.name} က သင့်ကို ${m.code} lobby မှ ကန်ထုတ်ပါတယ် — lock ထားတဲ့ ${m.stake} coins အပြည့် ပြန်အမ်းပြီးပါပြီ။ Lobby ပြန်ပွင့်နေပါတယ်။`,
      });
      await logAct(db, me.name, `Kicked roster member ${target.name} from ${m.code}; no refill — match voided, lobby reopened`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  // Batch 7 H: invite a FRIEND into this lobby. Choice: the inviter may
  // be the creator OR the other participant (both are match
  // participants in this model). Only while the match is in ready_check
  // (the lobby phase — a match row exists only once a lobby is
  // accepted, and the notification deep-link needs its match_id; the
  // invited friend lands in the room and takes a slot through the
  // normal team/accept flows). Anti-spam: at most ONE invite per
  // (match, friend) per 5 minutes via the shared DB rate limiter — a
  // throttled retry writes no notification.
  inviteToMatch: defineAction({
    description: "Invite a friend into an open slot of the signed-in player's match room.",
    request: z.object({
      match_id: z.number().int().default(0),
      challenge_id: z.number().int().default(0),
      player_id: z.number(),
      friend_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obI = ownerPlayerBlock(me);
      if (obI) return { ok: false, error: obI };
      // Batch 13: exactly ONE target — a match (ready_check) or an open
      // challenge (open lobby). Both or neither is a malformed invite.
      const hasMatch = args.match_id > 0;
      const hasChallenge = args.challenge_id > 0;
      if (hasMatch === hasChallenge)
        return { ok: false, error: "ဖိတ်မယ့် lobby ကို တိတိကျကျ ရွေးပါ (Pick exactly one lobby to invite to)" };
      if (hasChallenge) {
        const chRows = await db
          .select()
          .from(schema.challenges)
          .where(eq(schema.challenges.id, args.challenge_id))
          .limit(1);
        const ch = chRows[0];
        if (!ch || ch.status !== "open")
          return { ok: false, error: "ဒီ lobby က ဖိတ်လို့ရတဲ့ အဆင့် မဟုတ်တော့ပါ" };
        if (ch.creatorId !== me.id)
          return { ok: false, error: "Lobby ထောင်သူပဲ ဖိတ်လို့ရပါတယ်" };
        if (args.friend_id === me.id)
          return { ok: false, error: "ကိုယ့်ကိုယ်ကို ဖိတ်လို့ မရပါ" };
        const chTarget = await getPlayer(db, args.friend_id);
        if (!chTarget) return { ok: false, error: "Player မတွေ့ပါ" };
        if (effectiveRole(chTarget) === "owner")
          return { ok: false, error: "ဒီ player ကို ဖိတ်လို့ မရပါ" };
        const frCh = await db
          .select()
          .from(schema.friends)
          .where(
            and(
              eq(schema.friends.playerId, me.id),
              eq(schema.friends.friendId, chTarget.id),
            ),
          );
        if (frCh.length === 0)
          return { ok: false, error: "သူငယ်ချင်း မဟုတ်သူကို ဖိတ်လို့ မရပါ — အရင် Add Friend လုပ်ပါ" };
        const rlCh = await rateLimit(db, `invite-ch:${ch.id}:${chTarget.id}`, 1, 5 * 60 * 1000);
        if (rlCh)
          return { ok: false, error: "ဒီ friend ကို ခုနကပဲ ဖိတ်ပြီးပါပြီ — ၅ မိနစ် စောင့်ပြီးမှ ပြန်ဖိတ်ပါ" };
        await notify(db, {
          playerId: chTarget.id,
          type: "invite",
          title: "📩 Lobby ဖိတ်ခေါ်ချက်",
          body: `${me.name} က သင့်ကို lobby ထဲ ဖိတ်ပါတယ် — Lobby ထဲ ဝင်ကြည့်ရန် နှိပ်ပါ`,
          challengeId: ch.id,
          matchId: null,
        });
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      if (m.status !== "ready_check")
        return { ok: false, error: "ဒီ lobby က ဖိတ်လို့ရတဲ့ အဆင့် မဟုတ်တော့ပါ — Ready အဆင့်မှာပဲ ဖိတ်လို့ရပါတယ်" };
      if (m.playerAId !== me.id && m.playerBId !== me.id)
        return { ok: false, error: "ဒီ match မှာ ပါဝင်သူပဲ ဖိတ်လို့ရပါတယ်" };
      if (args.friend_id === me.id)
        return { ok: false, error: "ကိုယ့်ကိုယ်ကို ဖိတ်လို့ မရပါ" };
      if (args.friend_id === m.playerAId || args.friend_id === m.playerBId)
        return { ok: false, error: "ဒီ player က match ထဲမှာ ရှိနှင့်ပြီးသားပါ" };
      // Batch 45: the shared placement guard — a friend who already
      // holds a participant slot on either side, or who sits in BOTH
      // leaders' teams, cannot be invited into this match (the invite
      // would only lead to a join that joinMatchSlot must reject).
      const blockInv = await matchPlacementBlock(db, m, args.friend_id);
      if (blockInv === "IN_MATCH")
        return { ok: false, error: PLACEMENT_IN_MATCH_ERR };
      if (blockInv === "BOTH_TEAMS")
        return { ok: false, error: PLACEMENT_BOTH_TEAMS_ERR };
      const target = await getPlayer(db, args.friend_id);
      if (!target) return { ok: false, error: "Player မတွေ့ပါ" };
      if (effectiveRole(target) === "owner")
        return { ok: false, error: "ဒီ player ကို ဖိတ်လို့ မရပါ" };
      // Friends only — the same one-directional friends rows the rest
      // of the app uses (inviter added the target).
      const fr = await db
        .select()
        .from(schema.friends)
        .where(
          and(
            eq(schema.friends.playerId, me.id),
            eq(schema.friends.friendId, target.id),
          ),
        );
      if (fr.length === 0)
        return { ok: false, error: "သူငယ်ချင်း မဟုတ်သူကို ဖိတ်လို့ မရပါ — အရင် Add Friend လုပ်ပါ" };
      const rl = await rateLimit(db, `invite:${m.id}:${target.id}`, 1, 5 * 60 * 1000);
      if (rl)
        return { ok: false, error: "ဒီ friend ကို ခုနကပဲ ဖိတ်ပြီးပါပြီ — ၅ မိနစ် စောင့်ပြီးမှ ပြန်ဖိတ်ပါ" };
      await notify(db, {
        playerId: target.id,
        type: "invite",
        title: "📩 Lobby ဖိတ်ခေါ်ချက်",
        body: `${me.name} က သင့်ကို lobby ထဲ ဖိတ်ပါတယ် — Match Room ထဲ ဝင်ကြည့်ရန် နှိပ်ပါ`,
        matchId: m.id,
      });
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  // Batch 11 item 5b + Batch 45 (corrected) OPEN JOIN: ANY signed-in
  // player takes an EMPTY snapshot slot of a ready_check team match
  // (2v2–5v5) — no team-pool membership is required any more, and the
  // caller CHOOSES the side (`side` arg; the room and the board render
  // per-side Join buttons). Without a side the first non-full side is
  // taken (older clients). The caller locks the match stake with the
  // same guarded atomic update acceptChallenge uses; a failed lock
  // changes nothing. Referral pending rows mirror acceptChallenge
  // exactly, and both leaders are notified.
  joinMatchSlot: defineAction({
    description: "Join an open slot on a chosen side of a team match room (any signed-in player, no team membership required).",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
      // Batch 45 (corrected): the side the player chooses to join.
      // Optional for older clients — omitted = first non-full side.
      side: z.enum(["A", "B"]).optional(),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1")
        return { ok: false, error: "Emergency mode — slot ဝင်ခြင်း ယာယီပိတ်ထားပါတယ်" };
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obJ = ownerPlayerBlock(me);
      if (obJ) return { ok: false, error: obJ };
      if (me.status === "perm_banned" || me.status === "temp_banned")
        return { ok: false, error: "Account ban ခံထားရပါတယ်" };
      if (!idsComplete(me)) return { ok: false, error: IDS_GATE_ERR };
      // Lobby guard (Batch 13 Add.3 Item 9: THE shared guard —
      // lobbyBlockReason, also used by createChallenge / acceptChallenge).
      // The match being joined is EXCLUDED from the IN_MATCH scan, so a
      // player already inside THIS match still gets the
      // already-participant rejection below with its own message; any
      // OTHER unfinished match (or an open lobby of their own) blocks.
      const blockJ = await lobbyBlockReason(db, me.id, args.match_id);
      if (blockJ === "OWN_LOBBY") return { ok: false, error: OWN_LOBBY_JOIN_ERR };
      if (blockJ === "IN_MATCH") return { ok: false, error: UNFINISHED_MATCH_ERR };
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      if (m.teamSize < 2)
        return { ok: false, error: "Slot ဝင်တာကို အသင်းလိုက် ပွဲ (2v2–5v5) မှာပဲ လုပ်လို့ရပါတယ်" };
      if (m.status !== "ready_check")
        return { ok: false, error: "ဒီ match က slot ဝင်လို့ရတဲ့ အဆင့် မဟုတ်တော့ပါ — Ready အဆင့်မှာပဲ ဝင်လို့ရပါတယ်" };
      const parts = await participantsFor(db, m.id);
      // Batch 45 (corrected): SELF-joins use the OPEN guard only —
      // already a leader of either side, or already a participant on
      // EITHER side, rejects with the polite first-person wording.
      // There is NO team-membership gate and NO both-teams rejection
      // here: the player picks the side, so a player who happens to
      // be in both leaders' teams joins once, on the side they chose.
      const blockP = await matchPlacementBlockOpen(db, m, me.id);
      if (blockP === "IN_MATCH")
        return { ok: false, error: "သင် ဒီ match မှာ ပါဝင်ပြီးသားပါ — တစ်ပွဲထဲ နှစ်ခါ ဝင်လို့ မရပါ (You are already in this match)" };
      // The chosen side (per-side Join buttons pass it). No side =
      // first non-full side, A then B (older clients).
      let side: "A" | "B";
      if (args.side) {
        side = args.side;
      } else {
        const cA = parts.filter((pt) => pt.side === "A" && pt.state === "locked").length;
        const cB = parts.filter((pt) => pt.side === "B" && pt.state === "locked").length;
        if (cA < m.teamSize) side = "A";
        else if (cB < m.teamSize) side = "B";
        else return { ok: false, error: "နှစ်ဖက်လုံး လူ ပြည့်နေပါပြီ — slot မလွတ်တော့ပါ (Both sides are full)" };
      }
      const sideCount = parts.filter(
        (pt) => pt.side === side && pt.state === "locked",
      ).length;
      if (sideCount >= m.teamSize)
        return { ok: false, error: `Team ${side} မှာ လူ ပြည့်နေပါပြီ — slot မလွတ်တော့ပါ` };
      // Ready seed: if the joiner happens to be in the CHOSEN side
      // leader's team pool, keep their Team-section ready flag (the
      // pre-open-join behaviour for team members); an open joiner
      // with no team simply starts unready. Membership is never
      // required — this only preserves a flag that already exists.
      const sideLeaderId = side === "A" ? m.playerAId : m.playerBId;
      const myPoolEntry = (await teamPoolFor(db, sideLeaderId)).find(
        (e) => e.player.id === me.id,
      );
      // Guarded stake lock: balance and locked move together, only
      // while the CURRENT balance still covers the stake.
      const lock = await db
        .update(schema.players)
        .set({
          balance: sql`${schema.players.balance} - ${m.stake}`,
          lockedCoins: sql`${schema.players.lockedCoins} + ${m.stake}`,
        })
        .where(
          and(
            eq(schema.players.id, me.id),
            gte(schema.players.balance, m.stake),
          ),
        )
        .returning({ balance: schema.players.balance });
      const nb = lock[0]?.balance;
      if (nb === undefined)
        return { ok: false, error: "Coin မလုံလောက်ပါ — stake ဖိုး coin ရှိရပါမယ်" };
      // Re-check the slot after locking: if a racing join filled the
      // side meanwhile, compensate the lock and reject — no state change.
      const freshParts = await participantsFor(db, m.id);
      const freshCount = freshParts.filter(
        (pt) => pt.side === side && pt.state === "locked",
      ).length;
      if (freshCount >= m.teamSize) {
        await db
          .update(schema.players)
          .set({
            balance: sql`${schema.players.balance} + ${m.stake}`,
            lockedCoins: sql`${schema.players.lockedCoins} - ${m.stake}`,
          })
          .where(eq(schema.players.id, me.id));
        return { ok: false, error: `Team ${side} မှာ လူ ပြည့်သွားပါပြီ — slot မလွတ်တော့ပါ` };
      }
      await addTxn(db, {
        playerId: me.id,
        type: "lock",
        amount: -m.stake,
        balanceAfter: nb,
        note: `Coin lock — match ${m.code} (slot join)`,
      });
      await db.insert(schema.matchParticipants).values({
        matchId: m.id,
        playerId: me.id,
        side,
        stake: m.stake,
        ready: myPoolEntry?.ready ? 1 : 0,
        state: "locked",
      });
      if (me.referredById) {
        await db.insert(schema.referralCommissions).values({
          referrerId: me.referredById,
          referredId: me.id,
          matchId: m.id,
          feeAmount: m.feeAmount,
          percent: m.referralPercentX100,
          commission: 0,
          status: "pending",
        });
      }
      for (const lid of [m.playerAId, m.playerBId]) {
        await notify(db, {
          playerId: lid,
          type: "match",
          title: "👥 Slot တစ်ခု ပြည့်ပါပြီ",
          body: `${m.code} — ${me.name} က Team ${side} မှာ ဝင်ပြီး slot ဖြည့်လိုက်ပါတယ်။`,
          matchId: m.id,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  // Batch 45 (20:20 refinement, widened 20:30): LEAVE a filling lobby —
  // any participant of a ready_check match (1v1 through 5v5) may leave
  // before the match starts. A NON-LEADER participant's stake lock is released IN FULL
  // (the exact writes the roster-kick path makes: balance +stake,
  // locked −stake, refund txn, participant row deleted, their pending
  // referral row cancelled) and the freed slot reopens for anyone —
  // the lobby stays on the board. A LEADER leaving follows the
  // leader-kick void pattern exactly: atomic ready_check → cancelled
  // claim, EVERY lock refunded, challenge reopened. No punishment state
  // is ever written. (cancelMatch is not this: it is leader-only,
  // whole-match, and closes once anyone readies.)
  leaveMatchSlot: defineAction({
    description: "Leave a still-filling lobby before it starts (any size, 1v1 included): a participant's stake is refunded in full and the slot reopens; a leader leaving voids the match and reopens the challenge.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obL = ownerPlayerBlock(me);
      if (obL) return { ok: false, error: obL };
      if (me.status === "temp_banned") return { ok: false, error: TEMP_BAN_ERR };
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      // Batch 45 (20:30 widening): leave applies to ALL sizes — in a
      // 1v1 both players are leaders, so the leader-void branch below
      // handles it; in team matches non-leader participants take the
      // refund-and-reopen-slot branch.
      if (m.status !== "ready_check")
        return { ok: false, error: "ထွက်လို့ရတာကို Ready အဆင့် (ပွဲ မစသေး) မှာပဲ လုပ်လို့ရပါတယ် — ပွဲစပြီးရင် မရပါ" };
      const parts = await participantsFor(db, m.id);
      const myPart = parts.find((pt) => pt.playerId === me.id && pt.state === "locked");
      const isLeader = me.id === m.playerAId || me.id === m.playerBId;
      if (!isLeader && !myPart)
        return { ok: false, error: "သင် ဒီ match မှာ မပါဝင်ပါ" };
      // ── LEADER LEAVE → void + reopen (leader-kick pattern) ──────
      if (isLeader) {
        const claim = await db
          .update(schema.matches)
          .set({ status: "cancelled" })
          .where(
            and(
              eq(schema.matches.id, m.id),
              eq(schema.matches.status, "ready_check"),
            ),
          )
          .returning({ id: schema.matches.id });
        if (claim.length === 0)
          return { ok: false, error: "Match အခြေအနေ ပြောင်းသွားပါပြီ — ပြန်စစ်ပါ" };
        if (parts.length > 0) {
          await refundAllParticipants(db, m, "Leave — lobby reopened, lock released", []);
        } else {
          for (const pid of [m.playerAId, m.playerBId]) {
            const p = await getPlayer(db, pid);
            if (!p) continue;
            const nb = p.balance + m.stake;
            await db
              .update(schema.players)
              .set({
                balance: nb,
                lockedCoins: Math.max(0, p.lockedCoins - m.stake),
              })
              .where(eq(schema.players.id, pid));
            await addTxn(db, {
              playerId: pid,
              type: "refund",
              amount: m.stake,
              balanceAfter: nb,
              note: `Leave — lobby reopened, lock released — ${m.code}`,
              matchId: m.id,
            });
          }
          await db
            .update(schema.referralCommissions)
            .set({ status: "cancelled" })
            .where(
              and(
                eq(schema.referralCommissions.matchId, m.id),
                eq(schema.referralCommissions.status, "pending"),
              ),
            );
        }
        await db
          .update(schema.challenges)
          .set({ status: "open" })
          .where(
            and(
              eq(schema.challenges.id, m.challengeId),
              eq(schema.challenges.status, "matched"),
            ),
          );
        const otherLeaderId = me.id === m.playerAId ? m.playerBId : m.playerAId;
        await notify(db, {
          playerId: otherLeaderId,
          type: "match",
          title: "🚪 Leader ထွက်သွားပါတယ် — Lobby ပြန်ပွင့်ပါပြီ",
          body: `${me.name} က ${m.code} lobby မှ ထွက်သွားပါတယ် — lock ထားတဲ့ coin အားလုံး ပြန်အမ်းပြီး lobby ပြန်ပွင့်နေပါတယ်။`,
        });
        await logAct(db, me.name, `Left ${m.code} as leader; locks released, lobby reopened`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
      // ── PARTICIPANT LEAVE → full refund, slot reopens ───────────
      if (!myPart) return { ok: false, error: "သင် ဒီ match မှာ မပါဝင်ပါ" };
      {
        const nb = me.balance + myPart.stake;
        await db
          .update(schema.players)
          .set({
            balance: nb,
            lockedCoins: Math.max(0, me.lockedCoins - myPart.stake),
          })
          .where(eq(schema.players.id, me.id));
        await addTxn(db, {
          playerId: me.id,
          type: "refund",
          amount: myPart.stake,
          balanceAfter: nb,
          note: `Leave — lock released — ${m.code}`,
          matchId: m.id,
        });
        await db
          .delete(schema.matchParticipants)
          .where(eq(schema.matchParticipants.id, myPart.id));
        await db
          .update(schema.referralCommissions)
          .set({ status: "cancelled" })
          .where(
            and(
              eq(schema.referralCommissions.matchId, m.id),
              eq(schema.referralCommissions.status, "pending"),
              eq(schema.referralCommissions.referredId, me.id),
            ),
          );
      }
      for (const lid of [m.playerAId, m.playerBId]) {
        await notify(db, {
          playerId: lid,
          type: "match",
          title: "🚪 Slot တစ်ခု လွတ်သွားပါပြီ",
          body: `${m.code} — ${me.name} က Team ${myPart.side} မှ ထွက်သွားပါတယ် — slot ပြန်လွတ်နေပါပြီ။`,
          matchId: m.id,
        });
      }
      await logAct(db, me.name, `Left slot in ${m.code} (Team ${myPart.side}); lock released`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  // Batch 11 item 10: TEAM SWAP — a locked snapshot participant (either
  // leader included) moves to an EMPTY slot on the OPPOSING side during
  // ready_check. Only the participant row's side flips and its ready
  // flag clears (a leader's a_ready/b_ready column clears too); the
  // stake lock and the ownership columns (playerAId / playerBId /
  // challenge creator) never move. Settlement derives the winning side
  // from the winning leader's row, so a swapped leader wins for the
  // side they ended on.
  swapTeamSlot: defineAction({
    description: "Swap a participant between teams during ready check.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obS = ownerPlayerBlock(me);
      if (obS) return { ok: false, error: obS };
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.id, args.match_id))
        .limit(1);
      const m = rows[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      if (m.teamSize < 2)
        return { ok: false, error: "ဘက် ပြောင်းတာကို အသင်းလိုက် ပွဲ (2v2–5v5) မှာပဲ လုပ်လို့ရပါတယ်" };
      if (m.status !== "ready_check")
        return { ok: false, error: "ဘက် ပြောင်းတာကို Ready အဆင့်မှာပဲ လုပ်လို့ရပါတယ် — ပွဲစပြီးရင် မရပါ" };
      const parts = await participantsFor(db, m.id);
      const mine = parts.find(
        (pt) => pt.playerId === me.id && pt.state === "locked",
      );
      if (!mine)
        return { ok: false, error: "သင် ဒီ match မှာ slot မရှိပါ — participant တွေပဲ ဘက် ပြောင်းလို့ရပါတယ်" };
      // Batch 45: a swap MOVES the caller's one row (the update below
      // rewrites that row's side in place — no insert), so it can
      // never duplicate. Assert the invariant anyway: a SECOND locked
      // row for the same player would mean corrupt state, and swapping
      // on top of it could leave the player on both sides — refuse.
      if (
        parts.some(
          (pt) => pt.id !== mine.id && pt.playerId === me.id && pt.state === "locked",
        )
      )
        return { ok: false, error: "သင် ဒီ match မှာ နှစ်နေရာ ဖြစ်နေပါတယ် — ဘက် မပြောင်းနိုင်ပါ, Admin ကို အကြောင်းကြားပါ (Duplicate slot detected — please contact Admin)" };
      const targetSide: "A" | "B" = mine.side === "A" ? "B" : "A";
      const targetCount = parts.filter(
        (pt) => pt.side === targetSide && pt.state === "locked",
      ).length;
      if (targetCount >= m.teamSize)
        return { ok: false, error: `Team ${targetSide} မှာ လူ ပြည့်နေပါတယ် — အဲဒီဘက်ကို ပြောင်းလို့ မရပါ` };
      await db
        .update(schema.matchParticipants)
        .set({ side: targetSide, ready: 0 })
        .where(eq(schema.matchParticipants.id, mine.id));
      if (me.id === m.playerAId) {
        await db
          .update(schema.matches)
          .set({ aReady: 0 })
          .where(eq(schema.matches.id, m.id));
      }
      if (me.id === m.playerBId) {
        await db
          .update(schema.matches)
          .set({ bReady: 0 })
          .where(eq(schema.matches.id, m.id));
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  resolveDispute: defineAction({
    description: "Admin action: settle a disputed match by declaring a winner, a draw, or refunding both sides, with an optional penalty on a win award.",
    request: z.object({
      match_id: z.number(),
      winner_id: z.number(), // 0 = refund both, -1 = draw
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
      // Punish add-on (win award only): fine and/or perm-ban one match
      // participant. All optional; absent/zero/false = plain resolution.
      penalty_player_id: z.number().int().default(0),
      penalty_fine: z.number().int().min(0).max(10000000).default(0),
      penalty_ban: z.boolean().default(false),
      // Feature batch: also record one strike against the participant.
      penalty_strike: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator"]);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      // Resolving a dispute MOVES the pot (settle or refund), so on top of
      // the staff role gate it needs the standard money gate: explicit
      // security confirmation + the Admin PIN (Batch 51: PIN-only gate).
      if (!args.confirmed)
        return { ok: false, error: "Dispute ဆုံးဖြတ်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const hasPenalty =
        args.penalty_fine > 0 || args.penalty_ban || args.penalty_strike || args.penalty_player_id !== 0;
      if (hasPenalty) {
        // A penalty is as powerful as perm_ban / adjust_coins, so it
        // carries the SAME gate on top of the dispute gate: Owner/Admin
        // only. Moderators keep plain win / refund / draw.
        const pa = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
        if (pa.error || !pa.actor)
          return { ok: false, error: "Penalty ထည့်ရန် Owner/Admin role လိုပါတယ် (moderator မရပါ)" };
        // Penalty only ever rides on a win award to side A or B.
        if (args.winner_id === 0 || args.winner_id === -1)
          return { ok: false, error: "Penalty ကို အနိုင်ပေးတဲ့ အခါမှသာ ထည့်လို့ ရပါတယ် (refund/draw မှာ မရပါ)" };
      }
      // Post-gate logic lives in resolveDisputeInternal (Batch 21) —
      // shared verbatim with the Telegram dsp callback.
      const r = await resolveDisputeInternal(
        ctx, db, args.match_id, args.winner_id, auth.actor.name,
        hasPenalty
          ? { playerId: args.penalty_player_id, fine: args.penalty_fine, ban: args.penalty_ban, strike: args.penalty_strike }
          : null,
      );
      if (!r.ok) return { ok: false, error: r.error };
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  listDisputes: defineAction({
    description: "List matches currently in dispute for staff review.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      matches: z.array(matchShape.extend({ disputes: z.array(disputeFilingShape) })),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator"]);
      if (auth.error) return { matches: [] };
      const rows = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.status, "disputed"))
        .orderBy(desc(schema.matches.id));
      const out = [];
      for (const m of rows)
        out.push({
          ...(await matchOut(ctx, db, m, null, true)),
          disputes: await disputesForMatch(ctx, db, m.id),
        });
      return { matches: out };
    },
  }),

  // Batch 21 (C): search-first admin player lookup. The Admin Players
  // section no longer receives the full player list (getAdmin is slimmed
  // in the same batch); staff search by player ID / username / MLBB ID
  // and act on the result rows through the EXISTING adminPlayerAction
  // verbs and gates. Fail-closed like listDisputes: non-staff, plain
  // players and forged sessions get an empty list and nothing else.
  adminSearchPlayers: defineAction({
    description: "Staff search for players by ID, username, MLBB ID, or game name; returns at most 20 matches.",
    request: z.object({
      query: z.string().default(""),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      players: z.array(
        playerShape.extend({
          // Feature batch: active strike count + the live strike rows
          // (staff-only payload — this action is role-gated).
          strikes: z.number(),
          strikes_detail: z.array(
            z.object({ source: z.string(), created_at: z.string(), expires_at: z.string() }),
          ),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator"]);
      if (auth.error) return { players: [] };
      const q = args.query.trim();
      if (!q) return { players: [] };
      const allDigits = /^\d+$/.test(q);
      if (!allDigits && q.length < 2) return { players: [] };
      const ql = q.toLowerCase();
      const all = await db.select().from(schema.players);
      const matched = all
        .filter((p) =>
          allDigits
            ? p.id === Number(q) ||
              p.mlbbId.toLowerCase().includes(ql) ||
              p.name.toLowerCase().includes(ql) ||
              p.gameName.toLowerCase().includes(ql)
            : p.name.toLowerCase().includes(ql) ||
              p.gameName.toLowerCase().includes(ql) ||
              p.mlbbId.toLowerCase().includes(ql),
        )
        .sort((a, b) => a.id - b.id)
        .slice(0, 20);
      const out = [];
      for (const p of matched) {
        const strikes = await activeStrikes(db, p.id);
        out.push({
          ...(await playerOutAsync(ctx, p)),
          role: effectiveRole(p),
          strikes: strikes.length,
          strikes_detail: strikes.map((st) => ({
            source: st.source,
            created_at: iso(st.createdAt) ?? "",
            expires_at: st.expiresAt.toISOString(),
          })),
        });
      }
      return { players: out };
    },
  }),

  getWallet: defineAction({
    description: "Load the signed-in player's coin wallet: balance, locked coins, and recent transactions.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({
      player: playerShape.nullable(),
      purchase_requests: z.array(purchaseReqShape),
      withdraw_requests: z.array(withdrawReqShape),
      transactions: z.array(
        z.object({
          id: z.number(),
          code: z.string(),
          type: z.string(),
          amount: z.number(),
          balance_after: z.number().nullable(),
          note: z.string(),
          created_at: z.string(),
        }),
      ),
      // Feature batch: Points balance + points ledger + own strikes +
      // VIP status (the wallet is the player's own view of all three).
      points: z.number(),
      points_transactions: z.array(
        z.object({
          id: z.number(),
          code: z.string(),
          type: z.string(),
          amount: z.number(),
          balance_after: z.number().nullable(),
          note: z.string(),
          created_at: z.string(),
        }),
      ),
      strikes: z.number(),
      vip: z.object({
        tier: z.string(),
        rate: z.number(),
        matches_7d: z.number(),
        next_at: z.number().nullable(),
      }),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p)
        return {
          player: null, purchase_requests: [], withdraw_requests: [], transactions: [],
          points: 0, points_transactions: [], strikes: 0,
          vip: { tier: "basic", rate: 5, matches_7d: 0, next_at: 5 },
        };
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const reqs = await db
        .select()
        .from(schema.purchaseRequests)
        .where(eq(schema.purchaseRequests.playerId, args.player_id))
        .orderBy(desc(schema.purchaseRequests.id))
        .limit(50);
      const wreqs = await db
        .select()
        .from(schema.withdrawRequests)
        .where(eq(schema.withdrawRequests.playerId, args.player_id))
        .orderBy(desc(schema.withdrawRequests.id))
        .limit(50);
      const txns = await db
        .select()
        .from(schema.transactions)
        .where(eq(schema.transactions.playerId, args.player_id))
        .orderBy(desc(schema.transactions.id))
        .limit(100);
      const purchaseOutList = [];
      for (const r of reqs) purchaseOutList.push(await purchaseOut(ctx, r, p.name));
      const ptxns = await db
        .select()
        .from(schema.pointsTransactions)
        .where(eq(schema.pointsTransactions.playerId, args.player_id))
        .orderBy(desc(schema.pointsTransactions.id))
        .limit(100);
      const gwSettings = await getSettingsMap(db);
      const vip = await vipTierFor(db, p.id, gwSettings);
      return {
        player: p ? await playerOutAsync(ctx, p) : null,
        purchase_requests: purchaseOutList,
        withdraw_requests: wreqs.map((w) => withdrawOut(w, p.name)),
        transactions: txns.map((t) => ({
          id: t.id,
          code: t.code,
          type: t.type,
          amount: t.amount,
          balance_after: t.balanceAfter ?? null,
          note: t.note,
          created_at: iso(t.createdAt) ?? "",
        })),
        points: p.points,
        points_transactions: ptxns.map((t) => ({
          id: t.id,
          code: t.code,
          type: t.type,
          amount: t.amount,
          balance_after: t.balanceAfter ?? null,
          note: t.note,
          created_at: iso(t.createdAt) ?? "",
        })),
        strikes: (await activeStrikes(db, p.id)).length,
        vip: {
          tier: vip.tier,
          rate: vip.rate,
          matches_7d: vip.matches_7d,
          next_at: vip.next_at,
        },
      };
    },
  }),

  buyCoins: defineAction({
    description: "Create a coin top-up purchase request with the chosen package and sender name.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      coins: z.number().int().min(1).max(10000000),
      label: z.string().max(80).default(""),
      sender_name: z.string().max(80).default(""),
      proof_key: z.string().max(200).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      txn_code: z.string(),
      request_id: z.number(),
      status: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, txn_code: "", request_id: 0, status: "" });
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1")
        return fail("Emergency mode — wallet transaction ယာယီပိတ်ထားပါတယ်");
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p) return fail(AUTH_ERR);
      const obBuy = ownerPlayerBlock(p);
      if (obBuy) return fail(obBuy);
      if (p.status === "temp_banned") return fail(TEMP_BAN_ERR);
      const rl = await rateLimit(db, `buy:${p.id}`, 20, 10 * 60 * 1000);
      if (rl) return fail(rl);
      await expireMoneyRequestsInternal(db).catch(() => 0);
      // Admin-configured top-up limits.
      const minCoins = numSetting(s, "topup_min_coins", 10);
      const maxCoins = numSetting(s, "topup_max_coins", 1000000);
      if (args.coins < minCoins)
        return fail(`အနည်းဆုံး ${minCoins.toLocaleString()} coins မှ စပြီး ဝယ်လို့ရပါတယ် (Minimum top-up is ${minCoins.toLocaleString()} coins)`);
      if (args.coins > maxCoins)
        return fail(`တစ်ကြိမ်ကို အများဆုံး ${maxCoins.toLocaleString()} coins ပဲ ဝယ်လို့ရပါတယ် (Maximum top-up is ${maxCoins.toLocaleString()} coins)`);
      // Sender name is REQUIRED (Owner rule): the name on the KPay/Wave
      // account the money was sent from, so the admin can match the
      // request against the incoming transfer/screenshot.
      const senderName = (args.sender_name ?? "").trim();
      if (!senderName)
        return fail("ငွေလွှဲသူ အမည် ထည့်ပါ — လွှဲခဲ့တဲ့ KPay/Wave အကောင့် နာမည်ကို ရေးပါ (Sender name is required — the name on the account you sent from)");
      // Payment proof: once the admin publishes any payment method, a
      // screenshot is REQUIRED. The proof blob key is content-addressed —
      // minted ONLY by uploadPurchaseProof as proofs/p<playerId>/<sha256>.<ext> —
      // so the hash embedded in the key was computed by the server itself.
      const paymentConfigured =
        (s["kpay_phone"] ?? "").trim() !== "" || (s["kpay_qr"] ?? "").trim() !== "" ||
        (s["wave_phone"] ?? "").trim() !== "" || (s["wave_qr"] ?? "").trim() !== "";
      const proofKey = (args.proof_key ?? "").trim();
      let proofHash = "";
      if (paymentConfigured && !proofKey)
        return fail("ငွေလွှဲပြီး screenshot တင်ရန် လိုပါတယ် — အရင် ငွေလွှဲ screenshot တင်ပြီးမှ တောင်းဆိုပါ (Payment screenshot is required)");
      if (proofKey) {
        const m = proofKey.match(new RegExp(`^proofs/p${p.id}/([0-9a-f]{64})\\.(jpg|png|webp)$`));
        if (!m) return fail("Screenshot အထောက်အထား မမှန်ပါ — ပုံကို ပြန်တင်ပြီး ထပ်ကြိုးစားပါ (Invalid payment proof)");
        const head = await ctx.blobs.head(proofKey).catch(() => null);
        if (!head) return fail("Screenshot မတွေ့ပါ — ပုံကို ပြန်တင်ပါ (Payment proof not found)");
        proofHash = m[1]!;
        // Duplicate guard: one screenshot funds exactly ONE request, ever —
        // any earlier request (any status, any player) with the same image
        // hash blocks a resubmission.
        const dup = await db
          .select()
          .from(schema.purchaseRequests)
          .where(eq(schema.purchaseRequests.proofHash, proofHash))
          .limit(1);
        if (dup.length > 0)
          return fail("ဒီ screenshot ကို သုံးပြီးသား ဖြစ်နေပါတယ် — screenshot တစ်ပုံကို တစ်ခါပဲ သုံးလို့ရပါတယ် (This screenshot has already been used)");
      }
      // Coin economy: a purchase is only a REQUEST. The balance changes later,
      // when the fixed Owner approves it in decidePurchase — a player can
      // never credit their own balance from here.
      const ins = await db
        .insert(schema.purchaseRequests)
        .values({
          playerId: p.id,
          coins: args.coins,
          label: args.label || `Coin ဝယ်ယူမှု ${args.coins} coins`,
          senderName,
          status: "pending",
          proofBlobKey: proofKey,
          proofHash,
        })
        .returning({ id: schema.purchaseRequests.id });
      const requestId = ins[0]?.id ?? 0;
      const ownerRow = (await db.select().from(schema.players))
        .find((x) => isFixedAdminEmail(x.email));
      if (ownerRow) {
        await notify(db, {
          playerId: ownerRow.id,
          type: "wallet",
          title: "🪙 Coin ဝယ်ယူမှု တောင်းဆိုချက် အသစ်",
          body: `${p.name} က ${args.coins} coins ဝယ်ဖို့ တောင်းဆိုထားပါတယ် — လွှဲသူ: ${senderName}။ Admin မှာ အတည်ပြု/ပယ်ချ လုပ်ပါ။`,
        });
      }
      // Telegram: photo + one-tap decision buttons (fail-soft).
      if (telegramConfigured(s) && requestId > 0) {
        const caption =
          `🪙 Coin ဝယ်ယူမှု အသစ် #${requestId}\n` +
          `Player: ${p.name}\nSender: ${senderName}\nCoins: ${args.coins.toLocaleString()}\n${args.label || ""}\n` +
          `Admin dashboard သို့မဟုတ် ဒီကပဲ ဆုံးဖြတ်နိုင်ပါတယ်။`;
        const kb = moneyKeyboard("pur", requestId);
        const bytes = proofKey ? await blobBytes(ctx, proofKey) : null;
        if (bytes) {
          const sent = await telegramSendPhoto(s, bytes, caption, kb);
          if (!sent.sent) await telegramSend(s, caption, kb);
        } else {
          await telegramSend(s, caption, kb);
        }
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", txn_code: "", request_id: requestId, status: "pending" };
    },
  }),

  listPurchaseRequests: defineAction({
    description: "List coin purchase requests (the player's own, or all pending for staff).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({ requests: z.array(purchaseReqShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error) return { requests: [] };
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const rows = await db.select().from(schema.purchaseRequests)
        .orderBy(desc(schema.purchaseRequests.id)).limit(100);
      const all = await db.select().from(schema.players);
      const out = [];
      for (const r of rows)
        out.push(await purchaseOut(ctx, r, all.find((x) => x.id === r.playerId)?.name ?? "?"));
      return { requests: out };
    },
  }),

  decidePurchase: defineAction({
    description: "Staff action: approve or reject a pending coin purchase request.",
    request: z.object({
      actor_player_id: z.number().default(0),
      actor: z.string().default("admin"),
      session_token: z.string().default(""),
      request_id: z.number(),
      decision: z.enum(["approve", "reject"]),
      reason: z.string().max(300).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), txn_code: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, txn_code: "" });
      // Wallet decisions are Owner/Admin (Batch 16: fixed admin Gmail
      // Owner, or a granted Admin) + confirmation, plus the Admin PIN check
      // (Batch 51: an actor with no PIN set is blocked outright). The state
      // machine itself lives in decidePurchaseInternal (shared with the
      // Telegram callback path, which authenticates by chat id instead).
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Coin အတည်ပြုရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      await expireMoneyRequestsInternal(db).catch(() => 0);
      return decidePurchaseInternal(ctx, db, args.request_id, args.decision, auth.actor.name, args.reason ?? "");
    },
  }),

  uploadPurchaseProof: defineAction({
    description: "Upload the payment screenshot proof for a coin purchase request.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      proof_key: z.string(),
      proof_url: z.string(),
      proof_hash: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, proof_key: "", proof_url: "", proof_hash: "" });
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return fail(AUTH_ERR);
      const obProof = ownerPlayerBlock(me);
      if (obProof) return fail(obProof);
      const rl = await rateLimit(db, `proof:${me.id}`, 30, 60 * 60 * 1000);
      if (rl) return fail(rl);
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return fail(v.error || "ပုံ မမှန်ပါ");
      // Content-addressed: the SHA-256 of the image IS the file name, minted
      // here by the server — buyCoins can trust the hash in the key.
      const hash = await sha256Hex(v.bytes);
      const key = `proofs/p${me.id}/${hash}.${v.ext}`;
      const existing = await ctx.blobs.head(key).catch(() => null);
      if (!existing) {
        try {
          await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
        } catch {
          return fail("ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
        }
      }
      return { ok: true, error: "", proof_key: key, proof_url: await blobUrlSafe(ctx, key), proof_hash: hash };
    },
  }),

  requestWithdraw: defineAction({
    description: "Create a coin withdrawal request to KPay or Wave with payout details.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      coins: z.number().int().min(1).max(10000000),
      method: z.enum(["kpay", "wave"]).default("kpay"),
      payout_phone: z.string().max(30).default(""),
      payout_account_name: z.string().max(80).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      request_id: z.number(),
      gross_kyat: z.number(),
      fee_kyat: z.number(),
      net_kyat: z.number(),
      txn_code: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, request_id: 0, gross_kyat: 0, fee_kyat: 0, net_kyat: 0, txn_code: "" });
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1")
        return fail("Emergency mode — wallet transaction ယာယီပိတ်ထားပါတယ်");
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p) return fail(AUTH_ERR);
      const obWd = ownerPlayerBlock(p);
      if (obWd) return fail(obWd);
      if (p.status === "temp_banned") return fail(TEMP_BAN_ERR);
      const rl = await rateLimit(db, `withdraw:${p.id}`, 20, 10 * 60 * 1000);
      if (rl) return fail(rl);
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const phone = (args.payout_phone ?? "").trim();
      // Payout phone is REQUIRED and must be plausible (Owner rule): the
      // KPay/Wave number the admin will actually pay. Digits with an
      // optional leading +, 7–15 digits (spaces/dashes tolerated). This
      // number is admin-only data — it is stored on the request, shown in
      // the admin queue and the Telegram notice, and NEVER published in
      // the public payouts list.
      const phoneDigits = phone.replace(/[\s-]/g, "");
      if (!/^\+?\d{7,15}$/.test(phoneDigits))
        return fail("ငွေလက်ခံမယ့် ဖုန်းနံပါတ် အမှန် ထည့်ပါ — KPay/Wave နံပါတ် ဖြစ်ရပါမယ် (A valid payout phone number is required)");
      // Payout ACCOUNT NAME is REQUIRED too (Batch 6), validated BEFORE
      // any balance/min mutation — it is stored on the request and shown
      // ONLY to admins (in-app queue + Telegram note), never publicly.
      const acctName = (args.payout_account_name ?? "").trim();
      const acctErr = validPayoutAccountName(acctName);
      if (acctErr) return fail(acctErr);
      const rate = Math.floor(numSetting(s, "coin_rate_kyat", 0));
      if (rate <= 0)
        return fail("ငွေထုတ် စနစ် မဖွင့်ရသေးပါ — admin က လဲနှုန်း မသတ်မှတ်ရသေးပါ (Withdrawals are not configured yet)");
      const minCoins = numSetting(s, "withdraw_min_coins", 1000);
      if (args.coins < minCoins)
        return fail(`အနည်းဆုံး ${minCoins.toLocaleString()} coins မှ ထုတ်လို့ရပါတယ် (Minimum withdrawal is ${minCoins.toLocaleString()} coins)`);
      if (p.balance < args.coins)
        return fail(`Balance မလုံလောက်ပါ — သုံးနိုင်သော coin: ${p.balance.toLocaleString()} (Insufficient balance)`);
      // Batch 41 (owner rule): after a withdrawal the account must keep
      // at least the withdraw_min_coins amount — max withdrawable is
      // balance − minCoins, so the account can no longer be emptied to
      // 0. Uses the same p.balance figure as the check above, so
      // locked/held coins are handled consistently.
      // Batch 47: a per-player min_keep_balance (Owner/Admin-set)
      // overrides the global keep amount for that player — including 0,
      // which lets the player drain fully. NULL = global rule. The
      // minimum-withdrawal-AMOUNT check above stays global.
      const minKeep = p.minKeepBalance ?? minCoins;
      if (p.balance - args.coins < minKeep)
        return fail(`အနည်းဆုံး ${minKeep.toLocaleString()} coin အကောင့်ထဲ ချန်ထားရပါမယ် — ထုတ်ပြီးနောက် လက်ကျန် ${minKeep.toLocaleString()} coin ရှိရပါမယ် (Keep at least ${minKeep.toLocaleString()} coins in your account — your balance after withdrawing must stay at ${minKeep.toLocaleString()} or more)`);
      // Daily cap: today's pending + paid withdrawals (UTC day) count
      // against it; rejected/expired ones do not.
      const dailyCap = numSetting(s, "withdraw_max_coins_per_day", 100000);
      if (dailyCap > 0) {
        const dayStart = new Date();
        dayStart.setUTCHours(0, 0, 0, 0);
        const mine = await db
          .select()
          .from(schema.withdrawRequests)
          .where(eq(schema.withdrawRequests.playerId, p.id));
        const usedToday = mine
          .filter((w) => (w.status === "pending" || w.status === "paid") && w.createdAt >= dayStart)
          .reduce((a, w) => a + w.coins, 0);
        if (usedToday + args.coins > dailyCap)
          return fail(`ဒီနေ့ ထုတ်နိုင်တဲ့ ပမာဏ ကျော်နေပါတယ် — တစ်နေ့ အများဆုံး ${dailyCap.toLocaleString()} coins (ဒီနေ့ သုံးပြီး: ${usedToday.toLocaleString()})`);
      }
      const feePct = Math.min(100, Math.max(0, numSetting(s, "withdraw_fee_percent", 0)));
      const gross = args.coins * rate;
      const fee = Math.floor((gross * feePct) / 100);
      const net = gross - fee;
      // Coins are deducted (locked) up-front; a reject/expiry refunds them
      // exactly, a "paid" decision keeps them deducted.
      // F01: the guarded atomic decrement (M1: it lands only if the
      // CURRENT balance still covers it — a stale read can never
      // overdraw), the request insert and the ledger row now commit
      // as ONE money core — previously the ledger write was a third
      // separate op. On a transactional surface any failure rolls the
      // whole unit back; on a non-transactional one the legacy M1+L5
      // compensation still applies (debit landed, insert did not ->
      // re-credit), driven by the core's progress bag.
      const code = uid("TXN");
      const bag = { debited: false, inserted: false, requestId: 0 };
      let res: MoneyCoreResult;
      try {
        res = await runMoneyCore(db, () =>
          withdrawCreateCore({
            playerId: p.id,
            coins: args.coins,
            insertValues: {
              playerId: p.id,
              coins: args.coins,
              rateKyat: rate,
              grossKyat: gross,
              feePercent: feePct,
              feeKyat: fee,
              netKyat: net,
              method: args.method,
              payoutPhone: phone,
              payoutAccountName: acctName,
              status: "pending",
              txnCode: code,
            },
            ledgerCode: uid("TXN"),
            ledgerNote: `Withdraw request — ${args.coins} coins → ${net.toLocaleString()} ကျပ် (${args.method === "wave" ? "Wave" : "KPay"} ${phone})`,
            bag,
          }),
        );
      } catch (e) {
        if (moneySurface(db) === "plain" && bag.debited && !bag.inserted) {
          await db
            .update(schema.players)
            .set({ balance: sql`${schema.players.balance} + ${args.coins}` })
            .where(eq(schema.players.id, p.id));
        }
        throw e;
      }
      if (res.kind === "insufficient")
        return fail(`Balance မလုံလောက်ပါ — သုံးနိုင်သော coin: ${p.balance.toLocaleString()} (Insufficient balance)`);
      if (res.kind !== "done")
        return fail("ငွေထုတ် တောင်းဆိုချက် မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ");
      const requestId = bag.requestId;
      const ownerRow = (await db.select().from(schema.players))
        .find((x) => isFixedAdminEmail(x.email));
      if (ownerRow) {
        await notify(db, {
          playerId: ownerRow.id,
          type: "wallet",
          title: "💸 ငွေထုတ် တောင်းဆိုချက် အသစ်",
          body: `${p.name} က ${args.coins} coins (${net.toLocaleString()} ကျပ်) ထုတ်ဖို့ တောင်းဆိုထားပါတယ် — လက်ခံမယ့် အကောင့်: ${acctName} (${phone})။ Admin မှာ စစ်ပြီး ပေးပါ။`,
        });
      }
      if (telegramConfigured(s) && requestId > 0) {
        const text =
          `💸 ငွေထုတ် တောင်းဆိုချက် #${requestId}\n` +
          `Player: ${p.name}\nCoins: ${args.coins.toLocaleString()} × ${rate} = ${gross.toLocaleString()} ကျပ်\n` +
          `Fee: ${fee.toLocaleString()} ကျပ် (${feePct}%)\nပေးရန်: ${net.toLocaleString()} ကျပ်\n` +
          `${args.method === "wave" ? "Wave Pay" : "KBZPay"}: ${phone}\nအကောင့် နာမည်: ${acctName}\nငွေလွှဲပြီးမှ Paid နှိပ်ပါ။`;
        await telegramSend(s, text, moneyKeyboard("wd", requestId));
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", request_id: requestId, gross_kyat: gross, fee_kyat: fee, net_kyat: net, txn_code: code };
    },
  }),

  listWithdrawRequests: defineAction({
    description: "List withdrawal requests (the player's own, or all pending for staff).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({ requests: z.array(withdrawAdminShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error) return { requests: [] };
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const rows = await db.select().from(schema.withdrawRequests)
        .orderBy(desc(schema.withdrawRequests.id)).limit(100);
      const all = await db.select().from(schema.players);
      return {
        requests: rows.map((w) => withdrawAdminOut(w, all.find((x) => x.id === w.playerId)?.name ?? "?")),
      };
    },
  }),

  decideWithdraw: defineAction({
    description: "Staff action: mark a withdrawal paid or reject it.",
    request: z.object({
      actor_player_id: z.number().default(0),
      actor: z.string().default("admin"),
      session_token: z.string().default(""),
      request_id: z.number(),
      decision: z.enum(["paid", "reject"]),
      reason: z.string().max(300).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Same gates as decidePurchase: Owner/Admin + confirmation + PIN.
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "ငွေထုတ် ဆုံးဖြတ်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      await expireMoneyRequestsInternal(db).catch(() => 0);
      return decideWithdrawInternal(ctx, db, args.request_id, args.decision, auth.actor.name, args.reason ?? "");
    },
  }),

  buyDiamonds: defineAction({
    description: "Order an MLBB diamond package paid with coins, or with Cashback Points for the full price when the points balance covers it.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      package_id: z.number(),
      // Feature batch: "points" pays the FULL price in Points (1
      // Point = 1 coin of value; no partial mixing). Default "coins"
      // is the historical behaviour.
      payment: z.enum(["coins", "points"]).default("coins"),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      order_id: z.number(),
      txn_code: z.string(),
      status: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, order_id: 0, txn_code: "", status: "" });
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1")
        return fail("Emergency mode — wallet transaction ယာယီပိတ်ထားပါတယ်");
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p) return fail(AUTH_ERR);
      const obDia = ownerPlayerBlock(p);
      if (obDia) return fail(obDia);
      const rl = await rateLimit(db, `dia:${p.id}`, 20, 10 * 60 * 1000);
      if (rl) return fail(rl);
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const pkgRows = await db
        .select()
        .from(schema.diamondPackages)
        .where(eq(schema.diamondPackages.id, args.package_id))
        .limit(1);
      const pkg = pkgRows[0];
      if (!pkg || pkg.enabled !== 1)
        return fail("ဒီ package ကို အခု ဝယ်လို့ မရပါ (Package not available)");
      // The charged currency is deducted IMMEDIATELY (like a
      // withdrawal request): the order then waits for the admin to
      // deliver the diamonds in-game. Reject / 24h expiry refunds the
      // full price exactly once, in the SAME currency.
      const payPoints = args.payment === "points";
      if (payPoints) {
        if (p.points < pkg.priceCoins)
          return fail(`Point မလုံလောက်ပါ — ဒီ package က ⭐ ${pkg.priceCoins.toLocaleString()} Point လိုပါတယ် (လက်ကျန်: ${p.points.toLocaleString()} Point)`);
      } else if (p.balance < pkg.priceCoins) {
        return fail(`Coin မလုံလောက်ပါ — ဒီ package က 🪙 ${pkg.priceCoins.toLocaleString()} coin လိုပါတယ် (လက်ကျန်: ${p.balance.toLocaleString()})`);
      }
      const txnCode = uid("DIA");
      // Guarded atomic decrement (M1 discipline) + insert-or-compensate:
      // the order row exists only if the deduction landed, and vice versa.
      const dec = payPoints
        ? await db
            .update(schema.players)
            .set({ points: sql`${schema.players.points} - ${pkg.priceCoins}` })
            .where(
              and(
                eq(schema.players.id, p.id),
                gte(schema.players.points, pkg.priceCoins),
              ),
            )
            .returning({ points: schema.players.points })
        : await db
            .update(schema.players)
            .set({ balance: sql`${schema.players.balance} - ${pkg.priceCoins}` })
            .where(
              and(
                eq(schema.players.id, p.id),
                gte(schema.players.balance, pkg.priceCoins),
              ),
            )
            .returning({ balance: schema.players.balance });
      if (dec.length === 0)
        return fail(
          payPoints
            ? `Point မလုံလောက်ပါ — ဒီ package က ⭐ ${pkg.priceCoins.toLocaleString()} Point လိုပါတယ် (လက်ကျန်: ${p.points.toLocaleString()} Point)`
            : `Coin မလုံလောက်ပါ — ဒီ package က 🪙 ${pkg.priceCoins.toLocaleString()} coin လိုပါတယ် (လက်ကျန်: ${p.balance.toLocaleString()})`,
        );
      const nb = payPoints
        ? (dec[0] as { points: number }).points
        : (dec[0] as { balance: number }).balance;
      let ins: { id: number }[];
      try {
        ins = await db
          .insert(schema.diamondOrders)
          .values({
            playerId: p.id,
            packageId: pkg.id,
            packageName: pkg.name,
            diamonds: pkg.diamonds,
            priceCoins: pkg.priceCoins,
            status: "pending",
            txnCode,
            paymentType: payPoints ? "points" : "coins",
          })
          .returning({ id: schema.diamondOrders.id });
      } catch (e) {
        if (payPoints) {
          await db
            .update(schema.players)
            .set({ points: sql`${schema.players.points} + ${pkg.priceCoins}` })
            .where(eq(schema.players.id, p.id));
        } else {
          await db
            .update(schema.players)
            .set({ balance: sql`${schema.players.balance} + ${pkg.priceCoins}` })
            .where(eq(schema.players.id, p.id));
        }
        throw e;
      }
      const orderId = ins[0]?.id ?? 0;
      if (payPoints) {
        await addPointsTxn(db, {
          playerId: p.id,
          type: "diamond_spend",
          amount: -pkg.priceCoins,
          balanceAfter: nb,
          note: `Diamond order #${orderId} — ${pkg.name} (${pkg.diamonds} 💎)`,
          code: txnCode,
        });
      } else {
        await addTxn(db, {
          playerId: p.id,
          type: "diamond_buy",
          amount: -pkg.priceCoins,
          balanceAfter: nb,
          note: `Diamond order #${orderId} — ${pkg.name} (${pkg.diamonds} 💎)`,
        });
      }
      await logAct(db, p.name, `Diamond order #${orderId} created: ${pkg.name} (${pkg.diamonds} diamonds) for ${pkg.priceCoins} ${payPoints ? "points" : "coins"} (${txnCode})`);
      const ownerRow = (await db.select().from(schema.players))
        .find((x) => isFixedAdminEmail(x.email));
      if (ownerRow) {
        await notify(db, {
          playerId: ownerRow.id,
          type: "wallet",
          title: "💎 Diamond order အသစ်",
          body: `${p.name} က ${pkg.name} (${pkg.diamonds} 💎) ကို ${payPoints ? `⭐ ${pkg.priceCoins} Point` : `🪙 ${pkg.priceCoins} coin`} နဲ့ မှာထားပါတယ် — Admin မှာ Fulfill/Reject လုပ်ပါ။`,
        });
      }
      // Telegram: text + one-tap Fulfill/Reject buttons (fail-soft).
      if (telegramConfigured(s) && orderId > 0) {
        const text =
          `💎 Diamond order အသစ် #${orderId}\n` +
          `Player: ${p.name}\n` +
          `MLBB ID: ${p.mlbbId || "—"} (Server: ${p.serverId || "—"})\n` +
          `Package: ${pkg.name} — ${pkg.diamonds.toLocaleString()} 💎${pkg.bonusText ? ` (${pkg.bonusText})` : ""}\n` +
          `Price: ${payPoints ? `⭐ ${pkg.priceCoins.toLocaleString()} Points` : `🪙 ${pkg.priceCoins.toLocaleString()} coins`} • ${txnCode}\n` +
          `Admin dashboard သို့မဟုတ် ဒီကပဲ ဆုံးဖြတ်နိုင်ပါတယ်။`;
        await telegramSend(s, text, diamondKeyboard(orderId));
      }
      ctx.invalidateQueries();
      return { ok: true, error: "", order_id: orderId, txn_code: txnCode, status: "pending" };
    },
  }),

  listDiamondOrders: defineAction({
    description: "List diamond orders (the player's own, or all pending for staff).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      orders: z.array(diamondOrderShape),
      packages: z.array(diamondPackageShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const actor = await playerBySession(db, args.actor_player_id, args.session_token);
      if (!actor) return { orders: [], packages: [] };
      const role = effectiveRole(actor);
      const isAdmin = role === "owner" || role === "admin";
      const allPlayers = await db.select().from(schema.players);
      const rows = isAdmin
        ? await db.select().from(schema.diamondOrders).orderBy(desc(schema.diamondOrders.id)).limit(100)
        : await db.select().from(schema.diamondOrders)
            .where(eq(schema.diamondOrders.playerId, actor.id))
            .orderBy(desc(schema.diamondOrders.id))
            .limit(50);
      const pkgRows = await db
        .select()
        .from(schema.diamondPackages)
        .orderBy(schema.diamondPackages.sort, schema.diamondPackages.id);
      return {
        orders: rows.map((o) => {
          const pl = allPlayers.find((x) => x.id === o.playerId);
          return diamondOrderOut(o, pl?.name ?? "?", pl?.mlbbId ?? "", pl?.serverId ?? "");
        }),
        // Admins see every package (incl. disabled) for CRUD; players only
        // the enabled ones.
        packages: pkgRows
          .filter((pk) => isAdmin || pk.enabled === 1)
          .map(diamondPackageOut),
      };
    },
  }),

  decideDiamondOrder: defineAction({
    description: "Staff action: fulfil or reject a pending diamond order.",
    request: z.object({
      actor_player_id: z.number().default(0),
      actor: z.string().default("admin"),
      session_token: z.string().default(""),
      order_id: z.number(),
      decision: z.enum(["fulfill", "reject"]),
      reason: z.string().max(300).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Same gates as decideWithdraw: Owner/Admin + confirmation + PIN.
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "Diamond order ဆုံးဖြတ်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      await expireMoneyRequestsInternal(db).catch(() => 0);
      return decideDiamondOrderInternal(ctx, db, args.order_id, args.decision, auth.actor.name, args.reason ?? "");
    },
  }),

  saveDiamondPackage: defineAction({
    description: "Staff action: create or update a diamond shop package.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      id: z.number().default(0),
      name: z.string().min(1).max(60),
      diamonds: z.number().int().min(1).max(10000000),
      bonus_text: z.string().max(80).default(""),
      price_coins: z.number().int().min(0).max(10000000),
      enabled: z.boolean().default(true),
      sort: z.number().int().min(0).max(9999).default(0),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), package_id: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, package_id: 0 });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Diamond package သိမ်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const values = {
        name: args.name.trim(),
        diamonds: args.diamonds,
        bonusText: args.bonus_text.trim(),
        priceCoins: args.price_coins,
        enabled: args.enabled ? 1 : 0,
        sort: args.sort,
      };
      if (args.id > 0) {
        const upd = await db
          .update(schema.diamondPackages)
          .set(values)
          .where(eq(schema.diamondPackages.id, args.id))
          .returning({ id: schema.diamondPackages.id });
        if (upd.length === 0) return fail("Package မတွေ့ပါ");
        await logAct(db, auth.actor.name, `Diamond package #${args.id} updated (${values.name})`);
        ctx.invalidateQueries();
        return { ok: true, error: "", package_id: args.id };
      }
      const ins = await db
        .insert(schema.diamondPackages)
        .values(values)
        .returning({ id: schema.diamondPackages.id });
      const newId = ins[0]?.id ?? 0;
      await logAct(db, auth.actor.name, `Diamond package created #${newId} (${values.name} — ${values.diamonds} diamonds, ${values.priceCoins} coins)`);
      ctx.invalidateQueries();
      return { ok: true, error: "", package_id: newId };
    },
  }),

  deleteDiamondPackage: defineAction({
    description: "Staff action: delete a diamond shop package.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      id: z.number(),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "Diamond package ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      // Orders keep their snapshots (name/diamonds/price copied at buy
      // time), so deleting a package never rewrites order history.
      await db.delete(schema.diamondPackages).where(eq(schema.diamondPackages.id, args.id));
      await logAct(db, auth.actor.name, `Diamond package #${args.id} deleted`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  uploadPaymentQr: defineAction({
    description: "Staff action: upload a KPay or Wave payment QR image shown to players.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      method: z.enum(["kpay", "wave"]),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), qr_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, qr_url: "" });
      const auth = await requireOwner(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("QR ပြောင်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return fail(v.error || "ပုံ မမှန်ပါ");
      const s = await getSettingsMap(db);
      const keyField = args.method === "wave" ? "wave_qr_key" : "kpay_qr_key";
      const urlField = args.method === "wave" ? "wave_qr" : "kpay_qr";
      const oldKey = s[keyField] ?? "";
      const key = `payments/${args.method}-qr-${Date.now()}.${v.ext}`;
      try {
        await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
      } catch {
        return fail("QR ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
      }
      const url = await blobUrlSafe(ctx, key);
      await setSetting(db, urlField, url);
      await setSetting(db, keyField, key);
      if (oldKey && oldKey !== key) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Payment QR updated (${args.method})`);
      ctx.invalidateQueries();
      return { ok: true, error: "", qr_url: url };
    },
  }),

  deletePaymentQr: defineAction({
    description: "Staff action: remove a payment QR image.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      method: z.enum(["kpay", "wave"]),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwner(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "QR ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const s = await getSettingsMap(db);
      const keyField = args.method === "wave" ? "wave_qr_key" : "kpay_qr_key";
      const urlField = args.method === "wave" ? "wave_qr" : "kpay_qr";
      const oldKey = s[keyField] ?? "";
      await setSetting(db, urlField, "");
      await setSetting(db, keyField, "");
      if (oldKey) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Payment QR removed (${args.method})`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  uploadSlideImage: defineAction({
    description: "Staff action: upload a home slideshow image into an admin-managed slot.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.number().int().min(1).max(10),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), image_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, image_url: "" });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Slideshow ပုံ ပြောင်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return fail(v.error || "ပုံ မမှန်ပါ");
      const s = await getSettingsMap(db);
      const keyField = `slide_image_${args.slot}_key`;
      const urlField = `slide_image_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      const key = `slides/slide-${args.slot}-${Date.now()}.${v.ext}`;
      try {
        await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
      } catch {
        return fail("ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
      }
      const url = await blobUrlSafe(ctx, key);
      await setSetting(db, urlField, url);
      await setSetting(db, keyField, key);
      if (oldKey && oldKey !== key) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Slideshow image updated (slot ${args.slot})`);
      ctx.invalidateQueries();
      return { ok: true, error: "", image_url: url };
    },
  }),

  deleteSlideImage: defineAction({
    description: "Staff action: remove an admin-uploaded slideshow image, restoring the default art.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.number().int().min(1).max(10),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "Slideshow ပုံ ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const s = await getSettingsMap(db);
      const keyField = `slide_image_${args.slot}_key`;
      const urlField = `slide_image_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      await setSetting(db, urlField, "");
      await setSetting(db, keyField, "");
      if (oldKey) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Slideshow image removed (slot ${args.slot}) — default hero restored`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* Wizard art slots (Batch 10): the 7 Batch 9 baked wizard images
   * (3 mode cards + 4 role medallions) become admin-replaceable,
   * following the slideshow pattern exactly — Owner/Admin (Batch 16),
   * security confirmation + PIN, validated image, timestamped blob key
   * (so the URL changes on every replacement = cache-busting). Empty
   * setting = the baked bundle crop is shown as the default. */
  uploadWizardArt: defineAction({
    description: "Staff action: upload replacement art for a challenge-wizard slot.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.enum([
        "mode_1v1",
        "mode_classic",
        "mode_brawl",
        "role_fighter",
        "role_assassin",
        "role_mage",
        "role_marksman",
      ]),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), image_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, image_url: "" });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Wizard ပုံ ပြောင်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return fail(v.error || "ပုံ မမှန်ပါ");
      const s = await getSettingsMap(db);
      const keyField = `wizard_art_${args.slot}_key`;
      const urlField = `wizard_art_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      const key = `wizard-art/${args.slot}-${Date.now()}.${v.ext}`;
      try {
        await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
      } catch {
        return fail("ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
      }
      const url = await blobUrlSafe(ctx, key);
      await setSetting(db, urlField, url);
      await setSetting(db, keyField, key);
      if (oldKey && oldKey !== key) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Wizard art updated (slot ${args.slot})`);
      ctx.invalidateQueries();
      return { ok: true, error: "", image_url: url };
    },
  }),

  deleteWizardArt: defineAction({
    description: "Staff action: remove uploaded wizard art, restoring the default art.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.enum([
        "mode_1v1",
        "mode_classic",
        "mode_brawl",
        "role_fighter",
        "role_assassin",
        "role_mage",
        "role_marksman",
      ]),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "Wizard ပုံ ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const s = await getSettingsMap(db);
      const keyField = `wizard_art_${args.slot}_key`;
      const urlField = `wizard_art_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      await setSetting(db, urlField, "");
      await setSetting(db, keyField, "");
      if (oldKey) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Wizard art removed (slot ${args.slot}) — default restored`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* Feature batch: Home art — the home header background and the six
   * home tile backgrounds, admin-replaceable exactly like the wizard
   * art (Owner/Admin + security confirmation + PIN). Empty slot =
   * the bundled image is the default; delete restores the default. */
  uploadHomeArt: defineAction({
    description: "Staff action: upload replacement art for a home-screen slot (header or one of the six tiles).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.enum([
        "header",
        "tile_challenge",
        "tile_tournament",
        "tile_leaderboard",
        "tile_diamond",
        "tile_wallet",
        "tile_team",
      ]),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), image_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, image_url: "" });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Home ပုံ ပြောင်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return fail(v.error || "ပုံ မမှန်ပါ");
      const s = await getSettingsMap(db);
      const keyField = `home_art_${args.slot}_key`;
      const urlField = `home_art_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      const key = `home-art/${args.slot}-${Date.now()}.${v.ext}`;
      try {
        await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
      } catch {
        return fail("ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
      }
      const url = await blobUrlSafe(ctx, key);
      await setSetting(db, urlField, url);
      await setSetting(db, keyField, key);
      if (oldKey && oldKey !== key) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Home art updated (slot ${args.slot})`);
      ctx.invalidateQueries();
      return { ok: true, error: "", image_url: url };
    },
  }),

  deleteHomeArt: defineAction({
    description: "Staff action: remove uploaded home art, restoring the bundled default image.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.enum([
        "header",
        "tile_challenge",
        "tile_tournament",
        "tile_leaderboard",
        "tile_diamond",
        "tile_wallet",
        "tile_team",
      ]),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "Home ပုံ ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const s = await getSettingsMap(db);
      const keyField = `home_art_${args.slot}_key`;
      const urlField = `home_art_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      await setSetting(db, urlField, "");
      await setSetting(db, keyField, "");
      if (oldKey) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Home art removed (slot ${args.slot}) — default restored`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* Batch 31: page art — the other pages' backgrounds + banner, and the
   * leaderboard board's background image. Same gate and discipline as
   * uploadHomeArt / deleteHomeArt: Owner/Admin + security confirmation
   * + PIN, validateImage, blob storage with old-blob cleanup. Empty
   * slot = the bundled default image. */
  uploadPageArt: defineAction({
    description: "Staff action: upload replacement art for a page slot (challenge / tournament / diamond / wallet / chat / leaderboard backgrounds + banner).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.enum([
        "challenge_bg",
        "tournament_bg",
        "diamond_banner",
        "diamond_bg",
        "wallet_bg",
        "chat_bg",
        "leaderboard_bg",
        "leaderboard_frame_bg",
      ]),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), image_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, image_url: "" });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Page ပုံ ပြောင်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return fail(v.error || "ပုံ မမှန်ပါ");
      const s = await getSettingsMap(db);
      const keyField = `page_art_${args.slot}_key`;
      const urlField = `page_art_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      const key = `page-art/${args.slot}-${Date.now()}.${v.ext}`;
      try {
        await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
      } catch {
        return fail("ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
      }
      const url = await blobUrlSafe(ctx, key);
      await setSetting(db, urlField, url);
      await setSetting(db, keyField, key);
      if (oldKey && oldKey !== key) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Page art updated (slot ${args.slot})`);
      ctx.invalidateQueries();
      return { ok: true, error: "", image_url: url };
    },
  }),

  deletePageArt: defineAction({
    description: "Staff action: remove uploaded page art, restoring the bundled default image.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      slot: z.enum([
        "challenge_bg",
        "tournament_bg",
        "diamond_banner",
        "diamond_bg",
        "wallet_bg",
        "chat_bg",
        "leaderboard_bg",
        "leaderboard_frame_bg",
      ]),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "Page ပုံ ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const s = await getSettingsMap(db);
      const keyField = `page_art_${args.slot}_key`;
      const urlField = `page_art_${args.slot}`;
      const oldKey = s[keyField] ?? "";
      await setSetting(db, urlField, "");
      await setSetting(db, keyField, "");
      if (oldKey) {
        try { await ctx.blobs.delete(oldKey); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `Page art removed (slot ${args.slot}) — default restored`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* Batch 31: leaderboard board frame color. Same gate as the art
   * actions: Owner/Admin + security confirmation + PIN. The color is
   * a #rrggbb hex string; "" clears it back to the default frame. */
  setLeaderboardFrameColor: defineAction({
    description: "Staff action: set the leaderboard board frame color (#rrggbb hex, empty = default frame).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      color: z.string().max(20).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), color: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, color: "" });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("Leaderboard ဘောင် အရောင် ပြောင်းရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const color = args.color.trim();
      if (color !== "" && !/^#[0-9a-fA-F]{6}$/.test(color))
        return fail("အရောင် ပုံစံ မမှန်ပါ — #rrggbb ပုံစံနဲ့ ထည့်ပါ (ဥပမာ #e9c767)");
      await setSetting(db, "leaderboard_frame_color", color);
      await logAct(db, auth.actor.name, `Leaderboard frame color set to ${color || "default"}`);
      ctx.invalidateQueries();
      return { ok: true, error: "", color };
    },
  }),

  /* Background music (BGM): an admin-managed playlist (max 10 tracks)
   * that loops quietly in the player app. Tracks are blobs; the
   * playlist itself is the bgm_tracks setting (JSON {key, url, name}).
   * Same gate as the slideshow / wizard-art actions: Owner/Admin +
   * security confirmation + PIN. */
  uploadBgmTrack: defineAction({
    description: "Staff action: upload a background-music track (MP3/OGG/M4A/WAV, max 12MB, up to 10 tracks).",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string(),
      name: z.string().max(120).default(""),
      audio_base64: z.string().max(17_500_000).default(""),
      audio_mime: z.string().max(60).default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), track_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, track_url: "" });
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      if (!args.confirmed) return fail("သီချင်း တင်ရန် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const v = validateAudio(args.audio_base64, args.audio_mime);
      if (v.error || !v.bytes) return fail(v.error || "သီချင်း file မမှန်ပါ");
      const s = await getSettingsMap(db);
      const tracks = parseBgmTracks(s["bgm_tracks"]);
      if (tracks.length >= 10) return fail("သီချင်း ၁၀ ပုဒ် ပြည့်နေပါပြီ — အသစ် တင်ချင်ရင် အရင် တစ်ပုဒ် ဖျက်ပါ");
      const key = `bgm/track-${Date.now()}.${v.ext}`;
      try {
        await ctx.blobs.put(key, v.bytes, { contentType: v.mime });
      } catch {
        return fail("သီချင်း သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ");
      }
      const url = await blobUrlSafe(ctx, key);
      const name = args.name.trim() || `Track ${tracks.length + 1}`;
      tracks.push({ key, url, name });
      await setSetting(db, "bgm_tracks", JSON.stringify(tracks));
      await logAct(db, auth.actor.name, `BGM track uploaded (${name})`);
      ctx.invalidateQueries();
      return { ok: true, error: "", track_url: url };
    },
  }),

  deleteBgmTrack: defineAction({
    description: "Staff action: remove a background-music track from the playlist.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string(),
      index: z.number().int().min(0).max(9),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "သီချင်း ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const s = await getSettingsMap(db);
      const tracks = parseBgmTracks(s["bgm_tracks"]);
      const removed = tracks[args.index];
      if (!removed) return { ok: false, error: "သီချင်း မတွေ့ပါ" };
      tracks.splice(args.index, 1);
      await setSetting(db, "bgm_tracks", JSON.stringify(tracks));
      if (removed.key) {
        try { await ctx.blobs.delete(removed.key); } catch { /* best-effort */ }
      }
      await logAct(db, auth.actor.name, `BGM track removed (${removed.name || `index ${args.index}`})`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  setBgmEnabled: defineAction({
    description: "Staff action: turn background music on or off for all players.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string(),
      enabled: z.boolean(),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "BGM ပြောင်းရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      await setSetting(db, "bgm_enabled", args.enabled ? "1" : "0");
      await logAct(db, auth.actor.name, `BGM ${args.enabled ? "enabled" : "disabled"}`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  telegramCallback: defineAction({
    description: "Handle signed Telegram bot button callbacks (top-up, withdrawal, and dispute decisions).",
    request: z.object({
      update: z.record(z.string(), z.unknown()),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), handled: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const ignore = { ok: true, error: "", handled: false };
      // C1 (CRITICAL): this action moves money on the strength of a chat
      // id carried INSIDE the caller-supplied payload — forgeable by
      // anyone who can POST /actions. It is accepted ONLY from the
      // standalone host's internal dispatch (the Telegram poller), proven
      // by the per-boot host secret on ctx (see hostSecretOk). Every
      // other caller — including one quoting the CORRECT chat id — is
      // rejected with zero side effects.
      if (!hostSecretOk(ctx))
        return { ok: false, error: "Telegram callback ကို host မှသာ လက်ခံပါတယ် (host-only)", handled: false };
      const s = await getSettingsMap(db);
      const token = (s["telegram_bot_token"] ?? "").trim();
      const chatId = (s["telegram_chat_id"] ?? "").trim();
      if (!token || !chatId) return { ok: false, error: "Telegram မချိတ်ရသေးပါ", handled: false };
      const update = (args.update ?? {}) as Record<string, unknown>;
      const cq = update["callback_query"] as
        | {
            id?: unknown;
            data?: unknown;
            from?: { first_name?: unknown };
            message?: {
              message_id?: unknown;
              text?: unknown;
              caption?: unknown;
              chat?: { id?: unknown };
            };
          }
        | undefined;
      if (!cq) return ignore;
      // The ONLY authorization on this path: the tap must come from the
      // configured admin chat. Anything else is rejected with no effects.
      const fromChat = cq.message?.chat?.id;
      if (fromChat === undefined || String(fromChat) !== chatId)
        return { ok: false, error: "Telegram chat မကိုက်ပါ — ဆုံးဖြတ်ခွင့် မရှိပါ", handled: false };
      const data = typeof cq.data === "string" ? cq.data : "";
      // Disputes use their own prefix (Batch 21): "dsp:<matchId>:<winnerId>"
      // — winnerId 0 means refund both, −1 means draw. Same host-secret + chat-id gates
      // above protect this branch exactly like the money branches.
      const dsp = data.match(/^dsp:(\d+):(-?\d+)$/);
      // Diamond orders use their own prefix: "dd:<orderId>:<approve|reject>".
      const dd = dsp ? null : data.match(/^dd:(\d+):(approve|reject)$/);
      const m = dd || dsp ? null : data.match(/^(pur|wd):(\d+):(approve|reject|paid)$/);
      if (!dd && !m && !dsp) return ignore;
      const kind = m?.[1] ?? "";
      const reqId = Number(m?.[2] ?? 0);
      const rawDecision = m?.[3] ?? "";
      if (kind === "pur" && rawDecision === "paid") return ignore;
      if (kind === "wd" && rawDecision === "approve") return ignore;
      await expireMoneyRequestsInternal(db).catch(() => 0);
      const fromName =
        typeof cq.from?.first_name === "string" && cq.from.first_name
          ? cq.from.first_name
          : "Telegram admin";
      const decidedBy = `Telegram (${fromName})`;
      let outcome: string;
      let already = false;
      if (dsp) {
        const winnerId = Number(dsp[2]);
        const r = await resolveDisputeInternal(ctx, db, Number(dsp[1]), winnerId, decidedBy);
        outcome = r.ok
          ? winnerId > 0
            ? "⚖️ Dispute ဖြေရှင်းပြီး — winner သတ်မှတ် settle လုပ်ပြီးပါပြီ"
            : winnerId === -1
              ? "🤝 Dispute ဖြေရှင်းပြီး — သရေ (draw) အဖြစ် ခွဲပေးပြီးပါပြီ"
              : "↩️ Dispute ဖြေရှင်းပြီး — နှစ်ဖက်စလုံး ပြန်အမ်းပြီးပါပြီ"
          : r.error;
        // A second tap lands here: the match is no longer disputed, the
        // internal returns !ok with zero money movement — present it
        // like the money branches' already-decided case.
        already = !r.ok && r.error.includes("Dispute match မဟုတ်ပါ");
      } else if (dd) {
        const r = await decideDiamondOrderInternal(
          ctx, db, Number(dd[1]), dd[2] === "approve" ? "fulfill" : "reject", decidedBy, "",
        );
        outcome = r.ok
          ? dd[2] === "approve" ? "✅ Fulfill မှတ်ပြီးပါပြီ — diamond ပို့ပေးပြီးပါပြီ" : "❌ ပယ်ချပြီး coin ပြန်အမ်းပြီးပါပြီ"
          : r.error;
        already = !r.ok && r.error.includes("ဆုံးဖြတ်ပြီးသား");
      } else if (kind === "pur") {
        const r = await decidePurchaseInternal(
          ctx, db, reqId, rawDecision as "approve" | "reject", decidedBy, "",
        );
        outcome = r.ok
          ? rawDecision === "approve" ? "✅ အတည်ပြုပြီး — coin credit ဝင်ပြီးပါပြီ" : "❌ ပယ်ချပြီးပါပြီ"
          : r.error;
        already = !r.ok && r.error.includes("ဆုံးဖြတ်ပြီးသား");
      } else {
        const r = await decideWithdrawInternal(
          ctx, db, reqId, rawDecision as "paid" | "reject", decidedBy, "",
        );
        outcome = r.ok
          ? rawDecision === "paid" ? "💸 Paid မှတ်ပြီးပါပြီ" : "❌ ပယ်ချပြီး coin ပြန်အမ်းပြီးပါပြီ"
          : r.error;
        already = !r.ok && r.error.includes("ဆုံးဖြတ်ပြီးသား");
      }
      // Best-effort Bot API feedback: answer the tap + stamp the outcome
      // onto the original message. Failures here never roll back the DB.
      const cqId = typeof cq.id === "string" ? cq.id : "";
      if (cqId) {
        await telegramApi(token, "answerCallbackQuery", {
          callback_query_id: cqId,
          text: already ? "ဆုံးဖြတ်ပြီးသား ဖြစ်နေပါတယ်" : outcome.slice(0, 190),
        });
      }
      const msgId = cq.message?.message_id;
      const origText =
        (typeof cq.message?.text === "string" && cq.message.text) ||
        (typeof cq.message?.caption === "string" && cq.message.caption) ||
        "";
      if (typeof msgId === "number" && origText) {
        // Photo messages need editMessageCaption; plain ones editMessageText.
        const isPhoto = typeof cq.message?.text !== "string";
        await telegramApi(token, isPhoto ? "editMessageCaption" : "editMessageText", {
          chat_id: chatId,
          message_id: msgId,
          ...(isPhoto
            ? { caption: `${origText.slice(0, 900)}\n\n— ${outcome} (by ${fromName})` }
            : { text: `${origText.slice(0, 3700)}\n\n— ${outcome} (by ${fromName})` }),
        });
      }
      await logAct(db, decidedBy, `Telegram callback ${data} → ${outcome.slice(0, 80)}`);
      return { ok: true, error: "", handled: true };
    },
  }),

  sweepTimeouts: defineAction({
    description: "Run the server maintenance sweep: ready/result timeouts, expiring money requests, and the 7-day retention cleanup.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), acted: z.number(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator", "support"]);
      if (auth.error || !auth.actor) return { ok: false, acted: 0, error: auth.error ?? AUTH_ERR };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, acted: 0, error: err2fa };
      const acted = await sweepTimeoutsInternal(db, ctx);
      ctx.invalidateQueries();
      return { ok: true, acted, error: "" };
    },
  }),

  feePreview: defineAction({
    description: "Preview the platform fee and winner payout for a given stake and mode.",
    request: z.object({
      arena: z.enum(["1v1", "classic", "brawl"]),
      stake: z.number().int().min(0),
      // Batch 8: the wizard passes the chosen team size so the preview
      // uses the same shared calculator as settlement. Defaults to 1
      // (the old two-player preview) for older callers.
      team_size: z.number().int().min(1).max(5).default(1),
    }),
    response: z.object({
      pot: z.number(),
      fee_amount: z.number(),
      fee_label: z.string(),
      payout: z.number(),
      per_winner_share: z.number(),
      team_size: z.number(),
      referral_example: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      const pot0 = payoutCalc(args.stake, args.team_size, 0).pot;
      const { fee, label } = feeFor(s, args.arena, pot0);
      const calc = payoutCalc(args.stake, args.team_size, fee);
      const pctX100 = Number(s["referral_percent_x100"] ?? "100") || 0;
      return {
        pot: calc.pot,
        fee_amount: fee,
        fee_label: label,
        // For size 1, payout is the winner's whole prize (unchanged);
        // for team sizes it is the per-member winning share.
        payout: calc.share,
        per_winner_share: calc.share,
        team_size: args.team_size,
        referral_example: Math.floor((fee * pctX100) / 10000),
      };
    },
  }),

  // Batch 35 (Item 4): permanently delete a tournament — Admin could
  // create but never delete one. Gate: Owner/Admin + explicit security
  // confirmation + PIN, and the deletion is written to the activity
  // log. The caller chooses whether entry fees are refunded: with
  // refund ON, every entry that actually paid is credited back in the
  // SAME currency it paid with (coins → balance + coin ledger, Points
  // → points + points ledger — the diamond-order refund precedent);
  // entries with no payer account or a zero payment are skipped. With
  // refund OFF nothing is credited. Bracket rows and entry rows are
  // removed with the tournament; no other table references them.
  deleteTournament: defineAction({
    description: "Owner/Admin action: permanently delete a tournament with its entries and bracket, optionally refunding entry fees to entrants in the currency they paid.",
    request: z.object({
      tournament_id: z.number(),
      refund: z.boolean().default(false),
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      refunded_entries: z.number(),
      refunded_coins: z.number(),
      refunded_points: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = { ok: false, refunded_entries: 0, refunded_coins: 0, refunded_points: 0 };
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ...fail, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed)
        return { ...fail, error: "Tournament ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ...fail, error: err2fa };
      const t = (await db.select().from(schema.tournaments).where(eq(schema.tournaments.id, args.tournament_id)).limit(1))[0];
      if (!t) return { ...fail, error: "Tournament မတွေ့ပါ" };
      const entries = await db
        .select()
        .from(schema.tournamentEntries)
        .where(eq(schema.tournamentEntries.tournamentId, t.id));
      let refundedEntries = 0;
      let refundedCoins = 0;
      let refundedPoints = 0;
      if (args.refund) {
        for (const e of entries) {
          const amt = Math.max(0, e.paidAmount ?? 0);
          if (e.playerId == null || amt <= 0) continue;
          const p = await getPlayer(db, e.playerId);
          if (!p) continue;
          if (e.paymentType === "points") {
            const nb = p.points + amt;
            await db.update(schema.players).set({ points: nb }).where(eq(schema.players.id, p.id));
            await addPointsTxn(db, {
              playerId: p.id,
              type: "tournament_refund",
              amount: amt,
              balanceAfter: nb,
              note: `Tournament deleted — entry fee refund (${t.name})`,
            });
            refundedPoints += amt;
          } else {
            const nb = p.balance + amt;
            await db.update(schema.players).set({ balance: nb }).where(eq(schema.players.id, p.id));
            await addTxn(db, {
              playerId: p.id,
              type: "tournament_refund",
              amount: amt,
              balanceAfter: nb,
              note: `Tournament deleted — entry fee refund (${t.name})`,
              matchId: null,
            });
            refundedCoins += amt;
          }
          refundedEntries++;
          await notify(db, {
            playerId: p.id,
            type: "tournament",
            title: "Tournament ဖျက်လိုက်ပါပြီ",
            body: `${t.name} ကို ဖျက်လိုက်သောကြောင့် ဝင်ကြေး ${amt} ${e.paymentType === "points" ? "Point" : "coin"} ပြန်အမ်းပေးထားပါတယ်။ (Entry fee refunded — the tournament was deleted.)`,
          });
        }
      }
      await db.delete(schema.bracketMatches).where(eq(schema.bracketMatches.tournamentId, t.id));
      await db.delete(schema.tournamentEntries).where(eq(schema.tournamentEntries.tournamentId, t.id));
      await db.delete(schema.tournaments).where(eq(schema.tournaments.id, t.id));
      await logAct(
        db,
        auth.actor.name,
        `Tournament deleted: ${t.name} (#${t.id}, ${entries.length} entries${args.refund ? `, refunded ${refundedEntries} entries — ${refundedCoins} coins / ${refundedPoints} points` : ", NO refund"})`,
      );
      ctx.invalidateQueries();
      return { ok: true, error: "", refunded_entries: refundedEntries, refunded_coins: refundedCoins, refunded_points: refundedPoints };
    },
  }),

  listTournaments: defineAction({
    description: "List tournaments with their entries and brackets (signed-in players only; anonymous callers get an empty list).",
    request: z.object({
      // Batch 38-fix: session fields (injected by the client proxy) —
      // tournament entries/brackets are internal data behind login.
      player_id: z.number().default(0),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      tournaments: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          prize: z.number(),
          rules: z.string(),
          team_size: z.number(),
          entry_type: z.string(),
          starts_at: z.string(),
          status: z.string(),
          banner_idx: z.number(),
          champion: z.string(),
          entry_fee_coins: z.number(),
          entries: z.array(z.object({ id: z.number(), entrant_name: z.string(), image_url: z.string(), payment_type: z.string(), paid_amount: z.number() })),
          bracket: z.array(
            z.object({
              id: z.number(),
              round: z.number(),
              label_a: z.string(),
              label_b: z.string(),
              winner: z.string(),
              image_a_url: z.string(),
              image_b_url: z.string(),
              winner_image_url: z.string(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Batch 38-fix: anonymous callers get an empty list (see leaderboard).
      const ltViewerId = args.player_id || args.actor_player_id;
      const ltViewer = ltViewerId
        ? await playerBySession(db, ltViewerId, args.session_token)
        : null;
      if (!ltViewer) return { tournaments: [] };
      const rows = await db
        .select()
        .from(schema.tournaments)
        .orderBy(desc(schema.tournaments.id));
      const allPlayersT = await db.select().from(schema.players);
      const allTeamsT = await db.select().from(schema.teams);
      const entrantImage = async (name: string, playerId: number | null): Promise<string> => {
        if (playerId) { const pl = allPlayersT.find((x)=>x.id===playerId); if (pl) return blobUrlSafe(ctx, pl.avatarBlobKey ?? ""); }
        const tm = allTeamsT.find((x)=>x.name===name); if (tm) return blobUrlSafe(ctx, tm.logoBlobKey ?? "");
        const pl2 = allPlayersT.find((x)=>x.name===name); if (pl2) return blobUrlSafe(ctx, pl2.avatarBlobKey ?? "");
        return "";
      };
      const out = [];
      for (const t of rows) {
        const entries = await db
          .select()
          .from(schema.tournamentEntries)
          .where(eq(schema.tournamentEntries.tournamentId, t.id))
          .orderBy(schema.tournamentEntries.id);
        const bracket = await db
          .select()
          .from(schema.bracketMatches)
          .where(eq(schema.bracketMatches.tournamentId, t.id))
          .orderBy(schema.bracketMatches.id);
        out.push({
          id: t.id,
          name: t.name,
          prize: t.prize,
          rules: t.rules,
          team_size: t.teamSize,
          entry_type: t.entryType,
          starts_at: t.startsAt.toISOString(),
          status: t.status,
          banner_idx: t.bannerIdx,
          champion: t.champion,
          entry_fee_coins: t.entryFeeCoins ?? 0,
          entries: await (async () => { const arr = []; for (const e of entries) arr.push({ id: e.id, entrant_name: e.entrantName, image_url: await entrantImage(e.entrantName, e.playerId ?? null), payment_type: e.paymentType ?? "free", paid_amount: e.paidAmount ?? 0 }); return arr; })(),
          bracket: await (async () => { const arr = []; for (const b of bracket) arr.push({ id: b.id, round: b.round, label_a: b.labelA, label_b: b.labelB, winner: b.winner, image_a_url: await entrantImage(b.labelA, null), image_b_url: await entrantImage(b.labelB, null), winner_image_url: b.winner ? await entrantImage(b.winner, null) : "" }); return arr; })(),
        });
      }
      return { tournaments: out };
    },
  }),

  createTournament: defineAction({
    description: "Staff action: create a new tournament.",
    request: z.object({
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      name: z.string().min(1).max(80),
      prize: z.number().int().min(0),
      rules: z.string().max(1000).default(""),
      team_size: z.number().int().min(1).max(5),
      entry_type: z.enum(["solo", "team"]),
      starts_at: z.string(),
      banner_idx: z.number().int().min(0).max(2).default(0),
      // Feature batch: entry fee in coins (0 = free — the historical
      // behaviour). registerTournament charges it in coins or Points.
      entry_fee_coins: z.number().int().min(0).max(1000000).default(0),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      const starts = new Date(args.starts_at);
      if (Number.isNaN(starts.getTime()))
        return { ok: false, error: "Start time မှားနေပါတယ်" };
      await db.insert(schema.tournaments).values({
        name: args.name,
        prize: args.prize,
        rules: args.rules,
        teamSize: args.team_size,
        entryType: args.entry_type,
        startsAt: starts,
        bannerIdx: args.banner_idx,
        entryFeeCoins: Math.max(0, Math.floor(args.entry_fee_coins) || 0),
      });
      await notify(db, {
        playerId: null,
        type: "tournament",
        title: "Tournament အသစ် 🏆",
        body: `${args.name} — ဆုကြေး ${args.prize} coins။${args.entry_fee_coins > 0 ? ` ဝင်ကြေး ${args.entry_fee_coins} coin (Point နဲ့လည်း ရပါတယ်)။` : ""} စာရင်းသွင်းနိုင်ပါပြီ။`,
      });
      await logAct(db, auth.actor.name, `Tournament created: ${args.name}`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  registerTournament: defineAction({
    description: "Register the signed-in player (or their team) for a tournament; charges the entry fee in coins or Points when the tournament has one.",
    request: z.object({
      tournament_id: z.number(),
      player_id: z.number().nullable().default(null),
      session_token: z.string().default(""),
      entrant_name: z.string().min(1).max(60),
      // Feature batch: how to pay the entry fee when it is > 0.
      payment: z.enum(["coins", "points"]).default("coins"),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      let meT: PlayerRow | null = null;
      if (args.player_id) {
        meT = await playerBySession(db, args.player_id, args.session_token);
        if (!meT) return { ok: false, error: AUTH_ERR };
        const obT = ownerPlayerBlock(meT);
        if (obT) return { ok: false, error: obT };
        // Same MLBB ID gate as create/accept (Batch 6).
        if (!idsComplete(meT)) return { ok: false, error: IDS_GATE_ERR };
      }
      const t = await db
        .select()
        .from(schema.tournaments)
        .where(eq(schema.tournaments.id, args.tournament_id))
        .limit(1);
      if (!t[0]) return { ok: false, error: "Tournament မတွေ့ပါ" };
      if (t[0].status === "completed") return { ok: false, error: "ပြီးဆုံးသွားပါပြီ" };
      const fee = Math.max(0, t[0].entryFeeCoins ?? 0);
      // Feature batch: entry fee. A fee can only be charged to a
      // signed-in player (the payer is always the session player —
      // never the entrant name or anyone else). Guarded atomic debit +
      // insert-or-compensate, mirroring buyDiamonds.
      let paymentType = "free";
      if (fee > 0) {
        if (!meT)
          return { ok: false, error: "ဝင်ကြေး ရှိတဲ့ ပြိုင်ပွဲမှာ စာရင်းသွင်းရန် အကောင့် ဝင်ထားရပါမယ် (Sign in to pay the entry fee)" };
        const payPoints = args.payment === "points";
        if (payPoints) {
          if (meT.points < fee)
            return { ok: false, error: `Point မလုံလောက်ပါ — ဝင်ကြေး ⭐ ${fee} Point လိုပါတယ် (လက်ကျန်: ${meT.points} Point)` };
        } else if (meT.balance < fee) {
          return { ok: false, error: `Coin မလုံလောက်ပါ — ဝင်ကြေး 🪙 ${fee} coin လိုပါတယ် (လက်ကျန်: ${meT.balance})` };
        }
        const dec = payPoints
          ? await db
              .update(schema.players)
              .set({ points: sql`${schema.players.points} - ${fee}` })
              .where(and(eq(schema.players.id, meT.id), gte(schema.players.points, fee)))
              .returning({ points: schema.players.points })
          : await db
              .update(schema.players)
              .set({ balance: sql`${schema.players.balance} - ${fee}` })
              .where(and(eq(schema.players.id, meT.id), gte(schema.players.balance, fee)))
              .returning({ balance: schema.players.balance });
        if (dec.length === 0)
          return { ok: false, error: payPoints ? "Point မလုံလောက်ပါ" : "Coin မလုံလောက်ပါ" };
        const nb = payPoints
          ? (dec[0] as { points: number }).points
          : (dec[0] as { balance: number }).balance;
        paymentType = payPoints ? "points" : "coins";
        try {
          await db.insert(schema.tournamentEntries).values({
            tournamentId: args.tournament_id,
            entrantName: args.entrant_name.trim(),
            playerId: args.player_id,
            paymentType,
            paidAmount: fee,
          });
        } catch (e) {
          // Compensate the debit — the entry row must exist iff paid.
          if (payPoints) {
            await db
              .update(schema.players)
              .set({ points: sql`${schema.players.points} + ${fee}` })
              .where(eq(schema.players.id, meT.id));
          } else {
            await db
              .update(schema.players)
              .set({ balance: sql`${schema.players.balance} + ${fee}` })
              .where(eq(schema.players.id, meT.id));
          }
          throw e;
        }
        if (payPoints) {
          await addPointsTxn(db, {
            playerId: meT.id,
            type: "tournament_entry",
            amount: -fee,
            balanceAfter: nb,
            note: `Tournament entry — ${t[0].name}`,
          });
        } else {
          await addTxn(db, {
            playerId: meT.id,
            type: "tournament_entry",
            amount: -fee,
            balanceAfter: nb,
            note: `Tournament entry — ${t[0].name}`,
          });
        }
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
      await db.insert(schema.tournamentEntries).values({
        tournamentId: args.tournament_id,
        entrantName: args.entrant_name.trim(),
        playerId: args.player_id,
        paymentType,
        paidAmount: 0,
      });
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  generateBracket: defineAction({
    description: "Staff action: generate a tournament bracket from its entries.",
    request: z.object({
      tournament_id: z.number(),
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      const entries = await db
        .select()
        .from(schema.tournamentEntries)
        .where(eq(schema.tournamentEntries.tournamentId, args.tournament_id))
        .orderBy(schema.tournamentEntries.id);
      if (entries.length < 2) return { ok: false, error: "အနည်းဆုံး ၂ ဦး စာရင်းသွင်းရပါမယ်" };
      await db
        .delete(schema.bracketMatches)
        .where(eq(schema.bracketMatches.tournamentId, args.tournament_id));
      for (let i = 0; i < entries.length; i += 2) {
        await db.insert(schema.bracketMatches).values({
          tournamentId: args.tournament_id,
          round: 1,
          labelA: entries[i]?.entrantName ?? "TBD",
          labelB: entries[i + 1]?.entrantName ?? "BYE",
        });
      }
      await db
        .update(schema.tournaments)
        .set({ status: "live" })
        .where(eq(schema.tournaments.id, args.tournament_id));
      await logAct(db, auth.actor.name, `Bracket generated for tournament #${args.tournament_id}`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  setBracketWinner: defineAction({
    description: "Staff action: record the winner of a bracket match.",
    request: z.object({
      bracket_id: z.number(),
      winner: z.string().min(1).max(60),
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      const rows = await db
        .select()
        .from(schema.bracketMatches)
        .where(eq(schema.bracketMatches.id, args.bracket_id))
        .limit(1);
      const b = rows[0];
      if (!b) return { ok: false, error: "Bracket match မတွေ့ပါ" };
      // The winner must be one of THIS bracket match's two entrants —
      // arbitrary strings are rejected, never stored.
      if (args.winner !== b.labelA && args.winner !== b.labelB)
        return { ok: false, error: "Winner က ဒီ bracket match ထဲက entrant နှစ်ခုထဲက တစ်ခု ဖြစ်ရပါမယ်" };
      await db
        .update(schema.bracketMatches)
        .set({ winner: args.winner })
        .where(eq(schema.bracketMatches.id, args.bracket_id));
      // If all matches of the final round have winners and it is a single match, set champion.
      const all = await db
        .select()
        .from(schema.bracketMatches)
        .where(eq(schema.bracketMatches.tournamentId, b.tournamentId));
      const maxRound = Math.max(...all.map((x) => x.round));
      const finals = all.filter((x) => x.round === maxRound);
      if (finals.length === 1) {
        await db
          .update(schema.tournaments)
          .set({ champion: args.winner, status: "completed" })
          .where(eq(schema.tournaments.id, b.tournamentId));
        await notify(db, {
          playerId: null,
          type: "tournament",
          title: "Tournament Champion 👑",
          body: `${args.winner} က champion ဖြစ်သွားပါပြီ။`,
        });
      } else if (finals.every((x) => x.winner)) {
        const nextRound = maxRound + 1;
        const winners = finals.map((x) => x.winner);
        for (let i = 0; i < winners.length; i += 2) {
          await db.insert(schema.bracketMatches).values({
            tournamentId: b.tournamentId,
            round: nextRound,
            labelA: winners[i] ?? "TBD",
            labelB: winners[i + 1] ?? "BYE",
          });
        }
      }
      await logAct(db, auth.actor.name, `Bracket winner set: ${args.winner}`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  leaderboard: defineAction({
    description: "Load the leaderboard ranked by wins with rank-ladder tiers (signed-in players only; anonymous callers get no rows).",
    request: z.object({
      category: z.enum(["top_player", "most_wins", "win_streak", "top_team", "champion"]),
      period: z.enum(["daily", "weekly", "monthly", "all_time"]),
      // Batch 38-fix: session fields (injected by the client proxy) —
      // player rankings are internal data behind the login gate.
      player_id: z.number().default(0),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      rows: z.array(
        z.object({
          rank_no: z.number(),
          name: z.string(),
          detail: z.string(),
          value: z.number(),
          color: z.string(),
          image_url: z.string(),
          is_online: z.boolean(),
          // Batch 13 Add.2: the player this row is about, so the client
          // can open the shared player-summary popup from the row's
          // avatar/name. 0 for rows that are not a player (top_team).
          player_id: z.number(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Batch 38-fix: anonymous callers get NO rows — rankings carry
      // player names, win rates and player ids (internal data), so the
      // board sits behind the same session gate as listChallenges.
      const lbViewerId = args.player_id || args.actor_player_id;
      const lbViewer = lbViewerId
        ? await playerBySession(db, lbViewerId, args.session_token)
        : null;
      if (!lbViewer) return { rows: [] };
      const now = Date.now();
      const windowMs =
        args.period === "daily"
          ? 24 * 3600 * 1000
          : args.period === "weekly"
            ? 7 * 24 * 3600 * 1000
            : args.period === "monthly"
              ? 30 * 24 * 3600 * 1000
              : Number.POSITIVE_INFINITY;
      const since = new Date(now - windowMs);
      // The Owner (admin-only account) never appears in player rankings.
      const ownerIdSet = new Set(
        (await db.select().from(schema.players))
          .filter((p) => effectiveRole(p) === "owner")
          .map((p) => p.id),
      );
      const completed = await db
        .select()
        .from(schema.matches)
        .where(eq(schema.matches.status, "completed"));
      const inWindow =
        windowMs === Number.POSITIVE_INFINITY
          ? completed
          : completed.filter((m) => !!m.completedAt && m.completedAt >= since);
      const playersAll = await db.select().from(schema.players);
      const nameOf = (id: number | null) =>
        playersAll.find((p) => p.id === id)?.name ?? "?";
      const colorOf = (id: number | null) =>
        playersAll.find((p) => p.id === id)?.avatarColor ?? "#7c3aed";
      const avatarUrlMap = new Map<number, string>();
      for (const pl of playersAll) avatarUrlMap.set(pl.id, await blobUrlSafe(ctx, pl.avatarBlobKey ?? ""));
      const allTeamsForLb = await db.select().from(schema.teams);
      const teamLogoMap = new Map<string, string>();
      for (const tm of allTeamsForLb) teamLogoMap.set(tm.name, await blobUrlSafe(ctx, tm.logoBlobKey ?? ""));
      const playerAvatarByName = new Map<string, string>();
      for (const pl of playersAll) playerAvatarByName.set(pl.name, avatarUrlMap.get(pl.id) ?? "");
      type Row = { rank_no: number; name: string; detail: string; value: number; color: string; image_url: string; is_online: boolean; player_id: number };
      let rows: Row[] = [];
      if (args.category === "top_team") {
        const allTeams = await db
          .select()
          .from(schema.teams)
          .orderBy(desc(schema.teams.wins));
        // Period filter applies here too: only teams formed in the window.
        const teamRows =
          windowMs === Number.POSITIVE_INFINITY
            ? allTeams
            : allTeams.filter((t) => t.createdAt >= since);
        rows = teamRows.map((t, i) => ({
          rank_no: i + 1,
          name: t.name,
          detail: "Team wins",
          value: t.wins,
          color: t.color,
          image_url: teamLogoMap.get(t.name) ?? "",
          // Team rows are not a player — no presence.
          is_online: false,
          player_id: 0,
        }));
      } else if (args.category === "champion") {
        const tours = await db
          .select()
          .from(schema.tournaments)
          .where(eq(schema.tournaments.status, "completed"));
        rows = tours
          .filter((t) => t.champion)
          // Period filter: tournament must have started inside the window.
          .filter((t) => windowMs === Number.POSITIVE_INFINITY || t.startsAt >= since)
          .map((t, i) => ({
            rank_no: i + 1,
            name: t.champion,
            detail: t.name,
            value: t.prize,
            color: "#f59e0b",
            image_url: teamLogoMap.get(t.champion) ?? playerAvatarByName.get(t.champion) ?? "",
            // Champion is a display name; presence resolves only when it
            // matches a current player exactly.
            is_online: (() => {
              const cp = playersAll.find((x) => x.name === t.champion);
              return cp ? isOnline(cp) : false;
            })(),
            player_id: playersAll.find((x) => x.name === t.champion)?.id ?? 0,
          }));
      } else {
        const winsMap = new Map<number, number>();
        for (const m of inWindow) {
          if (m.winnerId) winsMap.set(m.winnerId, (winsMap.get(m.winnerId) ?? 0) + 1);
        }
        if (args.category === "win_streak") {
          // Best streak COMPUTED FROM MATCHES INSIDE THE WINDOW (the old
          // code ignored the period and used all-time best_streak).
          const ordered = [...inWindow].sort(
            (a, b) => (a.completedAt?.getTime() ?? 0) - (b.completedAt?.getTime() ?? 0),
          );
          const cur = new Map<number, number>();
          const best = new Map<number, number>();
          for (const m of ordered) {
            for (const pid of [m.playerAId, m.playerBId]) {
              if (pid === m.winnerId) {
                const c = (cur.get(pid) ?? 0) + 1;
                cur.set(pid, c);
                best.set(pid, Math.max(best.get(pid) ?? 0, c));
              } else {
                cur.set(pid, 0);
              }
            }
          }
          rows = [...best.entries()]
            .filter(([pid]) => !ownerIdSet.has(pid))
            .sort((a, b) => b[1] - a[1])
            .slice(0, 20)
            .map(([pid, v], i) => {
              const p = playersAll.find((x) => x.id === pid);
              return {
                rank_no: i + 1,
                name: nameOf(pid),
                detail: `${rankFromWins(p?.wins ?? 0)} • best streak in period`,
                value: v,
                color: colorOf(pid),
                image_url: avatarUrlMap.get(pid) ?? "",
                is_online: p ? isOnline(p) : false,
                player_id: pid,
              };
            });
        } else {
          rows = [...winsMap.entries()]
            .filter(([pid]) => !ownerIdSet.has(pid))
            .sort((a, b) => b[1] - a[1])
            .slice(0, 20)
            .map(([pid, w], i) => {
              const p = playersAll.find((x) => x.id === pid);
              return {
                rank_no: i + 1,
                name: nameOf(pid),
                detail: `${rankFromWins(p?.wins ?? 0)} • ${p ? Math.round((p.wins / Math.max(1, p.wins + p.losses)) * 100) : 0}% win rate`,
                value: w,
                color: colorOf(pid),
                image_url: avatarUrlMap.get(pid) ?? "",
                is_online: p ? isOnline(p) : false,
                player_id: pid,
              };
            });
          if (args.category === "top_player") {
            rows = rows.map((r) => ({ ...r }));
          }
        }
      }
      return { rows };
    },
  }),

  matchHistory: defineAction({
    description: "Load a player's completed match history.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ matches: z.array(matchShape) }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meHist = await playerBySession(db, args.player_id, args.session_token);
      if (!meHist) return { matches: [] };
      // Batch 27 (Job 7): participant-scoped (snapshot members included,
      // not just the two leaders) and windowed to the last 7 days so the
      // list matches the retention sweep between runs: completed and
      // cancelled age out by finish/create time; disputed matches stay
      // visible while their admin decision is pending (coins locked).
      const cutoff = new Date(Date.now() - 7 * 24 * 3600 * 1000);
      const myPartMatchIds = new Set(
        (await db.select().from(schema.matchParticipants))
          .filter((pt) => pt.playerId === args.player_id)
          .map((pt) => pt.matchId),
      );
      const rows = await db
        .select()
        .from(schema.matches)
        .orderBy(desc(schema.matches.id))
        .limit(500);
      const mine = rows.filter((m) => {
        const involved =
          m.playerAId === args.player_id ||
          m.playerBId === args.player_id ||
          myPartMatchIds.has(m.id);
        if (!involved) return false;
        if (m.status === "disputed") return true;
        if (m.status === "completed") return (m.completedAt ?? m.createdAt) >= cutoff;
        if (m.status === "cancelled") return m.createdAt >= cutoff;
        return false;
      });
      const out = [];
      for (const m of mine) out.push(await matchOut(ctx, db, m, args.player_id, true));
      return { matches: out };
    },
  }),

  listTeams: defineAction({
    description: "List teams and their members (signed-in players only; anonymous callers get an empty list).",
    request: z.object({
      // Batch 38-fix: session fields (injected by the client proxy) —
      // team rosters carry full player payloads (internal data).
      player_id: z.number().default(0),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      teams: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          color: z.string(),
          logo_url: z.string(),
          leader_id: z.number(),
          leader_name: z.string(),
          wins: z.number(),
          members: z.array(
            z.object({
              member_id: z.number(),
              player: playerShape,
              ready: z.boolean(),
            }),
          ),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Batch 38-fix: anonymous callers get an empty list (see leaderboard).
      const tmViewerId = args.player_id || args.actor_player_id;
      const tmViewer = tmViewerId
        ? await playerBySession(db, tmViewerId, args.session_token)
        : null;
      if (!tmViewer) return { teams: [] };
      const rows = await db.select().from(schema.teams).orderBy(desc(schema.teams.id));
      const all = await db.select().from(schema.players);
      const out = [];
      for (const t of rows) {
        const members = await db
          .select()
          .from(schema.teamMembers)
          .where(eq(schema.teamMembers.teamId, t.id));
        const memberOut = [];
        for (const mm of members) {
          const p = all.find((x) => x.id === mm.playerId);
          if (p) memberOut.push({ member_id: mm.id, player: await playerPublicOutAsync(ctx, p, null), ready: mm.ready === 1 });
        }
        out.push({
          id: t.id,
          name: t.name,
          color: t.color,
          logo_url: await blobUrlSafe(ctx, t.logoBlobKey ?? ""),
          leader_id: t.leaderId,
          leader_name: all.find((p) => p.id === t.leaderId)?.name ?? "?",
          wins: t.wins,
          members: memberOut,
        });
      }
      return { teams: out };
    },
  }),

  createTeam: defineAction({
    description: "Create a new team led by the signed-in player.",
    request: z.object({
      leader_id: z.number(),
      session_token: z.string().default(""),
      name: z.string().min(1).max(40),
      color: z.string().default("#0ea5e9"),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meTeam = await playerBySession(db, args.leader_id, args.session_token);
      if (!meTeam) return { ok: false, error: AUTH_ERR };
      const obTeam = ownerPlayerBlock(meTeam);
      if (obTeam) return { ok: false, error: obTeam };
      const ins = await db
        .insert(schema.teams)
        .values({ name: args.name.trim(), color: args.color, leaderId: args.leader_id })
        .returning({ id: schema.teams.id });
      const tid = ins[0]?.id ?? 0;
      if (tid) {
        await db.insert(schema.teamMembers).values({
          teamId: tid,
          playerId: args.leader_id,
          ready: 0,
        });
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  teamMemberAction: defineAction({
    description: "Manage team membership: leader invite/add, self-join an open team slot, leave, kick, disband, and ready flags.",
    request: z.object({
      action: z.enum(["add", "remove", "ready", "disband", "join"]),
      team_id: z.number(),
      player_id: z.number(),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      ready: z.boolean().default(false),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // The actor is the session player (injected by the client). Ready can
      // only be set for oneself; add is leader-only; remove is leader-or-self.
      // Batch 34: "join" is the SELF-JOIN path — any signed-in player may
      // join a team with an open slot for THEMSELVES only (player_id must
      // equal the actor). Adding someone else stays LEADER-ONLY via "add".
      const actorTm = await playerBySession(db, args.actor_player_id, args.session_token);
      if (!actorTm) return { ok: false, error: AUTH_ERR };
      const obTm = ownerPlayerBlock(actorTm);
      if (obTm) return { ok: false, error: obTm };
      const teamRows = await db.select().from(schema.teams)
        .where(eq(schema.teams.id, args.team_id)).limit(1);
      const teamRow = teamRows[0];
      if (!teamRow) return { ok: false, error: "Team မတွေ့ပါ" };
      if (args.action === "ready" && args.player_id !== actorTm.id)
        return { ok: false, error: "ကိုယ့် ready ပဲ ပြောင်းနိုင်ပါတယ်" };
      // Batch 34: self-join is for oneself only — nobody can join another
      // player into a team through this path (that stays the leader's
      // "add" path below).
      if (args.action === "join" && args.player_id !== actorTm.id)
        return { ok: false, error: "ကိုယ်တိုင်ပဲ Team ဝင်နိုင်ပါတယ်" };
      // Adding a member is LEADER-ONLY: a non-leader cannot add anyone
      // else. (Joining YOURSELF goes through the "join" action above.)
      if (args.action === "add" && teamRow.leaderId !== actorTm.id)
        return { ok: false, error: "Team leader ပဲ member ထည့်နိုင်ပါတယ်" };
      // Removing stays leader-or-self (leaving your own team still works).
      if (args.action === "remove" && teamRow.leaderId !== actorTm.id && args.player_id !== actorTm.id)
        return { ok: false, error: "Team leader သို့မဟုတ် ကိုယ်တိုင်ပဲ လုပ်နိုင်ပါတယ်" };
      // Batch 13 Add.2 — DISBAND is leader-only: anyone else is rejected
      // with zero state change.
      if (args.action === "disband" && teamRow.leaderId !== actorTm.id)
        return { ok: false, error: "Team leader ပဲ Team ဖျက်နိုင်ပါတယ်" };
      // Batch 13 Add.2 — the LEADER must not orphan the team by removing
      // themself: self-remove for the leader is rejected and points at
      // Disband instead. (There is no leadership transfer.) A non-leader
      // removing the leader is already rejected by the guard above, so
      // this branch only ever fires for the leader themself.
      if (args.action === "remove" && args.player_id === teamRow.leaderId)
        return { ok: false, error: "Leader က Leave လုပ်လို့ မရပါ — Team ဖျက်ချင်ရင် Disband ကို သုံးပါ" };
      if (args.action === "join") {
        // Batch 34 — SELF-JOIN an open team slot. All guards are
        // server-enforced here; the client only hides the button.
        // Banned players are rejected (mirrors joinMatchSlot).
        if (actorTm.status === "perm_banned" || actorTm.status === "temp_banned")
          return { ok: false, error: "Account ban ခံထားရပါတယ်" };
        // Every team this player already belongs to (usually 0 or 1 —
        // the leader "add" path has no one-team guard, so be exact).
        const myMemberships = await db
          .select()
          .from(schema.teamMembers)
          .where(eq(schema.teamMembers.playerId, args.player_id));
        if (myMemberships.some((r) => r.teamId === args.team_id))
          return { ok: false, error: "သင် ဒီ Team မှာ ဝင်ပြီးသားပါ" };
        // One-team guard — SELF-JOIN ONLY (never applied to the leader
        // invite/add path): leave the current team first.
        if (myMemberships.length > 0)
          return { ok: false, error: "သင် အခြား Team တစ်ခုမှာ ဝင်ထားပြီးသားပါ — အရင် အဲဒီ Team က ထွက်ပြီးမှ ဒီ Team ကို ဝင်နိုင်ပါမယ်" };
        const count = await db
          .select()
          .from(schema.teamMembers)
          .where(eq(schema.teamMembers.teamId, args.team_id));
        if (count.length >= 5) return { ok: false, error: "Team ပြည့်ပါပြီ (အများဆုံး ၅ ယောက်)" };
        await db.insert(schema.teamMembers).values({
          teamId: args.team_id,
          playerId: args.player_id,
        });
        // Tell the leader someone took an open slot (mirrors
        // joinMatchSlot's leader notification).
        if (teamRow.leaderId !== actorTm.id) {
          await db.insert(schema.notifications).values({
            playerId: teamRow.leaderId,
            type: "info",
            title: "👥 Team အသစ်ဝင် တစ်ယောက် ဝင်လာပါတယ်",
            body: `👥 ${actorTm.name} joined your team "${teamRow.name}"`,
            matchId: null,
            challengeId: null,
          });
        }
      } else if (args.action === "add") {
        const existing = await db
          .select()
          .from(schema.teamMembers)
          .where(
            and(
              eq(schema.teamMembers.teamId, args.team_id),
              eq(schema.teamMembers.playerId, args.player_id),
            ),
          );
        if (existing.length === 0) {
          const count = await db
            .select()
            .from(schema.teamMembers)
            .where(eq(schema.teamMembers.teamId, args.team_id));
          if (count.length >= 5) return { ok: false, error: "Team ပြည့်ပါပြီ (အများဆုံး ၅ ယောက်)" };
          await db.insert(schema.teamMembers).values({
            teamId: args.team_id,
            playerId: args.player_id,
          });
        }
      } else if (args.action === "remove") {
        await db
          .delete(schema.teamMembers)
          .where(
            and(
              eq(schema.teamMembers.teamId, args.team_id),
              eq(schema.teamMembers.playerId, args.player_id),
            ),
          );
      } else if (args.action === "disband") {
        // Batch 13 Add.2 — DISBAND: delete every membership row AND the
        // team row with sequential awaited writes (the standalone
        // runtime's Db has no .batch method), and notify every member
        // except the leader. UNCONDITIONAL by design: no team↔tournament or
        // team↔match linkage exists in the data model (tournament
        // entries are per-player, match rosters are frozen per-player
        // snapshots), so nothing else is touched — matches, participants
        // and all money state stay exactly as they are.
        const memberRows = await db
          .select()
          .from(schema.teamMembers)
          .where(eq(schema.teamMembers.teamId, args.team_id));
        const others = [...new Set(memberRows.map((r) => r.playerId))].filter(
          (pid) => pid !== teamRow.leaderId,
        );
        await db
          .delete(schema.teamMembers)
          .where(eq(schema.teamMembers.teamId, args.team_id));
        await db.delete(schema.teams).where(eq(schema.teams.id, args.team_id));
        for (const pid of others) {
          await db.insert(schema.notifications).values({
            playerId: pid,
            type: "info",
            title: "Team ဖျက်လိုက်ပါပြီ",
            body: `"${teamRow.name}" Team ကို leader က ဖျက်လိုက်ပါပြီ။`,
            matchId: null,
            challengeId: null,
          });
        }
      } else {
        await db
          .update(schema.teamMembers)
          .set({ ready: args.ready ? 1 : 0 })
          .where(
            and(
              eq(schema.teamMembers.teamId, args.team_id),
              eq(schema.teamMembers.playerId, args.player_id),
            ),
          );
        // Batch 8: mirror the ready flag onto this player's FROZEN
        // participant rows in ready_check matches — the match start
        // gate reads the snapshot, so a Team-section Ready must land
        // there too. (Leaders are additionally covered by the room's
        // own Ready flow.)
        const myParts = await db
          .select()
          .from(schema.matchParticipants)
          .where(eq(schema.matchParticipants.playerId, args.player_id));
        for (const pt of myParts) {
          if (pt.state !== "locked") continue;
          const mm = (
            await db
              .select()
              .from(schema.matches)
              .where(eq(schema.matches.id, pt.matchId))
              .limit(1)
          )[0];
          if (mm && mm.status === "ready_check") {
            await db
              .update(schema.matchParticipants)
              .set({ ready: args.ready ? 1 : 0 })
              .where(eq(schema.matchParticipants.id, pt.id));
            // Batch 27 (Job 6): a member becoming ready via the Team
            // section also starts the match's forfeit countdown.
            if (args.ready) await stampFirstReady(db, mm.id);
          }
        }
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  friendsAction: defineAction({
    description: "Manage the friend list: add, remove, and list friends.",
    request: z.object({
      action: z.enum(["list", "add", "remove"]),
      player_id: z.number(),
      session_token: z.string().default(""),
      friend_id: z.number().default(0),
    }),
    response: z.object({ friends: z.array(playerShape), ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meFr = await playerBySession(db, args.player_id, args.session_token);
      if (!meFr) return { friends: [], ok: false };
      if (ownerPlayerBlock(meFr)) return { friends: [], ok: false };
      if (args.action === "add" && args.friend_id && args.friend_id !== args.player_id) {
        const ex = await db
          .select()
          .from(schema.friends)
          .where(
            and(
              eq(schema.friends.playerId, args.player_id),
              eq(schema.friends.friendId, args.friend_id),
            ),
          );
        if (ex.length === 0) {
          await db.insert(schema.friends).values({
            playerId: args.player_id,
            friendId: args.friend_id,
          });
        }
      }
      if (args.action === "remove" && args.friend_id) {
        await db
          .delete(schema.friends)
          .where(
            and(
              eq(schema.friends.playerId, args.player_id),
              eq(schema.friends.friendId, args.friend_id),
            ),
          );
      }
      const rows = await db
        .select()
        .from(schema.friends)
        .where(eq(schema.friends.playerId, args.player_id));
      const all = await db.select().from(schema.players);
      const friendRows = rows
        .map((r) => all.find((p) => p.id === r.friendId))
        .filter((p): p is PlayerRow => !!p);
      const friends = await playersPublicOutAsync(ctx, friendRows, args.player_id);
      ctx.invalidateQueries();
      return { friends, ok: true };
    },
  }),

  /* Batch 13 Add.2 — ONE shared player-summary source for the popup
   * that opens from avatars/names across the app (leaderboard, friends,
   * search, lobby + match-room cards, chat list, Home rows). Session-
   * gated like searchAll; the response is EXACTLY playerSummaryShape —
   * public fields only. rank comes from rankFromWins, the same helper
   * the leaderboard renders, so the popup's rank/wins always equal the
   * leaderboard's for the same player. The Owner (admin-only) is never
   * a summary target and cannot view summaries. */
  getPlayerSummary: defineAction({
    description: "Load a public player profile summary: rank, record, and stats.",
    request: z.object({
      player_id: z.number(),
      target_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({
      summary: playerSummaryShape.nullable(),
      ok: z.boolean(),
      error: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const viewer = await playerBySession(db, args.player_id, args.session_token);
      if (!viewer) return { summary: null, ok: false, error: AUTH_ERR };
      const obSum = ownerPlayerBlock(viewer);
      if (obSum) return { summary: null, ok: false, error: obSum };
      const target = await getPlayer(db, args.target_id);
      if (!target || effectiveRole(target) === "owner")
        return { summary: null, ok: false, error: "Player မတွေ့ပါ" };
      let friendState: "friend" | "added_you" | "none" | "self" = "none";
      if (target.id === viewer.id) {
        friendState = "self";
      } else {
        // Same one-directional computation as searchAll.
        const friendRows = await db.select().from(schema.friends);
        const myFriendIds = new Set(
          friendRows.filter((f) => f.playerId === viewer.id).map((f) => f.friendId),
        );
        const addedMeIds = new Set(
          friendRows.filter((f) => f.friendId === viewer.id).map((f) => f.playerId),
        );
        friendState = myFriendIds.has(target.id)
          ? "friend"
          : addedMeIds.has(target.id)
            ? "added_you"
            : "none";
      }
      const total = target.wins + target.losses;
      return {
        summary: {
          id: target.id,
          name: target.name,
          game_name: target.gameName,
          mlbb_id: target.mlbbId,
          server_id: target.serverId,
          rank: rankFromWins(target.wins),
          wins: target.wins,
          losses: target.losses,
          total_matches: total,
          win_rate: total > 0 ? Math.round((target.wins / total) * 100) : 0,
          reputation: target.reputation,
          avatar_color: target.avatarColor,
          avatar_url: await blobUrlSafe(ctx, target.avatarBlobKey ?? ""),
          is_online: isOnline(target),
          friend_state: friendState,
        },
        ok: true,
        error: "",
      };
    },
  }),

  /* ---------- Batch 12 — Friend Chat (DM) ----------
   * Dedicated 1:1 messaging between friends. Every read/write is scoped
   * to the session-verified caller: a conversation only ever exists
   * between the caller and args.partner_id, so no third party's messages
   * can be read or written (IDOR-proof by construction). The Owner is
   * blocked like every other player action (ownerPlayerBlock). */
  listConversations: defineAction({
    description: "List the signed-in player's friend DM conversations with unread counts.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({
      conversations: z.array(dmConversationShape),
      total_unread: z.number(),
      ok: z.boolean(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me || ownerPlayerBlock(me))
        return { conversations: [], total_unread: 0, ok: false };
      const friendRows = await db.select().from(schema.friends);
      const friendIds = new Set<number>();
      for (const r of friendRows) {
        if (r.playerId === me.id) friendIds.add(r.friendId);
        if (r.friendId === me.id) friendIds.add(r.playerId);
      }
      const allMsgs = await db
        .select()
        .from(schema.dmMessages)
        .orderBy(desc(schema.dmMessages.id));
      const lastByPartner = new Map<number, (typeof allMsgs)[number]>();
      const partnersWithHistory = new Set<number>();
      for (const m of allMsgs) {
        const partner =
          m.senderId === me.id ? m.recipientId : m.recipientId === me.id ? m.senderId : null;
        if (partner === null) continue;
        partnersWithHistory.add(partner);
        if (!lastByPartner.has(partner)) lastByPartner.set(partner, m);
      }
      const readRows = await db
        .select()
        .from(schema.dmReads)
        .where(eq(schema.dmReads.playerId, me.id));
      const lastRead = new Map(readRows.map((r) => [r.partnerId, r.lastReadMessageId]));
      const allPlayers = await db.select().from(schema.players);
      const partnerIds = new Set<number>([...friendIds, ...partnersWithHistory]);
      partnerIds.delete(me.id);
      const conversations = [];
      let totalUnread = 0;
      for (const pid of partnerIds) {
        const p = allPlayers.find((x) => x.id === pid);
        if (!p || effectiveRole(p) === "owner") continue;
        const last = lastByPartner.get(pid);
        const readMark = lastRead.get(pid) ?? 0;
        const unread = allMsgs.filter(
          (m) => m.senderId === pid && m.recipientId === me.id && m.id > readMark,
        ).length;
        totalUnread += unread;
        conversations.push({
          partner: await playerPublicOutAsync(ctx, p, me.id),
          is_friend: friendIds.has(pid),
          last_text: last?.text ?? "",
          last_at: last ? (iso(last.createdAt) ?? "") : "",
          last_mine: last ? last.senderId === me.id : false,
          unread,
        });
      }
      // Conversations with messages first, newest activity first;
      // friends without any history follow, by name.
      conversations.sort((a, b) => {
        if (a.last_at && b.last_at) return b.last_at.localeCompare(a.last_at);
        if (a.last_at) return -1;
        if (b.last_at) return 1;
        return a.partner.name.localeCompare(b.partner.name);
      });
      return { conversations, total_unread: totalUnread, ok: true };
    },
  }),

  getDmThread: defineAction({
    description: "Load the DM message history with one friend.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      partner_id: z.number(),
    }),
    response: z.object({
      messages: z.array(dmMessageShape),
      is_friend: z.boolean(),
      ok: z.boolean(),
      error: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { messages: [], is_friend: false, ok: false, error: AUTH_ERR };
      const ob = ownerPlayerBlock(me);
      if (ob) return { messages: [], is_friend: false, ok: false, error: ob };
      if (args.partner_id === me.id)
        return { messages: [], is_friend: false, ok: false, error: "ကိုယ့်ကိုယ်ကို message ပို့လို့ မရပါ" };
      const partner = await getPlayer(db, args.partner_id);
      if (!partner)
        return { messages: [], is_friend: false, ok: false, error: "Player မတွေ့ပါ" };
      const isFriend = await dmAreFriends(db, me.id, partner.id);
      // History is readable by the two participants even after the
      // friendship ends — but only when a conversation actually exists
      // or the pair is (still) friends. Strangers get nothing.
      const rows = await db
        .select()
        .from(schema.dmMessages)
        .orderBy(schema.dmMessages.id);
      const thread = rows.filter(
        (m) =>
          (m.senderId === me.id && m.recipientId === partner.id) ||
          (m.senderId === partner.id && m.recipientId === me.id),
      );
      if (!isFriend && thread.length === 0)
        return { messages: [], is_friend: false, ok: false, error: "သူငယ်ချင်း မဟုတ်သူနဲ့ စကားပြောလို့ မရပါ" };
      return {
        // Full history — the brief requires the complete persisted
        // thread; no cap, no pagination cutoff.
        messages: thread.map((m) => ({
          id: m.id,
          sender_id: m.senderId,
          recipient_id: m.recipientId,
          text: m.text,
          mine: m.senderId === me.id,
          created_at: iso(m.createdAt) ?? "",
        })),
        is_friend: isFriend,
        ok: true,
        error: "",
      };
    },
  }),

  sendDm: defineAction({
    description: "Send a direct message to a friend.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      partner_id: z.number(),
      // Same cap as the match-room chat (sendChat max 500).
      text: z.string().min(1).max(500),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const ob = ownerPlayerBlock(me);
      if (ob) return { ok: false, error: ob };
      if (args.partner_id === me.id)
        return { ok: false, error: "ကိုယ့်ကိုယ်ကို message ပို့လို့ မရပါ" };
      const partner = await getPlayer(db, args.partner_id);
      if (!partner) return { ok: false, error: "Player မတွေ့ပါ" };
      if (effectiveRole(partner) === "owner")
        return { ok: false, error: "ဒီ player ကို message ပို့လို့ မရပါ" };
      // Friends ONLY — a removed friendship blocks new messages while
      // the history stays readable (getDmThread).
      if (!(await dmAreFriends(db, me.id, partner.id)))
        return { ok: false, error: "သူငယ်ချင်း မဟုတ်ပါ / မဟုတ်တော့ပါ — message အသစ် ပို့လို့ မရပါ (အရင် စာတွေ ရှိရင် ကြည့်လို့ရပါတယ်)" };
      const rl = await rateLimit(db, `dm:${me.id}`, 40, 60 * 1000);
      if (rl) return { ok: false, error: rl };
      const text = args.text.trim();
      if (!text) return { ok: false, error: "Message ရေးပါ" };
      await db.insert(schema.dmMessages).values({
        senderId: me.id,
        recipientId: partner.id,
        text,
      });
      // Batch 20: push the DM to the recipient's devices (fire-and-
      // forget). No in-app notification row is created for DMs — the
      // conversation unread badge remains the in-app signal.
      void sendPushToPlayer(db, partner.id, {
        title: "Fight for Legendary",
        body: `${me.name}: ${text.slice(0, 80)}`,
        tag: `dm-${me.id}`,
        url: `/?push_dm=${me.id}`,
        match_id: null,
        challenge_id: null,
        dm_partner_id: me.id,
      }).catch(() => {});
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  markDmRead: defineAction({
    description: "Mark a DM conversation as read.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      partner_id: z.number(),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me || ownerPlayerBlock(me)) return { ok: false };
      const rows = await db
        .select()
        .from(schema.dmMessages)
        .where(
          and(
            eq(schema.dmMessages.senderId, args.partner_id),
            eq(schema.dmMessages.recipientId, me.id),
          ),
        )
        .orderBy(desc(schema.dmMessages.id))
        .limit(1);
      const latest = rows[0]?.id ?? 0;
      const existing = await db
        .select()
        .from(schema.dmReads)
        .where(
          and(
            eq(schema.dmReads.playerId, me.id),
            eq(schema.dmReads.partnerId, args.partner_id),
          ),
        )
        .limit(1);
      if (existing[0]) {
        if (latest > existing[0].lastReadMessageId) {
          await db
            .update(schema.dmReads)
            .set({ lastReadMessageId: latest })
            .where(eq(schema.dmReads.id, existing[0].id));
        }
      } else if (latest > 0) {
        await db.insert(schema.dmReads).values({
          playerId: me.id,
          partnerId: args.partner_id,
          lastReadMessageId: latest,
        });
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  getReferral: defineAction({
    description: "Load the signed-in player's referral code, referrals, and earned commissions.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({
      code: z.string(),
      invited: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          wins: z.number(),
          joined_at: z.string(),
        }),
      ),
      commissions: z.array(
        z.object({
          id: z.number(),
          referred_name: z.string(),
          match_code: z.string(),
          fee_amount: z.number(),
          percent: z.number(),
          commission: z.number(),
          status: z.string(),
          created_at: z.string(),
        }),
      ),
      total_earned: z.number(),
      pending_total: z.number(),
      percent: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) {
        return { code: "", invited: [], commissions: [], total_earned: 0, pending_total: 0, percent: (Number(s["referral_percent_x100"] ?? "100") || 0) / 100 };
      }
      const all = await db.select().from(schema.players);
      const invited = all.filter((p) => p.referredById === args.player_id);
      const comms = await db
        .select()
        .from(schema.referralCommissions)
        .where(eq(schema.referralCommissions.referrerId, args.player_id))
        .orderBy(desc(schema.referralCommissions.id))
        .limit(100);
      const matchRows = await db.select().from(schema.matches);
      const codeOf = (mid: number) => matchRows.find((m) => m.id === mid)?.code ?? `#${mid}`;
      return {
        code: me?.referralCode ?? "",
        invited: invited.map((p) => ({
          id: p.id,
          name: p.name,
          wins: p.wins,
          joined_at: iso(p.createdAt) ?? "",
        })),
        commissions: comms.map((c) => ({
          id: c.id,
          referred_name: all.find((p) => p.id === c.referredId)?.name ?? "?",
          match_code: codeOf(c.matchId),
          fee_amount: c.feeAmount,
          percent: c.percent / 100,
          commission: c.commission,
          status: c.status,
          created_at: iso(c.createdAt) ?? "",
        })),
        total_earned: comms
          .filter((c) => c.status === "completed")
          .reduce((a, c) => a + c.commission, 0),
        pending_total: comms
          .filter((c) => c.status === "pending")
          .reduce((a, c) => a + c.commission, 0),
        percent: (Number(s["referral_percent_x100"] ?? "100") || 0) / 100,
      };
    },
  }),

  listNotifications: defineAction({
    description: "List the signed-in player's notifications.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({
      notifications: z.array(
        z.object({
          id: z.number(),
          type: z.string(),
          title: z.string(),
          body: z.string(),
          match_id: z.number().nullable(),
          challenge_id: z.number().nullable(),
          is_read: z.boolean(),
          created_at: z.string(),
          // Batch 11: for type "invite" notifications with a match, the
          // inviter + match descriptor the App shell's one-time popup
          // renders. Null for every other notification.
          invite_info: z
            .object({
              inviter_id: z.number(),
              inviter_name: z.string(),
              inviter_avatar_url: z.string(),
              inviter_avatar_color: z.string(),
              team_size: z.number(),
              arena: z.string(),
              hero_rule: z.string(),
            })
            .nullable(),
        }),
      ),
      unread: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meN = await playerBySession(db, args.player_id, args.session_token);
      if (!meN) return { notifications: [], unread: 0 };
      const rows = await db
        .select()
        .from(schema.notifications)
        .orderBy(desc(schema.notifications.id))
        .limit(100);
      const mine = rows.filter(
        (n) => n.playerId === args.player_id || n.playerId === null,
      );
      const reads = await db.select().from(schema.notificationReads)
        .where(eq(schema.notificationReads.playerId, args.player_id));
      const readSet = new Set(reads.map((r) => r.notificationId));
      const isReadOf = (n: (typeof mine)[number]) =>
        n.playerId === null ? readSet.has(n.id) : n.isRead === 1;
      // Invite popup payload (Batch 11): the inviter is always one of
      // the match's two leaders (inviteToMatch enforces leader
      // inviters). Resolve WHICH leader by matching the notification
      // body's leading name ("<name> က သင့်ကို lobby ထဲ ဖိတ်ပါတယ်…")
      // against playerA / playerB; ambiguous → playerA.
      const inviteInfoOf = new Map<
        number,
        {
          inviter_id: number;
          inviter_name: string;
          inviter_avatar_url: string;
          inviter_avatar_color: string;
          team_size: number;
          arena: string;
          hero_rule: string;
        }
      >();
      for (const n of mine) {
        if (n.type === "invite" && n.challengeId) {
          const chRowsN = await db
            .select()
            .from(schema.challenges)
            .where(eq(schema.challenges.id, n.challengeId))
            .limit(1);
          const chN = chRowsN[0];
          if (!chN) continue;
          const creatorN = await getPlayer(db, chN.creatorId);
          if (!creatorN) continue;
          inviteInfoOf.set(n.id, {
            inviter_id: creatorN.id,
            inviter_name: creatorN.name,
            inviter_avatar_url: await blobUrlSafe(ctx, creatorN.avatarBlobKey ?? ""),
            inviter_avatar_color: creatorN.avatarColor,
            team_size: chN.teamSize,
            arena: chN.arena,
            hero_rule: chN.heroRule,
          });
          continue;
        }
        if (n.type !== "invite" || !n.matchId) continue;
        const mRows = await db
          .select()
          .from(schema.matches)
          .where(eq(schema.matches.id, n.matchId))
          .limit(1);
        const mm = mRows[0];
        if (!mm) continue;
        const pa = await getPlayer(db, mm.playerAId);
        if (!pa) continue;
        const pb = await getPlayer(db, mm.playerBId);
        let inviter = pa;
        if (
          pb &&
          n.body.startsWith(`${pb.name} `) &&
          !n.body.startsWith(`${pa.name} `)
        )
          inviter = pb;
        inviteInfoOf.set(n.id, {
          inviter_id: inviter.id,
          inviter_name: inviter.name,
          inviter_avatar_url: await blobUrlSafe(ctx, inviter.avatarBlobKey ?? ""),
          inviter_avatar_color: inviter.avatarColor,
          team_size: mm.teamSize,
          arena: mm.arena,
          hero_rule: mm.heroRule,
        });
      }
      return {
        notifications: mine.map((n) => ({
          id: n.id,
          type: n.type,
          title: n.title,
          body: n.body,
          match_id: n.matchId ?? null,
          challenge_id: n.challengeId ?? null,
          is_read: isReadOf(n),
          created_at: iso(n.createdAt) ?? "",
          invite_info: inviteInfoOf.get(n.id) ?? null,
        })),
        unread: mine.filter((n) => !isReadOf(n)).length,
      };
    },
  }),

  markNotificationsRead: defineAction({
    description: "Mark notifications as read.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meN = await playerBySession(db, args.player_id, args.session_token);
      if (!meN) return { ok: false };
      // Only THIS player's personal notifications are flipped…
      await db
        .update(schema.notifications)
        .set({ isRead: 1 })
        .where(eq(schema.notifications.playerId, args.player_id));
      // …and broadcasts are recorded per-user in notification_reads, so one
      // player marking read can never touch another player's notifications.
      const allN = await db.select().from(schema.notifications);
      const mine = allN.filter((n) => n.playerId === null);
      const existing = await db.select().from(schema.notificationReads)
        .where(eq(schema.notificationReads.playerId, args.player_id));
      const have = new Set(existing.map((r) => r.notificationId));
      for (const n of mine) {
        if (!have.has(n.id)) {
          await db.insert(schema.notificationReads).values({
            notificationId: n.id,
            playerId: args.player_id,
          });
        }
      }
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  createReport: defineAction({
    description: "File a report against a player or match for staff review.",
    request: z.object({
      reporter_id: z.number().nullable().default(null),
      session_token: z.string().default(""),
      reporter_name: z.string().default(""),
      target_name: z.string().min(1).max(60),
      reason: z.string().min(1).max(60),
      detail: z.string().max(1000).default(""),
      // Batch 27 (Job 7): when filed from a completed match's detail, the
      // match id links the case to that match (same reports queue; no new
      // money logic — resolution stays with the existing admin tools).
      match_id: z.number().default(0),
      // Part D (D1): optional screenshot attached to the report —
      // validated exactly like match-result evidence (submitResult).
      screenshot_base64: z.string().max(8_000_000).default(""),
      screenshot_mime: z.string().default("image/png"),
    }),
    response: z.object({
      ok: z.boolean(),
      case_code: z.string(),
      error: z.string(),
      // Batch 28: the auto-hold outcome for match-linked reports
      // (hold_state "" for ordinary reports; "held" / "existing" /
      // "zero" for match-linked ones).
      hold_amount: z.number(),
      hold_received: z.number(),
      hold_state: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const noHold = { hold_amount: 0, hold_received: 0, hold_state: "" };
      let reporterName = "";
      let reporterId: number | null = null;
      let meReporter: PlayerRow | null = null;
      if (args.reporter_id) {
        const meR = await playerBySession(db, args.reporter_id, args.session_token);
        if (!meR) return { ok: false, case_code: "", error: AUTH_ERR, ...noHold };
        const obRep = ownerPlayerBlock(meR);
        if (obRep) return { ok: false, case_code: "", error: obRep, ...noHold };
        reporterName = meR.name;
        reporterId = meR.id;
        meReporter = meR;
      }
      // Batch 27 (Job 7): a match-linked report is validated server-side —
      // the reporter must be a participant of a COMPLETED match (inside
      // its 7-day reportable window); the target is the opposing side's
      // leader, derived here, never trusted from the client.
      let linkMatchId: number | null = null;
      let linkMatch: MatchRow | null = null;
      let linkTarget: PlayerRow | null = null;
      let targetName = args.target_name;
      let detail = args.detail;
      if (args.match_id > 0) {
        if (!meReporter) return { ok: false, case_code: "", error: AUTH_ERR, ...noHold };
        const mRows = await db.select().from(schema.matches).where(eq(schema.matches.id, args.match_id)).limit(1);
        const mm = mRows[0];
        if (!mm || mm.status !== "completed")
          return { ok: false, case_code: "", error: "ပြီးဆုံးပြီး match ကိုပဲ report လုပ်နိုင်ပါတယ်", ...noHold };
        if (mm.completedAt && mm.completedAt.getTime() < Date.now() - 7 * 24 * 3600 * 1000)
          return { ok: false, case_code: "", error: "၇ ရက် ကျော်သွားတဲ့ match ကို report လုပ်လို့ မရတော့ပါ", ...noHold };
        const parts = await participantsFor(db, mm.id);
        const myRow = parts.find((pt) => pt.playerId === meReporter.id);
        const mySide: "A" | "B" | null = myRow
          ? myRow.side
          : mm.playerAId === meReporter.id
            ? "A"
            : mm.playerBId === meReporter.id
              ? "B"
              : null;
        if (!mySide) return { ok: false, case_code: "", error: "ဒီ match မှာ မပါဝင်ခဲ့ပါ", ...noHold };
        const oppLeaderId = mySide === "A" ? mm.playerBId : mm.playerAId;
        const oppLeader = await getPlayer(db, oppLeaderId);
        // Team edge: if the reporter was a snapshot member whose leader
        // columns sit on their own side, the opposing leader is still the
        // other column — unless they swapped onto the winning side rows;
        // participant rows decide in that case.
        const oppRowLeader = parts.find(
          (pt) => pt.side !== mySide && (pt.playerId === mm.playerAId || pt.playerId === mm.playerBId),
        );
        const finalOpp = oppRowLeader ? await getPlayer(db, oppRowLeader.playerId) : oppLeader;
        targetName = finalOpp?.name ?? targetName;
        detail = `[Match ${mm.code}] ${args.detail}`.trim().slice(0, 1000);
        linkMatchId = mm.id;
        linkMatch = mm;
        linkTarget = finalOpp;
      }
      const rl = await rateLimit(db, `report:${reporterId ?? "anon"}`, 10, 60 * 60 * 1000);
      if (rl) return { ok: false, case_code: "", error: rl, ...noHold };
      const caseCode = uid("CASE");
      // Part D (D1): an attached screenshot goes through the SAME image
      // validation as match evidence; an invalid image rejects the
      // WHOLE report (submitResult precedent). The blob is stored
      // before the insert so the row is born with its screenshot_key.
      let screenshotKey: string | null = null;
      if (args.screenshot_base64) {
        const v = validateImage(args.screenshot_base64, args.screenshot_mime);
        if (v.error || !v.bytes)
          return { ok: false, case_code: "", error: v.error || "ပုံ မမှန်ပါ", ...noHold };
        screenshotKey = `report-evidence/${caseCode}-${Date.now()}.${v.ext}`;
        try {
          await ctx.blobs.put(screenshotKey, v.bytes, { contentType: v.mime });
        } catch {
          return { ok: false, case_code: "", error: "Screenshot သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ", ...noHold };
        }
      }
      await db.insert(schema.reports).values({
        caseCode,
        matchId: linkMatchId,
        // Batch 28: the reported player's id, derived server-side above
        // for match-linked cases (NULL for ordinary name-only reports).
        targetId: linkTarget?.id ?? null,
        screenshotKey,
        reporterId,
        reporterName,
        targetName,
        reason: args.reason,
        detail,
      });
      // Batch 28: auto-hold the reported player's winnings from this
      // match while the case is under review (one hold per pair —
      // repeat reports on the same match never move money twice).
      let holdOut = noHold;
      if (linkMatchId && linkMatch && linkTarget && meReporter) {
        const h = await placeReportHold(db, {
          match: linkMatch,
          target: linkTarget,
          reporter: meReporter,
          caseCode,
        });
        holdOut = { hold_amount: h.held, hold_received: h.received, hold_state: h.state };
      }
      if (linkMatchId) {
        // Best-effort plain-text Telegram alert (the dispute keyboard path
        // settles matches and is deliberately NOT reused for reports).
        try {
          const sRep = await getSettingsMap(db);
          await telegramSend(sRep, `🚨 Report ${caseCode}\nMatch-linked case from ${reporterName} → ${targetName}\nReason: ${args.reason}`);
        } catch { /* alert is best-effort */ }
      }
      ctx.invalidateQueries();
      return { ok: true, case_code: caseCode, error: "", ...holdOut };
    },
  }),

  listReports: defineAction({
    description: "Staff action: list player reports.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      reports: z.array(
        z.object({
          id: z.number(),
          case_code: z.string(),
          reporter_name: z.string(),
          target_name: z.string(),
          reason: z.string(),
          detail: z.string(),
          status: z.string(),
          action_taken: z.string(),
          created_at: z.string(),
          match_id: z.number().nullable(),
          match_code: z.string(),
          // Batch 28: the pair's report-hold figures for match-linked
          // cases ("" / 0 when no hold row exists for the pair).
          hold_amount: z.number(),
          hold_received: z.number(),
          hold_status: z.string(),
          // Part D: staff-only — the reporter's attached screenshot URL
          // (D1; the blob key itself never ships) and the decision
          // summary for match-linked cases (D2; null for ordinary
          // reports).
          screenshot_url: z.string(),
          match_summary: reportMatchSummaryShape.nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator"]);
      if (auth.error) return { reports: [] };
      const rows = await db
        .select()
        .from(schema.reports)
        .orderBy(desc(schema.reports.id))
        .limit(100);
      const matchRowOf = new Map<number, MatchRow>();
      for (const mid of new Set(rows.map((r) => r.matchId).filter((x): x is number => x != null))) {
        const mr = (await db.select().from(schema.matches).where(eq(schema.matches.id, mid)).limit(1))[0];
        if (mr) matchRowOf.set(mid, mr);
      }
      const holdOf = new Map<string, ReportHoldRow>();
      for (const r of rows) {
        if (r.matchId == null || r.targetId == null) continue;
        const key = `${r.matchId}:${r.targetId}`;
        if (holdOf.has(key)) continue;
        const h = await holdForPair(db, r.matchId, r.targetId);
        if (h) holdOf.set(key, h);
      }
      // Part D (D2): one decision summary per linked match. The rules
      // come from the match's OWN stamped snapshot (matches.customRules
      // — the per-combination fixed-rule set frozen onto the challenge
      // at creation and copied onto the match at accept), never from
      // the live settings lists, which admins may have edited since.
      // Evidence URLs get the same privileged treatment as matchOut's
      // evUrl (this whole payload is staff-gated). Hold figures are
      // pair-specific, so they merge per report row below.
      const evUrlRep = async (key: string) => {
        if (!key) return "";
        if (key.startsWith("evidence/")) {
          try { return await ctx.blobs.getUrl(key); } catch { return ""; }
        }
        return key;
      };
      const summaryByMatch = new Map<number, ReportMatchSummary>();
      for (const [mid, m] of matchRowOf) {
        const parts = await participantsFor(db, mid);
        const nameOf = async (id: number) => {
          const p = await getPlayer(db, id);
          return { name: p?.name ?? "Unknown", game_name: p?.gameName ?? "" };
        };
        const sideOf = async (side: "A" | "B", leaderId: number): Promise<ReportMatchSummary["side_a"]> => {
          const leader = await nameOf(leaderId);
          const rowsOnSide = parts.filter((pt) => pt.side === side);
          // 1v1 matches carry no snapshot rows — the roster is just
          // the leader.
          const members: { name: string; game_name: string }[] = [];
          if (rowsOnSide.length === 0) members.push(leader);
          else for (const pt of rowsOnSide) members.push(await nameOf(pt.playerId));
          return { leader_id: leaderId, leader_name: leader.name, leader_game_name: leader.game_name, members };
        };
        const winner = m.winnerId ? await getPlayer(db, m.winnerId) : null;
        summaryByMatch.set(mid, {
          match_id: m.id,
          code: m.code,
          arena: m.arena,
          team_size: m.teamSize,
          status: m.status,
          stake_coins: m.stake,
          pot_coins: m.stake * 2 * m.teamSize,
          fee_coins: m.feeAmount,
          held_amount: 0,
          hold_received: 0,
          hold_status: "",
          winner_name: m.finishReason === "draw" ? "🤝 သရေ (Draw)" : (winner?.name ?? ""),
          side_a: await sideOf("A", m.playerAId),
          side_b: await sideOf("B", m.playerBId),
          rules: (m.customRules ?? "").split("\n").map((x) => x.trim()).filter(Boolean),
          a_result: m.aResult ?? "",
          b_result: m.bResult ?? "",
          a_evidence_url: await evUrlRep(m.aEvidence),
          b_evidence_url: await evUrlRep(m.bEvidence),
        });
      }
      // Part D (D1): resolve each report's screenshot blob key to a URL
      // for staff only — the key itself never leaves the server.
      const shotUrlOf = new Map<number, string>();
      for (const r of rows) {
        if (r.screenshotKey) shotUrlOf.set(r.id, await blobUrlSafe(ctx, r.screenshotKey));
      }
      return {
        reports: rows.map((r) => {
          const h =
            r.matchId != null && r.targetId != null
              ? holdOf.get(`${r.matchId}:${r.targetId}`)
              : undefined;
          const baseSummary = r.matchId != null ? summaryByMatch.get(r.matchId) : undefined;
          return {
            id: r.id,
            case_code: r.caseCode,
            reporter_name: r.reporterName,
            target_name: r.targetName,
            reason: r.reason,
            detail: r.detail,
            status: r.status,
            action_taken: r.actionTaken,
            created_at: iso(r.createdAt) ?? "",
            match_id: r.matchId ?? null,
            match_code: r.matchId != null ? (matchRowOf.get(r.matchId)?.code ?? "") : "",
            hold_amount: h?.heldAmount ?? 0,
            hold_received: h?.receivedAmount ?? 0,
            hold_status: h?.status ?? "",
            screenshot_url: shotUrlOf.get(r.id) ?? "",
            match_summary: baseSummary
              ? {
                  ...baseSummary,
                  held_amount: h?.heldAmount ?? 0,
                  hold_received: h?.receivedAmount ?? 0,
                  hold_status: h?.status ?? "",
                }
              : null,
          };
        }),
      };
    },
  }),

  resolveReport: defineAction({
    description: "Staff action: resolve a report with an outcome such as a warning or ban.",
    request: z.object({
      report_id: z.number(),
      action: z.enum(["none", "warning", "temp_ban", "perm_ban", "uphold"]),
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator"]);
      if (auth.error || !auth.actor) return { ok: false };
      // H3: a perm_ban outcome is exactly as powerful as adminPlayerAction's
      // perm_ban, so it carries the SAME gate — Owner/Admin (Batch 16:
      // fixed-Gmail Owner or a granted Admin) + security confirmation +
      // PIN. Moderators keep the lesser report outcomes
      // (warning / temp_ban) without it.
      // Batch 28: "uphold" is a MONEY outcome (it decides who receives
      // the held coins), so it carries exactly the same gate.
      if (args.action === "perm_ban" || args.action === "uphold") {
        const ownerAuth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
        if (ownerAuth.error || !ownerAuth.actor) return { ok: false };
        if (!args.confirmed) return { ok: false };
        const err2fa = await checkAdmin2fa(db, ownerAuth.actor.id, args.totp_code);
        if (err2fa) return { ok: false };
      }
      const rows = await db
        .select()
        .from(schema.reports)
        .where(eq(schema.reports.id, args.report_id))
        .limit(1);
      const r = rows[0];
      if (!r) return { ok: true };
      // Hard guard: the fixed-Gmail Owner account itself can NEVER be
      // perm-banned through a report — rejected outright for everyone,
      // before the report is touched.
      if (args.action === "perm_ban") {
        const allP = await db.select().from(schema.players);
        const targetP = allP.find(
          (p) => p.name.toLowerCase() === r.targetName.toLowerCase(),
        );
        if (targetP && isFixedAdminEmail(targetP.email)) return { ok: false };
      }
      const label =
        args.action === "warning"
          ? "Warning ပေးပြီး"
          : args.action === "temp_ban"
            ? "Temporary ban"
            : args.action === "perm_ban"
              ? "Permanent ban"
              : args.action === "uphold"
                ? "Report မှန်ကန် — Upheld"
                : "လုပ်ဆောင်ချက် မရှိ";
      await db
        .update(schema.reports)
        .set({ status: "resolved", actionTaken: label })
        .where(eq(schema.reports.id, args.report_id));
      // Batch 28: "uphold" applies NO player status change and NO
      // reputation change by itself — the held-coin transfer below is
      // the remedy — so it stays out of the sanction block.
      if (args.action !== "none" && args.action !== "uphold") {
        const all = await db.select().from(schema.players);
        const target = all.find(
          (p) => p.name.toLowerCase() === r.targetName.toLowerCase(),
        );
        if (target) {
          await db
            .update(schema.players)
            .set({
              status:
                args.action === "warning"
                  ? "warned"
                  : args.action === "temp_ban"
                    ? "temp_banned"
                    : "perm_banned",
              reputation: Math.max(
                0,
                target.reputation - (args.action === "warning" ? 10 : 25),
              ),
            })
            .where(eq(schema.players.id, target.id));
          await notify(db, {
            playerId: target.id,
            type: "report",
            title: "Admin ဆုံးဖြတ်ချက်",
            body: `Case ${r.caseCode}: ${label}`,
          });
          // Feature batch: a report "warning" is an ordinary offense —
          // it also records one strike (the player is notified with
          // their count by addStrike; the 3rd active strike auto-bans
          // and forfeits). temp_ban / perm_ban keep their direct
          // effect and add no strike.
          if (args.action === "warning") {
            await addStrike(db, target, "report", `Case ${r.caseCode}`);
          }
        }
      }
      // Batch 28: settle this match's report hold now that a case on
      // the (match, reported player) pair has been decided. The
      // deterministic outcome → hold mapping lives on resolvePairHold:
      // "uphold" is the ONLY transfer outcome; every other outcome
      // releases the hold when the pair's last open case closes.
      if (r.matchId != null) {
        let pairTargetId = r.targetId ?? null;
        if (pairTargetId == null) {
          const allP2 = await db.select().from(schema.players);
          const byName = allP2.find(
            (p) => p.name.toLowerCase() === r.targetName.toLowerCase(),
          );
          pairTargetId = byName?.id ?? null;
        }
        if (pairTargetId != null) {
          await resolvePairHold(db, {
            matchId: r.matchId,
            targetId: pairTargetId,
            caseCode: r.caseCode,
            decidedCase: { id: r.id, reporterId: r.reporterId, action: args.action },
          });
        }
      }
      await logAct(db, auth.actor.name, `Report ${r.caseCode} resolved: ${label}`);
      ctx.invalidateQueries();
      return { ok: true };
    },
  }),

  // Batch 35 (Item 1): decide the winner of a report's linked match from
  // inside the Report detail — the choice resolveReport never offered.
  // winner_id is the winning side's LEADER player id (exactly the value
  // resolveDispute takes), −1 = draw, 0 = refund both. The gate is the
  // dispute money gate at Owner/Admin level: requireOwnerOrAdmin +
  // explicit confirmation + PIN.
  //   - Match still "disputed": the decision runs through
  //     resolveDisputeInternal, so the settle / draw / refund is
  //     byte-for-byte the Dispute screen's behaviour.
  //   - Match already "completed" (the normal report case — reports
  //     only link completed matches): the settlement already happened
  //     and settleMatch's claim can never fire twice, so the decision
  //     is stamped onto the match record exactly as a fresh settle
  //     would record it (winnerId = leader id; draw → winnerId null +
  //     finishReason "draw"; refund → winnerId null + finishReason
  //     "refund"). The coin remedy stays with the existing Batch 28
  //     hold flow, driven below with the matching outcome: awarding
  //     the win to the side OPPOSITE the reported player counts as
  //     upholding the case (held coins transfer to the reporter when
  //     the pair's last case closes); any other decision releases.
  // Either way the report itself is resolved with the decision as its
  // action_taken (so it leaves the Admin list immediately) and the
  // decision is written to the activity log.
  resolveReportWinner: defineAction({
    description: "Owner/Admin action: from a report, award the linked match's win to Team A or Team B, or declare a draw or a refund — gated like a dispute resolution.",
    request: z.object({
      report_id: z.number(),
      winner_id: z.number(), // side leader id = win; -1 = draw; 0 = refund both
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed)
        return { ok: false, error: "Match အနိုင်ရသူ ဆုံးဖြတ်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const r = (await db.select().from(schema.reports).where(eq(schema.reports.id, args.report_id)).limit(1))[0];
      if (!r) return { ok: false, error: "Report မတွေ့ပါ" };
      if (r.matchId == null) return { ok: false, error: "ဒီ report မှာ match မချိတ်ထားပါ" };
      const m = (await db.select().from(schema.matches).where(eq(schema.matches.id, r.matchId)).limit(1))[0];
      if (!m) return { ok: false, error: "Match မတွေ့ပါ" };
      if (
        args.winner_id !== 0 &&
        args.winner_id !== -1 &&
        args.winner_id !== m.playerAId &&
        args.winner_id !== m.playerBId
      )
        return { ok: false, error: "Winner က match ထဲက player ဖြစ်ရပါမယ်" };
      const aName = (await getPlayer(db, m.playerAId))?.name ?? `#${m.playerAId}`;
      const bName = (await getPlayer(db, m.playerBId))?.name ?? `#${m.playerBId}`;
      const decisionLabel =
        args.winner_id === -1
          ? "🤝 သရေ (Draw)"
          : args.winner_id === 0
            ? "↩️ နှစ်ဖက်စလုံး ပြန်အမ်း (Refund)"
            : `🏆 ${args.winner_id === m.playerAId ? `Team A — ${aName}` : `Team B — ${bName}`} အနိုင်ပေး`;
      if (m.status === "disputed") {
        // Still in dispute: settle through the exact dispute path
        // (claim-guarded settle / draw / refund + its own log line).
        const res = await resolveDisputeInternal(ctx, db, m.id, args.winner_id, auth.actor.name);
        if (!res.ok) return { ok: false, error: res.error };
      } else if (m.status === "completed") {
        // Already settled: stamp the recorded outcome only — no coin
        // moves here (the hold flow below is the coin remedy).
        if (args.winner_id === -1) {
          await db
            .update(schema.matches)
            .set({ winnerId: null, finishReason: "draw" })
            .where(eq(schema.matches.id, m.id));
        } else if (args.winner_id === 0) {
          await db
            .update(schema.matches)
            .set({ winnerId: null, finishReason: "refund" })
            .where(eq(schema.matches.id, m.id));
        } else {
          await db
            .update(schema.matches)
            .set({
              winnerId: args.winner_id,
              ...(m.finishReason === "draw" || m.finishReason === "refund"
                ? { finishReason: "" }
                : {}),
            })
            .where(eq(schema.matches.id, m.id));
        }
      } else {
        return { ok: false, error: `ဒီ match ကို အခု ဆုံးဖြတ်လို့ မရသေးပါ (status: ${m.status})` };
      }
      // Resolve the report with the decision, then drive the pair hold
      // exactly like resolveReport does (same target derivation).
      await db
        .update(schema.reports)
        .set({ status: "resolved", actionTaken: decisionLabel })
        .where(eq(schema.reports.id, r.id));
      let pairTargetId = r.targetId ?? null;
      if (pairTargetId == null) {
        const allP = await db.select().from(schema.players);
        pairTargetId =
          allP.find((p) => p.name.toLowerCase() === r.targetName.toLowerCase())?.id ?? null;
      }
      if (pairTargetId != null) {
        // Sides come from the frozen participant rows when they exist
        // (a leader may have swapped sides mid-lobby — settleMatch
        // reads the winning side the same way); leader columns are
        // the fallback.
        const parts = await participantsFor(db, m.id);
        const sideOfPlayer = (pid: number): "A" | "B" | null => {
          const row = parts.find((pt) => pt.playerId === pid);
          if (row) return row.side;
          return pid === m.playerAId ? "A" : pid === m.playerBId ? "B" : null;
        };
        const targetSide = sideOfPlayer(pairTargetId);
        const winnerSide = args.winner_id > 0 ? sideOfPlayer(args.winner_id) : null;
        const upheld = targetSide != null && winnerSide != null && winnerSide !== targetSide;
        await resolvePairHold(db, {
          matchId: m.id,
          targetId: pairTargetId,
          caseCode: r.caseCode,
          decidedCase: { id: r.id, reporterId: r.reporterId, action: upheld ? "uphold" : "none" },
        });
      }
      await logAct(
        db,
        auth.actor.name,
        `Report ${r.caseCode} — match ${m.code} winner decided from report: ${decisionLabel}`,
      );
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  ticketsAction: defineAction({
    description: "Create and manage support tickets for players and staff replies.",
    request: z.object({
      action: z.enum(["list", "create", "reply"]),
      player_id: z.number().nullable().default(null),
      session_token: z.string().default(""),
      actor_player_id: z.number().default(0),
      name: z.string().default(""),
      topic: z.string().default(""),
      message: z.string().default(""),
      ticket_id: z.number().default(0),
      reply: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      tickets: z.array(
        z.object({
          id: z.number(),
          name: z.string(),
          topic: z.string(),
          message: z.string(),
          status: z.string(),
          reply: z.string(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // "Admin view" = list with player_id null. That now requires a real
      // support/admin session; a plain player can only see their own tickets.
      const wantsAdminView = args.action !== "create" && args.player_id == null;
      let adminViewer: PlayerRow | null = null;
      if (wantsAdminView) {
        const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "support", "moderator"]);
        if (auth.error || !auth.actor) return { ok: false, tickets: [] };
        adminViewer = auth.actor;
      }
      if (args.action === "create") {
        if (args.player_id) {
          const meTk = await playerBySession(db, args.player_id, args.session_token);
          if (!meTk) return { ok: false, tickets: [] };
          if (ownerPlayerBlock(meTk)) return { ok: false, tickets: [] };
        }
        const rl = await rateLimit(db, `ticket:${args.player_id ?? "anon"}`, 10, 60 * 60 * 1000);
        if (rl) return { ok: false, tickets: [] };
        await db.insert(schema.tickets).values({
          playerId: args.player_id,
          name: args.name,
          topic: args.topic,
          message: args.message,
        });
      } else if (args.action === "reply" && args.ticket_id) {
        // Ticket replies are Support work (owner/admin can too).
        const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "support"]);
        if (auth.error) return { ok: false, tickets: [] };
        await db
          .update(schema.tickets)
          .set({ reply: args.reply, status: "answered" })
          .where(eq(schema.tickets.id, args.ticket_id));
      } else if (args.action === "list" && args.player_id != null) {
        const meTk = await playerBySession(db, args.player_id, args.session_token);
        if (!meTk) return { ok: false, tickets: [] };
      }
      void adminViewer;
      const rows = await db
        .select()
        .from(schema.tickets)
        .orderBy(desc(schema.tickets.id))
        .limit(100);
      const mine =
        args.player_id != null
          ? rows.filter((t) => t.playerId === args.player_id)
          : rows;
      ctx.invalidateQueries();
      return {
        ok: true,
        tickets: (args.action === "list" && args.player_id == null ? rows : mine).map(
          (t) => ({
            id: t.id,
            name: t.name,
            topic: t.topic,
            message: t.message,
            status: t.status,
            reply: t.reply,
            created_at: iso(t.createdAt) ?? "",
          }),
        ),
      };
    },
  }),

  staffGrantAction: defineAction({
    description: "Owner-only: grant or revoke a staff role (Admin, Moderator, Support) for a Gmail address.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      mode: z.enum(["add", "revoke"]),
      email: z.string().max(160),
      role: z.enum(["admin", "moderator", "support", "owner"]).default("support"),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      grants: z.array(
        z.object({
          email: z.string(),
          role: z.string(),
          granted_by: z.string(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = async (error: string) => ({
        ok: false,
        error,
        grants: staffGrantsOut(await loadStaffGrants(db)),
      });
      const auth = await requireOwner(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor)
        return { ok: false, error: auth.error ?? AUTH_ERR, grants: [] };
      const actorName = auth.actor.name;
      if (!args.confirmed)
        return fail("security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      const email = (args.email ?? "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
        return fail("Gmail လိပ်စာ မမှန်ပါ — မှန်ကန်သော email ထည့်ပါ");
      if (isFixedAdminEmail(email)) {
        await logAct(db, actorName, `Staff grant attempt REJECTED (fixed admin Gmail target): ${email}`);
        return fail("Fixed Admin Gmail က Owner ဖြစ်ပြီးသားပါ — grant ပေးရန် မလိုပါ");
      }
      if (args.mode === "add") {
        if (args.role === "owner") {
          await logAct(db, actorName, `Staff grant ADD REJECTED (owner role): ${email}`);
          return fail("Owner role ကို grant ပေးလို့ မရပါ");
        }
        const grantRole = args.role as "admin" | "moderator" | "support";
        const existing = (await loadStaffGrants(db)).find((g) => g.email === email) ?? null;
        if (existing) {
          await db
            .update(schema.staffGrants)
            .set({ role: grantRole, grantedBy: actorName, updatedAt: new Date() })
            .where(eq(schema.staffGrants.id, existing.id));
        } else {
          await db.insert(schema.staffGrants).values({
            email,
            role: grantRole,
            grantedBy: actorName,
          });
        }
        // Immediate effect on an already-Google-linked account only.
        const allPlayers = await db.select().from(schema.players);
        for (const p of allPlayers) {
          if (p.googleSub === "") continue;
          if ((p.email ?? "").trim().toLowerCase() !== email) continue;
          if (effectiveRole(p) === "owner") continue;
          await db
            .update(schema.players)
            .set({ role: grantRole })
            .where(eq(schema.players.id, p.id));
        }
        await logAct(db, actorName, `Staff grant ADD: ${email} → ${grantRole}`);
        ctx.invalidateQueries();
        return { ok: true, error: "", grants: staffGrantsOut(await loadStaffGrants(db)) };
      }
      // mode === "revoke"
      const grant = (await loadStaffGrants(db)).find((g) => g.email === email) ?? null;
      if (!grant) return fail("Grant မတွေ့ပါ");
      await db.delete(schema.staffGrants).where(eq(schema.staffGrants.id, grant.id));
      const allPlayers = await db.select().from(schema.players);
      for (const p of allPlayers) {
        if ((p.email ?? "").trim().toLowerCase() !== email) continue;
        if (!["admin", "moderator", "support"].includes(p.role)) continue;
        if (effectiveRole(p) === "owner") continue;
        await db
          .update(schema.players)
          .set({ role: "player" })
          .where(eq(schema.players.id, p.id));
      }
      await logAct(db, actorName, `Staff grant REVOKE: ${email}`);
      ctx.invalidateQueries();
      return { ok: true, error: "", grants: staffGrantsOut(await loadStaffGrants(db)) };
    },
  }),

  getAdmin: defineAction({
    description: "Load the admin panel data: settings, pending queues, duplicate-pair report, and platform health.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      settings: settingsShape,
      health: z.object({
        total_players: z.number(),
        online_players: z.number(),
        active_matches: z.number(),
        pending_disputes: z.number(),
        pending_reports: z.number(),
        open_tickets: z.number(),
        total_transactions: z.number(),
        total_fees: z.number(),
        db_status: z.string(),
      }),
      // Batch 27 (Job 4): all-time PAID totals split by payout method.
      payout_split: z.object({
        kpay: z.object({ total_kyat: z.number(), count: z.number() }),
        wave: z.object({ total_kyat: z.number(), count: z.number() }),
      }),
      money: z.object({
        topups_today_count: z.number(),
        topups_today_coins: z.number(),
        withdrawals_today_count: z.number(),
        withdrawals_today_kyat: z.number(),
        fees_today_coins: z.number(),
        pending_topups: z.number(),
        pending_withdrawals: z.number(),
      }),
      activity: z.array(
        z.object({ id: z.number(), actor: z.string(), action: z.string(), created_at: z.string() }),
      ),
      // Batch 21 (C): no full player list here any more — the Admin
      // Players section searches via adminSearchPlayers instead.
      // Batch 14 fix: legacy duplicate (mlbb_id, server_id) pairs, listed
      // READ-ONLY for the Owner to review manually (pair uniqueness is
      // enforced at the application level; no DB unique index exists).
      duplicate_pairs: z.array(
        z.object({
          mlbb_id: z.string(),
          server_id: z.string(),
          players: z.array(
            z.object({ id: z.number(), name: z.string(), game_name: z.string() }),
          ),
        }),
      ),
      suspicious_players: z.array(playerShape),
      terms_history: z.array(
        z.object({
          id: z.number(),
          kind: z.string(),
          version: z.string(),
          content: z.string(),
          actor: z.string(),
          created_at: z.string(),
        }),
      ),
      backups: z.array(
        z.object({
          id: z.number(),
          code: z.string(),
          size_bytes: z.number(),
          actor: z.string(),
          created_at: z.string(),
        }),
      ),
      staff_grants: z.array(
        z.object({
          email: z.string(),
          role: z.string(),
          granted_by: z.string(),
          created_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // SECURITY GATE (must stay FIRST): the dashboard payload (full player
      // list, money summary, activity, backups) is built ONLY for a caller
      // whose server-side session resolves to an owner/admin. Forged or
      // missing tokens and plain-player sessions get an all-zero payload —
      // with settings built from an EMPTY map so not even real settings
      // values are read, let alone returned.
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error) {
        return {
          // Explicit blanks on top of the empty-map output: the zero
          // payload must not leak even the pre-confirmation public fields.
          settings: { ...settingsOut({}), telegram_chat_id: "" },
          health: { total_players: 0, online_players: 0, active_matches: 0, pending_disputes: 0, pending_reports: 0, open_tickets: 0, total_transactions: 0, total_fees: 0, db_status: "FORBIDDEN" },
          payout_split: { kpay: { total_kyat: 0, count: 0 }, wave: { total_kyat: 0, count: 0 } },
          money: { topups_today_count: 0, topups_today_coins: 0, withdrawals_today_count: 0, withdrawals_today_kyat: 0, fees_today_coins: 0, pending_topups: 0, pending_withdrawals: 0 },
          activity: [], duplicate_pairs: [], suspicious_players: [], terms_history: [], backups: [], staff_grants: [],
        };
      }
      const s = await getSettingsMap(db);
      // F11: the dashboard aggregates run in SQL. This handler used to load
      // EVERY player, match, transaction, purchase request and withdraw
      // request and count/sum in JS — a cost that grows with lifetime money
      // and match volume on every admin dashboard load. Every figure below
      // is the same value the JS aggregation produced: the case/when sums
      // mirror the original filter/reduce expressions exactly, including
      // the UTC-day boundary for "today" (top-ups are coin-denominated —
      // kyat actually received is off-platform; fees come from the
      // platform_fee ledger rows written at match settlement) and the
      // 2-minute presence window behind isOnline (a NULL last_seen_at
      // makes the comparison NULL, i.e. not online, exactly like the JS).
      // Migration 0025 indexes the filtered columns. The bounded lists
      // (activity / terms / backups) below are unchanged.
      const dayStart = new Date();
      dayStart.setUTCHours(0, 0, 0, 0);
      const dayStartMs = dayStart.getTime();
      const onlineCutoffMs = Date.now() - ONLINE_WINDOW_MS;
      const [playerAgg] = await db
        .select({
          total: sql<number>`count(*)`,
          online: sql<number>`coalesce(sum(case when ${schema.players.lastSeenAt} >= ${onlineCutoffMs} then 1 else 0 end), 0)`,
        })
        .from(schema.players);
      const [matchAgg] = await db
        .select({
          active: sql<number>`coalesce(sum(case when ${schema.matches.status} in ('ready_check', 'live', 'result_pending', 'disputed') then 1 else 0 end), 0)`,
          disputed: sql<number>`coalesce(sum(case when ${schema.matches.status} = 'disputed' then 1 else 0 end), 0)`,
        })
        .from(schema.matches);
      const [reportAgg] = await db
        .select({ open: sql<number>`count(*)` })
        .from(schema.reports)
        .where(eq(schema.reports.status, "open"));
      const [ticketAgg] = await db
        .select({ open: sql<number>`count(*)` })
        .from(schema.tickets)
        .where(eq(schema.tickets.status, "open"));
      const [txnAgg] = await db
        .select({
          total: sql<number>`count(*)`,
          totalFees: sql<number>`coalesce(sum(case when ${schema.transactions.type} = 'platform_fee' then ${schema.transactions.amount} else 0 end), 0)`,
          feesToday: sql<number>`coalesce(sum(case when ${schema.transactions.type} = 'platform_fee' and ${schema.transactions.createdAt} >= ${dayStartMs} then ${schema.transactions.amount} else 0 end), 0)`,
        })
        .from(schema.transactions);
      const [purchaseAgg] = await db
        .select({
          todayCount: sql<number>`coalesce(sum(case when ${schema.purchaseRequests.status} = 'approved' and ${schema.purchaseRequests.decidedAt} >= ${dayStartMs} then 1 else 0 end), 0)`,
          todayCoins: sql<number>`coalesce(sum(case when ${schema.purchaseRequests.status} = 'approved' and ${schema.purchaseRequests.decidedAt} >= ${dayStartMs} then ${schema.purchaseRequests.coins} else 0 end), 0)`,
          pending: sql<number>`coalesce(sum(case when ${schema.purchaseRequests.status} = 'pending' then 1 else 0 end), 0)`,
        })
        .from(schema.purchaseRequests);
      const [withdrawAgg] = await db
        .select({
          todayCount: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'paid' and ${schema.withdrawRequests.decidedAt} >= ${dayStartMs} then 1 else 0 end), 0)`,
          todayKyat: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'paid' and ${schema.withdrawRequests.decidedAt} >= ${dayStartMs} then ${schema.withdrawRequests.netKyat} else 0 end), 0)`,
          pending: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'pending' then 1 else 0 end), 0)`,
          kpayTotal: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'paid' and ${schema.withdrawRequests.method} = 'kpay' then ${schema.withdrawRequests.netKyat} else 0 end), 0)`,
          kpayCount: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'paid' and ${schema.withdrawRequests.method} = 'kpay' then 1 else 0 end), 0)`,
          waveTotal: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'paid' and ${schema.withdrawRequests.method} = 'wave' then ${schema.withdrawRequests.netKyat} else 0 end), 0)`,
          waveCount: sql<number>`coalesce(sum(case when ${schema.withdrawRequests.status} = 'paid' and ${schema.withdrawRequests.method} = 'wave' then 1 else 0 end), 0)`,
        })
        .from(schema.withdrawRequests);
      // Duplicate (mlbb_id, server_id) pairs: an aggregate gate first —
      // in the normal case (no duplicates) ZERO player rows are read.
      // Only when a duplicated trimmed pair exists do we fetch the narrow
      // pair columns (id order, the same order the old full-table scan
      // produced) and run the original grouping below. The SQL trim set
      // is exactly the ECMAScript String.prototype.trim character set,
      // so the gate and the fetch filter agree with the JS trim in the
      // grouping.
      const pairTrimChars = sql.raw(
        `' ' || char(9) || char(10) || char(11) || char(12) || char(13) || char(160) || char(5760) || char(8192) || char(8193) || char(8194) || char(8195) || char(8196) || char(8197) || char(8198) || char(8199) || char(8200) || char(8201) || char(8202) || char(8232) || char(8233) || char(8239) || char(8287) || char(12288) || char(65279)`,
      );
      const trimId = sql`trim(${schema.players.mlbbId}, ${pairTrimChars})`;
      const trimZone = sql`trim(${schema.players.serverId}, ${pairTrimChars})`;
      const dupGate = await db
        .select({ n: sql<number>`count(*)` })
        .from(schema.players)
        .groupBy(trimId, trimZone)
        .having(sql`count(*) > 1 and ${trimId} != '' and ${trimZone} != ''`)
        .limit(1);
      const pairRows =
        dupGate.length > 0
          ? await db
              .select({
                id: schema.players.id,
                name: schema.players.name,
                gameName: schema.players.gameName,
                mlbbId: schema.players.mlbbId,
                serverId: schema.players.serverId,
              })
              .from(schema.players)
              .where(sql`${trimId} != '' and ${trimZone} != ''`)
              .orderBy(asc(schema.players.id))
          : [];
      const suspiciousRows = await db
        .select()
        .from(schema.players)
        .where(eq(schema.players.suspicious, 1))
        .orderBy(asc(schema.players.id));
      const act = await db
        .select()
        .from(schema.activityLog)
        .orderBy(desc(schema.activityLog.id))
        .limit(50);
      const termsHist = await db
        .select()
        .from(schema.termsVersions)
        .orderBy(desc(schema.termsVersions.id))
        .limit(30);
      const backupRows = await db
        .select()
        .from(schema.backupSnapshots)
        .orderBy(desc(schema.backupSnapshots.id))
        .limit(20);
      return {
        settings: settingsOut(s, true),
        health: {
          total_players: Number(playerAgg?.total ?? 0),
          online_players: Number(playerAgg?.online ?? 0),
          active_matches: Number(matchAgg?.active ?? 0),
          pending_disputes: Number(matchAgg?.disputed ?? 0),
          pending_reports: Number(reportAgg?.open ?? 0),
          open_tickets: Number(ticketAgg?.open ?? 0),
          total_transactions: Number(txnAgg?.total ?? 0),
          total_fees: Number(txnAgg?.totalFees ?? 0),
          db_status: "OK",
        },
        payout_split: {
          kpay: {
            total_kyat: Number(withdrawAgg?.kpayTotal ?? 0),
            count: Number(withdrawAgg?.kpayCount ?? 0),
          },
          wave: {
            total_kyat: Number(withdrawAgg?.waveTotal ?? 0),
            count: Number(withdrawAgg?.waveCount ?? 0),
          },
        },
        money: {
          topups_today_count: Number(purchaseAgg?.todayCount ?? 0),
          topups_today_coins: Number(purchaseAgg?.todayCoins ?? 0),
          withdrawals_today_count: Number(withdrawAgg?.todayCount ?? 0),
          withdrawals_today_kyat: Number(withdrawAgg?.todayKyat ?? 0),
          fees_today_coins: Number(txnAgg?.feesToday ?? 0),
          pending_topups: Number(purchaseAgg?.pending ?? 0),
          pending_withdrawals: Number(withdrawAgg?.pending ?? 0),
        },
        activity: act.map((a) => ({
          id: a.id,
          actor: a.actor,
          action: a.action,
          created_at: iso(a.createdAt) ?? "",
        })),
        duplicate_pairs: (() => {
          // Group the pair-carrying players (fetched above only when the
          // aggregate gate found a duplicate) by their trimmed filled
          // pair (same semantics as pairOwner) and keep only groups of 2+.
          const byPair = new Map<string, { mlbb_id: string; server_id: string; players: { id: number; name: string; game_name: string }[] }>();
          for (const pl of pairRows) {
            const id = (pl.mlbbId ?? "").trim();
            const zone = (pl.serverId ?? "").trim();
            if (!id || !zone) continue;
            const key = `${id} ${zone}`;
            const group = byPair.get(key) ?? { mlbb_id: id, server_id: zone, players: [] };
            group.players.push({ id: pl.id, name: pl.name, game_name: pl.gameName ?? "" });
            byPair.set(key, group);
          }
          return [...byPair.values()].filter((g) => g.players.length > 1);
        })(),
        suspicious_players: await (async () => { const arr = []; for (const pl of suspiciousRows) arr.push({ ...(await playerOutAsync(ctx, pl)), role: effectiveRole(pl) }); return arr; })(),
        terms_history: termsHist.map((t) => ({
          id: t.id,
          kind: t.kind,
          version: t.version,
          content: t.content,
          actor: t.actor,
          created_at: iso(t.createdAt) ?? "",
        })),
        backups: backupRows.map((b) => ({
          id: b.id,
          code: b.code,
          size_bytes: b.sizeBytes,
          actor: b.actor,
          created_at: iso(b.createdAt) ?? "",
        })),
        staff_grants:
          auth.actor && effectiveRole(auth.actor) === "owner"
            ? staffGrantsOut(await loadStaffGrants(db))
            : [],
      };
    },
  }),

  updateSettings: defineAction({
    description: "Staff action: update platform settings (content and pricing keys for Admin; payment and credential keys Owner-only).",
    request: z.object({
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
      values: z.record(z.string(), z.string()),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Batch 16 split: the fixed-admin-Gmail Owner may change EVERY
      // setting; a granted Admin (role "admin") may change only the
      // CONTENT + PRICING keys (SETTINGS_KEYS_ADMIN_OK) — the key check
      // below rejects a mixed payload whole, before any write. Owner
      // identity is verified from the DB via the session, never from the
      // client actor. The fixed admin email itself can never be written
      // into settings.
      if (Object.keys(args.values).some((k) => ["admin_email", "owner_email", "fixed_admin_email"].includes(k)))
        return { ok: false, error: "Admin Gmail က အသေ သတ်မှတ်ထားတာပါ — settings မှာ ပြောင်းလို့ မရပါ" };
      const before = await getSettingsMap(db);
      const valueKeys = Object.keys(args.values);
      const googleKeys = ["google_client_id", "google_enabled"];
      const touchesGoogle = valueKeys.some((k) => googleKeys.includes(k));
      const googleKeysOnly =
        valueKeys.length > 0 && valueKeys.every((k) => googleKeys.includes(k));
      const allPlayersForSetup = await db.select().from(schema.players);
      const ownerExists = allPlayersForSetup.some((x) => isFixedAdminEmail(x.email));

      /* ---- Google setup window, NARROWED (no Owner exists yet) ----
       * While no fixed-owner account exists, a signed-in player may submit
       * a Google Client ID — but it is stored ONLY as PENDING. It does NOT
       * activate Google login and does NOT touch the active client ID.
       * The pending ID becomes active only when googleLogin verifies a
       * token whose aud is this ID AND whose email is the fixed admin
       * Gmail; any other email rejects and clears the pending setup.
       * The first pending setup locks: nobody else can overwrite it for
       * 24h. Once an Owner exists this whole branch is unreachable —
       * Google keys become Owner-only like every other setting. */
      if (touchesGoogle && !ownerExists) {
        if (!googleKeysOnly)
          return { ok: false, error: "Owner မရှိသေးခင် setup window က Google Client ID တစ်ခုတည်းအတွက်ပါ — တခြား setting (fee/banner/…) ရောပြောင်းလို့ မရပါ" };
        // A valid login session (the setup token) is mandatory — anonymous
        // or forged calls can never write integration keys.
        const meSetup = await playerBySession(db, args.actor_player_id, args.session_token);
        if (!meSetup)
          return { ok: false, error: "Setup token (login session) မပါဘဲ integration key ပြောင်းလို့ မရပါ — အရင် ပုံမှန် အကောင့်နဲ့ login ဝင်ပါ" };
        const newId = (args.values["google_client_id"] ?? "").trim();
        if (!newId)
          return { ok: false, error: "Google Client ID ထည့်ပါ" };
        if (!/^[A-Za-z0-9\-_]+\.apps\.googleusercontent\.com$/.test(newId))
          return { ok: false, error: "Client ID ပုံစံ မမှန်ပါ — …apps.googleusercontent.com နဲ့ ဆုံးရပါမယ်" };
        const gs = googleState(before);
        if (gs.state === "pending" && gs.pendingId && !pendingSetupExpired(before)) {
          if (gs.pendingId === newId) {
            await logAct(db, meSetup.name, "Google setup pending re-saved (same Client ID)");
            return { ok: true, error: "" };
          }
          await logAct(db, meSetup.name, `Google setup OVERWRITE attempt rejected — pending locked by ${before["google_setup_by_name"] ?? "?"}`);
          return { ok: false, error: "Pending setup တစ်ခု ရှိနေပြီးသားပါ — ပထမ တင်ထားတဲ့ Client ID ကို တခြားသူ ပြောင်းလို့ မရပါ။ Owner က fixed Gmail နဲ့ ဝင်ပြီး အတည်ပြုရပါမယ် (မဟုတ်ရင် ၂၄ နာရီ ကြာမှ သက်တမ်းကုန်ပါမယ်)။" };
        }
        await setSetting(db, "google_pending_client_id", newId);
        await setSetting(db, "google_setup_state", "pending");
        await setSetting(db, "google_setup_by_id", String(meSetup.id));
        await setSetting(db, "google_setup_by_name", meSetup.name);
        await setSetting(db, "google_setup_at", new Date().toISOString());
        await logAct(db, meSetup.name, `Google setup PENDING created (client …${newId.slice(-12)}) — Owner (fixed Gmail) confirmation required; Google login NOT active yet`);
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }

      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      // Batch 16: a non-Owner (granted Admin) may touch only CONTENT +
      // PRICING keys. Any Owner-only key in the payload rejects the WHOLE
      // save here — before any write — so a mixed payload changes nothing.
      if (effectiveRole(auth.actor) !== "owner") {
        const forbidden = Object.keys(args.values).filter((k) => !SETTINGS_KEYS_ADMIN_OK.has(k));
        if (forbidden.length > 0)
          return { ok: false, error: "ဒီ setting တွေကို Owner ပဲ ပြောင်းနိုင်ပါတယ်: " + forbidden.join(", ") };
      }
      const actorName = auth.actor.name;
      const critical = [
        "fee_1v1_type", "fee_1v1_value", "fee_classic_type", "fee_classic_value",
        "fee_brawl_type", "fee_brawl_value", "referral_percent_x100", "packages",
        "emergency", "maintenance", "telegram_bot_token", "telegram_chat_id",
        "turn_url", "turn_username", "turn_credential",
        "google_client_id", "google_enabled",
        "coin_rate_kyat", "withdraw_fee_percent", "withdraw_min_coins",
        "withdraw_max_coins_per_day", "topup_min_coins", "topup_max_coins",
        "challenge_min_stake_coins",
        "kpay_phone", "wave_phone", "kpay_name", "wave_name",
        // Feature batch: cashback + VIP fee rates move money exactly
        // like the fee keys — same confirmation + PIN treatment.
        "cashback_percent", "cashback_winner_share_percent",
        "vip_pro_matches", "vip_elite_matches",
        "vip_basic_rate", "vip_pro_rate", "vip_elite_rate",
      ];
      const touchesCritical = Object.keys(args.values).some((k) => critical.includes(k));
      if (touchesCritical && !args.confirmed)
        return { ok: false, error: "အရေးကြီး setting ပြောင်းရန် security confirmation လိုပါတယ်" };
      if (touchesCritical) {
        const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
        if (err2fa) return { ok: false, error: err2fa };
      }
      // Batch 12: the Telegram channel link must be a valid https URL
      // (empty = cleared, button hidden). A bad value rejects the WHOLE
      // save before anything is written, so the previous value is kept.
      if (args.values["telegram_channel_url"] !== undefined) {
        const url = args.values["telegram_channel_url"].trim();
        if (url !== "") {
          let parsed: URL | null = null;
          try { parsed = new URL(url); } catch { parsed = null; }
          if (!parsed || parsed.protocol !== "https:" || url.length > 500)
            return { ok: false, error: "Channel link မမှန်ပါ — https:// နဲ့ စတဲ့ link အပြည့် ထည့်ပါ (ဥပမာ https://t.me/…)" };
        }
      }
      // Batch 27 (Job 1): the Recovery Telegram username must be a valid
      // Telegram username (5–32 chars, [A-Za-z0-9_]). A bad value rejects
      // the WHOLE save before anything is written, like the channel URL.
      if (args.values["recovery_telegram_username"] !== undefined) {
        const un = args.values["recovery_telegram_username"].trim();
        if (!validRecoveryUsername(un))
          return { ok: false, error: "Telegram username မမှန်ပါ — အက္ခရာ/ဂဏန်း/underscore ၅–၃၂ လုံး ဖြစ်ရပါမယ် (@ မပါဘဲ)" };
      }
      if (args.values["recovery_enabled"] !== undefined) {
        const en = args.values["recovery_enabled"].trim();
        if (en !== "0" && en !== "1")
          return { ok: false, error: "Recovery on/off တန်ဖိုး မမှန်ပါ" };
      }
      for (const [k, v] of Object.entries(args.values)) {
        if (!(k in DEFAULT_SETTINGS) && k !== "announcement_my" && k !== "announcement_en")
          continue;
        // Never wipe a stored secret with an empty value from a stale form.
        // Batch 49: turn_credential is NOT in this skip list — the client
        // only sends it when a value was typed or the Owner pressed the
        // explicit "clear static pair" control, so an empty value there is
        // a deliberate clear (needed once turn_rest_secret takes over).
        if ((k === "telegram_bot_token" || k === "google_client_id") && v.trim() === "")
          continue;
        await db
          .insert(schema.settings)
          .values({ key: k, value: v })
          .onConflictDoUpdate({
            target: schema.settings.key,
            set: { value: v },
          });
      }
      // An Owner saving Google keys confirms the setup: any pending state
      // is cleared and the setup window stays closed from now on.
      if (touchesGoogle) {
        await setSetting(db, "google_setup_state", "confirmed");
        await setSetting(db, "google_pending_client_id", "");
        await setSetting(db, "google_setup_by_id", "");
        await setSetting(db, "google_setup_by_name", actorName);
        await setSetting(db, "google_setup_at", new Date().toISOString());
        await logAct(db, actorName, "Google setup CONFIRMED by Owner — setup window closed");
      }
      // Terms / rules version history (started matches keep their old version).
      if (
        args.values["terms_version"] &&
        args.values["terms_version"] !== before["terms_version"]
      ) {
        await db.insert(schema.termsVersions).values({
          kind: "terms",
          version: args.values["terms_version"],
          content: args.values["terms_text"] ?? before["terms_text"] ?? "",
          actor: actorName,
        });
      }
      if (
        args.values["rules_version"] &&
        args.values["rules_version"] !== before["rules_version"]
      ) {
        await db.insert(schema.termsVersions).values({
          kind: "rules",
          version: args.values["rules_version"],
          content: args.values["rules_text"] ?? before["rules_text"] ?? "",
          actor: actorName,
        });
      }
      const changed = Object.keys(args.values).join(", ");
      await logAct(db, actorName, `Settings updated: ${changed}`);
      // M5 (2026-12-08): alert the Owner chat on Telegram whenever a
      // PRICING key actually changes value — who changed it, which key,
      // old value → new value. Uses the existing telegramSend route,
      // which targets the telegram_chat_id (owner chat) setting. Only
      // real changes alert: a key re-saved with its existing value is
      // silent. Fail-soft like every other Telegram dispatch.
      {
        const pricingChanges = SETTINGS_KEYS_PRICING.filter(
          (k) => args.values[k] !== undefined && (before[k] ?? "") !== args.values[k],
        );
        if (pricingChanges.length > 0) {
          const lines = pricingChanges.map(
            (k) => `• ${k}: ${before[k] ?? ""} → ${args.values[k]}`,
          );
          const afterMap = await getSettingsMap(db);
          await telegramSend(
            afterMap,
            `💰 Fight for Legendary — ဈေးနှုန်း setting ပြောင်းလဲမှု\nပြောင်းသူ: ${actorName}\n${lines.join("\n")}`,
          ).catch(() => ({ sent: false, error: "" }));
        }
      }
      if (args.values["announcement_my"] || args.values["announcement_en"]) {
        const body = args.values["announcement_my"] || args.values["announcement_en"] || "";
        await notify(db, {
          playerId: null,
          type: "announcement",
          title: "ကြေညာချက် အသစ် 📢",
          body,
        });
        const after = await getSettingsMap(db);
        if (body) await telegramSend(after, `📢 Fight for Legendary ကြေညာချက်\n${body}`);
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  adminPlayerAction: defineAction({
    description: "Staff action on a player: adjust coins, set role, warn, ban, or unban, per the role permission matrix.",
    request: z.object({
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      player_id: z.number(),
      action: z.enum(["warn", "temp_ban", "perm_ban", "unban", "adjust_coins", "set_role", "flag_suspicious", "clear_suspicious", "add_strike"]),
      amount: z.number().int().min(-10000000).max(10000000).default(0),
      role: z.string().default("player"),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const p = await getPlayer(db, args.player_id);
      if (!p) return { ok: false, error: "Player မတွေ့ပါ" };
      // Role split (Batch 16): role changes stay Owner(fixed Gmail)-only;
      // coin adjustment + perm_ban are Owner/Admin; moderation
      // actions need owner/admin/moderator — all from DB session.
      const ownerOnly = args.action === "set_role";
      const auth = ownerOnly
        ? await requireOwner(db, args.actor_player_id, args.session_token)
        : args.action === "perm_ban" || args.action === "adjust_coins" || args.action === "add_strike"
          ? await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token)
          : await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin", "moderator"]);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      const actorName = auth.actor.name;
      // Unban is stronger than banning: Owner/Admin ONLY (moderators can
      // no longer lift bans at all) and it needs the security confirmation.
      if (args.action === "unban") {
        const ua = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
        if (ua.error || !ua.actor)
          return { ok: false, error: "Unban ကို Owner/Admin ပဲ လုပ်နိုင်ပါတယ် (moderator မရပါ)" };
        if (!args.confirmed)
          return { ok: false, error: "Unban ရန် security confirmation လိုပါတယ်" };
      }
      if (isFixedAdminEmail(p.email) && args.action !== "clear_suspicious")
        return { ok: false, error: "Fixed Owner အကောင့်ကို ပြင်/ ban လို့ မရပါ" };
      if (
        (args.action === "perm_ban" || args.action === "adjust_coins" || args.action === "set_role" || args.action === "add_strike") &&
        !args.confirmed
      )
        return { ok: false, error: "Security confirmation လိုပါတယ်" };
      if (args.action === "perm_ban" || args.action === "adjust_coins" || args.action === "set_role" || args.action === "add_strike") {
        const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
        if (err2fa) return { ok: false, error: err2fa };
      }
      if (args.action === "warn") {
        await db.update(schema.players).set({ status: "warned" }).where(eq(schema.players.id, p.id));
      } else if (args.action === "temp_ban") {
        await db.update(schema.players).set({ status: "temp_banned" }).where(eq(schema.players.id, p.id));
      } else if (args.action === "perm_ban") {
        await db.update(schema.players).set({ status: "perm_banned" }).where(eq(schema.players.id, p.id));
      } else if (args.action === "unban") {
        await db.update(schema.players).set({ status: "active" }).where(eq(schema.players.id, p.id));
      } else if (args.action === "adjust_coins") {
        const nb = p.balance + args.amount;
        await db.update(schema.players).set({ balance: nb }).where(eq(schema.players.id, p.id));
        await addTxn(db, {
          playerId: p.id,
          type: "admin_adjust",
          amount: args.amount,
          balanceAfter: nb,
          note: `Admin adjustment by ${actorName}`,
        });
      } else if (args.action === "set_role") {
        // Owner role can only ever belong to the fixed admin Gmail.
        if (args.role === "owner" && !isFixedAdminEmail(p.email))
          return { ok: false, error: "Owner role ကို fixed Admin Gmail အကောင့်ပဲ ရနိုင်ပါတယ်" };
        const role = ["player", "owner", "admin", "moderator", "support"].includes(args.role)
          ? (args.role as "player" | "owner" | "admin" | "moderator" | "support")
          : "player";
        await db.update(schema.players).set({ role }).where(eq(schema.players.id, p.id));
      } else if (args.action === "add_strike") {
        // Feature batch: record one strike from the admin player
        // profile. addStrike notifies the player ("ပစ်ဒဏ် N/3") and,
        // at the 3rd active strike, perm-bans + forfeits the balance
        // with a ledger record. The fixed-Owner target was already
        // rejected above; addStrike double-guards it.
        await addStrike(db, p, "admin", `Manual strike by ${actorName}`);
      } else if (args.action === "flag_suspicious") {
        await db
          .update(schema.players)
          .set({ suspicious: 1, suspiciousReason: "Admin က ကိုယ်တိုင် flag လုပ်ထားပါတယ် — review လိုပါတယ်" })
          .where(eq(schema.players.id, p.id));
      } else if (args.action === "clear_suspicious") {
        await db
          .update(schema.players)
          .set({ suspicious: 0, suspiciousReason: "" })
          .where(eq(schema.players.id, p.id));
      }
      await logAct(db, actorName, `Player ${p.name}: ${args.action}${args.action === "adjust_coins" ? ` ${args.amount}` : ""}`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  telegramPost: defineAction({
    description: "Staff action: post an announcement to the configured Telegram channel or chat.",
    request: z.object({
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      text: z.string().min(1).max(1000),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), telegram_sent: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error || !auth.actor)
        return { ok: false, error: auth.error ?? AUTH_ERR, telegram_sent: false };
      if (!args.confirmed)
        return { ok: false, error: "Telegram announcement ပို့ရန် confirmation လိုပါတယ်", telegram_sent: false };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa, telegram_sent: false };
      const s = await getSettingsMap(db);
      const tg = await telegramSend(s, `📢 Fight for Legendary\n${args.text}`);
      await notify(db, {
        playerId: null,
        type: "announcement",
        title: "ကြေညာချက် 📢",
        body: args.text,
      });
      await logAct(
        db,
        auth.actor.name,
        `Announcement posted (telegram: ${tg.sent ? "sent" : "not configured/failed"}): ${args.text.slice(0, 60)}`,
      );
      ctx.invalidateQueries();
      return {
        ok: true,
        error: tg.sent ? "" : `In-app ကြေညာချက် တင်ပြီးပါပြီ။ Telegram: ${tg.error}`,
        telegram_sent: tg.sent,
      };
    },
  }),

  telegramTest: defineAction({
    description: "Staff action: send a test message to verify the Telegram bot configuration.",
    request: z.object({
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      mode: z.enum(["test", "stats"]).default("test"),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), configured: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireRole(db, args.actor_player_id, args.session_token, ["owner", "admin"]);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR, configured: false };
      const s = await getSettingsMap(db);
      const configured =
        (s["telegram_bot_token"] ?? "").trim() !== "" && (s["telegram_chat_id"] ?? "").trim() !== "";
      if (!configured)
        return { ok: false, error: "မချိတ်ရသေး — Bot Token နဲ့ Chat ID အရင် ထည့်ပြီး သိမ်းပါ", configured: false };
      let text = "✅ Fight for Legendary — Telegram bot test message အောင်မြင်ပါတယ်။";
      if (args.mode === "stats") {
        const all = await db.select().from(schema.players);
        const matchRows = await db.select().from(schema.matches);
        const reportRows = await db
          .select()
          .from(schema.reports)
          .where(eq(schema.reports.status, "open"));
        text = [
          "📊 Fight for Legendary Stats",
          `Online: ${all.filter((p) => isOnline(p)).length} / Players: ${all.length}`,
          `Active matches: ${matchRows.filter((m) => ["ready_check", "live", "result_pending", "disputed"].includes(m.status)).length}`,
          `Pending reports: ${reportRows.length} • Disputes: ${matchRows.filter((m) => m.status === "disputed").length}`,
        ].join("\n");
      }
      const tg = await telegramSend(s, text);
      await logAct(db, auth.actor.name, `Telegram ${args.mode} message: ${tg.sent ? "sent" : tg.error}`);
      return { ok: tg.sent, error: tg.error, configured: true };
    },
  }),

  /** Batch 53: mint a single-use Google redirect-login state+nonce
   *  and return the Google authorization URL for the client to
   *  navigate to top-level. This is the scriptless login path: the
   *  GSI library is never loaded, so it works on connections where
   *  the GSI script stalls. The client_id is the SAME effective
   *  client id the GIS init uses (googleState effectiveId); the
   *  redirect_uri is the fixed production landing
   *  /auth/google-landing. The return context (login / signup /
   *  link) is stored ONLY here in the server-side state record —
   *  never in the URL — and echoed back by googleLogin as
   *  redirect_context once the state is consumed. */
  googleRedirectStart: defineAction({
    description: "Mint a single-use Google redirect-login state and nonce, and return the Google authorization URL to navigate to.",
    request: z.object({
      context: z.enum(["login", "signup", "link"]).default("login"),
    }),
    response: z.object({
      ok: z.boolean(),
      url: z.string(),
      error: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      const gs = googleState(s);
      if (!gs.effectiveEnabled || !gs.effectiveId)
        return {
          ok: false,
          url: "",
          error: "Google login မချိတ်ရသေးပါ — Admin မှာ Google Client ID အရင် တင်ပါ။",
        };
      const { state, nonce } = mintGoogleRedirectFlow(args.context);
      const params = new URLSearchParams({
        client_id: gs.effectiveId,
        redirect_uri: GOOGLE_REDIRECT_URI,
        response_type: "id_token",
        scope: "openid email profile",
        nonce,
        state,
        prompt: "select_account",
      });
      return {
        ok: true,
        url: `https://accounts.google.com/o/oauth2/v2/auth?${params.toString()}`,
        error: "",
      };
    },
  }),

  googleLogin: defineAction({
    description: "Sign in with a verified Google identity token, or park it pending profile completion for a new identity.",
    request: z.object({
      id_token: z.string().min(10).max(4000),
      // Batch 14 (M3): LINK MODE — a signed-in player attaching this
      // Google identity to their existing account presents their session.
      player_id: z.number().default(0),
      session_token: z.string().default(""),
      // Batch 53: the single-use redirect-flow state minted by
      // googleRedirectStart. Present ONLY for the redirect flow —
      // GSI-button logins carry no state and behave exactly as before.
      state: z.string().max(128).default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      player: playerShape.nullable(),
      error: z.string(),
      session_token: z.string(),
      // Batch 14 (M3): when a verified Google identity has no player
      // yet, needs_profile=true and the client completes the profile
      // (MLBB ID + Server ID) via completeGoogleProfile with the
      // one-time google_pending_token.
      needs_profile: z.boolean(),
      google_pending_token: z.string(),
      google_name: z.string(),
      google_email: z.string(),
      // Batch 53: the return context ("login" | "signup" | "link")
      // stored with the consumed redirect state; "" for the GSI flow.
      redirect_context: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Batch 53: redirect_context rides on this shared spread object
      // (every return below spreads ...noProfile). It starts "" and is
      // set exactly once, below, when a redirect state is consumed —
      // so the GSI flow (no state) always answers "" and no return
      // site can forget the field.
      const noProfile = {
        needs_profile: false,
        google_pending_token: "",
        google_name: "",
        google_email: "",
        redirect_context: "",
      };
      const s = await getSettingsMap(db);
      const gs = googleState(s);
      if (!gs.effectiveEnabled || !gs.effectiveId)
        return {
          ok: false,
          player: null,
          session_token: "",
          ...noProfile,
          error: "Google login မချိတ်ရသေးပါ — Admin မှာ Google Client ID အရင် တင်ပါ (pending)၊ Owner က fixed Gmail နဲ့ ဝင်ပြီး အတည်ပြုပါ။ ပုံမှန် အကောင့်နဲ့ ဆက်ဝင်နိုင်ပါတယ်။",
        };
      // Batch 53: nonce is the token's nonce claim — present only
      // when the token was minted for a redirect flow.
      type GoogleInfo = { sub?: string; email?: string; name?: string; aud?: string; email_verified?: string; nonce?: string };
      let info: GoogleInfo | null = null;
      try {
        const res = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(args.id_token)}`,
        );
        if (!res.ok) return { ok: false, player: null, session_token: "", ...noProfile, error: "Google token စစ်ဆေးမှု မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ" };
        info = (await res.json()) as GoogleInfo;
      } catch {
        return { ok: false, player: null, session_token: "", ...noProfile, error: "Google server နဲ့ ချိတ်ဆက်လို့ မရပါ" };
      }
      if (!info?.sub)
        return { ok: false, player: null, session_token: "", ...noProfile, error: "Google token မမှန်ပါ" };
      // Batch 53: the redirect flow proves itself with the server-side
      // single-use `state` issued by googleRedirectStart. When the
      // body carries a state, it must exist in GOOGLE_REDIRECT_FLOWS
      // (unknown or expired -> refused); it is popped BEFORE the nonce
      // comparison so it can never be replayed, and the verified
      // token's nonce claim must equal the nonce the state was issued
      // with. The consumed state's return context is recorded on
      // noProfile so every later return echoes it. No state in the
      // body = the GSI flow, whose behaviour stays exactly as before.
      // This runs before any setup side effect (e.g. the pending-setup
      // rejection below), so a bad-state attempt can never clear a
      // pending setup.
      const flowState = (args.state ?? "").trim();
      let redirectContext = "";
      if (flowState) {
        const consumed = consumeGoogleRedirectState(flowState, info.nonce, Date.now());
        if (!consumed.ok) {
          return { ok: false, player: null, session_token: "", ...noProfile, error: "Google login မအောင်မြင်ပါ — ပြန်ကြိုးစားပါ" };
        }
        redirectContext = consumed.context;
        noProfile.redirect_context = redirectContext;
      }
      const email = (info.email ?? "").trim();
      const aud = (info.aud ?? "").trim();
      if (gs.activeEnabled && aud === gs.activeId) {
        // Confirmed setup — normal Google login path.
      } else if (gs.state === "pending" && gs.pendingId && aud === gs.pendingId) {
        /* PENDING setup: this sign-in decides the setup's fate. ONLY the
         * fixed admin Gmail may confirm it. Any other verified email means
         * the pending Client ID must never be trusted — reject the login,
         * clear the pending setup completely, and log it. */
        if (!isFixedAdminEmail(email)) {
          await setSetting(db, "google_pending_client_id", "");
          await setSetting(db, "google_setup_state", "rejected");
          await setSetting(db, "google_setup_at", new Date().toISOString());
          await logAct(db, "system", `Google PENDING setup REJECTED — sign-in email was not the fixed admin Gmail; pending Client ID discarded`);
          return {
            ok: false,
            player: null,
            session_token: "",
            ...noProfile,
            error: "ဒီ Google setup က pending (အတည်မပြုရသေး) ပါ — ပထမဆုံး ဝင်ရမယ့်သူက fixed Admin Gmail ပဲ ဖြစ်ရပါမယ်။ တခြား Gmail နဲ့ ဝင်လို့ setup ကို ပယ်ပြီး pending ကို ရှင်းလိုက်ပါပြီ။ Owner ကိုယ်တိုင် ပြန်တင်ပါ။",
          };
        }
        if (info.email_verified !== "true" && info.email_verified !== undefined && String(info.email_verified) !== "true") {
          return { ok: false, player: null, session_token: "", ...noProfile, error: "Google email verified မဖြစ်သေးပါ" };
        }
        // Fixed Owner confirmed the pending setup → promote it to ACTIVE.
        await setSetting(db, "google_client_id", gs.pendingId);
        await setSetting(db, "google_enabled", "1");
        await setSetting(db, "google_pending_client_id", "");
        await setSetting(db, "google_setup_state", "confirmed");
        await setSetting(db, "google_setup_by_name", "Owner (Google)");
        await setSetting(db, "google_setup_at", new Date().toISOString());
        await logAct(db, "system", "Google setup CONFIRMED by fixed admin Gmail — pending Client ID promoted to active; setup window closed");
      } else {
        return { ok: false, player: null, session_token: "", ...noProfile, error: "Google token က ဒီ app အတွက် မဟုတ်ပါ (client ID မကိုက်ပါ)" };
      }
      // HARD-FIXED rule: only this exact Gmail becomes Owner. Every other
      // Google account is a normal player — no exceptions, no bootstrap.
      const roleFor = (em: string): "owner" | "player" =>
        isFixedAdminEmail(em) ? "owner" : "player";
      const sub = info.sub;
      const all = await db.select().from(schema.players);
      // Batch 15: staff grant for this verified email (never for the
      // fixed admin Gmail — the fixed path below is untouched and a
      // grant never applies to it).
      const grant =
        email && !isFixedAdminEmail(email)
          ? await findStaffGrant(db, email)
          : null;
      const gFail = (error: string) => ({
        ok: false as const,
        player: null,
        error,
        session_token: "",
        ...noProfile,
      });
      // The shared sign-in: attaches this Google identity, corrects the
      // role exactly as before, enforces the ban check, and issues a
      // FRESH session token.
      const signIn = async (p0: PlayerRow) => {
        const fixedRole = roleFor(email || p0.email);
        // Keep any admin-granted staff role for non-fixed accounts, but a
        // stored "owner" on a non-fixed account is always corrected.
        const correctedRole: PlayerRow["role"] =
          fixedRole === "owner" ? "owner" : p0.role === "owner" ? "player" : p0.role;
        // Batch 15: a staff grant wins over the stored role in both
        // directions (promotion, and correction when the grant role
        // was changed). The fixed-Gmail path never reaches this with a
        // grant (grant is null for the fixed email).
        const finalRole: PlayerRow["role"] = grant ? grant.role : correctedRole;
        await db
          .update(schema.players)
          .set({
            googleSub: sub,
            email: email || p0.email,
            role: finalRole,
            lastSeenAt: new Date(),
          })
          .where(eq(schema.players.id, p0.id));
        const p = { ...p0, googleSub: sub, email: email || p0.email, role: finalRole };
        if (p.status === "perm_banned" || p.status === "temp_banned")
          return gFail("ဒီ account က ban ခံထားရပါတယ်");
        const token = await createSession(db, p.id);
        ctx.invalidateQueries();
        return {
          ok: true as const,
          player: await playerOutAsync(ctx, p),
          error: "",
          session_token: token,
          ...noProfile,
        };
      };
      // (a) Fixed admin Gmail → EXACTLY the pre-Batch-14 behavior: find
      // by sub/email, else create the Owner player. Never needs_profile.
      if (isFixedAdminEmail(email)) {
        let p = all.find((x) => x.googleSub === sub) ?? null;
        if (!p && email) p = all.find((x) => x.email !== "" && x.email === email) ?? null;
        if (p) return signIn(p);
        const rlA = await registerRateLimit(db, ctx);
        if (rlA) return gFail(rlA);
        // A name collision must never block a Google signup — least of
        // all the fixed-Gmail Owner confirmation — so suffix instead.
        const displayName = uniqueDisplayName(
          all,
          (info.name || email.split("@")[0] || "Player").slice(0, 60),
        );
        const myCode = `${displayName.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "MLBB"}${1000 + cryptoInt(9000)}`;
        const inserted = await db
          .insert(schema.players)
          .values({
            name: displayName,
            rank: "Bronze",
            role: roleFor(email),
            referralCode: myCode,
            googleSub: sub,
            email,
          })
          .returning();
        const np = inserted[0];
        if (!np) return gFail("Account ဖွင့်လို့ မရပါ");
        await notify(db, {
          playerId: np.id,
          type: "info",
          title: "ကြိုဆိုပါတယ် 🎮",
          body: "Google နဲ့ အကောင့် ဖွင့်ပြီးပါပြီ။ Profile မှာ MLBB ID / Server ID ဖြည့်ပါ။",
        });
        const npToken = await createSession(db, np.id);
        ctx.invalidateQueries();
        return {
          ok: true,
          player: await playerOutAsync(ctx, np),
          error: "",
          session_token: npToken,
          ...noProfile,
        };
      }
      // (b) Player found by googleSub → sign in as before.
      const bySub = all.find((x) => x.googleSub === sub) ?? null;
      if (bySub) return signIn(bySub);
      // (c) LINK MODE: a valid session was presented — the Google
      // identity attaches to THAT player (or is rejected when they
      // already carry a different Google identity).
      // Batch 43: allowGated — LINK MODE is exactly how a gated
      // account lifts its own gate, so its session must resolve here.
      const q = args.player_id
        ? await playerBySession(db, args.player_id, args.session_token, { allowGated: true })
        : null;
      if (q) {
        if (q.googleSub === sub) return signIn(q);
        if (q.googleSub !== "")
          return gFail("ဒီ အကောင့်မှာ တခြား Google ချိတ်ထားပြီးသားပါ");
        return signIn(q);
      }
      // (d) Email match — only when no valid session was presented.
      if (email) {
        const byEmail = all.find((x) => x.email !== "" && x.email === email) ?? null;
        if (byEmail) return signIn(byEmail);
      }
      // (d2) Batch 15: a granted identity with no player yet gets a
      // STAFF account — no MLBB pair, no profile-completion form, so a
      // granted person never sees needs_profile.
      if (grant) {
        const rlGrant = await registerRateLimit(db, ctx);
        if (rlGrant) return gFail(rlGrant);
        const np = await createStaffAccount(db, all, {
          nameBase: (info.name || email.split("@")[0] || "Staff").slice(0, 60),
          email,
          sub,
          role: grant.role,
        });
        if (!np) return gFail("Account ဖွင့်လို့ မရပါ");
        const npToken = await createSession(db, np.id);
        ctx.invalidateQueries();
        return {
          ok: true,
          player: await playerOutAsync(ctx, np),
          error: "",
          session_token: npToken,
          ...noProfile,
        };
      }
      // (e) No player for this Google identity — do NOT auto-create.
      // Park the verified identity in google_pending and let the client
      // complete the profile (MLBB ID + Server ID) first.
      const rl = await registerRateLimit(db, ctx);
      if (rl) return gFail(rl);
      const nowMs = Date.now();
      await db
        .delete(schema.googlePending)
        .where(sql`${schema.googlePending.expiresAt} <= ${nowMs}`);
      const tokenBytes = new Uint8Array(32);
      crypto.getRandomValues(tokenBytes);
      const pendingToken = Array.from(tokenBytes)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
      const tokenHash = await sha256Hex(new TextEncoder().encode(pendingToken));
      await db.insert(schema.googlePending).values({
        tokenHash,
        googleSub: sub,
        email,
        name: info.name ?? "",
        createdAt: nowMs,
        expiresAt: nowMs + 30 * 60 * 1000,
      });
      return {
        ok: false,
        player: null,
        error: "",
        session_token: "",
        needs_profile: true,
        google_pending_token: pendingToken,
        google_name: info.name ?? "",
        google_email: email,
        // Batch 53: the only googleLogin return without ...noProfile —
        // carry the consumed redirect context explicitly.
        redirect_context: redirectContext,
      };
    },
  }),

  /** Batch 14 (M4): completes a Google-first sign-up. The pending row
   *  (minted by googleLogin path (e)) proves the verified Google
   *  identity; the submitted MLBB ID + Server ID decide the outcome:
   *  pair already owned by the SAME Google identity → sign in; owned by
   *  a DIFFERENT Google identity → hard error; owned by a form account
   *  (no Google) → link only with that account's live session as proof;
   *  pair free → create the player (with M5 name adoption). */
  completeGoogleProfile: defineAction({
    description: "Finish a Google sign-up by submitting MLBB ID and server ID, or link Google to an existing account.",
    request: z.object({
      pending_token: z.string().min(1).max(200),
      name: z.string().min(1).max(60),
      mlbb_id: z.string().max(30),
      server_id: z.string().max(30),
      game_name: z.string().max(60).default(""),
      referral_code: z.string().max(30).default(""),
      avatar_color: z.string().default("#7c3aed"),
      link_player_id: z.number().default(0),
      link_session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      player: playerShape.nullable(),
      error: z.string(),
      session_token: z.string(),
      link_required: z.boolean(),
      link_player_id: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const noLink = { link_required: false, link_player_id: 0 };
      const fail = (error: string) => ({
        ok: false,
        player: null,
        error,
        session_token: "",
        ...noLink,
      });
      const tokenHash = await sha256Hex(new TextEncoder().encode(args.pending_token));
      const pendRows = await db
        .select()
        .from(schema.googlePending)
        .where(eq(schema.googlePending.tokenHash, tokenHash))
        .limit(1);
      const pend = pendRows[0];
      if (!pend || pend.expiresAt <= Date.now())
        return fail("Google session သက်တမ်း ကုန်သွားပါပြီ — Google နဲ့ ပြန် ဝင်ပါ");
      const all = await db.select().from(schema.players);
      const consumePending = () =>
        db
          .delete(schema.googlePending)
          .where(eq(schema.googlePending.tokenHash, tokenHash));
      const finishSignIn = async (p0: PlayerRow) => {
        if (p0.status === "perm_banned" || p0.status === "temp_banned")
          return fail("ဒီ account က ban ခံထားရပါတယ်");
        const token = await createSession(db, p0.id);
        ctx.invalidateQueries();
        return {
          ok: true,
          player: await playerOutAsync(ctx, p0),
          error: "",
          session_token: token,
          ...noLink,
        };
      };
      // Batch 15: a grant on the pending email short-circuits the whole
      // profile form (staff need no MLBB pair; submitted mlbb fields are
      // ignored). The pending row is consumed either way here.
      const pendGrant = await findStaffGrant(db, pend.email);
      if (pendGrant) {
        await consumePending();
        const existing =
          all.find((x) => x.googleSub !== "" && x.googleSub === pend.googleSub) ??
          (pend.email
            ? all.find((x) => x.email !== "" && x.email === pend.email) ?? null
            : null);
        if (existing) {
          await db
            .update(schema.players)
            .set({
              googleSub: pend.googleSub,
              email: pend.email || existing.email,
              role: pendGrant.role,
              lastSeenAt: new Date(),
            })
            .where(eq(schema.players.id, existing.id));
          return finishSignIn({
            ...existing,
            googleSub: pend.googleSub,
            email: pend.email || existing.email,
            role: pendGrant.role,
          });
        }
        const rlGrant = await registerRateLimit(db, ctx);
        if (rlGrant) return fail(rlGrant);
        const np = await createStaffAccount(db, all, {
          nameBase: (pend.name || pend.email.split("@")[0] || "Staff").slice(0, 60),
          email: pend.email,
          sub: pend.googleSub,
          role: pendGrant.role,
        });
        if (!np) return fail("Account ဖွင့်လို့ မရပါ");
        return finishSignIn(np);
      }
      const idErr = validMlbbIds(args.mlbb_id, args.server_id);
      if (idErr) return fail(idErr);
      const P = pairOwner(all, args.mlbb_id, args.server_id);
      if (P) {
        if (P.googleSub === pend.googleSub) {
          await consumePending();
          return finishSignIn(P);
        }
        if (P.googleSub !== "")
          // Zero state change — the pending row is NOT consumed.
          return fail("ဒီ MLBB ID + Server ID က တခြား Google အကောင့်နဲ့ ချိတ်ထားတဲ့ အကောင့် ဖြစ်နေပါတယ်");
        // LINK path: the pair belongs to a form account — ownership
        // proof is that account's live session on this device.
        // Batch 43: allowGated — this session is the ownership proof
        // for linking a gated account; it must resolve while gated.
        const proof =
          args.link_player_id === P.id
            ? await playerBySession(db, args.link_player_id, args.link_session_token, { allowGated: true })
            : null;
        if (!proof || proof.id !== P.id)
          return {
            ok: false,
            player: null,
            error:
              "ဒီ MLBB ID + Server ID အကောင့် ရှိပြီးသားပါ — အဲ့အကောင့်နဲ့ ဝင်ထားတဲ့ session ရှိမှ Google ချိတ်လို့ ရပါမယ်",
            session_token: "",
            link_required: true,
            link_player_id: P.id,
          };
        await db
          .update(schema.players)
          .set({ googleSub: pend.googleSub, email: pend.email, lastSeenAt: new Date() })
          .where(eq(schema.players.id, P.id));
        await consumePending();
        return finishSignIn({ ...P, googleSub: pend.googleSub, email: pend.email });
      }
      // CREATE path — same discipline as registerPlayer.
      const rl = await registerRateLimit(db, ctx);
      if (rl) return fail(rl);
      if (nameTaken(all, args.name)) return fail(NAME_TAKEN_ERR);
      let referredById: number | null = null;
      const code = args.referral_code.trim().toUpperCase();
      if (code) {
        const ref = all.find((p) => p.referralCode.toUpperCase() === code);
        if (ref) referredById = ref.id;
      }
      const myCode = `${args.name.replace(/[^A-Za-z0-9]/g, "").slice(0, 6).toUpperCase() || "MLBB"}${1000 + cryptoInt(9000)}`;
      const suspicion = suspiciousCheck(all, {
        name: args.name.trim(),
        mlbbId: args.mlbb_id.trim(),
        serverId: args.server_id.trim(),
        referredById,
      });
      // M5 adoption (pair is new): a successful lookup is authoritative.
      const adopt = await resolveMlbbName(db, args.mlbb_id, args.server_id, "ignadopt:new");
      // Batch 33: same signup verification as registerPlayer — a lookup
      // that positively says the pair does not exist blocks this Google
      // signup too (otherwise the block would be trivially bypassable);
      // an unanswered lookup fails open, unverified.
      if (adopt.reason === "not_found")
        return fail("MLBB ID / Server ID မရှိပါ — MLBB app ထဲမှာ စစ်ပြီး မှန်တဲ့ ID နဲ့ Server ID ထည့်ပါ (ဒီ MLBB အကောင့် မရှိပါ)");
      // Batch 46 (audit §4): avatar colour must be strict #RRGGBB hex.
      const avatarColor = validAvatarColor(args.avatar_color);
      if (avatarColor === null) return fail("Avatar အရောင် မမှန်ပါ");
      const inserted = await db
        .insert(schema.players)
        .values({
          name: args.name.trim(),
          mlbbId: args.mlbb_id.trim(),
          serverId: args.server_id.trim(),
          gameName: adopt.found ? adopt.name : args.game_name.trim(),
          gameNameLocked: adopt.found ? 1 : 0,
          rank: "Bronze",
          avatarColor,
          role: "player",
          referralCode: myCode,
          referredById,
          googleSub: pend.googleSub,
          email: pend.email,
          suspicious: suspicion ? 1 : 0,
          suspiciousReason: suspicion,
          mlbbVerified: adopt.found ? 1 : 0,
          mlbbVerifiedAt: adopt.found ? new Date() : null,
          registerIp: clientSource(ctx) ?? "",
        })
        .returning();
      const np = inserted[0];
      if (!np) return fail("Account ဖွင့်လို့ မရပါ");
      await notify(db, {
        playerId: np.id,
        type: "info",
        title: "ကြိုဆိုပါတယ် 🎮",
        body: "Profile ဆောက်ပြီးပါပြီ။ Challenge စတင်နိုင်ပါပြီ။",
      });
      await consumePending();
      return finishSignIn(np);
    },
  }),

  // Batch 51: TOTP / Authenticator was removed ENTIRELY (owner:
  // "လုံးဝ ဖြုတ် — PIN ပဲ သုံး"). This action remains ONLY as a stub so
  // a stale client calling it gets a clear "removed" answer instead
  // of an unknown-action failure — it never issues a secret or an
  // otpauth URL and never accepts a code. The Admin PIN
  // (adminPinAction) is the only second factor.
  totpAction: defineAction({
    description: "Removed in Batch 51: TOTP/Authenticator no longer exists; always returns a removed error. The Admin PIN is the only second factor.",
    request: z.object({
      action: z.enum(["setup", "enable", "disable"]),
      player_id: z.number(),
      session_token: z.string().default(""),
      code: z.string().default(""),
      confirmed: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      secret: z.string(),
      otpauth_url: z.string(),
      enabled: z.boolean(),
    }),
    async handler() {
      return {
        ok: false,
        error: "Authenticator (TOTP) ကို လုံးဝ ဖယ်လိုက်ပါပြီ — PIN ပဲ သုံးပါ (Authenticator was removed — use your Admin PIN only)",
        secret: "",
        otpauth_url: "",
        enabled: false,
      };
    },
  }),

  adminPinAction: defineAction({
    description: "Set or change the acting admin's own 6-digit PIN — the only second factor (Batch 51). First set needs the security confirmation only; a change also needs the current PIN. Stored only as a salted hash.",
    request: z.object({
      action: z.enum(["set"]),
      player_id: z.number(),
      session_token: z.string().default(""),
      pin: z.string().default(""),
      // Batch 51: the CURRENT PIN, required only when a PIN is already
      // set (a change). A first set needs no old PIN — the security
      // confirmation alone gates it. There is no TOTP gate anymore
      // and no self-service reset: a forgotten PIN is cleared
      // server-side by Muse at the owner's request.
      old_pin: z.string().default(""),
      confirmed: z.boolean().default(false),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      pin_set: z.boolean(),
      pin_lock_minutes: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const p = await playerBySession(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error: AUTH_ERR, pin_set: false, pin_lock_minutes: 0 };
      const fail = async (error: string) => ({
        ok: false,
        error,
        pin_set: (p.adminPinHash ?? "") !== "",
        pin_lock_minutes: Math.ceil((await pinLockRemainingMs(db, p.id)) / 60000),
      });
      if (!["owner", "admin", "moderator", "support"].includes(effectiveRole(p)))
        return fail("Admin PIN ကို admin role ရှိသူတွေပဲ သုံးနိုင်ပါတယ်");
      if (!args.confirmed)
        return fail("PIN သတ်မှတ်ရန် security confirmation လိုပါတယ် — အရင် confirmation ကို ဖွင့်ပါ");
      // Same per-player attempt budget as before (5/hour) — it also
      // bounds old-PIN guesses on the change path.
      const rlPin = await rateLimit(db, `pin-set:${p.id}`, 5, 60 * 60 * 1000);
      if (rlPin) return fail(rlPin);
      const pin = (args.pin ?? "").trim();
      if (!/^\d{6}$/.test(pin))
        return fail("PIN က ဂဏန်း ၆ လုံး အတိအကျ ဖြစ်ရပါမယ်");
      const hadPin = (p.adminPinHash ?? "") !== "";
      // Batch 51: a CHANGE must prove the current PIN. A wrong old
      // PIN is rejected here (and the 5/hour budget above bounds
      // retries); a first set has nothing to prove.
      if (hadPin && !(await pinValid(p.adminPinHash, args.old_pin ?? "")))
        return fail("လက်ရှိ PIN မှားနေပါတယ် — PIN ပြောင်းရန် လက်ရှိ PIN (၆ လုံး) မှန်အောင် ထည့်ပါ");
      await db
        .update(schema.players)
        .set({ adminPinHash: await pinHash(pin) })
        .where(eq(schema.players.id, p.id));
      // A freshly set PIN starts clean: any old failure record / lock
      // marker belongs to the old PIN, not the new one.
      await clearRateEvents(db, `pin-fail:${p.id}`);
      await clearRateEvents(db, `pin-lock:${p.id}`);
      // The PIN value and its hash are NEVER logged — only the fact
      // of the change.
      await logAct(db, p.name, hadPin ? "Admin PIN changed (old PIN verified)" : "Admin PIN set (confirmation only)");
      ctx.invalidateQueries();
      return { ok: true, error: "", pin_set: true, pin_lock_minutes: 0 };
    },
  }),

  voiceSignalSend: defineAction({
    description: "Send a WebRTC voice signalling message to another player in a match room.",
    request: z.object({
      match_id: z.number(),
      from_player_id: z.number(),
      session_token: z.string().default(""),
      to_player_id: z.number(),
      kind: z.enum(["offer", "answer", "ice", "bye", "join"]),
      payload: z.string().max(60000).default(""),
    }),
    response: z.object({ ok: z.boolean() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meV = await playerBySession(db, args.from_player_id, args.session_token);
      if (!meV) return { ok: false };
      if (ownerPlayerBlock(meV)) return { ok: false };
      const mRows = await db.select().from(schema.matches)
        .where(eq(schema.matches.id, args.match_id)).limit(1);
      const mm = mRows[0];
      if (!mm || (mm.playerAId !== meV.id && mm.playerBId !== meV.id)) return { ok: false };
      if (args.to_player_id !== mm.playerAId && args.to_player_id !== mm.playerBId) return { ok: false };
      const rl = await rateLimit(db, `voice:${args.from_player_id}`, 300, 60 * 1000);
      if (rl) return { ok: false };
      await db.insert(schema.voiceSignals).values({
        matchId: args.match_id,
        fromPlayerId: args.from_player_id,
        toPlayerId: args.to_player_id,
        kind: args.kind,
        payload: args.payload,
      });
      return { ok: true };
    },
  }),

  voiceSignalPoll: defineAction({
    description: "Poll for pending WebRTC voice signalling messages in a match room.",
    request: z.object({
      match_id: z.number(),
      player_id: z.number(),
      session_token: z.string().default(""),
      since_id: z.number().default(0),
    }),
    response: z.object({
      signals: z.array(
        z.object({
          id: z.number(),
          from_player_id: z.number(),
          kind: z.string(),
          payload: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const meV = await playerBySession(db, args.player_id, args.session_token);
      if (!meV) return { signals: [] };
      // Participant-only, mirroring voiceSignalSend: outsiders get nothing.
      const mRows = await db.select().from(schema.matches)
        .where(eq(schema.matches.id, args.match_id)).limit(1);
      const mm = mRows[0];
      if (!mm || (mm.playerAId !== meV.id && mm.playerBId !== meV.id)) return { signals: [] };
      const rows = await db
        .select()
        .from(schema.voiceSignals)
        .where(eq(schema.voiceSignals.matchId, args.match_id))
        .orderBy(schema.voiceSignals.id);
      return {
        signals: rows
          .filter((r) => r.toPlayerId === args.player_id && r.id > args.since_id)
          .slice(-100)
          .map((r) => ({
            id: r.id,
            from_player_id: r.fromPlayerId,
            kind: r.kind,
            payload: r.payload,
          })),
      };
    },
  }),

  backupAction: defineAction({
    description: "Owner-only: create, list, or restore full platform backup snapshots.",
    request: z.object({
      action: z.enum(["export", "snapshot", "restore"]),
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
      payload_in: z.string().max(4_000_000).default(""),
      snapshot_code: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      code: z.string(),
      payload: z.string(),
      size_bytes: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const fail = (error: string) => ({ ok: false, error, code: "", payload: "", size_bytes: 0 });
      // Backup AND restore are Owner-only: fixed admin Gmail, verified by
      // server session + DB role, plus confirmation and the Admin PIN.
      const auth = await requireOwner(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return fail(auth.error ?? AUTH_ERR);
      const actorName = auth.actor.name;
      if (!args.confirmed) return fail("Backup အတွက် security confirmation လိုပါတယ်");
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return fail(err2fa);
      if (args.action === "restore") {
        let raw = args.payload_in.trim();
        if (!raw && args.snapshot_code) {
          const snaps = await db.select().from(schema.backupSnapshots);
          const snap = snaps.find((x) => x.code === args.snapshot_code);
          if (!snap) return fail("Snapshot မတွေ့ပါ");
          raw = snap.payload;
        }
        if (!raw) return fail("Restore လုပ်မယ့် JSON (သို့) snapshot code ထည့်ပါ");
        type BackupFile = { app?: string; tables?: Record<string, Record<string, unknown>[]> };
        let parsed: BackupFile | null = null;
        try { parsed = JSON.parse(raw) as BackupFile; } catch { return fail("JSON ဖိုင် မမှန်ပါ"); }
        if (!parsed || parsed.app !== "mlbb-platform" || !parsed.tables)
          return fail("ဒါက Fight for Legendary backup ဖိုင် မဟုတ်ပါ");
        const tablesIn = parsed.tables;
        let restored = 0;
        // Settings (secrets redacted as "***" in exports are never restored).
        for (const row of tablesIn["settings"] ?? []) {
          const k = String(row["key"] ?? "");
          const v = String(row["value"] ?? "");
          if (!k || v === "***") continue;
          if (["admin_email", "owner_email", "fixed_admin_email"].includes(k)) continue;
          if (!(k in DEFAULT_SETTINGS)) continue;
          await db.insert(schema.settings).values({ key: k, value: v })
            .onConflictDoUpdate({ target: schema.settings.key, set: { value: v } });
          restored++;
        }
        // Players: restore profile/stats/status — but NEVER the money.
        // A player who exists live keeps their CURRENT live balance and
        // locked_coins exactly (a restore can never resurrect spent coins
        // or erase earned ones). A player who exists only in the backup is
        // re-created with balance 0 / locked 0 for the same reason.
        // Roles are re-derived: owner only for the fixed admin Gmail.
        for (const row of tablesIn["players"] ?? []) {
          const id = Number(row["id"] ?? 0);
          if (!id) continue;
          const existing = await getPlayer(db, id);
          const email = String(row["email"] ?? existing?.email ?? "");
          const statusIn = String(row["status"] ?? "");
          const status = (["active", "warned", "temp_banned", "perm_banned"].includes(statusIn)
            ? statusIn : (existing?.status ?? "active")) as "active" | "warned" | "temp_banned" | "perm_banned";
          if (existing) {
            await db.update(schema.players).set({
              // balance + lockedCoins deliberately NOT set: live values win.
              wins: Number(row["wins"] ?? existing.wins),
              losses: Number(row["losses"] ?? existing.losses),
              winStreak: Number(row["winStreak"] ?? existing.winStreak),
              bestStreak: Number(row["bestStreak"] ?? existing.bestStreak),
              reputation: Number(row["reputation"] ?? existing.reputation),
              status,
              role: isFixedAdminEmail(email)
                ? "owner"
                : existing.role === "owner" ? "player" : existing.role,
            }).where(eq(schema.players.id, id));
          } else {
            await db.insert(schema.players).values({
              id,
              name: String(row["name"] ?? `Player ${id}`),
              mlbbId: String(row["mlbbId"] ?? ""),
              serverId: String(row["serverId"] ?? ""),
              rank: String(row["rank"] ?? "Epic"),
              avatarColor: String(row["avatarColor"] ?? "#7c3aed"),
              role: isFixedAdminEmail(email) ? "owner" : "player",
              status,
              balance: 0,
              lockedCoins: 0,
              wins: Number(row["wins"] ?? 0),
              losses: Number(row["losses"] ?? 0),
              winStreak: Number(row["winStreak"] ?? 0),
              bestStreak: Number(row["bestStreak"] ?? 0),
              reputation: Number(row["reputation"] ?? 100),
              referralCode: String(row["referralCode"] ?? ""),
              email,
            });
          }
          restored++;
        }
        await logAct(db, actorName, `Backup RESTORE done (${restored} rows from ${args.snapshot_code || "uploaded JSON"})`);
        ctx.invalidateQueries();
        return { ok: true, error: "", code: args.snapshot_code, payload: "", size_bytes: raw.length };
      }
      const tables: Record<string, unknown[]> = {};
      tables["players"] = (await db.select().from(schema.players)).map((p) => ({
        ...p,
        totpSecret: p.totpSecret ? "***" : "",
        // Batch 50: the PIN hash is a credential — redact it exactly
        // like totpSecret so it never leaves the server in an export
        // or snapshot. (Restore never reads it back: the restore path
        // above copies only named profile/stat fields.)
        adminPinHash: p.adminPinHash ? "***" : "",
        createdAt: iso(p.createdAt),
        lastSeenAt: iso(p.lastSeenAt),
      }));
      tables["settings"] = (await db.select().from(schema.settings)).map((r) =>
        r.key === "telegram_bot_token" || r.key === "turn_credential" || r.key === "turn_rest_secret" ? { ...r, value: "***" } : r,
      );
      tables["challenges"] = (await db.select().from(schema.challenges)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["matches"] = (await db.select().from(schema.matches)).map((r) => ({
        ...r,
        createdAt: iso(r.createdAt),
        readyDeadline: iso(r.readyDeadline),
        startedAt: iso(r.startedAt),
        completedAt: iso(r.completedAt),
      }));
      tables["transactions"] = (await db.select().from(schema.transactions)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["notifications"] = (await db.select().from(schema.notifications)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["teams"] = await db.select().from(schema.teams);
      tables["team_members"] = await db.select().from(schema.teamMembers);
      tables["tournaments"] = (await db.select().from(schema.tournaments)).map((r) => ({ ...r, startsAt: iso(r.startsAt), createdAt: iso(r.createdAt) }));
      tables["tournament_entries"] = await db.select().from(schema.tournamentEntries);
      tables["bracket_matches"] = await db.select().from(schema.bracketMatches);
      tables["referral_commissions"] = (await db.select().from(schema.referralCommissions)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["reports"] = (await db.select().from(schema.reports)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["tickets"] = (await db.select().from(schema.tickets)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["saved_rules"] = await db.select().from(schema.savedRules);
      tables["friends"] = await db.select().from(schema.friends);
      tables["activity_log"] = (await db.select().from(schema.activityLog)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["terms_versions"] = (await db.select().from(schema.termsVersions)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      tables["chat_messages"] = (await db.select().from(schema.chatMessages)).map((r) => ({ ...r, createdAt: iso(r.createdAt) }));
      const payload = JSON.stringify(
        { app: "mlbb-platform", exported_at: new Date().toISOString(), tables },
        null,
        1,
      );
      const size = payload.length;
      if (args.action === "export") {
        await logAct(db, actorName, `Backup export downloaded (${size} bytes)`);
        return { ok: true, error: "", code: "", payload, size_bytes: size };
      }
      const code = uid("BAK");
      const stored =
        size > 1_500_000
          ? JSON.stringify({
              app: "mlbb-platform",
              note: "Payload too large to store in-DB; use Export download instead.",
              exported_at: new Date().toISOString(),
              counts: Object.fromEntries(Object.entries(tables).map(([k, v]) => [k, v.length])),
            })
          : payload;
      await db.insert(schema.backupSnapshots).values({
        code,
        payload: stored,
        sizeBytes: size,
        actor: actorName,
      });
      await logAct(db, actorName, `Backup snapshot ${code} created (${size} bytes)`);
      const tgText = `💾 Fight for Legendary backup ${code} ဆောက်ပြီးပါပြီ (${size} bytes)`;
      const s = await getSettingsMap(db);
      await telegramSend(s, tgText);
      ctx.invalidateQueries();
      return { ok: true, error: "", code, payload: "", size_bytes: size };
    },
  }),

  uploadAvatar: defineAction({
    description: "Upload a profile avatar image for the signed-in player.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), avatar_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR, avatar_url: "" };
      const obAv = ownerPlayerBlock(me);
      if (obAv) return { ok: false, error: obAv, avatar_url: "" };
      // Only own avatar: session player must equal target (playerBySession already binds token to player_id)
      if (me.id !== args.player_id) return { ok: false, error: "ကိုယ့် profile ပုံပဲ ပြောင်းနိုင်ပါတယ် — သူများပုံ ပြောင်းလို့ မရပါ", avatar_url: "" };
      const rl = await rateLimit(db, `avatar:${me.id}`, 20, 60*60*1000);
      if (rl) return { ok: false, error: rl, avatar_url: "" };
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return { ok: false, error: v.error || "ပုံ မမှန်ပါ", avatar_url: "" };
      const oldKey = me.avatarBlobKey ?? "";
      const key = `avatars/player-${me.id}-${Date.now()}.${v.ext}`;
      try { await ctx.blobs.put(key, v.bytes, { contentType: v.mime }); } catch { return { ok: false, error: "ပုံ သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ", avatar_url: "" }; }
      await db.update(schema.players).set({ avatarBlobKey: key }).where(eq(schema.players.id, me.id));
      if (oldKey && oldKey !== key) { try { await ctx.blobs.delete(oldKey); } catch { /* old blob cleanup best-effort */ } }
      ctx.invalidateQueries();
      return { ok: true, error: "", avatar_url: await blobUrlSafe(ctx, key) };
    },
  }),

  deleteAvatar: defineAction({
    description: "Remove the signed-in player's uploaded avatar.",
    request: z.object({ player_id: z.number(), session_token: z.string().default("") }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const obAvD = ownerPlayerBlock(me);
      if (obAvD) return { ok: false, error: obAvD };
      if (me.id !== args.player_id) return { ok: false, error: "ကိုယ့် profile ပုံပဲ ဖျက်နိုင်ပါတယ်" };
      const oldKey = me.avatarBlobKey ?? "";
      await db.update(schema.players).set({ avatarBlobKey: "" }).where(eq(schema.players.id, me.id));
      if (oldKey) { try { await ctx.blobs.delete(oldKey); } catch { /* ignore */ } }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  uploadTeamLogo: defineAction({
    description: "Upload a logo image for a team the player leads.",
    request: z.object({
      team_id: z.number(),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      image_base64: z.string().max(12_000_000).default(""),
      image_mime: z.string().max(60).default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), logo_url: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const actor = await playerBySession(db, args.actor_player_id, args.session_token);
      if (!actor) return { ok: false, error: AUTH_ERR, logo_url: "" };
      const obLogo = ownerPlayerBlock(actor);
      if (obLogo) return { ok: false, error: obLogo, logo_url: "" };
      const rows = await db.select().from(schema.teams).where(eq(schema.teams.id, args.team_id)).limit(1);
      const team = rows[0];
      if (!team) return { ok: false, error: "Team မတွေ့ပါ", logo_url: "" };
      if (team.leaderId !== actor.id) return { ok: false, error: "Team leader ပဲ logo ပြောင်းနိုင်ပါတယ် — သူများ team logo ပြောင်းလို့ မရပါ", logo_url: "" };
      const rl = await rateLimit(db, `teamlogo:${actor.id}`, 20, 60*60*1000);
      if (rl) return { ok: false, error: rl, logo_url: "" };
      const v = validateImage(args.image_base64, args.image_mime);
      if (v.error || !v.bytes) return { ok: false, error: v.error || "ပုံ မမှန်ပါ", logo_url: "" };
      const oldKey = team.logoBlobKey ?? "";
      const key = `team-logos/team-${team.id}-${Date.now()}.${v.ext}`;
      try { await ctx.blobs.put(key, v.bytes, { contentType: v.mime }); } catch { return { ok: false, error: "Logo သိမ်းလို့ မရပါ — ပြန်ကြိုးစားပါ", logo_url: "" }; }
      await db.update(schema.teams).set({ logoBlobKey: key }).where(eq(schema.teams.id, team.id));
      if (oldKey && oldKey !== key) { try { await ctx.blobs.delete(oldKey); } catch { /* ignore */ } }
      ctx.invalidateQueries();
      return { ok: true, error: "", logo_url: await blobUrlSafe(ctx, key) };
    },
  }),

  deleteTeamLogo: defineAction({
    description: "Remove a team's uploaded logo.",
    request: z.object({
      team_id: z.number(),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const actor = await playerBySession(db, args.actor_player_id, args.session_token);
      if (!actor) return { ok: false, error: AUTH_ERR };
      const obLogoD = ownerPlayerBlock(actor);
      if (obLogoD) return { ok: false, error: obLogoD };
      const rows = await db.select().from(schema.teams).where(eq(schema.teams.id, args.team_id)).limit(1);
      const team = rows[0];
      if (!team) return { ok: false, error: "Team မတွေ့ပါ" };
      if (team.leaderId !== actor.id) return { ok: false, error: "Team leader ပဲ logo ဖျက်နိုင်ပါတယ်" };
      const oldKey = team.logoBlobKey ?? "";
      await db.update(schema.teams).set({ logoBlobKey: "" }).where(eq(schema.teams.id, team.id));
      if (oldKey) { try { await ctx.blobs.delete(oldKey); } catch { /* ignore */ } }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* ---------- MLBB in-game name lookup (Batch 6) ----------
   * Moonton has NO official public API. Primary route is the public
   * proxy endpoint the JS game-username-checker library delegates to
   * (mlbb-api.isan.eu.org/find) — it resolves real pairs that Codashop
   * refuses from server egress IPs. Codashop's initPayment endpoint
   * (order-sg.codashop.com, voucherTypeName "MOBILE_LEGENDS",
   * confirmationFields.username) is kept as fallback. No secrets, no
   * API key, and only the numeric id + zone are ever sent upstream.
   * Every failure is a graceful { found: false, reason } — the caller
   * falls back to typing the game name manually; a lookup NEVER blocks
   * registration or profile saving. Rate-limited per player (or a
   * shared anonymous bucket) so it cannot be abused as a free proxy. */
  lookupMlbbName: defineAction({
    description: "Look up the in-game name for an MLBB ID and server ID pair.",
    request: z.object({
      mlbb_id: z.string().max(30).default(""),
      server_id: z.string().max(30).default(""),
      player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      found: z.boolean(),
      name: z.string(),
      // "" when found; otherwise: invalid | not_found | rate_limited | unavailable
      reason: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      if (validMlbbIds(args.mlbb_id, args.server_id))
        return { found: false, name: "", reason: "invalid" };
      // Batch 14 (M2): resolution core lives in resolveMlbbName; this
      // action keeps its exact behavior and rate-limit keys.
      const rlKey = args.player_id > 0 ? `ign:${args.player_id}` : "ign:anon";
      return resolveMlbbName(db, args.mlbb_id, args.server_id, rlKey);
    },
  }),

  /** Batch 14 (M7): public spectator list of matches with status
   *  EXACTLY "live" — who is playing whom, under what descriptor and
   *  fixed rules, for what stake/pot. The payload is built FIELD BY
   *  FIELD in the spectator shapes above: no results, no evidence, no
   *  chat, no private player fields anywhere. No session required. */
  getLiveMatches: defineAction({
    description: "List matches currently live for the spectator view, plus full team lobbies that just filled and are about to start (signed-in players only; anonymous callers get an empty list).",
    request: z.object({
      // Batch 38-fix: session fields (injected by the client proxy) —
      // live-match player names/ids are internal data behind login.
      player_id: z.number().default(0),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      matches: z.array(spectatorMatchShape),
      count: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      // Batch 38-fix: anonymous callers get an empty list (see leaderboard).
      const lmViewerId = args.player_id || args.actor_player_id;
      const lmViewer = lmViewerId
        ? await playerBySession(db, lmViewerId, args.session_token)
        : null;
      if (!lmViewer) return { matches: [], count: 0 };
      const allMatches = await db.select().from(schema.matches);
      // Batch 45 (20:22): a FULL team lobby (ready_check, every slot
      // locked on both sides) has stopped accepting joins and left the
      // challenge board — it is listed HERE, under current matches,
      // from that point until it starts (status flips to "live").
      // liveMatchRows stays the single source for actually-live rows;
      // this only widens THIS list's placement, never the start flow.
      const fullLobbies: typeof allMatches = [];
      for (const m of allMatches) {
        if (m.status !== "ready_check" || m.teamSize < 2) continue;
        const partsF = await participantsFor(db, m.id);
        const lockedF = partsF.filter((pt) => pt.state === "locked").length;
        if (lockedF >= 2 * m.teamSize) fullLobbies.push(m);
      }
      const live = [...liveMatchRows(allMatches), ...fullLobbies]
        .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, 20);
      const spectatorPlayer = async (p: PlayerRow | null, fallbackId: number) => ({
        id: p?.id ?? fallbackId,
        name: p?.name ?? "Unknown",
        game_name: p?.gameName ?? "",
        rank: rankFromWins(p?.wins ?? 0),
        wins: p?.wins ?? 0,
        avatar_color: p?.avatarColor ?? "#475569",
        avatar_url: p ? await blobUrlSafe(ctx, p.avatarBlobKey ?? "") : "",
      });
      const out = [];
      for (const m of live) {
        const pa = await getPlayer(db, m.playerAId);
        const pb = await getPlayer(db, m.playerBId);
        const snap = await participantsFor(db, m.id);
        const calc = payoutCalc(m.stake, m.teamSize, m.feeAmount);
        const participants = [];
        const ordered = [...snap].sort((x, y) =>
          x.side === y.side ? x.id - y.id : x.side === "A" ? -1 : 1,
        );
        for (const pt of ordered) {
          const pp = await getPlayer(db, pt.playerId);
          participants.push({
            player_id: pt.playerId,
            side: pt.side,
            player: await spectatorPlayer(pp, pt.playerId),
          });
        }
        out.push({
          id: m.id,
          code: m.code,
          arena: m.arena,
          team_size: m.teamSize,
          hero_rule: m.heroRule,
          custom_rules: m.customRules,
          stake: m.stake,
          fee_amount: m.feeAmount,
          fee_label: m.feeLabel,
          pot: m.stake * 2 * m.teamSize,
          per_winner_share: snap.length > 0 ? calc.share : m.stake * 2 - m.feeAmount,
          status: m.status,
          started_at: iso(m.startedAt),
          created_at: iso(m.createdAt) ?? "",
          player_a: await spectatorPlayer(pa, m.playerAId),
          player_b: await spectatorPlayer(pb, m.playerBId),
          participants,
        });
      }
      return { matches: out, count: out.length };
    },
  }),

  /** Batch 20: bind this browser's Web Push subscription to the
   *  signed-in player. The client-supplied player_id is never trusted
   *  for binding — playerBySession enforces the token↔player match and
   *  the row is bound to the session player. Upsert is by endpoint (a
   *  browser endpoint's latest signed-in player owns it). No action
   *  ever returns subscription rows. */
  pushSubscribe: defineAction({
    description: "Subscribe this browser for Web Push notifications for the signed-in player.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      endpoint: z.string().min(1).max(1024),
      p256dh: z.string().min(1).max(255),
      auth: z.string().min(1).max(255),
      user_agent: z.string().max(255).default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      const ob = ownerPlayerBlock(me);
      if (ob) return { ok: false, error: ob };
      const PUSH_ERR = "Push endpoint မမှန်ပါ";
      let endpointOk = false;
      try {
        endpointOk = new URL(args.endpoint).protocol === "https:";
      } catch {
        endpointOk = false;
      }
      if (!endpointOk) return { ok: false, error: PUSH_ERR };
      let keysOk = false;
      try {
        keysOk =
          b64urlDecode(args.p256dh).length === 65 &&
          b64urlDecode(args.auth).length >= 16;
      } catch {
        keysOk = false;
      }
      if (!keysOk) return { ok: false, error: PUSH_ERR };
      const existing = await db
        .select()
        .from(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.endpoint, args.endpoint))
        .limit(1);
      if (existing[0]) {
        await db
          .update(schema.pushSubscriptions)
          .set({
            playerId: me.id,
            p256dh: args.p256dh,
            auth: args.auth,
            userAgent: args.user_agent,
          })
          .where(eq(schema.pushSubscriptions.id, existing[0].id));
      } else {
        await db.insert(schema.pushSubscriptions).values({
          playerId: me.id,
          endpoint: args.endpoint,
          p256dh: args.p256dh,
          auth: args.auth,
          userAgent: args.user_agent,
        });
      }
      // Per-player cap of 5 devices: drop the oldest extras.
      const mine = await db
        .select()
        .from(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.playerId, me.id))
        .orderBy(schema.pushSubscriptions.id);
      if (mine.length > 5) {
        const extras = mine.slice(0, mine.length - 5);
        for (const extra of extras) {
          await db
            .delete(schema.pushSubscriptions)
            .where(eq(schema.pushSubscriptions.id, extra.id));
        }
      }
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /** Batch 20: unbind one of the CALLER's own subscriptions (logout /
   *  disable). Only rows owned by the session player are ever deleted;
   *  idempotent — ok whether or not a row existed. */
  pushUnsubscribe: defineAction({
    description: "Remove a Web Push subscription for this browser.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      endpoint: z.string().min(1).max(1024),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const me = await playerBySession(db, args.player_id, args.session_token);
      if (!me) return { ok: false, error: AUTH_ERR };
      await db
        .delete(schema.pushSubscriptions)
        .where(
          and(
            eq(schema.pushSubscriptions.playerId, me.id),
            eq(schema.pushSubscriptions.endpoint, args.endpoint),
          ),
        );
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* ---------- Batch 32: admin account lookup + delete ----------
   * lookupPlayer: Owner/Admin search by player name (partial,
   * case-insensitive, up to 10 matches) or numeric ID (exact). Returns
   * the admin detail card — Gmail / Google link, role, status, coins,
   * points, PIN state, push subscription COUNT (never endpoints/keys),
   * created + last seen. totpSecret / googleSub / push endpoints are
   * never in any response. Moderators keep adminSearchPlayers; this
   * action is Owner/Admin only.
   *
   * deletePlayer: PERMANENTLY delete a player account (Owner/Admin +
   * security confirmation + PIN). This is NOT a ban: no status is set
   * and nothing is added to any ban list — the row is fully removed so
   * the same Google account can re-register fresh. Balance + points
   * are forfeited and the deletion is logged with the amounts.
   * Match / challenge history stays (other players' records must not
   * break), as do the coin/points ledgers. Guards refuse deletion
   * while the player has an active match (leader or team participant),
   * an open/matched challenge, locked/held coins, pending money
   * requests, or a team they lead. */
  lookupPlayer: defineAction({
    description: "Staff action (Batch 32): look up a player account by name (partial, case-insensitive) or numeric ID (exact) — admin detail incl. Gmail, PIN state, push subscription count, last seen. Owner/Admin only.",
    request: z.object({
      query: z.string().max(60).default(""),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      players: z.array(
        playerShape.extend({
          strikes: z.number(),
          strikes_detail: z.array(
            z.object({ source: z.string(), created_at: z.string(), expires_at: z.string() }),
          ),
          push_count: z.number(),
          last_seen_at: z.string().nullable(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor)
        return { ok: false, error: auth.error ?? AUTH_ERR, players: [] };
      const q = args.query.trim();
      if (!q) return { ok: false, error: "နာမည် ဒါမှမဟုတ် ID ထည့်ပါ", players: [] };
      const allDigits = /^\d+$/.test(q);
      const ql = q.toLowerCase();
      const all = await db.select().from(schema.players);
      const matched = all
        .filter((p) =>
          allDigits
            ? p.id === Number(q) || p.mlbbId.includes(q)
            : p.name.toLowerCase().includes(ql) || p.gameName.toLowerCase().includes(ql),
        )
        .sort((a, b) => a.id - b.id)
        .slice(0, 10);
      const out = [];
      for (const p of matched) {
        const strikes = await activeStrikes(db, p.id);
        const subs = await db
          .select({ id: schema.pushSubscriptions.id })
          .from(schema.pushSubscriptions)
          .where(eq(schema.pushSubscriptions.playerId, p.id));
        out.push({
          ...(await playerOutAsync(ctx, p)),
          role: effectiveRole(p),
          strikes: strikes.length,
          strikes_detail: strikes.map((st) => ({
            source: st.source,
            created_at: iso(st.createdAt) ?? "",
            expires_at: st.expiresAt.toISOString(),
          })),
          push_count: subs.length,
          last_seen_at: iso(p.lastSeenAt),
        });
      }
      return { ok: true, error: "", players: out };
    },
  }),

  deletePlayer: defineAction({
    description: "Staff action (Batch 32): permanently delete a player account (NOT a ban — the same Google account can re-register). Owner/Admin + security confirmation + PIN. Balance/points are forfeited and logged.",
    request: z.object({
      player_id: z.number(),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "အကောင့် ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const target = await getPlayer(db, args.player_id);
      if (!target) return { ok: false, error: "အကောင့် မတွေ့ပါ" };
      if (target.id === auth.actor.id) return { ok: false, error: "ကိုယ့်အကောင့်ကို ဖျက်လို့ မရပါ" };
      if (effectiveRole(target) === "owner" || isFixedAdminEmail(target.email))
        return { ok: false, error: "Owner အကောင့်ကို ဖျက်လို့ မရပါ" };
      if ((target.lockedCoins ?? 0) > 0 || (target.heldCoins ?? 0) > 0)
        return {
          ok: false,
          error: `Coin ${target.lockedCoins ?? 0} လော့ခ်ကျနေပြီး ${target.heldCoins ?? 0} ဆိုင်းငံ့ထားဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — အရင် ရှင်းပြီးမှ ပြန်ဖျက်ပါ`,
        };
      // Active match — as a room leader OR as a team participant.
      const ACTIVE_MATCH = ["ready_check", "live", "result_pending", "disputed"];
      const asLeader = await db
        .select()
        .from(schema.matches)
        .where(
          or(
            eq(schema.matches.playerAId, target.id),
            eq(schema.matches.playerBId, target.id),
          ),
        );
      const activeLeader = asLeader.find((m) => ACTIVE_MATCH.includes(m.status));
      if (activeLeader)
        return {
          ok: false,
          error: `ပွဲ #${activeLeader.id} ဆက်လက်နေဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — ပွဲ ပြီးမှ ပြန်ဖျက်ပါ`,
        };
      const parts = await db
        .select()
        .from(schema.matchParticipants)
        .where(eq(schema.matchParticipants.playerId, target.id));
      if (parts.length > 0) {
        const pMatchIds = [...new Set(parts.map((p) => p.matchId))];
        const pMatches = await db
          .select()
          .from(schema.matches)
          .where(inArray(schema.matches.id, pMatchIds));
        const activePart = pMatches.find((m) => ACTIVE_MATCH.includes(m.status));
        if (activePart)
          return {
            ok: false,
            error: `ပွဲ #${activePart.id} (အဖွဲ့လိုက်) ဆက်လက်နေဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — ပွဲ ပြီးမှ ပြန်ဖျက်ပါ`,
          };
      }
      // Open / matched challenge — as creator or as the invited player.
      const openCh = await db
        .select()
        .from(schema.challenges)
        .where(
          or(
            eq(schema.challenges.creatorId, target.id),
            eq(schema.challenges.invitedPlayerId, target.id),
          ),
        );
      const blocking = openCh.find((c) => c.status === "open" || c.status === "matched");
      if (blocking)
        return {
          ok: false,
          error: `Challenge #${blocking.id} ဖွင့်ထားဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — challenge ပိတ်ပြီးမှ ပြန်ဖျက်ပါ`,
        };
      // Pending money requests — never delete an account with money
      // in flight (a top-up waiting approval, a withdrawal, or a
      // diamond order not yet decided).
      const pendTop = await db
        .select()
        .from(schema.purchaseRequests)
        .where(
          and(
            eq(schema.purchaseRequests.playerId, target.id),
            eq(schema.purchaseRequests.status, "pending"),
          ),
        )
        .limit(1);
      if (pendTop[0])
        return { ok: false, error: "ငွေဖြည့် တောင်းဆိုမှု စောင့်နေဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — အရင် ဆုံးဖြတ်ပြီးမှ ပြန်ဖျက်ပါ" };
      const pendWd = await db
        .select()
        .from(schema.withdrawRequests)
        .where(
          and(
            eq(schema.withdrawRequests.playerId, target.id),
            eq(schema.withdrawRequests.status, "pending"),
          ),
        )
        .limit(1);
      if (pendWd[0])
        return { ok: false, error: "ငွေထုတ် တောင်းဆိုမှု စောင့်နေဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — အရင် ဆုံးဖြတ်ပြီးမှ ပြန်ဖျက်ပါ" };
      const pendDia = await db
        .select()
        .from(schema.diamondOrders)
        .where(
          and(
            eq(schema.diamondOrders.playerId, target.id),
            eq(schema.diamondOrders.status, "pending"),
          ),
        )
        .limit(1);
      if (pendDia[0])
        return { ok: false, error: "Diamond order စောင့်နေဆဲ ဖြစ်လို့ အကောင့် ဖျက်လို့ မရပါ — အရင် ဆုံးဖြတ်ပြီးမှ ပြန်ဖျက်ပါ" };
      // Team leader — deleting would orphan the team for its members.
      const led = await db
        .select()
        .from(schema.teams)
        .where(eq(schema.teams.leaderId, target.id))
        .limit(1);
      if (led[0])
        return {
          ok: false,
          error: `အဖွဲ့ "${led[0].name}" ရဲ့ ခေါင်းဆောင် ဖြစ်နေလို့ အကောင့် ဖျက်လို့ မရပါ — ခေါင်းဆောင်ကို အရင် လွှဲပြောင်းပြီးမှ ပြန်ဖျက်ပါ`,
        };
      const balance = target.balance ?? 0;
      const points = target.points ?? 0;
      // Remove the account's own rows. Match / challenge history,
      // chat, DMs and the coin/points ledgers stay — other players'
      // records must not break.
      await db
        .delete(schema.pushSubscriptions)
        .where(eq(schema.pushSubscriptions.playerId, target.id));
      const notifs = await db
        .select({ id: schema.notifications.id })
        .from(schema.notifications)
        .where(eq(schema.notifications.playerId, target.id));
      if (notifs.length > 0) {
        await db
          .delete(schema.notificationReads)
          .where(
            inArray(
              schema.notificationReads.notificationId,
              notifs.map((n) => n.id),
            ),
          );
      }
      await db
        .delete(schema.notifications)
        .where(eq(schema.notifications.playerId, target.id));
      await db
        .delete(schema.notificationReads)
        .where(eq(schema.notificationReads.playerId, target.id));
      await db.delete(schema.sessions).where(eq(schema.sessions.playerId, target.id));
      await db
        .delete(schema.playerStrikes)
        .where(eq(schema.playerStrikes.playerId, target.id));
      await db
        .delete(schema.friends)
        .where(
          or(
            eq(schema.friends.playerId, target.id),
            eq(schema.friends.friendId, target.id),
          ),
        );
      await db
        .delete(schema.teamMembers)
        .where(eq(schema.teamMembers.playerId, target.id));
      await db.delete(schema.dmReads).where(eq(schema.dmReads.playerId, target.id));
      // Batch 33: record the deletion FIRST (the row itself is about to
      // be removed) so the admin deleted-accounts list keeps the name /
      // MLBB ID / register IP / reason / deleter / date. A flagged
      // account is recorded as an audit deletion, anything else as a
      // plain admin deletion. Guards above are unchanged.
      await db.insert(schema.deletedAccounts).values({
        playerId: target.id,
        name: target.name,
        mlbbId: target.mlbbId,
        serverId: target.serverId,
        registerIp: target.registerIp ?? "",
        reason: target.mlbbFlaggedAt != null ? "MLBB ID မရှိ — audit" : "Admin delete",
        deletedBy: auth.actor.name,
        deletedAt: new Date(),
      });
      await db.delete(schema.players).where(eq(schema.players.id, target.id));
      await logAct(
        db,
        auth.actor.name,
        `အကောင့် ဖျက်ပြီး (${target.name} #${target.id}) — coin ${balance} + point ${points} ပျက် (ban မဟုတ်ပါ)`,
      );
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* ---------- Batch 47: per-player minimum keep balance ----------
   * setPlayerMinKeep: set (or clear, with NULL) one player's
   * min_keep_balance — the minimum coin balance that must remain in
   * the account after a withdrawal. NULL = the global
   * withdraw_min_coins rule applies; a set value overrides it,
   * including 0 (drain fully). Same discipline as deletePlayer:
   * Owner/Admin + security confirmation + PIN, and the fixed Owner
   * account can never be targeted. requestWithdraw enforces it
   * server-side; the client only mirrors it for the max hint. */
  setPlayerMinKeep: defineAction({
    description: "Staff action (Batch 47): set or clear (null) a player's per-player minimum balance to keep after withdrawal, overriding the global withdraw_min_coins keep rule. Owner/Admin + security confirmation + PIN.",
    request: z.object({
      player_id: z.number(),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      min_keep_balance: z.number().int().min(0).max(1000000).nullable(),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed) return { ok: false, error: "ချန်ထားရမယ့် အနည်းဆုံး balance သတ်မှတ်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const target = await getPlayer(db, args.player_id);
      if (!target) return { ok: false, error: "အကောင့် မတွေ့ပါ" };
      if (isFixedAdminEmail(target.email))
        return { ok: false, error: "Fixed Owner အကောင့်ကို ပြင်/ ban လို့ မရပါ" };
      const oldVal = target.minKeepBalance ?? null;
      await db
        .update(schema.players)
        .set({ minKeepBalance: args.min_keep_balance })
        .where(eq(schema.players.id, target.id));
      await logAct(
        db,
        auth.actor.name,
        `ချန်ထားရမယ့် အနည်းဆုံး balance သတ်မှတ် (${target.name} #${target.id}): ${oldVal === null ? "global" : oldVal.toLocaleString()} → ${args.min_keep_balance === null ? "global" : args.min_keep_balance.toLocaleString()}`,
      );
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* ---------- Batch 33: MLBB ID verification audit ----------
   * getMlbbAudit: cheap read, NO lookups — counts + the flagged list.
   * runMlbbAudit: checks up to 10 accounts per call (oldest-unchecked
   * first); the client loops until remaining = 0. A found pair verifies
   * and clears the flag; a not_found pair flags once (one notice, clock
   * never reset) — an unanswered lookup leaves the account as-is.
   * listDeletedAccounts: the deleted_accounts record, latest first. */
  getMlbbAudit: defineAction({
    description: "Staff action (Batch 33): MLBB ID audit counts (verified / not-yet-checked / flagged) and the flagged-player list. Owner/Admin only, no lookups.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      counts: z.object({
        total: z.number(),
        verified: z.number(),
        unverified: z.number(),
        flagged: z.number(),
      }),
      flagged: z.array(mlbbFlaggedShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor)
        return { ok: false, error: auth.error ?? AUTH_ERR, counts: { total: 0, verified: 0, unverified: 0, flagged: 0 }, flagged: [] };
      const all = await db.select().from(schema.players);
      const verified = all.filter((p) => p.mlbbVerified === 1).length;
      const flaggedRows = mlbbFlaggedList(all);
      // Unverified = checkable (complete pair) but never verified and
      // never flagged — a count only, never a list, to keep the payload
      // small. Owner accounts and empty-ID accounts are not checkable
      // and sit in neither bucket.
      const unverified = all.filter(
        (p) => p.mlbbVerified !== 1 && p.mlbbFlaggedAt == null && idsComplete(p),
      ).length;
      return {
        ok: true,
        error: "",
        counts: { total: all.length, verified, unverified, flagged: flaggedRows.length },
        flagged: flaggedRows,
      };
    },
  }),

  runMlbbAudit: defineAction({
    description: "Staff action (Batch 33): check up to 10 unverified MLBB ID pairs (oldest-unchecked first) against the live lookup; verify found pairs, flag not-found pairs once with a 2-day grace notice, leave unanswered lookups untouched. Owner/Admin only.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      checked: z.number(),
      verified_now: z.number(),
      flagged_now: z.number(),
      remaining: z.number(),
      flagged: z.array(mlbbFlaggedShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor)
        return { ok: false, error: auth.error ?? AUTH_ERR, checked: 0, verified_now: 0, flagged_now: 0, remaining: 0, flagged: [] };
      const all = await db.select().from(schema.players);
      const batch = mlbbAuditCandidates(all).slice(0, 10);
      const now = new Date();
      let verifiedNow = 0;
      let flaggedNow = 0;
      for (const p of batch) {
        const res = await resolveMlbbName(db, p.mlbbId, p.serverId, `ignadopt:${p.id}`);
        if (res.found) {
          await db
            .update(schema.players)
            .set({ mlbbVerified: 1, mlbbVerifiedAt: now, mlbbFlaggedAt: null })
            .where(eq(schema.players.id, p.id));
          verifiedNow++;
        } else if (res.reason === "not_found") {
          if (p.mlbbFlaggedAt == null) {
            // First flag only: start the 2-day grace clock and send the
            // one-time in-app notice. A re-audit never resets the clock
            // and never re-notifies.
            await db
              .update(schema.players)
              .set({ mlbbVerified: 0, mlbbFlaggedAt: now })
              .where(eq(schema.players.id, p.id));
            await notify(db, {
              playerId: p.id,
              type: "info",
              title: "MLBB ID စစ်ဆေးမှု",
              body: "သင့် MLBB ID ကို မတွေ့ပါ — 2 ရက်အတွင်း Profile မှာ မှန်တဲ့ MLBB ID + Server ID ပြင်ပါ, မပြင်ရင် အကောင့် ဖျက်ခံရပါမယ်",
            });
            flaggedNow++;
          } else {
            await db
              .update(schema.players)
              .set({ mlbbVerified: 0 })
              .where(eq(schema.players.id, p.id));
          }
        }
        // unavailable / rate_limited / invalid → leave the account
        // exactly as-is (no flag, no clear).
      }
      const after = await db.select().from(schema.players);
      const remaining = mlbbAuditCandidates(after).length;
      await logAct(
        db,
        auth.actor.name,
        `MLBB ID audit: ${batch.length} ခု စစ် — ${verifiedNow} ခု အတည်, ${flaggedNow} ခု သတိပေး (ကျန် ${remaining} ခု)`,
      );
      ctx.invalidateQueries();
      return { ok: true, error: "", checked: batch.length, verified_now: verifiedNow, flagged_now: flaggedNow, remaining, flagged: mlbbFlaggedList(after) };
    },
  }),

  listDeletedAccounts: defineAction({
    description: "Staff action (Batch 33): deleted-accounts record (name, MLBB ID, register IP, reason, deleted by, date), latest first, limit 100. Owner/Admin only.",
    request: z.object({
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      accounts: z.array(
        z.object({
          id: z.number(),
          player_id: z.number().nullable(),
          name: z.string(),
          mlbb_id: z.string(),
          server_id: z.string(),
          register_ip: z.string(),
          reason: z.string(),
          deleted_by: z.string(),
          deleted_at: z.string(),
        }),
      ),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR, accounts: [] };
      const rows = await db
        .select()
        .from(schema.deletedAccounts)
        .orderBy(desc(schema.deletedAccounts.deletedAt))
        .limit(100);
      return {
        ok: true,
        error: "",
        accounts: rows.map((r) => ({
          id: r.id,
          player_id: r.playerId ?? null,
          name: r.name ?? "",
          mlbb_id: r.mlbbId ?? "",
          server_id: r.serverId ?? "",
          register_ip: r.registerIp ?? "",
          reason: r.reason ?? "",
          deleted_by: r.deletedBy ?? "",
          deleted_at: iso(r.deletedAt) ?? "",
        })),
      };
    },
  }),

  /* ---------- Batch 39: Admin monthly summary (လချုပ်) ----------
   * getMonthlySummary: live figures for one Asia/Yangon calendar
   * month (new players incl. probe count, completed matches, total
   * platform fee from the transactions money trail, total stake
   * volume) + the saved monthly_reports list. It also upserts the
   * month's snapshot (a deliberate, documented write inside this one
   * read action) so saved entries exist without a manual save step;
   * later calls refresh the payload but keep the original created_at.
   * deleteMonthlyReport: Owner/Admin + confirm + PIN; the server
   * refuses unless the entry's created_at is older than 10 days. */
  getMonthlySummary: defineAction({
    description: "Staff action (Batch 39): monthly summary (လချုပ်) for one Asia/Yangon calendar month — new players (with probe count), completed matches, total platform fee and stake volume — plus the saved monthly-report snapshots. Owner/Admin only; also upserts the month's snapshot.",
    request: z.object({
      month: z.string().default(""),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
      month: z.string(),
      new_players: z.object({
        count: z.number(),
        probe_count: z.number(),
        list: z.array(monthlyNewPlayerShape),
      }),
      matches_played: z.number(),
      fee_total_coins: z.number(),
      stake_total_coins: z.number(),
      saved_reports: z.array(savedReportShape),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const zeroed = {
        month: "",
        new_players: { count: 0, probe_count: 0, list: [] as z.infer<typeof monthlyNewPlayerShape>[] },
        matches_played: 0,
        fee_total_coins: 0,
        stake_total_coins: 0,
        saved_reports: [] as z.infer<typeof savedReportShape>[],
      };
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR, ...zeroed };
      const month = (args.month ?? "").trim() || yangonMonthKey(Date.now());
      const win = yangonMonthWindow(month);
      if (!win) return { ok: false, error: "လ ပုံစံ မမှန်ပါ (YYYY-MM)", ...zeroed, month };
      const inWindow = (col: Parameters<typeof gte>[0]) => and(gte(col, win.start), lt(col, win.end));

      const newRows = await db
        .select()
        .from(schema.players)
        .where(inWindow(schema.players.createdAt))
        .orderBy(asc(schema.players.createdAt));
      const list = newRows.map((p) => ({
        id: p.id,
        name: p.name,
        joined_at: iso(p.createdAt) ?? "",
        mlbb_id: p.mlbbId ?? "",
        server_id: p.serverId ?? "",
        game_name: p.gameName ?? "",
      }));
      const probeCount = newRows.filter((p) => p.name.trim().toLowerCase().startsWith("probe")).length;

      const completed = await db
        .select({ id: schema.matches.id })
        .from(schema.matches)
        .where(and(eq(schema.matches.status, "completed"), gte(schema.matches.completedAt, win.start), lt(schema.matches.completedAt, win.end)));
      const feeRows = await db
        .select({ total: sql<number>`coalesce(sum(${schema.transactions.amount}), 0)` })
        .from(schema.transactions)
        .where(and(eq(schema.transactions.type, "platform_fee"), inWindow(schema.transactions.createdAt)));
      let stakeTotal = 0;
      if (completed.length > 0) {
        const stakeRows = await db
          .select({ total: sql<number>`coalesce(sum(${schema.matchParticipants.stake}), 0)` })
          .from(schema.matchParticipants)
          .where(and(inArray(schema.matchParticipants.matchId, completed.map((m) => m.id)), sql`${schema.matchParticipants.state} <> 'kicked'`));
        stakeTotal = Number(stakeRows[0]?.total ?? 0);
      }
      const payload: MonthlySummaryPayload = {
        new_players: { count: list.length, probe_count: probeCount, list },
        matches_played: completed.length,
        fee_total_coins: Number(feeRows[0]?.total ?? 0),
        stake_total_coins: stakeTotal,
      };

      // Auto-snapshot (see the section comment): upsert by month key —
      // first call creates the row, later calls refresh the payload
      // and updated_at while created_at (the retention clock) stays.
      const existing = (await db.select().from(schema.monthlyReports).where(eq(schema.monthlyReports.month, month)).limit(1))[0];
      const now = new Date();
      if (existing) {
        await db
          .update(schema.monthlyReports)
          .set({ payload: JSON.stringify(payload), updatedAt: now })
          .where(eq(schema.monthlyReports.id, existing.id));
      } else {
        await db.insert(schema.monthlyReports).values({
          month,
          payload: JSON.stringify(payload),
          createdBy: auth.actor.name,
          createdAt: now,
          updatedAt: now,
        });
      }
      const saved = await db.select().from(schema.monthlyReports).orderBy(desc(schema.monthlyReports.month));
      ctx.invalidateQueries();
      return {
        ok: true,
        error: "",
        month,
        new_players: payload.new_players,
        matches_played: payload.matches_played,
        fee_total_coins: payload.fee_total_coins,
        stake_total_coins: payload.stake_total_coins,
        saved_reports: saved.map(savedReportOut),
      };
    },
  }),

  deleteMonthlyReport: defineAction({
    description: "Staff action (Batch 39): delete a saved monthly report (လချုပ်) snapshot. Owner/Admin + security confirmation + PIN; the server refuses unless the entry is older than 10 days.",
    request: z.object({
      id: z.number(),
      actor: z.string().default("admin"),
      actor_player_id: z.number().default(0),
      session_token: z.string().default(""),
      confirmed: z.boolean().default(false),
      totp_code: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(),
      error: z.string(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const auth = await requireOwnerOrAdmin(db, args.actor_player_id, args.session_token);
      if (auth.error || !auth.actor) return { ok: false, error: auth.error ?? AUTH_ERR };
      if (!args.confirmed)
        return { ok: false, error: "Monthly report ဖျက်ရန် security confirmation လိုပါတယ်" };
      const err2fa = await checkAdmin2fa(db, auth.actor.id, args.totp_code);
      if (err2fa) return { ok: false, error: err2fa };
      const row = (await db.select().from(schema.monthlyReports).where(eq(schema.monthlyReports.id, args.id)).limit(1))[0];
      if (!row) return { ok: false, error: "Monthly report မတွေ့ပါ" };
      if (Date.now() - row.createdAt.getTime() <= 10 * 24 * 3600 * 1000)
        return { ok: false, error: "10 ရက် မပြည့်သေးတဲ့ report ကို ဖျက်လို့ မရပါ" };
      await db.delete(schema.monthlyReports).where(eq(schema.monthlyReports.id, row.id));
      await logAct(db, auth.actor.name, `Monthly report ဖျက်ပြီး (${row.month} #${row.id})`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  /* ---------- Batch 54: Hook Duel actions ---------- */
  hookList: defineAction({
    description: "Hook Duel: open stake lobbies + my active game (signed-in only).",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
    }),
    response: z.object({
      ok: z.boolean(), error: z.string(),
      lobbies: z.array(hookGameShape),
      mine: hookGameShape.nullable(),
      min_stake: z.number(), fee_percent: z.number(), fee_fixed: z.number(),
    }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, lobbies: [], mine: null, min_stake: 0, fee_percent: 5, fee_fixed: -1 };
      await hookSweepStale(db);
      const s = await getSettingsMap(db);
      const minStake = numSetting(s, "challenge_min_stake_coins", 100);
      const open = await db.select().from(schema.hookGames)
        .where(eq(schema.hookGames.status, "open"))
        .orderBy(desc(schema.hookGames.createdAt)).limit(30);
      const lobbies = [];
      for (const r of open) lobbies.push(await hookOutFull(db, r));
      let mineRow = await hookActiveFor(db, p.id);
      if (mineRow) mineRow = await hookResolve(db, mineRow);
      return {
        ok: true, error: "", lobbies,
        mine: mineRow && ["open", "full", "live"].includes(mineRow.status)
          ? await hookOutFull(db, mineRow) : null,
        min_stake: minStake,
        fee_percent: (s["fee_hook_type"] ?? "percent") === "fixed" ? 0 : (Number(s["fee_hook_value"] ?? "5") || 0),
        fee_fixed: (s["fee_hook_type"] ?? "percent") === "fixed" ? Math.max(0, Number(s["fee_hook_value"] ?? "0") || 0) : -1,
      };
    },
  }),

  hookCreate: defineAction({
    description: "Hook Duel: create a stake lobby, locking the host stake.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      stake: z.number().int().min(1).max(1000000),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1" || s["maintenance"] === "1")
        return { ok: false, error: "ယာယီ ပိတ်ထားပါတယ်", game: null };
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null };
      const rl = await rateLimit(db, `hook-create:${p.id}`, 20, 60 * 60 * 1000);
      if (rl) return { ok: false, error: rl, game: null };
      const minStake = numSetting(s, "challenge_min_stake_coins", 100);
      if (args.stake < minStake)
        return { ok: false, error: `ကြေး အနည်းဆုံး ${minStake.toLocaleString()} coins ဖြစ်ရပါမယ်`, game: null };
      // One account, one place — across MLBB lobbies/matches AND hook.
      const block = await lobbyBlockReason(db, p.id);
      if (block) return { ok: false, error: UNFINISHED_MATCH_ERR, game: null };
      if (await hookActiveFor(db, p.id))
        return { ok: false, error: "သင့်မှာ Hook Duel lobby/ပွဲ ရှိနေပြီးသားပါ — တစ်နေရာပဲ ယူလို့ရပါတယ်", game: null };
      const nb = await hookLockStake(db, p.id, args.stake);
      if (nb === null) return { ok: false, error: "Coin မလုံလောက်ပါ — Wallet မှာ အရင်ဝယ်ပါ", game: null };
      try {
        const ins = await db.insert(schema.hookGames).values({
          hostId: p.id, stake: args.stake, status: "open",
          state: JSON.stringify(hookDefaultState(Date.now())),
        }).returning({ id: schema.hookGames.id });
        const row = await hookRowById(db, ins[0]!.id);
        await addTxn(db, { playerId: p.id, type: "hook_lock", amount: -args.stake, balanceAfter: nb, note: `Hook Duel lobby #${ins[0]!.id} stake locked`, matchId: null });
        ctx.invalidateQueries();
        return { ok: true, error: "", game: row ? await hookOutFull(db, row) : null };
      } catch {
        // Unique-index race (second active place): give the stake back.
        await hookRefundStake(db, p.id, args.stake, 0, "Hook Duel create failed — stake returned");
        return { ok: false, error: "သင့်မှာ Hook Duel lobby/ပွဲ ရှိနေပြီးသားပါ — တစ်နေရာပဲ ယူလို့ရပါတယ်", game: null };
      }
    },
  }),

  hookJoin: defineAction({
    description: "Hook Duel: join the EXACT lobby clicked (atomic guest-slot claim), locking the guest stake.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const s = await getSettingsMap(db);
      if (s["emergency"] === "1" || s["maintenance"] === "1")
        return { ok: false, error: "ယာယီ ပိတ်ထားပါတယ်", game: null };
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null };
      const rl = await rateLimit(db, `hook-join:${p.id}`, 60, 60 * 60 * 1000);
      if (rl) return { ok: false, error: rl, game: null };
      const row = await hookRowById(db, args.game_id);
      if (!row || row.status !== "open" || row.guestId)
        return { ok: false, error: "ဒီ lobby ပြည့်သွားပြီ / မရှိတော့ပါ — တခြား lobby ရွေးပါ", game: null };
      if (row.hostId === p.id)
        return { ok: false, error: "ကိုယ့် lobby ကို ကိုယ် ဝင်လို့ မရပါ", game: null };
      const block = await lobbyBlockReason(db, p.id);
      if (block) return { ok: false, error: UNFINISHED_MATCH_ERR, game: null };
      if (await hookActiveFor(db, p.id))
        return { ok: false, error: "သင့်မှာ Hook Duel lobby/ပွဲ ရှိနေပြီးသားပါ — တစ်နေရာပဲ ယူလို့ရပါတယ်", game: null };
      const nb = await hookLockStake(db, p.id, row.stake);
      if (nb === null) return { ok: false, error: "Coin မလုံလောက်ပါ — Wallet မှာ အရင်ဝယ်ပါ", game: null };
      // Atomic claim of THIS lobby's guest slot: exactly one racer wins.
      let claimed: { id: number }[] = [];
      try {
        claimed = await db.update(schema.hookGames).set({
          guestId: p.id, status: "full", updatedAt: new Date(),
          version: sql`${schema.hookGames.version} + 1`,
        }).where(and(
          eq(schema.hookGames.id, row.id),
          eq(schema.hookGames.status, "open"),
          isNull(schema.hookGames.guestId),
        )).returning({ id: schema.hookGames.id });
      } catch { claimed = []; }
      if (claimed.length === 0) {
        await hookRefundStake(db, p.id, row.stake, row.id, "Hook Duel join lost the slot — stake returned");
        return { ok: false, error: "ဒီ lobby ပြည့်သွားပြီ — တခြားသူ အရင် ဝင်သွားပါတယ်", game: null };
      }
      await addTxn(db, { playerId: p.id, type: "hook_lock", amount: -row.stake, balanceAfter: nb, note: `Hook Duel lobby #${row.id} stake locked`, matchId: null });
      await notify(db, { playerId: row.hostId, type: "hook", title: "🪝 Hook Duel — ပြိုင်ဘက် ဝင်လာပြီ", body: `${p.name} ဝင်လာပါတယ်။ စတင်ရန် နှိပ်ပါ။`, matchId: null });
      ctx.invalidateQueries();
      const fresh = await hookRowById(db, row.id);
      return { ok: true, error: "", game: fresh ? await hookOutFull(db, fresh) : null };
    },
  }),

  hookLeave: defineAction({
    description: "Hook Duel: guest leaves / host cancels a not-started lobby (full refunds); host kicks guest before start.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
      mode: z.enum(["leave", "cancel", "kick"]).default("leave"),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error };
      const row = await hookRowById(db, args.game_id);
      if (!row) return { ok: false, error: "Lobby မတွေ့ပါ" };
      if (row.status === "live") return { ok: false, error: "ပွဲ စပြီးသားမို့ ထွက်လို့ မရပါ — ဆက်ဆော့ပါ / ပြိုင်ဘက် မရှိရင် forfeit တောင်းပါ" };
      if (row.status !== "open" && row.status !== "full")
        return { ok: false, error: "ဒီ lobby ပြီးသွားပါပြီ" };
      if (args.mode === "kick") {
        if (row.hostId !== p.id) return { ok: false, error: "Host ပဲ kick လုပ်နိုင်ပါတယ်" };
        if (!row.guestId) return { ok: false, error: "Kick ရမယ့်သူ မရှိပါ" };
        const guestId = row.guestId;
        const claimed = await db.update(schema.hookGames).set({
          guestId: null, status: "open", updatedAt: new Date(),
          version: sql`${schema.hookGames.version} + 1`,
        }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "full"), eq(schema.hookGames.guestId, guestId)))
          .returning({ id: schema.hookGames.id });
        if (claimed.length === 0) return { ok: false, error: "Kick မရပါ — အခြေအနေ ပြောင်းသွားပါပြီ" };
        await hookRefundStake(db, guestId, row.stake, row.id, `Hook Duel lobby #${row.id} kicked — stake refunded`);
        await notify(db, { playerId: guestId, type: "hook", title: "🪝 Hook Duel lobby မှ ထုတ်ခံရပါတယ်", body: `Stake ${row.stake} coins ပြန်ရပါပြီ။`, matchId: null });
        ctx.invalidateQueries();
        return { ok: true, error: "" };
      }
      if (args.mode === "cancel") {
        if (row.hostId !== p.id) return { ok: false, error: "Host ပဲ lobby ဖျက်နိုင်ပါတယ်" };
        const done = await hookCancelLobby(db, row, "host_cancel");
        ctx.invalidateQueries();
        return done ? { ok: true, error: "" } : { ok: false, error: "ဖျက်မရပါ — အခြေအနေ ပြောင်းသွားပါပြီ" };
      }
      // leave: guest only (host uses cancel).
      if (row.guestId !== p.id) return { ok: false, error: "ဒီ lobby မှာ သင် မပါဝင်ပါ" };
      const claimed = await db.update(schema.hookGames).set({
        guestId: null, status: "open", updatedAt: new Date(),
        version: sql`${schema.hookGames.version} + 1`,
      }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "full"), eq(schema.hookGames.guestId, p.id)))
        .returning({ id: schema.hookGames.id });
      if (claimed.length === 0) return { ok: false, error: "ထွက်မရပါ — အခြေအနေ ပြောင်းသွားပါပြီ" };
      await hookRefundStake(db, p.id, row.stake, row.id, `Hook Duel lobby #${row.id} left — stake refunded`);
      ctx.invalidateQueries();
      return { ok: true, error: "" };
    },
  }),

  hookStart: defineAction({
    description: "Hook Duel: host starts a full lobby.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null };
      const row = await hookRowById(db, args.game_id);
      if (!row) return { ok: false, error: "Lobby မတွေ့ပါ", game: null };
      if (row.hostId !== p.id) return { ok: false, error: "Host ပဲ စတင်နိုင်ပါတယ်", game: null };
      if (row.status !== "full" || !row.guestId)
        return { ok: false, error: "ပြိုင်ဘက် မဝင်သေးပါ", game: null };
      const now = Date.now();
      const claimed = await db.update(schema.hookGames).set({
        status: "live", startedAt: new Date(now), updatedAt: new Date(now),
        state: JSON.stringify(hookDefaultState(now)),
        version: sql`${schema.hookGames.version} + 1`,
      }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "full")))
        .returning({ id: schema.hookGames.id });
      if (claimed.length === 0) return { ok: false, error: "စတင်မရပါ — အခြေအနေ ပြောင်းသွားပါပြီ", game: null };
      ctx.invalidateQueries();
      const fresh = await hookRowById(db, row.id);
      return { ok: true, error: "", game: fresh ? await hookOutFull(db, fresh) : null };
    },
  }),

  hookGet: defineAction({
    description: "Hook Duel: poll my game state (participants only); resolves timed phases.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable(), server_now: z.number() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null, server_now: Date.now() };
      let row = await hookRowById(db, args.game_id);
      if (!row) return { ok: false, error: "ပွဲ မတွေ့ပါ", game: null, server_now: Date.now() };
      if (!hookSideOf(row, p.id)) return { ok: false, error: "ဒီပွဲမှာ သင် မပါဝင်ပါ", game: null, server_now: Date.now() };
      row = await hookResolve(db, row);
      return { ok: true, error: "", game: await hookOutFull(db, row), server_now: Date.now() };
    },
  }),

  hookMove: defineAction({
    description: "Hook Duel: report my bank position Y (0..1), throttled server-side.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
      y: z.number().min(0).max(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error };
      let row = await hookRowById(db, args.game_id);
      if (!row || row.status !== "live") return { ok: false, error: "ပွဲ မစသေးပါ" };
      const side = hookSideOf(row, p.id);
      if (!side) return { ok: false, error: "ဒီပွဲမှာ သင် မပါဝင်ပါ" };
      row = await hookResolve(db, row);
      if (row.status !== "live") return { ok: false, error: "ပွဲ ပြီးသွားပါပြီ" };
      const now = Date.now();
      const st = hookParseState(row.state);
      const lastMove = side === "host" ? st.lastMoveHost : st.lastMoveGuest;
      if (now - lastMove < 120) return { ok: true, error: "" }; // throttle, not an error
      const y = Math.min(0.88, Math.max(0.12, args.y));
      if (side === "host") { st.hostY = y; st.hostSeen = now; st.lastMoveHost = now; }
      else { st.guestY = y; st.guestSeen = now; st.lastMoveGuest = now; }
      // Batch 56: the VICTIM moving into the flying hook's rope
      // latches immediately (same version-guarded write below). The
      // thrower moving near their own rope never latches.
      if (st.phase === "hook_flying" && st.hookBy && side !== st.hookBy
        && hookRopeTouchesVictim(st, now)) {
        hookLatchNow(st, now);
      }
      st.seq += 1;
      await db.update(schema.hookGames).set({
        state: JSON.stringify(st), updatedAt: new Date(now),
        version: sql`${schema.hookGames.version} + 1`,
      }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live"), eq(schema.hookGames.version, row.version)));
      return { ok: true, error: "" };
    },
  }),

  hookThrow: defineAction({
    description: "Hook Duel: throw hook with angle+power; server computes target and hit.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
      angle: z.number().min(-3.2).max(3.2),
      power: z.number().min(0).max(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null };
      let row = await hookRowById(db, args.game_id);
      if (!row || row.status !== "live") return { ok: false, error: "ပွဲ မစသေးပါ", game: null };
      const side = hookSideOf(row, p.id);
      if (!side) return { ok: false, error: "ဒီပွဲမှာ သင် မပါဝင်ပါ", game: null };
      row = await hookResolve(db, row);
      if (row.status !== "live") return { ok: false, error: "ပွဲ ပြီးသွားပါပြီ", game: await hookOutFull(db, row) };
      const now = Date.now();
      const st = hookParseState(row.state);
      if (st.phase !== "aim") return { ok: false, error: "အခု ပစ်လို့ မရသေးပါ", game: await hookOutFull(db, row) };
      const cd = side === "host" ? st.cdHost : st.cdGuest;
      if (now < cd) return { ok: false, error: "Cooldown စောင့်ပါ", game: await hookOutFull(db, row) };
      // Direction must point across the river toward the other bank.
      const dirX = Math.cos(args.angle);
      if (side === "host" && dirX < 0.25) return { ok: false, error: "မြစ်ဘက်ကို ချိန်ပစ်ပါ", game: null };
      if (side === "guest" && dirX > -0.25) return { ok: false, error: "မြစ်ဘက်ကို ချိန်ပစ်ပါ", game: null };
      const fromX = side === "host" ? HOOK_HOST_X : HOOK_GUEST_X;
      const fromY = side === "host" ? st.hostY : st.guestY;
      const range = 0.35 + args.power * 0.55;
      st.phase = "hook_flying"; st.hookBy = side;
      st.hookX = fromX; st.hookY = fromY;
      st.hookTx = fromX + dirX * range;
      st.hookTy = Math.min(0.95, Math.max(0.05, fromY + Math.sin(args.angle) * range * 1.6));
      st.hookAt = now;
      st.resolveAt = now + Math.round(450 + range * 700);
      if (side === "host") st.hostSeen = now; else st.guestSeen = now;
      st.msg = ""; st.seq += 1;
      const upd = await db.update(schema.hookGames).set({
        state: JSON.stringify(st), updatedAt: new Date(now),
        version: sql`${schema.hookGames.version} + 1`,
      }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live"), eq(schema.hookGames.version, row.version)))
        .returning({ id: schema.hookGames.id });
      const fresh = await hookRowById(db, row.id);
      if (upd.length === 0)
        return { ok: false, error: "အခြေအနေ ပြောင်းသွားလို့ ပစ်တာ မဝင်ပါ — ပြန်ပစ်ပါ", game: fresh ? await hookOutFull(db, fresh) : null };
      return { ok: true, error: "", game: fresh ? await hookOutFull(db, fresh) : null };
    },
  }),

  hookTap: defineAction({
    description: "Hook Duel: tug-of-war tap (pull / escape), interval-limited server-side.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null };
      let row = await hookRowById(db, args.game_id);
      if (!row || row.status !== "live") return { ok: false, error: "ပွဲ မစသေးပါ", game: null };
      const side = hookSideOf(row, p.id);
      if (!side) return { ok: false, error: "ဒီပွဲမှာ သင် မပါဝင်ပါ", game: null };
      row = await hookResolve(db, row);
      if (row.status !== "live") return { ok: false, error: "ပွဲ ပြီးသွားပါပြီ", game: await hookOutFull(db, row) };
      const now = Date.now();
      const st = hookParseState(row.state);
      if (st.phase !== "tug") return { ok: true, error: "", game: await hookOutFull(db, row) };
      const lastTap = side === "host" ? st.lastTapHost : st.lastTapGuest;
      if (now - lastTap < 90) return { ok: true, error: "", game: await hookOutFull(db, row) };
      if (side === "host") { st.lastTapHost = now; st.hostSeen = now; }
      else { st.lastTapGuest = now; st.guestSeen = now; }
      st.tugMeter += side === st.tugBy ? 1 : -1;
      st.seq += 1;
      let hostScore = row.hostScore;
      let guestScore = row.guestScore;
      if (st.tugMeter >= 12 || st.tugMeter <= -12) {
        if (st.tugMeter >= 12) {
          if (st.tugBy === "host") hostScore += 1; else guestScore += 1;
          st.msg = "မြစ်ထဲ ဆွဲချလိုက်ပြီ! 💦";
        } else st.msg = "လွတ်သွားပြီ!";
        st.phase = "round_end"; st.phaseEndsAt = now + 2200;
        st.hookBy = ""; st.tugBy = ""; st.tugMeter = 0;
      }
      const upd = await db.update(schema.hookGames).set({
        hostScore, guestScore, state: JSON.stringify(st), updatedAt: new Date(now),
        version: sql`${schema.hookGames.version} + 1`,
      }).where(and(eq(schema.hookGames.id, row.id), eq(schema.hookGames.status, "live"), eq(schema.hookGames.version, row.version)))
        .returning({ id: schema.hookGames.id });
      const fresh = await hookRowById(db, row.id);
      if (upd.length === 0)
        return { ok: false, error: "နှိပ်တာ မဝင်ပါ — ဆက်နှိပ်ပါ", game: fresh ? await hookOutFull(db, fresh) : null };
      return { ok: true, error: "", game: fresh ? await hookOutFull(db, fresh) : null };
    },
  }),

  hookForfeit: defineAction({
    description: "Hook Duel: claim win when opponent inactive 60s+ in a live game.",
    request: z.object({
      player_id: z.number(),
      session_token: z.string().default(""),
      game_id: z.number().int().min(1),
    }),
    response: z.object({ ok: z.boolean(), error: z.string(), game: hookGameShape.nullable() }),
    async handler(ctx, args) {
      const db = ctx.db<typeof schema>();
      const { p, error } = await hookActor(db, args.player_id, args.session_token);
      if (!p) return { ok: false, error, game: null };
      const row = await hookRowById(db, args.game_id);
      if (!row || row.status !== "live" || !row.guestId)
        return { ok: false, error: "ပွဲ မစသေးပါ", game: null };
      const side = hookSideOf(row, p.id);
      if (!side) return { ok: false, error: "ဒီပွဲမှာ သင် မပါဝင်ပါ", game: null };
      const st = hookParseState(row.state);
      const oppSeen = side === "host" ? st.guestSeen : st.hostSeen;
      if (Date.now() - oppSeen < 60 * 1000)
        return { ok: false, error: "ပြိုင်ဘက် မရှိတာ 60 စက္ကန့် မပြည့်သေးပါ", game: await hookOutFull(db, row) };
      const done = await hookSettle(db, row, p.id, "forfeit_inactive");
      const fresh = await hookRowById(db, row.id);
      ctx.invalidateQueries();
      return { ok: done, error: done ? "" : "အခြေအနေ ပြောင်းသွားပါပြီ", game: fresh ? await hookOutFull(db, fresh) : null };
    },
  }),

} satisfies ActionsModule;
