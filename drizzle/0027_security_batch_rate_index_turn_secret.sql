CREATE INDEX IF NOT EXISTS rate_events_key_created_idx ON rate_events (key, created_at);
--> statement-breakpoint
INSERT INTO settings (key, value)
SELECT 'turn_rest_secret', lower(hex(randomblob(32)))
WHERE NOT EXISTS (SELECT 1 FROM settings WHERE key = 'turn_rest_secret');
