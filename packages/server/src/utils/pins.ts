import { inArray } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';

/**
 * When each of `messageIds` was pinned (ms), as a map holding only the pinned
 * ones. One batch query, so every path that hydrates channel messages can
 * stamp `pinnedAt` without a lookup per message (docs/systems/pins.md).
 */
export function fetchPinnedAtForMessages(messageIds: string[]): Map<string, number> {
  const pinned = new Map<string, number>();
  if (messageIds.length === 0) return pinned;
  const rows = getDb()
    .select({ messageId: schema.messagePins.messageId, pinnedAt: schema.messagePins.pinnedAt })
    .from(schema.messagePins)
    .where(inArray(schema.messagePins.messageId, messageIds))
    .all();
  for (const row of rows) pinned.set(row.messageId, row.pinnedAt);
  return pinned;
}
