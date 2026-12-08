CREATE TABLE `activity_log` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`at` text NOT NULL,
	`actor` text NOT NULL,
	`via` text NOT NULL,
	`client` text,
	`action` text NOT NULL,
	`entity` text NOT NULL,
	`entity_id` integer,
	`period` text,
	`summary` text NOT NULL,
	`data` text,
	`batch_id` text
);
--> statement-breakpoint
CREATE INDEX `activity_at_idx` ON `activity_log` (`at`);--> statement-breakpoint
CREATE INDEX `activity_batch_idx` ON `activity_log` (`batch_id`);--> statement-breakpoint
CREATE TABLE `advance` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`created_on` text NOT NULL,
	`period` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`bucket_id` integer NOT NULL,
	`reason` text NOT NULL,
	`months` integer NOT NULL,
	`status` text DEFAULT 'open' NOT NULL,
	`closed_on` text,
	`batch_id` text,
	`actor` text DEFAULT 'owner' NOT NULL,
	`via` text DEFAULT 'app' NOT NULL,
	`client` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`bucket_id`) REFERENCES `bucket`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `allocation` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`period` text NOT NULL,
	`bucket_id` integer NOT NULL,
	`goal_id` integer,
	`amount_cents` integer NOT NULL,
	`source` text NOT NULL,
	`txn_id` integer,
	`advance_id` integer,
	`note` text,
	`voided_at` text,
	`batch_id` text,
	`actor` text DEFAULT 'owner' NOT NULL,
	`via` text DEFAULT 'app' NOT NULL,
	`client` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`bucket_id`) REFERENCES `bucket`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `allocation_period_idx` ON `allocation` (`period`);--> statement-breakpoint
CREATE INDEX `allocation_batch_idx` ON `allocation` (`batch_id`);--> statement-breakpoint
CREATE INDEX `allocation_txn_idx` ON `allocation` (`txn_id`);--> statement-breakpoint
CREATE TABLE `bill` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'bill' NOT NULL,
	`payee_pattern` text,
	`amount_cents` integer NOT NULL,
	`min_cents` integer,
	`max_cents` integer,
	`every_months` integer DEFAULT 1 NOT NULL,
	`anchor_day` integer NOT NULL,
	`anchor_month` integer,
	`wallet_id` integer,
	`category_id` integer,
	`autopay` integer DEFAULT false NOT NULL,
	`url` text,
	`note` text,
	`started_on` text,
	`cancelled_on` text,
	`price_changed_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `bucket` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`key` text NOT NULL,
	`name` text NOT NULL,
	`rollover` text DEFAULT 'roll' NOT NULL,
	`sweep_to` text,
	`system` integer DEFAULT false NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `bucket_key_unique` ON `bucket` (`key`);--> statement-breakpoint
CREATE TABLE `category` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`bucket_id` integer,
	`meal_card` integer DEFAULT false NOT NULL,
	`efatura` text,
	`one_off` integer DEFAULT false NOT NULL,
	`archived_at` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`bucket_id`) REFERENCES `bucket`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `day_off` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`kind` text NOT NULL,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `day_off_date_unique` ON `day_off` (`date`);--> statement-breakpoint
CREATE TABLE `dividend` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`instrument_id` integer NOT NULL,
	`wallet_id` integer NOT NULL,
	`gross_cents` integer NOT NULL,
	`withheld_cents` integer DEFAULT 0 NOT NULL,
	`country` text,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`fx_to_eur` real DEFAULT 1 NOT NULL,
	`cash_txn_id` integer,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`instrument_id`) REFERENCES `instrument`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `doc` (
	`slug` text PRIMARY KEY NOT NULL,
	`title` text NOT NULL,
	`body` text DEFAULT '' NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_by` text
);
--> statement-breakpoint
CREATE TABLE `fx_rate` (
	`date` text NOT NULL,
	`currency` text NOT NULL,
	`rate_to_eur` real NOT NULL,
	PRIMARY KEY(`date`, `currency`)
);
--> statement-breakpoint
CREATE TABLE `goal` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text DEFAULT 'other' NOT NULL,
	`target_cents` integer NOT NULL,
	`target_date` text,
	`priority` integer DEFAULT 1 NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`vault_note` text,
	`created_on` text NOT NULL,
	`done_on` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `goal_line` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`goal_id` integer NOT NULL,
	`label` text NOT NULL,
	`planned_cents` integer NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`goal_id`) REFERENCES `goal`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `import_batch` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`wallet_id` integer NOT NULL,
	`profile_id` integer,
	`file_name` text,
	`source` text,
	`rows` integer DEFAULT 0 NOT NULL,
	`batch_id` text,
	`actor` text DEFAULT 'owner' NOT NULL,
	`via` text DEFAULT 'app' NOT NULL,
	`client` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `import_line` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`batch_id` integer NOT NULL,
	`wallet_id` integer NOT NULL,
	`date` text NOT NULL,
	`payee` text NOT NULL,
	`amount_cents` integer NOT NULL,
	`balance_cents` integer,
	`raw` text,
	`hash` text NOT NULL,
	`status` text DEFAULT 'new' NOT NULL,
	`suggested_category_id` integer,
	`match_txn_id` integer,
	`match_bill_id` integer,
	`txn_id` integer,
	`decided_at` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`batch_id`) REFERENCES `import_batch`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `import_line_hash_idx` ON `import_line` (`hash`);--> statement-breakpoint
