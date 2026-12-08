-- Batch 39 (2026-12-08): Admin monthly summary (လချုပ်) snapshots.
-- One row per calendar month (Asia/Yangon), keyed by the "YYYY-MM"
-- month string. payload is the JSON summary (new players + counts +
-- fee/stake totals) computed by getMonthlySummary, which upserts this
-- row on every call (refreshing payload + updated_at, keeping the
-- original created_at). created_at is the retention clock: an entry
-- may only be deleted once it is older than 10 days
-- (deleteMonthlyReport enforces it server-side).
CREATE TABLE monthly_reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  month TEXT NOT NULL UNIQUE,
  payload TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL DEFAULT '',
  created_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (unixepoch('now') * 1000)
);
