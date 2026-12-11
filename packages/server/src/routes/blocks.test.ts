import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FederationRelayEvent, UserBlock } from '@backspace/shared';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';

setWorkerId(41);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'ana';

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../utils/auth.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/auth.js')>();
  return {
    ...actual,
    authenticate: async (req: { userId?: string }) => {
      req.userId = currentUserId;
    },
  };
});

const sendToUser = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (...args: unknown[]) => sendToUser(...args),
    sendToSpace: vi.fn(),
    sendToDmMembers: vi.fn(),
    sendToAdmins: vi.fn(),
    getAllOnlineUserIds: () => [],
    getRoom: () => undefined,
    getUserRoom: () => undefined,
    leaveCurrentRoom: vi.fn(() => false),
    destroyRoom: vi.fn(),
    clearVoiceUserStatus: vi.fn(),
    setUserShowActivity: vi.fn(),
    clearUserActivities: vi.fn(),
    getUserStatus: vi.fn(() => 'online'),
    getUserActivities: vi.fn(() => []),
    isUserOnline: vi.fn(() => false),
    forceDisconnectUser: vi.fn(),
    lateBindFederatedCall: vi.fn(),
  },
}));

vi.mock('../utils/federationOutbox.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/federationOutbox.js')>();
  return {
    ...actual,
    isFederationRelayEnabled: () => false,
    appendMutationLog: vi.fn(),
    queueOutboxEvent: vi.fn(),
    queueDmCloseRelay: vi.fn(),
    queueDmRelay: vi.fn(),
    sendTypingRelay: vi.fn(),
    queueGroupMetadataRelay: vi.fn(),
  };
});

vi.mock('../utils/federationAuth.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/federationAuth.js')>();
  return { ...actual, getOurOrigin: () => 'https://home.test' };
});

vi.mock('../utils/embedResolver.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/embedResolver.js')>();
  return { ...actual, resolveEmbeds: vi.fn(async () => {}), reResolveEmbeds: vi.fn(async () => {}) };
});

function applyMigrations(db: Database.Database): void {
  const dir = path.resolve(__dirname, '../../drizzle');
  for (const f of fs.readdirSync(dir).filter((name) => name.endsWith('.sql')).sort()) {
    const sqlText = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

const NOW = 1_800_000_000_000;

function seedNative(id: string): void {
  testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: NOW }).run();
}

function seedReplica(id: string, homeUserId: string, homeInstance: string): void {
  testDb.insert(schema.users).values({
    id,
    username: `${id}@orbit.test`,
    passwordHash: '!federation-replicated',
    homeUserId,
    homeInstance,
    createdAt: NOW,
  }).run();
}

function seedFriends(a: string, b: string): void {
  testDb.insert(schema.friends).values({ userId: a, friendId: b, createdAt: NOW }).run();
}

function seedRequest(id: string, fromId: string, toId: string): void {
  testDb.insert(schema.friendRequests).values({ id, fromId, toId, status: 'pending', createdAt: NOW }).run();
}

function seedOneOnOne(id: string, a: string, b: string): void {
  testDb.insert(schema.dmChannels).values({ id, ownerId: null, createdAt: NOW }).run();
  testDb.insert(schema.dmMembers).values({ dmChannelId: id, userId: a }).run();
  testDb.insert(schema.dmMembers).values({ dmChannelId: id, userId: b }).run();
}

function seedSharedSpace(memberIds: string[]): void {
  testDb.insert(schema.spaces).values({ id: 'space', name: 'Space', ownerId: memberIds[0]!, createdAt: NOW }).run();
  for (const userId of memberIds) testDb.insert(schema.spaceMembers).values({ spaceId: 'space', userId, joinedAt: NOW }).run();
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const { blockRoutes } = await import('./blocks.js');
  const { socialRoutes } = await import('./social.js');
  const { dmRoutes } = await import('./dm.js');
  const { userRoutes } = await import('./users.js');
  await app.register(blockRoutes);
  await app.register(socialRoutes);
  await app.register(dmRoutes);
  await app.register(userRoutes);
  await app.ready();
  return app;
}

let app: FastifyInstance;

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  for (const id of ['ana', 'bob', 'carol']) seedNative(id);
  currentUserId = 'ana';
  sendToUser.mockClear();
  app = await buildApp();
});

function as(userId: string): void {
  currentUserId = userId;
}

async function block(userId: string) {
  return app.inject({ method: 'PUT', url: `/api/users/@me/blocks/${userId}` });
}

async function sendDm(channelId: string, content = 'hello') {
  return app.inject({ method: 'POST', url: `/api/dm/${channelId}/messages`, payload: { content } });
}

