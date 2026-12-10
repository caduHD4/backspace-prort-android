import { and, eq } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { connectionManager } from './handler.js';
import { queueReadStateRelay } from '../utils/federationOutbox.js';

/**
 * The one write path of a read pointer that moves forward (websocket.md,
 * "Read state"). `channel_ack` from a client, and the bulk acks of a whole
 * space or of every DM, all end here, so a pointer, its echo to the user's
 * other sessions, the unread-count follow-up and the federation relay behave
 * the same whichever way the channel was marked read.
 */

/**
 * Move the user's read pointer in `channelId` to `messageId`, never backwards
 * (snowflakes compare as numbers). Creates the row when there is none.
 * Returns whether the stored pointer changed.
 */
export function advanceReadPointer(userId: string, channelId: string, messageId: string): boolean {
  const db = getDb();
  const now = Date.now();
  const existing = db.select()
    .from(schema.readStates)
    .where(and(eq(schema.readStates.userId, userId), eq(schema.readStates.channelId, channelId)))
    .get();

  if (!existing) {
    db.insert(schema.readStates).values({ userId, channelId, lastReadMessageId: messageId, updatedAt: now }).run();
    return true;
  }
  if (BigInt(messageId) <= BigInt(existing.lastReadMessageId)) return false;
  db.update(schema.readStates)
    .set({ lastReadMessageId: messageId, updatedAt: now })
    .where(and(eq(schema.readStates.userId, userId), eq(schema.readStates.channelId, channelId)))
    .run();
  return true;
}

/**
 * Tell everyone who needs to know that the user read `channelId` up to
 * `messageId`: all of the user's own sessions (multi-tab sync, which also
 * carries the `channel_unread_count` follow-up) and, for a federated DM, the
 * peers.
 */
export function announceChannelAck(userId: string, channelId: string, messageId: string): void {
  connectionManager.sendToUser(userId, { type: 'channel_ack', channelId, messageId });
  queueReadStateRelay(channelId, messageId, userId);
}
