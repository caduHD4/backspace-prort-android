import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import type { ChangeUsernameRequest } from '@backspace/shared';
import { USERNAME_CHANGE_COOLDOWN_DAYS, USERNAME_HOLD_DAYS } from '@backspace/shared/src/constants.js';
import { getDb, schema } from '../db/index.js';
import { authenticate, verifyPassword } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { sanitizeUser } from '../utils/sanitize.js';
import { broadcastUserUpdated } from '../utils/profileBroadcast.js';
import { queueProfileRelay } from '../utils/profileRelay.js';
import { holdUsername, isUsernameHeld, localUsernameProblem, releaseHold } from '../utils/usernames.js';
import { connectionManager } from '../ws/handler.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Username change (docs/systems/auth.md, "Username change"). A native account
 * picks a new name under the registration rules, once per cooldown, with its
 * password. Its old name is held for it, sessions stay signed in, and its
 * peers rename their rows from the profile relay.
 */
export async function usernameRoutes(app: FastifyInstance): Promise<void> {
  app.patch<{ Body: ChangeUsernameRequest }>('/api/users/@me/username', {
    preHandler: authenticate,
    config: { rateLimit: { max: 5, timeWindow: '1 hour' } },
  }, async (request, reply) => {
    const db = getDb();
    const user = db.select().from(schema.users).where(eq(schema.users.id, request.userId)).get();
    if (!user || user.isDeleted === 1) {
      return sendError(reply, 404, 'user_not_found');
    }
    // A federated account's name is its home handle: it changes it there.
    if (user.homeInstance || user.passwordHash === '!federation-replicated') {
      return sendError(reply, 400, 'username_managed_by_home');
    }
    // A detached account keeps the `<handle>@<former home>` name it signs in
    // with; peers know it by its former home's identity, so it keeps it.
    if (user.federationHomeOrphaned === 1 || user.username.includes('@')) {
      return sendError(reply, 400, 'username_change_unavailable');
    }

    const body = request.body ?? ({} as ChangeUsernameRequest);
    if (typeof body.username !== 'string') {
      return sendError(reply, 400, 'username_required');
    }
    const username = body.username.trim().toLowerCase();
    const problem = localUsernameProblem(username);
    if (problem) {
      return sendError(reply, 400, problem.code, problem.details);
    }
    if (username === user.username) {
      return sendError(reply, 400, 'username_unchanged');
    }
    if (typeof body.currentPassword !== 'string' || body.currentPassword.length === 0) {
      return sendError(reply, 400, 'password_required');
    }
    if (!(await verifyPassword(body.currentPassword, user.passwordHash))) {
      return sendError(reply, 403, 'current_password_incorrect');
    }

    const now = Date.now();
    if (user.usernameChangedAt !== null) {
      const availableAt = user.usernameChangedAt + USERNAME_CHANGE_COOLDOWN_DAYS * DAY_MS;
      if (availableAt > now) {
        return sendError(reply, 429, 'username_change_too_soon', { availableAt });
      }
    }

    const taken = db.select({ id: schema.users.id }).from(schema.users).where(eq(schema.users.username, username)).get();
    if ((taken && taken.id !== user.id) || isUsernameHeld(username, user.id, now)) {
      return sendError(reply, 409, 'username_taken');
    }

    try {
      db.transaction((tx) => {
        tx.update(schema.users)
          .set({ username, usernameChangedAt: now, profileUpdatedAt: now })
          .where(eq(schema.users.id, user.id))
          .run();
        holdUsername(tx, user.username, user.id, now + USERNAME_HOLD_DAYS * DAY_MS, now);
        // Taking back a name it gave up ends that hold.
        releaseHold(tx, username, user.id);
      });
    } catch (err) {
      // Another request took the name between the check and the write.
      if (err instanceof Error && /UNIQUE/i.test(err.message)) {
        return sendError(reply, 409, 'username_taken');
      }
      throw err;
    }

    const updated = db.select().from(schema.users).where(eq(schema.users.id, user.id)).get();
    if (!updated) return sendError(reply, 404, 'user_not_found');
    request.log.info(`[users] Account ${user.id} renamed: ${user.username} -> ${username}`);

    connectionManager.setCurrentUsername(updated.id, updated.username);
    broadcastUserUpdated(updated);
    // Peers rename their rows from this; the bumped version makes them apply it.
    queueProfileRelay(updated);
    return reply.code(200).send(sanitizeUser(updated, true));
  });
}
