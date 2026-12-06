ALTER TABLE `lead_messages` ADD `in_reply_to` text;--> statement-breakpoint
ALTER TABLE `lead_messages` ADD `auto` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `lead_messages` ADD `flags` text DEFAULT '[]' NOT NULL;--> statement-breakpoint
ALTER TABLE `leads` ADD `last_reply_at` integer;--> statement-breakpoint
ALTER TABLE `leads` ADD `reply_token` text;--> statement-breakpoint
CREATE INDEX `leads_last_reply_at_idx` ON `leads` (`last_reply_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `leads_reply_token_idx` ON `leads` (`reply_token`);