import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

const ts = (name: string) =>
  integer(name, { mode: "timestamp_ms" })
    .notNull()
    .$defaultFn(() => new Date());

export const players = sqliteTable("players", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  mlbbId: text("mlbb_id").notNull().default(""),
  serverId: text("server_id").notNull().default(""),
  gameName: text("game_name").notNull().default(""),
  /** Batch 14: 1 when gameName was adopted from a successful IGN lookup
   *  (authoritative — the looked-up in-game name wins over manual edits
   *  until the MLBB ID pair changes). */
  gameNameLocked: integer("game_name_locked").notNull().default(0),
  rank: text("rank").notNull().default("Epic"),
  avatarColor: text("avatar_color").notNull().default("#7c3aed"),
  avatarBlobKey: text("avatar_blob_key").notNull().default(""),
  role: text("role", {
    enum: ["player", "owner", "admin", "moderator", "support"],
  })
    .notNull()
    .default("player"),
  status: text("status", {
    enum: ["active", "warned", "temp_banned", "perm_banned"],
  })
    .notNull()
    .default("active"),
  balance: integer("balance").notNull().default(0),
  lockedCoins: integer("locked_coins").notNull().default(0),
  /** Batch 28: coins frozen out of the spendable balance while a
   *  match-linked report case against this player is under review.
   *  Moved balance -> held by placeReportHold; leaves only through
   *  resolvePairHold (release back to balance, or transfer to the
   *  first upheld case's reporter). Held coins are never spendable. */
  heldCoins: integer("held_coins").notNull().default(0),
  /** Batch 47: per-player minimum balance (coins) that must remain in
   *  the account after a withdrawal — set by Owner/Admin via
   *  setPlayerMinKeep. NULL = no override, the global
   *  withdraw_min_coins setting applies. 0 = the player may drain the
   *  account fully. Enforced server-side in requestWithdraw. */
  minKeepBalance: integer("min_keep_balance"),
  /** Feature batch (2026-11-30): Cashback Points balance. Earned as a
   *  share of the platform fee on settled matches; spendable 1:1 with
   *  coins on diamond packages and tournament entry fees ONLY — never
   *  withdrawable, transferable, or convertible back to coins. Every
   *  movement is mirrored in points_transactions. */
  points: integer("points").notNull().default(0),
  wins: integer("wins").notNull().default(0),
  losses: integer("losses").notNull().default(0),
  winStreak: integer("win_streak").notNull().default(0),
  bestStreak: integer("best_streak").notNull().default(0),
  reputation: integer("reputation").notNull().default(100),
  badges: text("badges").notNull().default(""),
  referralCode: text("referral_code").notNull().default(""),
  referredById: integer("referred_by_id"),
  googleSub: text("google_sub").notNull().default(""),
  email: text("email").notNull().default(""),
  /** Batch 51: LEGACY columns, kept but permanently empty — TOTP /
   *  Authenticator was removed entirely (owner: "လုံးဝ ဖြုတ် — PIN ပဲ
   *  သုံး"). Migration 0036 cleared every stored value; no code path
   *  writes or reads them as a factor anymore. Do not drop the
   *  columns (old backups still carry them). */
  totpSecret: text("totp_secret").notNull().default(""),
  totpEnabled: integer("totp_enabled").notNull().default(0),
  /** Batch 50/51: the acting admin's memorized 6-digit PIN — the ONLY
   *  second factor — stored ONLY as a salted PBKDF2 hash
   *  ("pbkdf2$<iterations>$<salt>$<hash>", base64 parts) — never
   *  plaintext, never reversible, never returned to any client, never
   *  logged, redacted in backup exports. "" = no PIN set (checkAdmin2fa
   *  then BLOCKS sensitive actions until a PIN is set). Set via
   *  adminPinAction with the security confirmation only; changed with
   *  confirmation + the current PIN. No self-service reset. */
  adminPinHash: text("admin_pin_hash").notNull().default(""),
  suspicious: integer("suspicious").notNull().default(0),
  suspiciousReason: text("suspicious_reason").notNull().default(""),
  /** Batch 33: 1 when a lookup confirmed the MLBB ID + Server ID pair
   *  exists (verified at signup, re-verified by the admin audit, or
   *  fixed via Profile edit). 0 = never verified / lookup unavailable. */
  mlbbVerified: integer("mlbb_verified").notNull().default(0),
  mlbbVerifiedAt: integer("mlbb_verified_at", { mode: "timestamp_ms" }),
  /** Batch 33: when the account was first flagged unverified by an
   *  admin audit — the start of the 2-day grace period. NULL = never
   *  flagged (the flag clock is never reset by a re-audit). */
  mlbbFlaggedAt: integer("mlbb_flagged_at", { mode: "timestamp_ms" }),
  /** Batch 33: client IP at registration ("" when unavailable — the
   *  managed runtime does not always provide one). */
  registerIp: text("register_ip").notNull().default(""),
  /** Batch 36: 1 once the player has answered "ဖတ်ပြီးပြီ" (already
   *  read) on the room-creation rules prompt. The prompt replaces the
   *  full rules at lobby creation; once set, neither the prompt nor
   *  the rules are shown at creation again for this player, and
   *  createChallenge requires it. */
  rulesAck: integer("rules_ack").notNull().default(0),
  /** Batch 43: when the Gmail-link warning was FIRST shown to this
   *  account — stamped by getBootstrap the first time an unlinked
   *  account loads the app (login landing / Home), never reset. NULL =
   *  never warned. An unlinked account whose warning is 7+ days old is
   *  GATED: it sees only the Gmail-link screen and its data actions
   *  reject until it links Google (googleLogin link mode /
   *  completeGoogleProfile), which lifts the gate immediately with no
   *  data lost. Accounts are NEVER auto-deleted over this. */
  gmailWarnAt: integer("gmail_warn_at", { mode: "timestamp_ms" }),
  lastSeenAt: ts("last_seen_at"),
  createdAt: ts("created_at"),
});

