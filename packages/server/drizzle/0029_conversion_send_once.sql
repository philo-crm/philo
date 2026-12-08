CREATE TABLE `conversion_sends` (
	`connection_id` integer NOT NULL,
	`lead_id` integer NOT NULL,
	`event_name` text NOT NULL,
	`sent_at` integer,
	`created_at` integer NOT NULL,
	PRIMARY KEY(`connection_id`, `lead_id`, `event_name`),
	FOREIGN KEY (`connection_id`) REFERENCES `conversion_connections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `conversion_suppressions` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`kind` text NOT NULL,
	`hash` text NOT NULL,
	`actor` text NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversion_suppressions_kind_hash_idx` ON `conversion_suppressions` (`kind`,`hash`);--> statement-breakpoint
ALTER TABLE `conversion_connections` ADD `contact_fields` text DEFAULT '["email","phone"]' NOT NULL;--> statement-breakpoint
-- ADR-0023: a connection that sent no contact hashes keeps sending none.
UPDATE `conversion_connections` SET `contact_fields` = '[]' WHERE `send_contact` = 0;--> statement-breakpoint
ALTER TABLE `conversion_connections` DROP COLUMN `send_contact`;