CREATE INDEX `import_line_status_idx` ON `import_line` (`status`);--> statement-breakpoint
CREATE TABLE `import_profile` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`wallet_id` integer,
	`format` text DEFAULT 'csv' NOT NULL,
	`delimiter` text,
	`encoding` text,
	`skip_rows` integer DEFAULT 0 NOT NULL,
	`date_format` text,
	`decimal` text,
	`columns` text,
	`sign_mode` text DEFAULT 'signed' NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `instrument` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`isin` text NOT NULL,
	`name` text NOT NULL,
	`yahoo_symbol` text,
	`exchange` text,
	`currency` text DEFAULT 'EUR' NOT NULL,
	`asset_class` text,
	`target_pct` real,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `instrument_isin_unique` ON `instrument` (`isin`);--> statement-breakpoint
CREATE TABLE `item` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`category` text DEFAULT 'other' NOT NULL,
	`bought_on` text NOT NULL,
	`price_cents` integer NOT NULL,
	`method` text DEFAULT 'straight_line' NOT NULL,
	`life_months` integer,
	`residual_cents` integer,
	`manual_cents` integer,
	`manual_on` text,
	`uses` integer,
	`warranty_until` text,
	`sold_on` text,
	`sold_cents` integer,
	`txn_id` integer,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `param` (
	`year` integer NOT NULL,
	`key` text NOT NULL,
	`value` text NOT NULL,
	`source` text,
	`verified` integer DEFAULT false NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	PRIMARY KEY(`year`, `key`)
);
--> statement-breakpoint
CREATE TABLE `payslip` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`month` text NOT NULL,
	`pay_date` text,
	`gross_base_cents` integer DEFAULT 0 NOT NULL,
	`duodecimos_cents` integer DEFAULT 0 NOT NULL,
	`meal_exempt_cents` integer DEFAULT 0 NOT NULL,
	`meal_taxable_cents` integer DEFAULT 0 NOT NULL,
	`bonus_cents` integer DEFAULT 0 NOT NULL,
	`irs_withheld_cents` integer DEFAULT 0 NOT NULL,
	`ss_withheld_cents` integer DEFAULT 0 NOT NULL,
	`net_cents` integer DEFAULT 0 NOT NULL,
	`txn_id` integer,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `payslip_month_unique` ON `payslip` (`month`);--> statement-breakpoint
CREATE TABLE `period` (
	`key` text PRIMARY KEY NOT NULL,
	`start` text NOT NULL,
	`end` text NOT NULL,
	`closed_at` text,
	`closed_by` text,
	`close_batch_id` text,
	`sentence` text,
	`note` text
);
--> statement-breakpoint
CREATE TABLE `posting` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`txn_id` integer NOT NULL,
	`wallet_id` integer NOT NULL,
	`amount_cents` integer NOT NULL,
	`category_id` integer,
	`bucket_id` integer,
	`memo` text,
	FOREIGN KEY (`txn_id`) REFERENCES `txn`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`bucket_id`) REFERENCES `bucket`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `posting_txn_idx` ON `posting` (`txn_id`);--> statement-breakpoint