describe('block API', () => {
  it('blocks, lists and unblocks a local user by their identity', async () => {
    const res = await block('bob');
    expect(res.statusCode).toBe(201);
    const created = res.json() as UserBlock;
    expect(created).toMatchObject({ homeUserId: 'bob', homeInstance: 'home.test' });
    expect(created.user?.id).toBe('bob');
    expect(sendToUser).toHaveBeenCalledWith('ana', expect.objectContaining({ type: 'user_block_added' }));

    // Blocking again is idempotent.
    expect((await block('bob')).statusCode).toBe(200);
    expect(testDb.select().from(schema.userBlocks).all()).toHaveLength(1);

    const list = await app.inject({ method: 'GET', url: '/api/users/@me/blocks' });
    expect(list.statusCode).toBe(200);
    expect((list.json() as UserBlock[]).map((b) => b.homeUserId)).toEqual(['bob']);

    const removed = await app.inject({ method: 'DELETE', url: '/api/users/@me/blocks/bob' });
    expect(removed.statusCode).toBe(200);
    expect(testDb.select().from(schema.userBlocks).all()).toHaveLength(0);
    expect(sendToUser).toHaveBeenCalledWith('ana', { type: 'user_block_removed', homeUserId: 'bob', homeInstance: 'home.test' });
  });

  it('refuses to block yourself, an unknown row and a deleted one', async () => {
    expect((await block('ana')).json()).toMatchObject({ code: 'cannot_block_self' });
    expect((await block('nobody')).json()).toMatchObject({ code: 'user_not_found' });
    testDb.update(schema.users).set({ isDeleted: 1 }).where(eq(schema.users.id, 'carol')).run();
    expect((await block('carol')).json()).toMatchObject({ code: 'block_target_invalid' });
  });

  it('ends the friendship and pending requests through the social paths', async () => {
    seedFriends('ana', 'bob');
    seedRequest('in-req', 'carol', 'ana');
    seedRequest('out-req', 'ana', 'carol');
    await block('bob');
    expect(testDb.select().from(schema.friends).all()).toHaveLength(0);
    expect(sendToUser).toHaveBeenCalledWith('bob', { type: 'friend_removed', userId: 'ana' });

    await block('carol');
    expect(testDb.select().from(schema.friendRequests).where(eq(schema.friendRequests.id, 'out-req')).get()).toBeUndefined();
    expect(testDb.select().from(schema.friendRequests).where(eq(schema.friendRequests.id, 'in-req')).get()?.status).toBe('declined');
    expect(sendToUser).toHaveBeenCalledWith('carol', expect.objectContaining({ type: 'friend_request_cancelled', requestId: 'out-req' }));
    expect(sendToUser).toHaveBeenCalledWith('carol', expect.objectContaining({ type: 'friend_request_declined', requestId: 'in-req' }));
  });

  it('keys a block by federated identity, so every row of the person is blocked', async () => {
    // Two rows of the same remote person, their home spelled two ways.
    seedReplica('dave-1', 'remote-dave', 'orbit.test');
    seedReplica('dave-2', 'remote-dave', 'https://orbit.test');
    seedOneOnOne('dm-dave', 'ana', 'dave-2');

    const res = await block('dave-1');
    expect(res.json()).toMatchObject({ homeUserId: 'remote-dave', homeInstance: 'orbit.test' });

    const { hasBlocked } = await import('../utils/userBlocks.js');
    const dave2 = testDb.select().from(schema.users).where(eq(schema.users.id, 'dave-2')).get()!;
    expect(hasBlocked(testDb, 'ana', dave2)).toBe(true);

    as('dave-2');
    expect((await sendDm('dm-dave')).json()).toMatchObject({ code: 'dm_not_allowed' });

    // Unblocking through the other row lifts it.
    as('ana');
    await app.inject({ method: 'DELETE', url: '/api/users/@me/blocks/dave-2' });
    expect(hasBlocked(testDb, 'ana', dave2)).toBe(false);
  });

  it('blocks by identity from the query, which wins over a row with the same id', async () => {
    // A remote person whose home id equals a local row id ('bob').
    const res = await app.inject({ method: 'PUT', url: '/api/users/@me/blocks/bob?homeUserId=bob&homeInstance=https://orbit.test' });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ homeUserId: 'bob', homeInstance: 'orbit.test', user: null });
    const { hasBlocked } = await import('../utils/userBlocks.js');
    const localBob = testDb.select().from(schema.users).where(eq(schema.users.id, 'bob')).get()!;
    expect(hasBlocked(testDb, 'ana', localBob)).toBe(false);

    expect((await app.inject({ method: 'PUT', url: '/api/users/@me/blocks/x?homeUserId=bob' })).json()).toMatchObject({ code: 'validation_failed' });
    expect((await app.inject({ method: 'PUT', url: '/api/users/@me/blocks/ana?homeUserId=ana&homeInstance=home.test' })).json()).toMatchObject({ code: 'cannot_block_self' });
  });

  it('unblocks by identity when this instance no longer holds the row', async () => {
    seedReplica('dave-1', 'remote-dave', 'orbit.test');
    await block('dave-1');
    testDb.delete(schema.users).where(eq(schema.users.id, 'dave-1')).run();
    expect((await app.inject({ method: 'GET', url: '/api/users/@me/blocks' })).json()).toEqual([
      expect.objectContaining({ homeUserId: 'remote-dave', user: null }),
    ]);
    const res = await app.inject({ method: 'DELETE', url: '/api/users/@me/blocks/dave-1?homeUserId=remote-dave&homeInstance=orbit.test' });
    expect(res.statusCode).toBe(200);
    expect(testDb.select().from(schema.userBlocks).all()).toHaveLength(0);
  });
});

