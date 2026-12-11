/**
 * Space audit log (docs/systems/audit-log.md): the append-only record of
 * moderation and configuration actions. The action names, the target kinds and
 * the wire shapes of `GET /api/spaces/:id/audit-log`, shared by both sides.
 */
import type { User } from './types.js';

/** Every action the log records. The name is the stable key the client localizes. */
export const SPACE_AUDIT_ACTIONS = [
  'member_kick',
  'member_ban',
  'member_unban',
  'member_update',
  'member_role_add',
  'member_role_remove',
  'member_timeout',
  'role_create',
  'role_update',
  'role_delete',
  'role_reorder',
  'channel_create',
  'channel_update',
  'channel_delete',
  'channel_overrides_update',
  'category_create',
  'category_update',
  'category_delete',
  'space_update',
  'space_ownership_transfer',
  'message_delete',
  'message_pin',
  'message_unpin',
  'invite_create',
  'invite_revoke',
] as const;

export type SpaceAuditAction = typeof SPACE_AUDIT_ACTIONS[number];

/** What an entry points at. `null` when the action has no single target. */
export const SPACE_AUDIT_TARGET_TYPES = ['user', 'role', 'channel', 'category', 'message', 'space', 'invite', 'ban'] as const;

export type SpaceAuditTargetType = typeof SPACE_AUDIT_TARGET_TYPES[number];

/** Page size of `GET /api/spaces/:id/audit-log` when the request names none, and the most it allows. */
export const AUDIT_LOG_PAGE_DEFAULT = 50;
export const AUDIT_LOG_PAGE_MAX = 100;

/** Newest entries kept per space; older ones are pruned when a new one is written. */
export const AUDIT_LOG_MAX_ENTRIES_PER_SPACE = 10_000;
/** Entries older than this are pruned when a new one is written. */
export const AUDIT_LOG_RETENTION_DAYS = 180;

/**
 * The small, structured extra an entry carries. Every field is optional and
 * action-specific: `changes` names the fields an update touched, `reason` is a
 * ban's reason, `roleId`/`roleName` identify the role of a role grant, and
 * `channelId`/`channelName` name the channel of a message action, and the
 * `override*` fields say whose permission override a channel or category
 * overrides entry set or removed.
 */
export interface SpaceAuditDetails {
  changes?: string[];
  reason?: string;
  roleId?: string;
  roleName?: string;
  channelId?: string;
  channelName?: string;
  /** For a channel created: its kind. */
  channelType?: 'text' | 'voice';
  /** For an overrides change: whether the override is a role's or a member's, and who. */
  overrideTargetType?: 'role' | 'member';
  overrideTargetId?: string;
  overrideTargetLabel?: string;
  /** For an overrides change: the override was removed rather than set. */
  removed?: boolean;
  /** For a member timeout: when it ends (epoch ms), or null when it was removed. */
  timedOutUntil?: number | null;
}

export interface SpaceAuditEntry {
  id: string;
  spaceId: string;
  /** The account on the space's instance that acted; null once that account is gone. */
  actor: User | null;
  action: SpaceAuditAction;
  targetType: SpaceAuditTargetType | null;
  targetId: string | null;
  /** The target's name at the time, so the entry still reads after the target is deleted. */
  targetLabel: string | null;
  details: SpaceAuditDetails | null;
  createdAt: number;
}

export interface SpaceAuditLogResponse {
  entries: SpaceAuditEntry[];
  hasMore: boolean;
}
