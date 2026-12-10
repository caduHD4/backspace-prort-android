import type { Channel } from '@backspace/shared';
import type { schema } from '../db/index.js';

/**
 * The wire form of a channel row, without the per-viewer fields
 * (`isPrivate`, `lastMessageId`, `myPermissions`) that the ready payload and
 * space detail add. The one place a channel column becomes a `Channel` field,
 * so a new column is projected the same way by every route and by `ready`.
 */
export function rowToChannel(row: typeof schema.channels.$inferSelect): Channel {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    type: row.type as Channel['type'],
    topic: row.topic,
    position: row.position ?? 0,
    categoryId: row.categoryId ?? null,
    ...(row.type === 'voice' ? { voiceBitrateKbps: row.voiceBitrateKbps } : {}),
    ...(row.type === 'text' ? { slowmodeSeconds: row.slowmodeSeconds } : {}),
    createdAt: row.createdAt,
  };
}
