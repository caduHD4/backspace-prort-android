import { schema } from '../db/index.js';
import { connectionManager } from '../ws/handler.js';
import { sanitizeUser } from './sanitize.js';
import { collectProfileBroadcastTargetIds } from './userDeletion.js';

/**
 * Tells everyone who can see this user about the row as it now stands, as a
 * `user_updated` event. Others get the public projection: never an
 * 'invisible' choice (they read the live status) and never the owner-only
 * fields (email, showActivity, detach state, status expiry) the self
 * projection carries. The owner's own sessions get the self projection.
 */
export function broadcastUserUpdated(row: typeof schema.users.$inferSelect): void {
  const publicEvent = { type: 'user_updated' as const, user: sanitizeUser(row, false) };
  const selfEvent = { type: 'user_updated' as const, user: sanitizeUser(row, true) };
  for (const uid of collectProfileBroadcastTargetIds(row.id)) {
    connectionManager.sendToUser(uid, uid === row.id ? selfEvent : publicEvent);
  }
  connectionManager.sendToUser(row.id, selfEvent); // other tabs/connections
}