describe('what a block refuses', () => {
  beforeEach(async () => {
    seedOneOnOne('dm-ab', 'ana', 'bob');
    await block('bob');
  });

  it('refuses DMs both ways, with a neutral code for the blocked side', async () => {
    as('bob');
    expect((await app.inject({ method: 'POST', url: '/api/dm', payload: { userId: 'ana' } })).json()).toMatchObject({ code: 'dm_not_allowed' });
    expect((await sendDm('dm-ab')).json()).toMatchObject({ code: 'dm_not_allowed' });

    as('ana');
    // The blocker may open the conversation; writing in it asks to unblock.
    expect((await app.inject({ method: 'POST', url: '/api/dm', payload: { userId: 'bob' } })).statusCode).toBe(200);
    const res = await sendDm('dm-ab');
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'user_blocked' });
    expect(testDb.select().from(schema.dmMessages).all()).toHaveLength(0);
  });

  it('refuses friend requests both ways', async () => {
    as('bob');
    expect((await app.inject({ method: 'POST', url: '/api/social/requests', payload: { username: 'ana' } })).json()).toMatchObject({ code: 'friend_request_not_allowed' });
    as('ana');
    expect((await app.inject({ method: 'POST', url: '/api/social/requests', payload: { username: 'bob' } })).json()).toMatchObject({ code: 'user_blocked' });
    expect(testDb.select().from(schema.friendRequests).all()).toHaveLength(0);
  });

  it('allows DMs again after unblocking', async () => {
    await app.inject({ method: 'DELETE', url: '/api/users/@me/blocks/bob' });
    as('bob');
    expect((await sendDm('dm-ab')).statusCode).toBe(201);
  });
});

describe('privacy settings', () => {
  async function setPolicies(payload: Record<string, unknown>) {
    return app.inject({ method: 'PATCH', url: '/api/users/@me', payload });
  }

  it('stores the policies in the self projection only', async () => {
    const res = await setPolicies({ dmPolicy: 'friends', friendRequestPolicy: 'mutual_spaces' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ dmPolicy: 'friends', friendRequestPolicy: 'mutual_spaces' });

    as('bob');
    const publicView = (await app.inject({ method: 'GET', url: '/api/users/ana' })).json() as Record<string, unknown>;
    expect(publicView.id).toBe('ana');
    expect(publicView).not.toHaveProperty('dmPolicy');
    expect(publicView).not.toHaveProperty('friendRequestPolicy');
  });

  it('refuses unknown policy values', async () => {
    expect((await setPolicies({ dmPolicy: 'nobody' })).json()).toMatchObject({ code: 'validation_failed' });
    expect((await setPolicies({ friendRequestPolicy: 'friends' })).json()).toMatchObject({ code: 'validation_failed' });
  });

  it('friends-only DMs refuse a non-friend and admit a friend', async () => {
    await setPolicies({ dmPolicy: 'friends' });
    seedFriends('bob', 'ana');
    as('carol');
    expect((await app.inject({ method: 'POST', url: '/api/dm', payload: { userId: 'ana' } })).json()).toMatchObject({ code: 'dm_not_allowed' });
    as('bob');
    expect((await app.inject({ method: 'POST', url: '/api/dm', payload: { userId: 'ana' } })).statusCode).toBe(201);
  });

  it('friends-and-space-members admits a space member, and a conversation the recipient answered stays open', async () => {
    await setPolicies({ dmPolicy: 'friends_and_space_members' });
    seedOneOnOne('dm-ac', 'ana', 'carol');
    as('carol');
    expect((await sendDm('dm-ac')).json()).toMatchObject({ code: 'dm_not_allowed' });

    seedSharedSpace(['ana', 'carol']);
    expect((await sendDm('dm-ac')).statusCode).toBe(201);

    // Out of the space, but ana wrote in the conversation: carol may answer.
    testDb.delete(schema.spaceMembers).run();
    as('ana');
    expect((await sendDm('dm-ac', 'hi carol')).statusCode).toBe(201);
    as('carol');
    expect((await sendDm('dm-ac', 'hi ana')).statusCode).toBe(201);
  });

  it('mutual-spaces friend requests refuse a stranger and admit a space member; nobody refuses all', async () => {
    await setPolicies({ friendRequestPolicy: 'mutual_spaces' });
    as('carol');
    expect((await app.inject({ method: 'POST', url: '/api/social/requests', payload: { username: 'ana' } })).json()).toMatchObject({ code: 'friend_request_not_allowed' });
    seedSharedSpace(['ana', 'carol']);
    expect((await app.inject({ method: 'POST', url: '/api/social/requests', payload: { username: 'ana' } })).statusCode).toBe(201);

    as('ana');
    await setPolicies({ friendRequestPolicy: 'nobody' });
    as('bob');
    expect((await app.inject({ method: 'POST', url: '/api/social/requests', payload: { username: 'ana' } })).json()).toMatchObject({ code: 'friend_request_not_allowed' });
  });
});