/** Batch 14: a Google sign-in that verified but has no player yet.
 *  googleLogin stores the verified Google identity here (keyed by the
 *  sha256 of a one-time token handed to the client) instead of creating
 *  a player; completeGoogleProfile consumes the row once the profile
 *  form (MLBB ID + Server ID) is submitted. Times are ms epoch. */
export const googlePending = sqliteTable("google_pending", {
  tokenHash: text("token_hash").primaryKey(),
  googleSub: text("google_sub").notNull().default(""),
  email: text("email").notNull().default(""),
  name: text("name").notNull().default(""),
  createdAt: integer("created_at").notNull(),
  expiresAt: integer("expires_at").notNull(),
});

export const staffGrants = sqliteTable("staff_grants", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  email: text("email").notNull().default(""),
  role: text("role", { enum: ["admin", "moderator", "support"] }).notNull().default("support"),
  grantedBy: text("granted_by").notNull().default(""),
  createdAt: ts("created_at"),
  updatedAt: ts("updated_at"),
});

export const settings = sqliteTable("settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull().default(""),
});

export const challenges = sqliteTable("challenges", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  creatorId: integer("creator_id").notNull(),
  /** Batch 13 Add.3 (Item 10): friend-directed 1v1 challenge target.
   *  NULL = public challenge (today's behavior for every existing row);
   *  when set, ONLY that player may accept it and the challenge is
   *  visible on the board only to its creator and its invitee. */
  invitedPlayerId: integer("invited_player_id"),
  arena: text("arena", { enum: ["1v1", "classic", "brawl"] }).notNull(),
  teamSize: integer("team_size").notNull().default(1),
  heroRule: text("hero_rule").notNull().default("open"),
  rankRestriction: text("rank_restriction").notNull().default(""),
  customRules: text("custom_rules").notNull().default(""),
  bannedHeroes: text("banned_heroes").notNull().default(""),
  stake: integer("stake").notNull(),
  status: text("status", { enum: ["open", "matched", "cancelled"] })
    .notNull()
    .default("open"),
  createdAt: ts("created_at"),
});

