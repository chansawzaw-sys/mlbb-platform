CREATE TABLE IF NOT EXISTS hook_games (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  host_id INTEGER NOT NULL,
  guest_id INTEGER,
  stake INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  host_score INTEGER NOT NULL DEFAULT 0,
  guest_score INTEGER NOT NULL DEFAULT 0,
  winner_id INTEGER,
  fee_amount INTEGER NOT NULL DEFAULT 0,
  finish_reason TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL DEFAULT '{}',
  version INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  started_at INTEGER,
  completed_at INTEGER
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS hook_games_status_idx ON hook_games (status, created_at);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS hook_games_host_active_uq ON hook_games (host_id) WHERE status IN ('open','full','live');
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS hook_games_guest_active_uq ON hook_games (guest_id) WHERE guest_id IS NOT NULL AND status IN ('full','live');
