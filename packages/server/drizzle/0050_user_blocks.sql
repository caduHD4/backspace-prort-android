CREATE TABLE `user_blocks` (
	`id` text PRIMARY KEY NOT NULL,
	`blocker_id` text NOT NULL,
	`blocked_home_user_id` text NOT NULL,
	`blocked_home_instance` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`blocker_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `idx_user_blocks_blocker_identity` ON `user_blocks` (`blocker_id`,`blocked_home_user_id`,`blocked_home_instance`);--> statement-breakpoint
CREATE INDEX `idx_user_blocks_blocked_identity` ON `user_blocks` (`blocked_home_user_id`,`blocked_home_instance`);--> statement-breakpoint
ALTER TABLE `users` ADD `dm_policy` text DEFAULT 'everyone' NOT NULL;--> statement-breakpoint
ALTER TABLE `users` ADD `friend_request_policy` text DEFAULT 'everyone' NOT NULL;