export const matches = sqliteTable("matches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull(),
  challengeId: integer("challenge_id").notNull(),
  playerAId: integer("player_a_id").notNull(),
  playerBId: integer("player_b_id").notNull(),
  arena: text("arena").notNull(),
  teamSize: integer("team_size").notNull().default(1),
  heroRule: text("hero_rule").notNull().default("open"),
  customRules: text("custom_rules").notNull().default(""),
  stake: integer("stake").notNull(),
  feeAmount: integer("fee_amount").notNull().default(0),
  feeLabel: text("fee_label").notNull().default(""),
  /** Feature batch (2026-11-30): per-player VIP fee breakdown stamped
   *  at accept time — JSON [{player_id, stake, rate, fee}] so Admin can
   *  audit exactly how the match's total fee was composed. "" on
   *  matches stamped before this batch (and on fixed-fee matches). */
  feeBreakdown: text("fee_breakdown").notNull().default(""),
  status: text("status", {
    enum: [
      "ready_check",
      "live",
      "result_pending",
      "completed",
      "disputed",
      "cancelled",
    ],
  })
    .notNull()
    .default("ready_check"),
  aReady: integer("a_ready").notNull().default(0),
  bReady: integer("b_ready").notNull().default(0),
  readyDeadline: integer("ready_deadline", { mode: "timestamp_ms" }).notNull(),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  aResult: text("a_result").notNull().default(""),
  bResult: text("b_result").notNull().default(""),
  firstResultAt: integer("first_result_at", { mode: "timestamp_ms" }),
  aHero: text("a_hero").notNull().default(""),
  bHero: text("b_hero").notNull().default(""),
  bannedHeroes: text("banned_heroes").notNull().default(""),
  referralPercentX100: integer("referral_percent_x100").notNull().default(100),
  readyWarned: integer("ready_warned").notNull().default(0),
  aEvidence: text("a_evidence").notNull().default(""),
  bEvidence: text("b_evidence").notNull().default(""),
  /** Batch 27 (Job 6): stamped the first time ANY participant becomes
   *  ready in a ready_check match; starts the forfeit countdown
   *  (first_ready_at + ready_timeout_min). Never cleared by unready. */
  firstReadyAt: integer("first_ready_at", { mode: "timestamp_ms" }),
  /** Batch 27 (Job 6): "" for ordinary finishes; "forfeit_ready" when the
   *  ready-countdown sweep settled the match for the ready side. */
  finishReason: text("finish_reason").notNull().default(""),
  winnerId: integer("winner_id"),
  createdAt: ts("created_at"),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});

/** Batch 8 TEAM PAYOUT MODEL: frozen per-member snapshot of a team match
 *  (team_size ≥ 2), written at acceptChallenge from both leaders' qualifying
 *  team rosters. Every participant locks their own stake; settlement pays
 *  each winning-side participant an equal share of (pot − fee). A match with
 *  NO participant rows is a 1v1 match or a pre-Batch-8 in-flight match and
 *  keeps the old two-player semantics exactly. */
export const matchParticipants = sqliteTable("match_participants", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  matchId: integer("match_id").notNull(),
  playerId: integer("player_id").notNull(),
  side: text("side", { enum: ["A", "B"] }).notNull(),
  stake: integer("stake").notNull().default(0),
  // The participant's own ready state for the start gate — synced from the
  // Team-section ready flag by teamMemberAction and seeded at accept from
  // the roster's ready flags. Leaders are additionally covered by the
  // match's own a_ready / b_ready room-Ready flow.
  ready: integer("ready").notNull().default(0),
  state: text("state", {
    enum: ["locked", "paid", "lost", "refunded", "kicked"],
  })
    .notNull()
    .default("locked"),
  payoutAmount: integer("payout_amount").notNull().default(0),
  createdAt: ts("created_at"),
});

export const chatMessages = sqliteTable("chat_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  matchId: integer("match_id").notNull(),
  senderId: integer("sender_id").notNull(),
  senderName: text("sender_name").notNull().default(""),
  text: text("text").notNull(),
  createdAt: ts("created_at"),
});

/** Batch 12 FRIEND CHAT: 1:1 direct messages between friends. A row is a
 *  single message from senderId to recipientId; a conversation is the
 *  unordered pair (both directions). The match-room chat (chat_messages)
 *  is a separate table and stays untouched. */
export const dmMessages = sqliteTable("dm_messages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  senderId: integer("sender_id").notNull(),
  recipientId: integer("recipient_id").notNull(),
  text: text("text").notNull(),
  createdAt: ts("created_at"),
});

/** Batch 12: per-conversation last-read marker — one row per
 *  (player, partner) pair; unread = partner's messages with id greater
 *  than lastReadMessageId. */
export const dmReads = sqliteTable("dm_reads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  partnerId: integer("partner_id").notNull(),
  lastReadMessageId: integer("last_read_message_id").notNull().default(0),
  createdAt: ts("created_at"),
});

export const transactions = sqliteTable("transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull(),
  playerId: integer("player_id"),
  type: text("type").notNull(),
  amount: integer("amount").notNull(),
  balanceAfter: integer("balance_after"),
  note: text("note").notNull().default(""),
  matchId: integer("match_id"),
  createdAt: ts("created_at"),
});

