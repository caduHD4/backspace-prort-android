import { and, desc, eq } from 'drizzle-orm';
import { PermissionBits } from '@backspace/shared/src/permissions.js';
import type { FastifyReply } from 'fastify';
import { getDb, schema } from '../db/index.js';
import { hasPermission } from './permissions.js';
import { errorBody } from './httpErrors.js';

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * The slowmode a member is held to in a channel, in seconds: the channel's
 * setting, or 0 when it is off or the member may moderate the channel
 * (MANAGE_MESSAGES or MANAGE_CHANNELS; ADMINISTRATOR and the owner pass both).
 */
export function slowmodeFor(userId: string, spaceId: string, channelId: string): number {
  const row = getDb()
    .select({ slowmodeSeconds: schema.channels.slowmodeSeconds })
    .from(schema.channels)
    .where(eq(schema.channels.id, channelId))
    .get();
  const seconds = row?.slowmodeSeconds ?? 0;
  if (seconds <= 0) return 0;
  if (hasPermission(userId, spaceId, PermissionBits.MANAGE_MESSAGES, channelId)) return 0;
  if (hasPermission(userId, spaceId, PermissionBits.MANAGE_CHANNELS, channelId)) return 0;
  return seconds;
}

/**
 * Whole seconds the member still has to wait before another message in this
 * channel, or 0. Counted from their latest message there, so it holds across
 * restarts and across every session of the account. Pass the transaction the
 * insert runs in: the check and the insert are then one synchronous step, and
 * two sends at once cannot both pass.
 */
export function slowmodeWaitSeconds(db: Db | Tx, channelId: string, userId: string, slowmodeSeconds: number, now: number): number {
  if (slowmodeSeconds <= 0) return 0;
  const last = db
    .select({ createdAt: schema.messages.createdAt })
    .from(schema.messages)
    .where(and(eq(schema.messages.channelId, channelId), eq(schema.messages.userId, userId), eq(schema.messages.type, 'user')))
    .orderBy(desc(schema.messages.createdAt))
    .limit(1)
    .get();
  if (!last) return 0;
  const remainingMs = last.createdAt + slowmodeSeconds * 1000 - now;
  return remainingMs > 0 ? Math.ceil(remainingMs / 1000) : 0;
}

/** Thrown inside the insert transaction when slowmode refuses the message. */
export class SlowmodeActiveError extends Error {
  constructor(readonly retryAfter: number) {
    super('slowmode_active');
    this.name = 'SlowmodeActiveError';
  }
}

/**
 * The 429 for a message slowmode refused. `retryAfter` is at the top level of
 * the body, where the client's RateLimitError reads it, and in Retry-After.
 */
export function sendSlowmodeActive(reply: FastifyReply, retryAfter: number): FastifyReply {
  return reply
    .code(429)
    .header('retry-after', String(retryAfter))
    .send({ ...errorBody(429, 'slowmode_active'), retryAfter });
}
