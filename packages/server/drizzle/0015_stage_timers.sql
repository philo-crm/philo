ALTER TABLE `leads` ADD `stage_entered_at` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `leads` ADD `last_contact_at` integer;--> statement-breakpoint
CREATE INDEX `leads_stage_entered_at_idx` ON `leads` (`stage_entered_at`);--> statement-breakpoint
CREATE INDEX `leads_last_contact_at_idx` ON `leads` (`last_contact_at`);--> statement-breakpoint
-- ADR-0014: a lead entered its stage at its latest stage change, or when it was
-- created if it never moved. No lead has a contact yet: calls made before this
-- were ordinary notes, so `last_contact_at` stays null until one is logged.
UPDATE `leads` SET `stage_entered_at` = COALESCE(
  (SELECT max(`created_at`) FROM `lead_events`
    WHERE `lead_events`.`lead_id` = `leads`.`id` AND `lead_events`.`type` = 'stage_changed'),
  `created_at`
);
