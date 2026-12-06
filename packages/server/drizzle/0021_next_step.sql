ALTER TABLE `leads` ADD `next_step_at` text;--> statement-breakpoint
ALTER TABLE `leads` ADD `next_step_note` text;--> statement-breakpoint
CREATE INDEX `leads_next_step_at_idx` ON `leads` (`next_step_at`);