CREATE TABLE `funnel_checklist_items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pipeline_id` integer NOT NULL,
	`key` text NOT NULL,
	`question` text NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`pipeline_id`) REFERENCES `pipelines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `funnel_checklist_items_pipeline_key_idx` ON `funnel_checklist_items` (`pipeline_id`,`key`);--> statement-breakpoint
CREATE INDEX `funnel_checklist_items_pipeline_position_idx` ON `funnel_checklist_items` (`pipeline_id`,`position`);--> statement-breakpoint
-- The CHECK is written by hand on the column, as in 0016: drizzle-kit would
-- rebuild `leads` for a table-level one, dropping the FTS triggers. The
-- checklist is not searched, so the FTS index is left as it is.
ALTER TABLE `leads` ADD `checklist` text DEFAULT '{}' NOT NULL CHECK (json_valid(`checklist`));