/** Feature batch (2026-11-30): the Cashback Points ledger — mirrors
 *  `transactions` (coin ledger) so every point movement is auditable:
 *  cashback credits at settlement, diamond / tournament spends, admin
 *  adjustments. amount is signed; balanceAfter is the points balance. */
export const pointsTransactions = sqliteTable("points_transactions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull(),
  playerId: integer("player_id"),
  type: text("type").notNull(),
  amount: integer("amount").notNull(),
  balanceAfter: integer("balance_after"),
  note: text("note").notNull().default(""),
  matchId: integer("match_id"),
  createdAt: ts("created_at"),
});

/** Feature batch (2026-11-30): one row per strike. A strike is ACTIVE
 *  while expiresAt > now; expiry spacing (each new strike expires 15
 *  days after the latest still-active strike's expiry) makes exactly
 *  one strike decay per 15 days, oldest first. 3 active strikes =
 *  automatic permanent ban + balance forfeiture. */
export const playerStrikes = sqliteTable("player_strikes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  source: text("source").notNull().default(""),
  note: text("note").notNull().default(""),
  createdAt: ts("created_at"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

/** Feature batch (2026-11-30): a dispute filed from the match-room
 *  result flow. evidenceKeys is a JSON array of blob keys (1–10
 *  screenshots, each validated by validateImage). Normal results keep
 *  the single matches.aEvidence/bEvidence columns; this table is only
 *  for result-flow dispute filings. */
export const matchDisputes = sqliteTable("match_disputes", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  matchId: integer("match_id").notNull(),
  filerId: integer("filer_id").notNull(),
  side: text("side").notNull().default(""),
  evidenceKeys: text("evidence_keys").notNull().default("[]"),
  /** Batch 40: the filer's stated reason — REQUIRED on every filing
   *  (the anti-accidental-tap rule agreed with the owner when the
   *  result-step Dispute button was restored). "" only on filings
   *  made before this column existed. */
  reason: text("reason").notNull().default(""),
  createdAt: ts("created_at"),
});

export const notifications = sqliteTable("notifications", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id"),
  type: text("type").notNull().default("info"),
  title: text("title").notNull(),
  body: text("body").notNull().default(""),
  matchId: integer("match_id"),
  challengeId: integer("challenge_id"),
  isRead: integer("is_read").notNull().default(0),
  createdAt: ts("created_at"),
});

export const teams = sqliteTable("teams", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#0ea5e9"),
  logoBlobKey: text("logo_blob_key").notNull().default(""),
  leaderId: integer("leader_id").notNull(),
  wins: integer("wins").notNull().default(0),
  createdAt: ts("created_at"),
});

export const teamMembers = sqliteTable("team_members", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  teamId: integer("team_id").notNull(),
  playerId: integer("player_id").notNull(),
  ready: integer("ready").notNull().default(0),
  createdAt: ts("created_at"),
});

export const tournaments = sqliteTable("tournaments", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull(),
  prize: integer("prize").notNull().default(0),
  rules: text("rules").notNull().default(""),
  teamSize: integer("team_size").notNull().default(5),
  entryType: text("entry_type", { enum: ["solo", "team"] })
    .notNull()
    .default("solo"),
  startsAt: integer("starts_at", { mode: "timestamp_ms" }).notNull(),
  status: text("status", { enum: ["registration", "live", "completed"] })
    .notNull()
    .default("registration"),
  bannerIdx: integer("banner_idx").notNull().default(0),
  /** Feature batch (2026-11-30): entry fee in coins (0 = free, the
   *  historical behaviour). registerTournament charges it in coins or
   *  Points (1 Point = 1 coin) when > 0. */
  entryFeeCoins: integer("entry_fee_coins").notNull().default(0),
  champion: text("champion").notNull().default(""),
  createdAt: ts("created_at"),
});

export const tournamentEntries = sqliteTable("tournament_entries", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tournamentId: integer("tournament_id").notNull(),
  entrantName: text("entrant_name").notNull(),
  playerId: integer("player_id"),
  /** Feature batch (2026-11-30): how this entry was paid — "free"
   *  (fee 0), "coins" or "points" — and the amount charged, for audit. */
  paymentType: text("payment_type").notNull().default("free"),
  paidAmount: integer("paid_amount").notNull().default(0),
  createdAt: ts("created_at"),
});

