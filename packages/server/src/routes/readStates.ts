import type { FastifyInstance } from 'fastify';
import { and, eq, isNull } from 'drizzle-orm';
import type { BulkAckedChannel } from '@backspace/shared';
import { getDb, getRawDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { computePermissions, isMember } from '../utils/permissions.js';
import { canCountUnread } from '../ws/channelUnreadCounts.js';
import { advanceReadPointer, announceChannelAck } from '../ws/readState.js';

/**
 * Bulk "mark as read" (api.md, websocket.md "Read state"). Each channel goes
 * through the same pointer write and the same `channel_ack` announcement as a
 * single `channel_ack` from a client; the route only decides which channels
 * and to which message. The pointer writes share one transaction, the events
 * go out after it commits.
 */

const BULK_ACK_RATE_LIMIT = {
  max: 20,
  timeWindow: '1 minute',
};

/** Highest message id (numeric order) in `table` for `column` = `channelId`, or null when empty. */
function latestMessageIds(table: 'messages' | 'dm_messages', column: 'channel_id' | 'dm_channel_id', channelIds: readonly string[]): Map<string, string> {
  const latest = new Map<string, string>();
  if (channelIds.length === 0) return latest;
  const stmt = getRawDb().prepare(
    `SELECT CAST(MAX(CAST(id AS INTEGER)) AS TEXT) AS id FROM ${table} WHERE ${column} = ?`,
  );
  for (const channelId of channelIds) {
    const row = stmt.get(channelId) as { id: string | null } | undefined;
    if (row?.id) latest.set(channelId, row.id);
  }
  return latest;
}

/** Write every pointer in one transaction and return the ones that moved. */
function commitAcks(userId: string, targets: ReadonlyMap<string, string>): BulkAckedChannel[] {
  const acked: BulkAckedChannel[] = [];
  getRawDb().transaction(() => {
    for (const [channelId, messageId] of targets) {
      if (advanceReadPointer(userId, channelId, messageId)) acked.push({ channelId, messageId });
    }
  })();
  for (const { channelId, messageId } of acked) announceChannelAck(userId, channelId, messageId);
  return acked;
}

/** The space channels `userId` can see and read the history of, as the unread counts judge it. */
export function readableSpaceChannelIds(userId: string, spaceId: string): string[] {
  const rows = getDb().select({ id: schema.channels.id })
    .from(schema.channels)
    .where(eq(schema.channels.spaceId, spaceId))
    .all();
  return rows
    .filter(row => canCountUnread(computePermissions(userId, spaceId, row.id)))
    .map(row => row.id);
}

/** The open DMs of a live conversation `userId` belongs to. */
export function openDmChannelIds(userId: string): string[] {
  return getDb().select({ id: schema.dmMembers.dmChannelId })
    .from(schema.dmMembers)
    .innerJoin(schema.dmChannels, eq(schema.dmChannels.id, schema.dmMembers.dmChannelId))
    .where(and(
      eq(schema.dmMembers.userId, userId),
      eq(schema.dmMembers.closed, 0),
      isNull(schema.dmChannels.deletedAt),
    ))
    .all()
    .map(row => row.id);
}

export async function readStateRoutes(app: FastifyInstance): Promise<void> {
  // Mark every channel of a space the caller can read as read.
  app.post<{ Params: { spaceId: string } }>('/api/spaces/:spaceId/ack', {
    preHandler: authenticate,
    config: { rateLimit: BULK_ACK_RATE_LIMIT },
  }, async (request, reply) => {
    const userId = request.userId;
    const { spaceId } = request.params;
    const space = getDb().select({ id: schema.spaces.id }).from(schema.spaces)
      .where(eq(schema.spaces.id, spaceId)).get();
    if (!space) return sendError(reply, 404, 'space_not_found');
    if (!isMember(spaceId, userId)) return sendError(reply, 403, 'not_space_member');

    const latest = latestMessageIds('messages', 'channel_id', readableSpaceChannelIds(userId, spaceId));
    return { acked: commitAcks(userId, latest) };
  });

  // Mark every open DM of the caller as read.
  app.post('/api/dm/ack', {
    preHandler: authenticate,
    config: { rateLimit: BULK_ACK_RATE_LIMIT },
  }, async (request) => {
    const userId = request.userId;
    const latest = latestMessageIds('dm_messages', 'dm_channel_id', openDmChannelIds(userId));
    return { acked: commitAcks(userId, latest) };
  });
}
