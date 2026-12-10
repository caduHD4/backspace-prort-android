import type { FastifyInstance } from 'fastify';
import { and, desc, eq, or } from 'drizzle-orm';
import type { UserBlock } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { sanitizeUser } from '../utils/sanitize.js';
import { generateSnowflake } from '../utils/snowflake.js';
import {
  blockIdentityOf,
  identityHostOf,
  localRowsOfIdentity,
  sameBlockIdentity,
  type BlockIdentity,
} from '../utils/userBlocks.js';
import { connectionManager } from '../ws/handler.js';
import { answerFriendRequest, cancelFriendRequest, removeFriendship } from './social.js';

/**
 * The signed-in account's blocks (docs/systems/social.md, "Blocking &
 * privacy"; api.md, "Blocks"). A block is stored on the instance that holds
 * the account and names the blocked person by federated identity, so `:userId`
 * (a row id on this instance, native or replicated) is only how the client
 * points at them: the server resolves it to the identity and stores that.
 */

type Db = ReturnType<typeof getDb>;
type BlockRow = typeof schema.userBlocks.$inferSelect;

/** Longest `homeUserId` accepted in the DELETE fallback query. Ids are snowflakes or UUIDs. */
const MAX_HOME_USER_ID_LENGTH = 128;

/**
 * The row this instance shows a blocked person by: their native row when
 * they are homed here, else any row carrying their identity, or null when it
 * holds none.
 */
function shownRowOf(db: Db, identity: BlockIdentity): typeof schema.users.$inferSelect | null {
  const rows = localRowsOfIdentity(db, identity);
  return rows.find((row) => !row.homeInstance) ?? rows[0] ?? null;
}

function toWire(db: Db, row: BlockRow): UserBlock {
  const identity = { homeUserId: row.blockedHomeUserId, homeInstance: row.blockedHomeInstance };
  const user = shownRowOf(db, identity);
  return {
    homeUserId: row.blockedHomeUserId,
    homeInstance: row.blockedHomeInstance,
    createdAt: row.createdAt,
    user: user ? sanitizeUser(user) : null,
  };
}

/**
 * End everything between `callerId` and the person `identity` names, through
 * the same paths an unfriend, a cancel and a decline take: every row of the
 * person is reached, so a friendship or request held under any of them ends,
 * with its WebSocket events and federation relay.
 */
function endRelationships(db: Db, callerId: string, identity: BlockIdentity): void {
  for (const row of localRowsOfIdentity(db, identity)) {
    removeFriendship(db, callerId, row.id);
    const pending = db.select()
      .from(schema.friendRequests)
      .where(and(
        eq(schema.friendRequests.status, 'pending'),
        or(
          and(eq(schema.friendRequests.fromId, callerId), eq(schema.friendRequests.toId, row.id)),
          and(eq(schema.friendRequests.fromId, row.id), eq(schema.friendRequests.toId, callerId)),
        ),
      ))
      .all();
    for (const request of pending) {
      if (request.fromId === callerId) cancelFriendRequest(db, request);
      else answerFriendRequest(db, request, 'declined', callerId);
    }
  }
}

/**
 * The identity a DELETE names when its row is gone: `homeUserId` and
 * `homeInstance` from the query string, or null when they are absent or
 * malformed.
 */
function identityFromQuery(query: { homeUserId?: unknown; homeInstance?: unknown }): BlockIdentity | null {
  const homeUserId = typeof query.homeUserId === 'string' ? query.homeUserId.trim() : '';
  const rawInstance = typeof query.homeInstance === 'string' ? query.homeInstance.trim() : '';
  if (!homeUserId || homeUserId.length > MAX_HOME_USER_ID_LENGTH || !rawInstance) return null;
  const homeInstance = identityHostOf(rawInstance);
  if (!homeInstance) return null;
  return { homeUserId, homeInstance };
}

export async function blockRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/users/@me/blocks — the account's blocks, newest first
  app.get('/api/users/@me/blocks', { preHandler: authenticate }, async (request, reply) => {
    const db = getDb();
    const rows = db.select()
      .from(schema.userBlocks)
      .where(eq(schema.userBlocks.blockerId, request.userId))
      .orderBy(desc(schema.userBlocks.createdAt))
      .all();
    return reply.code(200).send(rows.map((row) => toWire(db, row)));
  });

  // PUT /api/users/@me/blocks/:userId — block the person row `:userId` is
  app.put<{ Params: { userId: string } }>('/api/users/@me/blocks/:userId', {
    preHandler: authenticate,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const db = getDb();
    const caller = db.select().from(schema.users).where(eq(schema.users.id, request.userId)).get();
    if (!caller) return sendError(reply, 401, 'unauthorized');

    const target = db.select().from(schema.users).where(eq(schema.users.id, request.params.userId)).get();
    if (!target) return sendError(reply, 404, 'user_not_found');
    if (target.isDeleted === 1) return sendError(reply, 400, 'block_target_invalid');

    const identity = blockIdentityOf(target);
    if (!identity) return sendError(reply, 400, 'block_target_invalid');

    const callerIdentity = blockIdentityOf(caller);
    if (target.id === caller.id || (callerIdentity && sameBlockIdentity(identity, callerIdentity))) {
      return sendError(reply, 400, 'cannot_block_self');
    }

    const existing = db.select()
      .from(schema.userBlocks)
      .where(and(
        eq(schema.userBlocks.blockerId, caller.id),
        eq(schema.userBlocks.blockedHomeUserId, identity.homeUserId),
        eq(schema.userBlocks.blockedHomeInstance, identity.homeInstance),
      ))
      .get();

    const row: BlockRow = existing ?? {
      id: generateSnowflake(),
      blockerId: caller.id,
      blockedHomeUserId: identity.homeUserId,
      blockedHomeInstance: identity.homeInstance,
      createdAt: Date.now(),
    };
    if (!existing) db.insert(schema.userBlocks).values(row).onConflictDoNothing().run();

    // Also on a repeated block: a friendship or request formed in between
    // (through another instance's relay) ends too.
    endRelationships(db, caller.id, identity);

    const block = toWire(db, row);
    if (!existing) connectionManager.sendToUser(caller.id, { type: 'user_block_added', block });
    return reply.code(existing ? 200 : 201).send(block);
  });

  // DELETE /api/users/@me/blocks/:userId — lift the block of the person row
  // `:userId` is. When this instance no longer holds that row, the query's
  // `homeUserId` + `homeInstance` (as the block list gave them) name the person.
  app.delete<{ Params: { userId: string }; Querystring: { homeUserId?: string; homeInstance?: string } }>('/api/users/@me/blocks/:userId', {
    preHandler: authenticate,
    config: { rateLimit: { max: 30, timeWindow: '1 minute' } },
  }, async (request, reply) => {
    const db = getDb();
    const target = db.select().from(schema.users).where(eq(schema.users.id, request.params.userId)).get();
    const identity = (target ? blockIdentityOf(target) : null) ?? identityFromQuery(request.query);
    if (!identity) return sendError(reply, 404, 'user_not_found');

    const removed = db.delete(schema.userBlocks)
      .where(and(
        eq(schema.userBlocks.blockerId, request.userId),
        eq(schema.userBlocks.blockedHomeUserId, identity.homeUserId),
        eq(schema.userBlocks.blockedHomeInstance, identity.homeInstance),
      ))
      .run();

    if (removed.changes > 0) {
      connectionManager.sendToUser(request.userId, {
        type: 'user_block_removed',
        homeUserId: identity.homeUserId,
        homeInstance: identity.homeInstance,
      });
    }
    return reply.code(200).send({ success: true });
  });
}