export const bracketMatches = sqliteTable("bracket_matches", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  tournamentId: integer("tournament_id").notNull(),
  round: integer("round").notNull().default(1),
  labelA: text("label_a").notNull().default("TBD"),
  labelB: text("label_b").notNull().default("TBD"),
  winner: text("winner").notNull().default(""),
  createdAt: ts("created_at"),
});

export const referralCommissions = sqliteTable("referral_commissions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  referrerId: integer("referrer_id").notNull(),
  referredId: integer("referred_id").notNull(),
  matchId: integer("match_id").notNull(),
  feeAmount: integer("fee_amount").notNull(),
  percent: integer("percent_x100").notNull().default(100),
  commission: integer("commission").notNull(),
  status: text("status", { enum: ["pending", "completed", "cancelled"] })
    .notNull()
    .default("pending"),
  createdAt: ts("created_at"),
});

export const reports = sqliteTable("reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  caseCode: text("case_code").notNull(),
  /** Batch 27 (Job 7): the completed match this case is about, when filed
   *  from a match-history detail. NULL for ordinary player reports. The
   *  retention sweep keeps a completed match while any of its cases is
   *  still open/reviewing. */
  matchId: integer("match_id"),
  /** Batch 28: the reported player's id for match-linked cases,
   *  derived server-side at createReport (opposing side's leader).
   *  NULL for ordinary reports, which only carry a target NAME. */
  targetId: integer("target_id"),
  /** Part D (D1): blob key of the optional screenshot the reporter
   *  attached at creation time (validated like match evidence).
   *  Staff-only — resolved to a URL only inside listReports; never
   *  exposed in any player-facing response. NULL when none attached. */
  screenshotKey: text("screenshot_key"),
  reporterId: integer("reporter_id"),
  reporterName: text("reporter_name").notNull().default(""),
  targetName: text("target_name").notNull(),
  reason: text("reason").notNull(),
  detail: text("detail").notNull().default(""),
  status: text("status", { enum: ["open", "reviewing", "resolved"] })
    .notNull()
    .default("open"),
  actionTaken: text("action_taken").notNull().default(""),
  createdAt: ts("created_at"),
});

/** Batch 28: ONE hold per (match, reported player) pair. Created by the
 *  first match-linked report on that pair (INSERT OR IGNORE on the
 *  unique (match_id, player_id) index); later reports on the same pair
 *  reuse it and never move money again. receivedAmount is what the
 *  player won from the match (settlement payout); heldAmount is what
 *  was actually frozen out of their spendable balance (<= received,
 *  capped by the balance at hold time). The hold resolves exactly once
 *  when the pair's last open/reviewing case closes: transferred to the
 *  FIRST upheld case's reporter (first_upheld_*) or released back. */
export const reportHolds = sqliteTable("report_holds", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  matchId: integer("match_id").notNull(),
  playerId: integer("player_id").notNull(),
  receivedAmount: integer("received_amount").notNull().default(0),
  heldAmount: integer("held_amount").notNull().default(0),
  status: text("status", { enum: ["active", "resolved"] })
    .notNull()
    .default("active"),
  resolution: text("resolution").notNull().default(""),
  resolvedToId: integer("resolved_to_id"),
  firstUpheldCaseId: integer("first_upheld_case_id"),
  firstUpheldReporterId: integer("first_upheld_reporter_id"),
  createdAt: ts("created_at"),
  resolvedAt: integer("resolved_at", { mode: "timestamp_ms" }),
});

export const tickets = sqliteTable("tickets", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id"),
  name: text("name").notNull().default(""),
  topic: text("topic").notNull(),
  message: text("message").notNull(),
  status: text("status", { enum: ["open", "answered", "closed"] })
    .notNull()
    .default("open"),
  reply: text("reply").notNull().default(""),
  createdAt: ts("created_at"),
});

export const savedRules = sqliteTable("saved_rules", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  name: text("name").notNull(),
  arena: text("arena").notNull().default("classic"),
  teamSize: integer("team_size").notNull().default(1),
  heroRule: text("hero_rule").notNull().default("open"),
  customRules: text("custom_rules").notNull().default(""),
  createdAt: ts("created_at"),
});

export const friends = sqliteTable("friends", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  friendId: integer("friend_id").notNull(),
  createdAt: ts("created_at"),
});

