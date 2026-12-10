import { and, eq, lt, or, sql } from 'drizzle-orm';
import {
  AUDIT_LOG_MAX_ENTRIES_PER_SPACE,
  AUDIT_LOG_RETENTION_DAYS,
  type SpaceAuditAction,
  type SpaceAuditDetails,
  type SpaceAuditEntry,
  type SpaceAuditTargetType,
} from '@backspace/shared/src/auditLog.js';
import type { User } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { generateSnowflake } from './snowflake.js';
import { sanitizeUser } from './sanitize.js';

/** What a route hands over after the action succeeded. */
export interface AuditEntryInput {
  spaceId: string;
  /** `request.userId`: the row on this instance that acted, never a remote or home id. */
  actorId: string | null;
  action: SpaceAuditAction;
  targetType?: SpaceAuditTargetType | null;
  targetId?: string | null;
  /** The target's name now, kept so the entry reads after the target is gone. */
  targetLabel?: string | null;
  details?: SpaceAuditDetails | null;
}

/** A database handle or a transaction: only the calls the log makes. */
export type AuditDb = Pick<ReturnType<typeof getDb>, 'insert' | 'delete' | 'select'>;

/** Pruning runs on every Nth write, so the common insert stays a single statement. */
export const AUDIT_PRUNE_EVERY = 50;

const DAY_MS = 24 * 60 * 60 * 1000;

let writesSincePrune = 0;

/**
 * Drops the entries of a space that are past the retention window or beyond
 * the newest {@link AUDIT_LOG_MAX_ENTRIES_PER_SPACE}. Both limits ride the
 * `(space_id, id)` index: the count cut-off is the id at the limit's offset,
 * and ids sort by time.
 */
export function pruneAuditLog(db: AuditDb, spaceId: string, now: number = Date.now()): void {
  const cutoffAge = now - AUDIT_LOG_RETENTION_DAYS * DAY_MS;
  const overflow = sql`(SELECT id FROM space_audit_log WHERE space_id = ${spaceId} ORDER BY id DESC LIMIT 1 OFFSET ${AUDIT_LOG_MAX_ENTRIES_PER_SPACE})`;
  db.delete(schema.spaceAuditLog)
    .where(and(
      eq(schema.spaceAuditLog.spaceId, spaceId),
      or(
        lt(schema.spaceAuditLog.createdAt, cutoffAge),
        // The overflow id is null while the space has fewer rows than the limit; `id < NULL` is never true.
        sql`${schema.spaceAuditLog.id} <= ${overflow}`,
      ),
    ))
    .run();
}

/**
 * Appends one entry to a space's audit log through `db` (the database or a
 * transaction). Call it after the mutation has succeeded. A failure here is logged and swallowed: the log must never turn a
 * successful moderation action into an error for the caller.
 */
export function recordAudit(db: AuditDb, entry: AuditEntryInput): void {
  try {
    const now = Date.now();
    const details = entry.details && Object.keys(entry.details).length > 0 ? JSON.stringify(entry.details) : null;
    db.insert(schema.spaceAuditLog).values({
      id: generateSnowflake(),
      spaceId: entry.spaceId,
      actorId: entry.actorId,
      action: entry.action,
      targetType: entry.targetType ?? null,
      targetId: entry.targetId ?? null,
      targetLabel: entry.targetLabel ?? null,
      details,
      createdAt: now,
    }).run();
    writesSincePrune += 1;
    if (writesSincePrune >= AUDIT_PRUNE_EVERY) {
      writesSincePrune = 0;
      pruneAuditLog(db, entry.spaceId, now);
    }
  } catch (err) {
    console.warn('[audit-log] failed to record', entry.action, err);
  }
}

/** The name an entry shows for a user: display name, else username. */
export function auditUserLabel(user: { username: string; displayName?: string | null } | null | undefined): string | null {
  if (!user) return null;
  return user.displayName?.trim() || user.username;
}

/** The label of the user with this row id on this instance, or null when there is none. */
export function auditUserLabelById(userId: string): string | null {
  const row = getDb().select({ username: schema.users.username, displayName: schema.users.displayName })
    .from(schema.users).where(eq(schema.users.id, userId)).get();
  return auditUserLabel(row);
}

/**
 * Records a message removed by someone other than its author. The author
 * deleting their own message is not a moderation action and is not logged.
 * Both delete paths (REST and the WebSocket event) call this.
 */
export function recordMessageDeleteAudit(
  spaceId: string,
  actorId: string,
  message: { id: string; channelId: string; userId: string },
): void {
  if (message.userId === actorId) return;
  const channel = getDb().select({ name: schema.channels.name }).from(schema.channels)
    .where(eq(schema.channels.id, message.channelId)).get();
  recordAudit(getDb(), {
    spaceId, actorId, action: 'message_delete',
    targetType: 'message', targetId: message.id, targetLabel: auditUserLabelById(message.userId),
    details: { channelId: message.channelId, ...(channel ? { channelName: channel.name } : {}) },
  });
}

/** The names of the fields of `after` whose value differs from `before`. */
export function changedFields<T extends object>(before: T, after: Partial<T>, fields: readonly (keyof T & string)[]): string[] {
  return fields.filter((field) => field in after && after[field] !== undefined && after[field] !== before[field]);
}

/** Parses the stored `details` JSON; a malformed value reads as no details. */
export function parseAuditDetails(raw: string | null): SpaceAuditEntry['details'] {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as SpaceAuditDetails : null;
  } catch {
    return null;
  }
}

/** The wire form of a stored row. `actor` is the sanitized public user, or null once the account is gone. */
export function auditRowToEntry(
  row: typeof schema.spaceAuditLog.$inferSelect,
  actor: typeof schema.users.$inferSelect | undefined,
): SpaceAuditEntry {
  const sanitized: User | null = actor ? sanitizeUser(actor, false) : null;
  return {
    id: row.id,
    spaceId: row.spaceId,
    actor: sanitized,
    action: row.action as SpaceAuditAction,
    targetType: row.targetType as SpaceAuditTargetType | null,
    targetId: row.targetId,
    targetLabel: row.targetLabel,
    details: parseAuditDetails(row.details),
    createdAt: row.createdAt,
  };
}
