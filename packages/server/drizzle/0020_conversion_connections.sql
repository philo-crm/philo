CREATE TABLE `conversion_connections` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`pipeline_id` integer NOT NULL,
	`provider` text NOT NULL,
	`enabled` integer DEFAULT false NOT NULL,
	`config` text DEFAULT '{}' NOT NULL,
	`secret` text,
	`stage_events` text DEFAULT '[]' NOT NULL,
	`click_id_keys` text DEFAULT '{}' NOT NULL,
	`send_contact` integer DEFAULT true NOT NULL,
	`require_platform_id` integer DEFAULT true NOT NULL,
	`consent_key` text DEFAULT '' NOT NULL,
	`phone_country_code` text DEFAULT '' NOT NULL,
	`actor` text NOT NULL,
	`created_at` integer NOT NULL,
	`last_attempt_at` integer,
	`last_status` integer,
	`last_error` text,
	FOREIGN KEY (`pipeline_id`) REFERENCES `pipelines`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `conversion_connections_pipeline_provider_idx` ON `conversion_connections` (`pipeline_id`,`provider`);