export const activityLog = sqliteTable("activity_log", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  actor: text("actor").notNull().default("admin"),
  action: text("action").notNull(),
  createdAt: ts("created_at"),
});

export const voiceSignals = sqliteTable("voice_signals", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  matchId: integer("match_id").notNull(),
  fromPlayerId: integer("from_player_id").notNull(),
  toPlayerId: integer("to_player_id").notNull(),
  kind: text("kind").notNull(), // offer | answer | ice | bye
  payload: text("payload").notNull().default(""),
  createdAt: ts("created_at"),
});

export const termsVersions = sqliteTable("terms_versions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  kind: text("kind").notNull().default("terms"), // terms | rules
  version: text("version").notNull(),
  content: text("content").notNull().default(""),
  actor: text("actor").notNull().default("admin"),
  createdAt: ts("created_at"),
});

export const rateEvents = sqliteTable("rate_events", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  key: text("key").notNull(),
  createdAt: ts("created_at"),
});

export const sessions = sqliteTable("sessions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  token: text("token").notNull(),
  playerId: integer("player_id").notNull(),
  createdAt: ts("created_at"),
  expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
});

export const purchaseRequests = sqliteTable("purchase_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  coins: integer("coins").notNull(),
  label: text("label").notNull().default(""),
  senderName: text("sender_name").notNull().default(""),
  status: text("status", { enum: ["pending", "approved", "rejected", "expired"] })
    .notNull()
    .default("pending"),
  decidedBy: text("decided_by").notNull().default(""),
  txnCode: text("txn_code").notNull().default(""),
  proofBlobKey: text("proof_blob_key").notNull().default(""),
  proofHash: text("proof_hash").notNull().default(""),
  rejectReason: text("reject_reason").notNull().default(""),
  createdAt: ts("created_at"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
});

export const withdrawRequests = sqliteTable("withdraw_requests", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  coins: integer("coins").notNull(),
  rateKyat: integer("rate_kyat").notNull().default(0),
  grossKyat: integer("gross_kyat").notNull().default(0),
  feePercent: integer("fee_percent").notNull().default(0),
  feeKyat: integer("fee_kyat").notNull().default(0),
  netKyat: integer("net_kyat").notNull().default(0),
  method: text("method", { enum: ["kpay", "wave"] }).notNull().default("kpay"),
  payoutPhone: text("payout_phone").notNull().default(""),
  payoutAccountName: text("payout_account_name").notNull().default(""),
  status: text("status", { enum: ["pending", "paid", "rejected", "expired"] })
    .notNull()
    .default("pending"),
  reason: text("reason").notNull().default(""),
  txnCode: text("txn_code").notNull().default(""),
  decidedBy: text("decided_by").notNull().default(""),
  createdAt: ts("created_at"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
});

export const diamondPackages = sqliteTable("diamond_packages", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  name: text("name").notNull().default(""),
  diamonds: integer("diamonds").notNull().default(0),
  bonusText: text("bonus_text").notNull().default(""),
  priceCoins: integer("price_coins").notNull().default(0),
  enabled: integer("enabled").notNull().default(1),
  sort: integer("sort").notNull().default(0),
  createdAt: ts("created_at"),
});

export const diamondOrders = sqliteTable("diamond_orders", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  packageId: integer("package_id").notNull().default(0),
  packageName: text("package_name").notNull().default(""),
  diamonds: integer("diamonds").notNull().default(0),
  priceCoins: integer("price_coins").notNull().default(0),
  status: text("status", {
    enum: ["pending", "fulfilled", "rejected", "expired"],
  })
    .notNull()
    .default("pending"),
  txnCode: text("txn_code").notNull().default(""),
  /** Feature batch (2026-11-30): how the order was paid — "coins"
   *  (historical) or "points". Rejection / 24h-expiry refunds return
   *  the SAME currency that was charged. */
  paymentType: text("payment_type").notNull().default("coins"),
  rejectReason: text("reject_reason").notNull().default(""),
  decidedBy: text("decided_by").notNull().default(""),
  createdAt: ts("created_at"),
  decidedAt: integer("decided_at", { mode: "timestamp_ms" }),
});

export const notificationReads = sqliteTable("notification_reads", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  notificationId: integer("notification_id").notNull(),
  playerId: integer("player_id").notNull(),
  createdAt: ts("created_at"),
});

/** Batch 20: Web Push — the single VAPID keypair row (id = 1), generated
 *  once by the server and persisted forever. publicKey is the base64url
 *  uncompressed P-256 point (exposed via getBootstrap); privateJwk holds
 *  the private JWK and must NEVER appear in any action response, backup
 *  export, or settings payload. */
