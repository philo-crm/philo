CREATE TABLE `funnel_fields` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pipeline_id` integer NOT NULL,
	`key` text NOT NULL,
	`label` text NOT NULL,
	`type` text NOT NULL,
	`options` text DEFAULT '[]' NOT NULL,
	`intake_keys` text DEFAULT '[]' NOT NULL,
	`position` integer NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`pipeline_id`) REFERENCES `pipelines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `funnel_fields_pipeline_key_idx` ON `funnel_fields` (`pipeline_id`,`key`);--> statement-breakpoint
CREATE INDEX `funnel_fields_pipeline_position_idx` ON `funnel_fields` (`pipeline_id`,`position`);--> statement-breakpoint
-- The CHECKs are written by hand on the columns: drizzle-kit would rebuild
-- `leads` for a table-level one, dropping the FTS triggers. The FTS trigger
-- walks `field_values` with json_tree, which errors on malformed input.
ALTER TABLE `leads` ADD `field_values` text DEFAULT '{}' NOT NULL CHECK (json_valid(`field_values`));--> statement-breakpoint
ALTER TABLE `leads` ADD `field_issues` text DEFAULT '[]' NOT NULL CHECK (json_valid(`field_issues`));--> statement-breakpoint
-- Search covers `field_values` too — ADR-0014: every string leaf, so dates and
-- select values as stored; numbers and booleans are reached by filters. FTS5
-- cannot gain a column, so the index and triggers are rebuilt as in
-- 0008_leads_fts_details.sql, and secure-delete set again as in 0009.
DROP TRIGGER `leads_fts_insert`;
--> statement-breakpoint
DROP TRIGGER `leads_fts_delete`;
--> statement-breakpoint
DROP TRIGGER `leads_fts_update`;
--> statement-breakpoint
DROP TABLE `leads_fts`;
--> statement-breakpoint
CREATE VIRTUAL TABLE `leads_fts` USING fts5(`name`, `email`, `phone`, `fields`, `details`, `field_values`);
--> statement-breakpoint
INSERT INTO `leads_fts` (`leads_fts`, `rank`) VALUES ('secure-delete', 1);
--> statement-breakpoint
CREATE TRIGGER `leads_fts_insert` AFTER INSERT ON `leads` BEGIN
  INSERT INTO `leads_fts` (`rowid`, `name`, `email`, `phone`, `fields`, `details`, `field_values`)
  VALUES (
    new.`id`,
    new.`name`,
    new.`email`,
    new.`phone`,
    (SELECT group_concat(value, ' ') FROM json_tree(new.`fields`) WHERE type NOT IN ('object', 'array')),
    (SELECT group_concat(value, ' ') FROM json_tree(new.`details`) WHERE type NOT IN ('object', 'array')),
    (SELECT group_concat(value, ' ') FROM json_tree(new.`field_values`) WHERE type = 'text')
  );
END;
--> statement-breakpoint
CREATE TRIGGER `leads_fts_delete` AFTER DELETE ON `leads` BEGIN
  DELETE FROM `leads_fts` WHERE `rowid` = old.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `leads_fts_update` AFTER UPDATE ON `leads` BEGIN
  DELETE FROM `leads_fts` WHERE `rowid` = old.`id`;
  INSERT INTO `leads_fts` (`rowid`, `name`, `email`, `phone`, `fields`, `details`, `field_values`)
  VALUES (
    new.`id`,
    new.`name`,
    new.`email`,
    new.`phone`,
    (SELECT group_concat(value, ' ') FROM json_tree(new.`fields`) WHERE type NOT IN ('object', 'array')),
    (SELECT group_concat(value, ' ') FROM json_tree(new.`details`) WHERE type NOT IN ('object', 'array')),
    (SELECT group_concat(value, ' ') FROM json_tree(new.`field_values`) WHERE type = 'text')
  );
END;
--> statement-breakpoint
INSERT INTO `leads_fts` (`rowid`, `name`, `email`, `phone`, `fields`, `details`, `field_values`)
SELECT
  `id`,
  `name`,
  `email`,
  `phone`,
  (SELECT group_concat(value, ' ') FROM json_tree(`leads`.`fields`) WHERE type NOT IN ('object', 'array')),
  (SELECT group_concat(value, ' ') FROM json_tree(`leads`.`details`) WHERE type NOT IN ('object', 'array')),
  (SELECT group_concat(value, ' ') FROM json_tree(`leads`.`field_values`) WHERE type = 'text')
FROM `leads`;
