import { and, eq, isNotNull, lte } from 'drizzle-orm';
import type { ErrorCode } from '@backspace/shared/src/errors.js';
import {
  MAX_MEMBER_TIMEOUT_MS,
  PermissionBits,
  isTimeoutActive,
} from '@backspace/shared/src/permissions.js';
import { getDb, schema } from '../db/index.js';
import { computePermissions, getMember } from './permissions.js';

// Member timeouts (docs/systems/permissions.md, "Member timeouts"; spaces.md,
// "Moderation: timeouts"). The stored value is `space_members.timed_out_until`
// on the member row of the instance that hosts the space: a federated member
// is timed out as their local replicated user, the id their session and every
// permission check here use. Enforcement is `computePermissions`, which
// compares the value with the current time on every check; this module holds
// the write rules, the wire form and the expiry broadcast.

/** How a stored timeout reaches clients: the moment it ends, or null when none is in effect. */
export function memberTimeoutView(timedOutUntil: number | null | undefined, now: number = Date.now()): number | null {
  return isTimeoutActive(timedOutUntil, now) ? timedOutUntil : null;
}

/** Whether `userId` is timed out in `spaceId` right now, read from their member row. */
export function isMemberTimedOut(spaceId: string, userId: string, now: number = Date.now()): boolean {
  return isTimeoutActive(getMember(spaceId, userId)?.timedOutUntil, now);
}

/**
 * The code for a refused send or reaction (a bit a timeout takes away) when
 * the member is timed out: `member_timed_out`, which says why and that it
 * passes. Null otherwise, so the caller answers with its usual
 * `missing_permission`.
 */
export function timeoutRefusal(spaceId: string, userId: string): ErrorCode | null {
  return isMemberTimedOut(spaceId, userId) ? 'member_timed_out' : null;
}

/** A refused `timedOutUntil` value, with the details its code takes. */
export interface TimeoutValueRefusal {
  code: ErrorCode;
  details?: Record<string, number>;
}

/**
 * Checks a `timedOutUntil` from a request body. Accepts null (clear) or an
 * integer epoch-ms after `now` and at most `MAX_MEMBER_TIMEOUT_MS` after it.
 * The client sends now + a preset duration; the server does not pin the
 * presets, so a client clock a little off still lands inside the window.
 */
export function timeoutValueRefusal(value: unknown, now: number): TimeoutValueRefusal | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= now || value > now + MAX_MEMBER_TIMEOUT_MS) {
    return { code: 'member_timeout_invalid', details: { max: MAX_MEMBER_TIMEOUT_MS / (24 * 60 * 60 * 1000) } };
  }
  return null;
}

/**
 * Why `actorId` may not set or clear a timeout on `targetId`, or null when
 * they may. The role hierarchy is checked by the caller with the other member
 * rules; this covers the rules a timeout adds: MODERATE_MEMBERS, not oneself,
 * and never the owner or a member who holds ADMINISTRATOR (which includes
 * instance admins), whom a timeout could not restrict.
 */
export function timeoutTargetRefusal(
  spaceId: string,
  actorId: string,
  targetId: string,
  ownerId: string,
): { status: number; code: ErrorCode; details?: Record<string, string> } | null {
  const actorPerms = computePermissions(actorId, spaceId);
  if ((actorPerms & PermissionBits.ADMINISTRATOR) === 0n && (actorPerms & PermissionBits.MODERATE_MEMBERS) === 0n) {
    return { status: 403, code: 'missing_permission', details: { permission: 'MODERATE_MEMBERS' } };
  }
  if (actorId === targetId) return { status: 400, code: 'member_timeout_self' };
  if (targetId === ownerId) return { status: 403, code: 'member_timeout_exempt' };
  if ((computePermissions(targetId, spaceId) & PermissionBits.ADMINISTRATOR) !== 0n) {
    return { status: 403, code: 'member_timeout_exempt' };
  }
  return null;
}

// ─── Expiry ─────────────────────────────────────────────────────────────────

/** How often run-out timeouts are cleared and announced. Enforcement does not wait for it. */
export const MEMBER_TIMEOUT_SWEEP_INTERVAL_MS = 5 * 1000;

/** What to tell clients about one member whose timeout changed. Injected so this module needs no WebSocket import. */
export type MemberTimeoutAnnouncer = (spaceId: string, userId: string) => void;

let announcer: MemberTimeoutAnnouncer | null = null;

/**
 * Clears every timeout that ran out at or before `now` and announces each
 * member through the announcer `startMemberTimeoutExpiry` was given (the same
 * broadcasts a moderator's clear sends), so clients drop the badge and refetch
 * the permissions the member has again. Returns the cleared members.
 */
export function expireMemberTimeouts(now: number = Date.now()): { spaceId: string; userId: string }[] {
  const db = getDb();
  const due = db
    .select({ spaceId: schema.spaceMembers.spaceId, userId: schema.spaceMembers.userId })
    .from(schema.spaceMembers)
    .where(and(isNotNull(schema.spaceMembers.timedOutUntil), lte(schema.spaceMembers.timedOutUntil, now)))
    .all();
  const cleared: { spaceId: string; userId: string }[] = [];
  for (const row of due) {
    // Guarded on the timeout still being due: a moderator who set a new one
    // between the select and this write keeps it.
    const result = db
      .update(schema.spaceMembers)
      .set({ timedOutUntil: null })
      .where(and(
        eq(schema.spaceMembers.spaceId, row.spaceId),
        eq(schema.spaceMembers.userId, row.userId),
        lte(schema.spaceMembers.timedOutUntil, now),
      ))
      .run();
    if (result.changes === 0) continue;
    cleared.push(row);
    announcer?.(row.spaceId, row.userId);
  }
  return cleared;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startMemberTimeoutExpiry(announce: MemberTimeoutAnnouncer): void {
  announcer = announce;
  if (timer) return;
  const sweep = () => {
    try {
      expireMemberTimeouts();
    } catch (err) {
      console.warn('[memberTimeoutExpiry] sweep failed', err);
    }
  };
  // A timeout that ran out while the server was down clears at startup.
  sweep();
  timer = setInterval(sweep, MEMBER_TIMEOUT_SWEEP_INTERVAL_MS);
  timer.unref?.();
}

export function stopMemberTimeoutExpiry(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  announcer = null;
}
