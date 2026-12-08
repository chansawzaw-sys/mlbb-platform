-- Batch 33 (2026-12-08): MLBB ID verification at signup + admin audit.
-- players.mlbb_verified marks a lookup-confirmed MLBB ID + Server ID
-- pair; mlbb_flagged_at is the start of the 2-day grace period (NULL =
-- not flagged); register_ip is the client IP at registration.
ALTER TABLE players ADD COLUMN mlbb_verified INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN mlbb_verified_at INTEGER;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN mlbb_flagged_at INTEGER;
--> statement-breakpoint
ALTER TABLE players ADD COLUMN register_ip TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE deleted_accounts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  player_id INTEGER,
  name TEXT,
  mlbb_id TEXT,
  server_id TEXT,
  register_ip TEXT,
  reason TEXT,
  deleted_by TEXT,
  deleted_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);