export const pushConfig = sqliteTable("push_config", {
  id: integer("id").primaryKey(),
  publicKey: text("public_key").notNull().default(""),
  privateJwk: text("private_jwk").notNull().default(""),
  createdAt: ts("created_at"),
});

/** Batch 20: Web Push subscriptions — one row per browser endpoint.
 *  An endpoint belongs to a browser; the latest signed-in player owns
 *  it (pushSubscribe upserts by endpoint and rebinds playerId). Rows
 *  are never returned by any action. */
export const pushSubscriptions = sqliteTable("push_subscriptions", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id").notNull(),
  endpoint: text("endpoint").notNull().default(""),
  p256dh: text("p256dh").notNull().default(""),
  auth: text("auth").notNull().default(""),
  userAgent: text("user_agent").notNull().default(""),
  createdAt: ts("created_at"),
});

export const backupSnapshots = sqliteTable("backup_snapshots", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  code: text("code").notNull(),
  payload: text("payload").notNull().default(""),
  sizeBytes: integer("size_bytes").notNull().default(0),
  actor: text("actor").notNull().default("admin"),
  createdAt: ts("created_at"),
});

/** Batch 39: Admin monthly summary (လချုပ်) snapshots — one row per
 *  calendar month (Asia/Yangon), keyed by the "YYYY-MM" month string.
 *  payload is the JSON summary (new-player list + counts + fee/stake
 *  totals) computed by getMonthlySummary, which upserts the row on
 *  every call (refreshing payload + updatedAt, keeping the original
 *  createdAt). createdAt is the retention clock: an entry may only be
 *  deleted once it is older than 10 days (deleteMonthlyReport
 *  enforces it server-side). */
export const monthlyReports = sqliteTable("monthly_reports", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  month: text("month").notNull().default(""),
  payload: text("payload").notNull().default("{}"),
  createdBy: text("created_by").notNull().default(""),
  createdAt: ts("created_at"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

/** Batch 33: record of permanently deleted player accounts — written
 *  by deletePlayer BEFORE the player row is removed, so the admin
 *  deleted-accounts list (name / MLBB ID / register IP / reason /
 *  deleted-by / date) survives the deletion itself. */
export const deletedAccounts = sqliteTable("deleted_accounts", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  playerId: integer("player_id"),
  name: text("name").notNull().default(""),
  mlbbId: text("mlbb_id").notNull().default(""),
  serverId: text("server_id").notNull().default(""),
  registerIp: text("register_ip").notNull().default(""),
  reason: text("reason").notNull().default(""),
  deletedBy: text("deleted_by").notNull().default(""),
  deletedAt: ts("deleted_at"),
});

/** Batch 54 (2026-12-24): Hook Duel — in-app 1v1 hook game.
 *  Stake mode ONLY in this table (free practice vs AI is client-only,
 *  no coins, no rows). One row = one lobby/match: host creates (stake
 *  locked), ONE guest joins the exact lobby clicked (stake locked,
 *  atomic claim), host starts, server resolves throws/tug/score and
 *  settles first-to-3 (pot - fee to winner). Partial unique indexes
 *  (migration 0037) enforce one active hook place per account. */
export const hookGames = sqliteTable("hook_games", {
  id: integer("id").primaryKey({ autoIncrement: true }),
  hostId: integer("host_id").notNull(),
  guestId: integer("guest_id"),
  stake: integer("stake").notNull(),
  status: text("status", {
    enum: ["open", "full", "live", "completed", "cancelled"],
  })
    .notNull()
    .default("open"),
  hostScore: integer("host_score").notNull().default(0),
  guestScore: integer("guest_score").notNull().default(0),
  winnerId: integer("winner_id"),
  feeAmount: integer("fee_amount").notNull().default(0),
  finishReason: text("finish_reason").notNull().default(""),
  /** Server-authoritative game state JSON (positions, phase, hook,
   *  tug meter, cooldowns, last-seen). Client never writes scores. */
  state: text("state").notNull().default("{}"),
  version: integer("version").notNull().default(0),
  createdAt: ts("created_at"),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull().$defaultFn(() => new Date()),
  startedAt: integer("started_at", { mode: "timestamp_ms" }),
  completedAt: integer("completed_at", { mode: "timestamp_ms" }),
});
