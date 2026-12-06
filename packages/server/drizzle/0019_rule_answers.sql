-- ADR-0016: the time condition becomes optional and rules gain answer
-- conditions. Hand-edited: the CHECKs name their columns unqualified, so they
-- survive the rename, and the copy leaves `answers` to its default, since the
-- old table has no such column.
PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_stage_rules` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pipeline_id` integer NOT NULL,
	`from_stage_id` integer NOT NULL,
	`condition` text,
	`hours` integer,
	`answers` text DEFAULT '[]' NOT NULL,
	`to_stage_id` integer NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`actor` text NOT NULL,
	FOREIGN KEY (`pipeline_id`) REFERENCES `pipelines`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`from_stage_id`) REFERENCES `stages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`to_stage_id`) REFERENCES `stages`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "stage_rules_answers_json" CHECK(json_valid("answers")),
	CONSTRAINT "stage_rules_time_pair" CHECK(("condition" IS NULL) = ("hours" IS NULL))
);
--> statement-breakpoint
INSERT INTO `__new_stage_rules`("id", "pipeline_id", "from_stage_id", "condition", "hours", "to_stage_id", "enabled", "created_at", "actor") SELECT "id", "pipeline_id", "from_stage_id", "condition", "hours", "to_stage_id", "enabled", "created_at", "actor" FROM `stage_rules`;--> statement-breakpoint
DROP TABLE `stage_rules`;--> statement-breakpoint
ALTER TABLE `__new_stage_rules` RENAME TO `stage_rules`;--> statement-breakpoint
PRAGMA foreign_keys=ON;--> statement-breakpoint
CREATE INDEX `stage_rules_pipeline_idx` ON `stage_rules` (`pipeline_id`);--> statement-breakpoint
CREATE INDEX `stage_rules_from_stage_idx` ON `stage_rules` (`from_stage_id`);