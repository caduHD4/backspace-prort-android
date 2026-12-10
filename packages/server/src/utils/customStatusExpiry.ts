import { and, eq, isNotNull, lte } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { broadcastUserUpdated } from './profileBroadcast.js';

/** How often expired custom statuses are cleared. A status outlives its time by at most this much. */
export const CUSTOM_STATUS_SWEEP_INTERVAL_MS = 30 * 1000;

/**
 * Clears every custom status whose `custom_status_expires_at` is at or
 * before `now`, and tells the people who can see each user, exactly as the
 * owner clearing it through `PATCH /api/users/@me` would. Returns the ids of
 * the users whose status was cleared.
 *
 * The expiry lives on the row the status was set on, so a federated account
 * is swept by the instance its client wrote the status to; nothing is relayed
 * that the manual clear would not relay.
 */
export function expireCustomStatuses(now: number = Date.now()): string[] {
  const db = getDb();
  const due = db
    .select({ id: schema.users.id })
    .from(schema.users)
    .where(and(isNotNull(schema.users.customStatusExpiresAt), lte(schema.users.customStatusExpiresAt, now)))
    .all();
  const cleared: string[] = [];
  for (const { id } of due) {
    // Guarded on the expiry still being due: an owner who set a new status
    // between the select and this write keeps it.
    const result = db
      .update(schema.users)
      .set({ customStatus: null, customStatusExpiresAt: null })
      .where(and(eq(schema.users.id, id), lte(schema.users.customStatusExpiresAt, now)))
      .run();
    if (result.changes === 0) continue;
    const row = db.select().from(schema.users).where(eq(schema.users.id, id)).get();
    if (row) broadcastUserUpdated(row);
    cleared.push(id);
  }
  return cleared;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startCustomStatusExpiry(): void {
  if (timer) return;
  const sweep = () => {
    try {
      expireCustomStatuses();
    } catch (err) {
      console.warn('[customStatusExpiry] sweep failed', err);
    }
  };
  // A status that ran out while the server was down clears at startup.
  sweep();
  timer = setInterval(sweep, CUSTOM_STATUS_SWEEP_INTERVAL_MS);
  timer.unref?.();
}

export function stopCustomStatusExpiry(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
}