CREATE INDEX `posting_wallet_idx` ON `posting` (`wallet_id`);--> statement-breakpoint
CREATE TABLE `price` (
	`instrument_id` integer NOT NULL,
	`date` text NOT NULL,
	`close` real NOT NULL,
	`currency` text NOT NULL,
	`source` text NOT NULL,
	PRIMARY KEY(`instrument_id`, `date`, `source`),
	FOREIGN KEY (`instrument_id`) REFERENCES `instrument`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `rule` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pattern` text NOT NULL,
	`category_id` integer NOT NULL,
	`wallet_id` integer,
	`hits` integer DEFAULT 0 NOT NULL,
	`last_used` text,
	`created_by` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`category_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `setting` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `snapshot` (
	`period` text PRIMARY KEY NOT NULL,
	`taken_at` text NOT NULL,
	`liquid_cents` integer NOT NULL,
	`meal_card_cents` integer NOT NULL,
	`invested_cents` integer NOT NULL,
	`items_cents` integer NOT NULL,
	`advances_cents` integer NOT NULL,
	`net_worth_cents` integer NOT NULL,
	`parts` text
);
--> statement-breakpoint
CREATE TABLE `split_rule` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`stream_id` integer,
	`lines` text NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `split_rule_stream_id_unique` ON `split_rule` (`stream_id`);--> statement-breakpoint
CREATE TABLE `stream` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`wallet_id` integer NOT NULL,
	`category_id` integer,
	`amount_cents` integer,
	`months` text,
	`mode` text,
	`loads_for` text,
	`load_day` text,
	`category_b` integer DEFAULT false NOT NULL,
	`active` integer DEFAULT true NOT NULL,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`category_id`) REFERENCES `category`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `trade` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`instrument_id` integer NOT NULL,
	`wallet_id` integer NOT NULL,
	`side` text NOT NULL,
	`quantity` real NOT NULL,
	`price` real NOT NULL,
	`fx_to_eur` real DEFAULT 1 NOT NULL,
	`fees_cents` integer DEFAULT 0 NOT NULL,
	`cash_txn_id` integer,
	`note` text,
	`voided_at` text,
	`batch_id` text,
	`actor` text DEFAULT 'owner' NOT NULL,
	`via` text DEFAULT 'app' NOT NULL,
	`client` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	FOREIGN KEY (`instrument_id`) REFERENCES `instrument`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`wallet_id`) REFERENCES `wallet`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE TABLE `txn` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`kind` text NOT NULL,
	`status` text NOT NULL,
	`payee` text,
	`note` text,
	`source` text DEFAULT 'manual' NOT NULL,
	`external_id` text,
	`hash` text,
	`stream_id` integer,
	`bill_id` integer,
	`expected_for` text,
	`expected_cents` integer,
	`goal_id` integer,
	`item_id` integer,
	`refund_of` integer,
	`vat_rate` integer,
	`nif_on_invoice` integer,
	`efatura` text,
	`import_line_id` integer,
	`void_reason` text,
	`voided_at` text,
	`batch_id` text,
	`actor` text DEFAULT 'owner' NOT NULL,
	`via` text DEFAULT 'app' NOT NULL,
	`client` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE INDEX `txn_date_idx` ON `txn` (`date`);--> statement-breakpoint
CREATE INDEX `txn_status_idx` ON `txn` (`status`);--> statement-breakpoint
CREATE INDEX `txn_batch_idx` ON `txn` (`batch_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `txn_external_uq` ON `txn` (`source`,`external_id`) WHERE external_id is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `txn_stream_expected_uq` ON `txn` (`stream_id`,`expected_for`) WHERE stream_id is not null and expected_for is not null;--> statement-breakpoint
CREATE UNIQUE INDEX `txn_bill_expected_uq` ON `txn` (`bill_id`,`expected_for`) WHERE bill_id is not null and expected_for is not null;--> statement-breakpoint
CREATE TABLE `wallet` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`scope` text,
	`opening_cents` integer DEFAULT 0 NOT NULL,
	`opening_date` text,
	`archived_at` text,
	`sort` integer DEFAULT 0 NOT NULL,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
--> statement-breakpoint
CREATE TABLE `wish` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`price_cents` integer NOT NULL,
	`url` text,
	`added_on` text NOT NULL,
	`wait_until` text NOT NULL,
	`status` text DEFAULT 'waiting' NOT NULL,
	`goal_id` integer,
	`txn_id` integer,
	`dropped_on` text,
	`note` text,
	`created_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL,
	`updated_at` text DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')) NOT NULL
);
