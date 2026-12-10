ALTER TABLE `space_members` ADD `timed_out_until` integer;--> statement-breakpoint
CREATE INDEX `idx_space_members_timed_out_until` ON `space_members` (`timed_out_until`);