CREATE TABLE `lead_messages` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`lead_id` integer,
	`direction` text NOT NULL,
	`status` text NOT NULL,
	`kind` text NOT NULL,
	`from_addr` text NOT NULL,
	`to_addr` text NOT NULL,
	`subject` text NOT NULL,
	`body_text` text NOT NULL,
	`body_html` text,
	`message_id` text NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`next_attempt_at` integer,
	`last_error` text,
	`actor` text NOT NULL,
	`created_at` integer NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`lead_id`) REFERENCES `leads`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `lead_messages_lead_idx` ON `lead_messages` (`lead_id`,`id`);--> statement-breakpoint
CREATE INDEX `lead_messages_queue_idx` ON `lead_messages` (`status`,`next_attempt_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `lead_messages_message_id_idx` ON `lead_messages` (`message_id`);