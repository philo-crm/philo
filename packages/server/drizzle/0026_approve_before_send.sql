ALTER TABLE `lead_messages` ADD `approved_by` text;--> statement-breakpoint
ALTER TABLE `lead_messages` ADD `approved_at` integer;--> statement-breakpoint
ALTER TABLE `pipelines` ADD `approval` text DEFAULT 'off' NOT NULL;