describe('inbound federation', () => {
  function seedPeer(): void {
    testDb.insert(schema.federationPeers).values({
      id: 'peer-orbit',
      origin: 'https://orbit.test',
      hmacSecret: 'a'.repeat(64),
      status: 'active',
      nonceSupported: 1,
      createdAt: NOW,
      consecutiveFailures: 0,
      consecutiveAuthFailures: 0,
    } as typeof schema.federationPeers.$inferInsert).run();
  }

  it('refuses a relayed friend request from a blocked identity as a terminal refusal', async () => {
    seedPeer();
    seedReplica('dave-1', 'remote-dave', 'orbit.test');
    await block('dave-1');

    const event: FederationRelayEvent = {
      eventType: 'friend_request_create',
      contextType: 'friend',
      messageId: 'friend_req:ana:remote-dave:1',
      encryptionVersion: 0,
      timestamp: NOW,
      friendship: {
        from: { homeUserId: 'remote-dave', homeInstance: 'https://orbit.test' },
        to: { homeUserId: 'ana', homeInstance: 'https://home.test' },
        status: 'pending',
        createdAt: NOW,
      },
    };
    const { processRelayEvents } = await import('./federation.js');
    const result = await processRelayEvents([event], 'https://orbit.test', 'https://orbit.test', testDb);
    expect(result.accepted).toEqual([]);
    expect(result.rejected).toEqual([{ messageId: event.messageId, reason: 'friend_request_not_allowed' }]);
    expect(testDb.select().from(schema.friendRequests).all()).toHaveLength(0);

    const { classifyRejection } = await import('../utils/federationRejections.js');
    expect(classifyRejection('friend_request_create', 'friend_request_not_allowed')).toBe('refused');
    expect(classifyRejection('create', 'dm_not_allowed')).toBe('refused');
  });

  it('refuses a relayed 1-on-1 message from a blocked identity without creating a conversation', async () => {
    seedPeer();
    seedReplica('dave-1', 'remote-dave', 'orbit.test');
    await block('dave-1');

    const event: FederationRelayEvent = {
      eventType: 'create',
      contextType: 'dm',
      messageId: 'remote-msg-1',
      encryptionVersion: 0,
      timestamp: NOW,
      participants: [
        { homeUserId: 'remote-dave', homeInstance: 'https://orbit.test' },
        { homeUserId: 'ana', homeInstance: 'https://home.test' },
      ],
      message: {
        homeUserId: 'remote-dave',
        homeInstance: 'https://orbit.test',
        content: 'hello',
        createdAt: NOW,
      },
    } as FederationRelayEvent;
    const { processRelayEvents } = await import('./federation.js');
    const result = await processRelayEvents([event], 'https://orbit.test', 'https://orbit.test', testDb);
    expect(result.rejected).toEqual([{ messageId: 'remote-msg-1', reason: 'dm_not_allowed' }]);
    expect(testDb.select().from(schema.dmChannels).all()).toHaveLength(0);
    expect(testDb.select().from(schema.dmMessages).all()).toHaveLength(0);
  });
});
