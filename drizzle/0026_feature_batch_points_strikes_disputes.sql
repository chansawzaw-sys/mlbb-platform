ALTER TABLE `players` ADD COLUMN `points` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `matches` ADD COLUMN `fee_breakdown` text DEFAULT '' NOT NULL;
--> statement-breakpoint
CREATE TABLE `points_transactions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`code` text NOT NULL,
	`player_id` integer,
	`type` text NOT NULL,
	`amount` integer NOT NULL,
	`balance_after` integer,
	`note` text DEFAULT '' NOT NULL,
	`match_id` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `player_strikes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`player_id` integer NOT NULL,
	`source` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `match_disputes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`match_id` integer NOT NULL,
	`filer_id` integer NOT NULL,
	`side` text DEFAULT '' NOT NULL,
	`evidence_keys` text DEFAULT '[]' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
ALTER TABLE `tournaments` ADD COLUMN `entry_fee_coins` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `tournament_entries` ADD COLUMN `payment_type` text DEFAULT 'free' NOT NULL;
--> statement-breakpoint
ALTER TABLE `tournament_entries` ADD COLUMN `paid_amount` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `diamond_orders` ADD COLUMN `payment_type` text DEFAULT 'coins' NOT NULL;
