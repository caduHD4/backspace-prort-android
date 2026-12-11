CREATE TABLE `space_invites` (
	`code` text PRIMARY KEY NOT NULL,
	`space_id` text NOT NULL,
	`creator_id` text,
	`created_at` integer NOT NULL,
	`expires_at` integer,
	`max_uses` integer,
	`uses` integer DEFAULT 0 NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`space_id`) REFERENCES `spaces`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`creator_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `idx_space_invites_space_id` ON `space_invites` (`space_id`);
--> statement-breakpoint
INSERT INTO `space_invites` (`code`, `space_id`, `creator_id`, `created_at`, `expires_at`, `max_uses`, `uses`, `revoked_at`) SELECT `invite_code`, `id`, NULL, `created_at`, NULL, NULL, 0, NULL FROM `spaces` WHERE `invite_code` IS NOT NULL;