CREATE TABLE `message_pins` (
	`id` text PRIMARY KEY NOT NULL,
	`channel_id` text NOT NULL,
	`message_id` text NOT NULL,
	`pinned_by` text,
	`pinned_at` integer NOT NULL,
	FOREIGN KEY (`channel_id`) REFERENCES `channels`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`pinned_by`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_message_pins_message_id` ON `message_pins` (`message_id`);--> statement-breakpoint
CREATE INDEX `idx_message_pins_channel_pinned` ON `message_pins` (`channel_id`,`pinned_at`);