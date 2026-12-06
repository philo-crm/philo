CREATE TABLE `stage_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pipeline_id` integer NOT NULL,
	`from_stage_id` integer NOT NULL,
	`condition` text NOT NULL,
	`hours` integer NOT NULL,
	`to_stage_id` integer NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`actor` text NOT NULL,
	FOREIGN KEY (`pipeline_id`) REFERENCES `pipelines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`from_stage_id`) REFERENCES `stages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_stage_id`) REFERENCES `stages`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `stage_rules_pipeline_idx` ON `stage_rules` (`pipeline_id`);--> statement-breakpoint
CREATE INDEX `stage_rules_from_stage_idx` ON `stage_rules` (`from_stage_id`);