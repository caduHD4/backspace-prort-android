import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_EVERYONE_PERMISSIONS, PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import type { BulkAckResponse } from '@backspace/shared';
import * as schema from '../db/schema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'alice';

const hoisted = vi.hoisted(() => ({
  sent: [] as Array<{ userId: string; event: unknown }>,
  relayed: [] as Array<{ channelId: string; messageId: string; userId: string }>,
}));

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (userId: string, event: unknown) => { hoisted.sent.push({ userId, event }); },
  },
}));

vi.mock('../utils/federationOutbox.js', () => ({
  queueReadStateRelay: (channelId: string, messageId: string, userId: string) => {
    hoisted.relayed.push({ channelId, messageId, userId });
  },
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (req: { userId?: string }) => {
    req.userId = currentUserId;
  },
}));

const NOW = 1_800_000_000_000;

function applyMigrations(db: Database.Database): void {
  const migrationsDir = path.resolve(__dirname, '../../drizzle');
  for (const f of fs.readdirSync(migrationsDir).filter((name) => name.endsWith('.sql')).sort()) {
    const sqlText = fs.readFileSync(path.join(migrationsDir, f), 'utf8');
    for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
      const clean = stmt.trim();
      if (clean) db.exec(clean);
    }
  }
}

function addUser(id: string): void {
  testDb.insert(schema.users).values({
    id, username: id, passwordHash: 'x', homeUserId: id, homeInstance: 'https://local.test', createdAt: NOW,
  }).run();
}

/** Space `sp-1` owned by bob; alice and bob are members, carol is not. Channels `ch-1`, `ch-2` and an empty `ch-empty`. */
function seedSpace(): void {
  testDb.insert(schema.spaces).values({ id: 'sp-1', name: 'Garden', ownerId: 'bob', createdAt: NOW }).run();
  testDb.insert(schema.roles).values({
    id: 'sp-1', spaceId: 'sp-1', name: '@everyone', position: 0,
    permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW,
  }).run();
  for (const id of ['ch-1', 'ch-2', 'ch-empty']) {
    testDb.insert(schema.channels).values({ id, spaceId: 'sp-1', name: id, type: 'text', createdAt: NOW }).run();
  }
  for (const userId of ['alice', 'bob']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: 'sp-1', userId, joinedAt: NOW }).run();
  }
}

function addMessage(id: string, channelId: string): void {
  testDb.insert(schema.messages).values({ id, channelId, userId: 'bob', content: 'hi', type: 'user', createdAt: NOW }).run();
}

function addDm(id: string, members: Array<{ userId: string; closed?: number }>): void {
  testDb.insert(schema.dmChannels).values({ id, ownerId: null, createdAt: NOW }).run();
  for (const m of members) {
    testDb.insert(schema.dmMembers).values({ dmChannelId: id, userId: m.userId, closed: m.closed ?? 0 }).run();
  }
}

function addDmMessage(id: string, dmChannelId: string): void {
  testDb.insert(schema.dmMessages).values({ id, dmChannelId, userId: 'bob', content: 'yo', createdAt: NOW }).run();
}

function pointer(userId: string, channelId: string): string | undefined {
  return testDb.select().from(schema.readStates)
    .where(and(eq(schema.readStates.userId, userId), eq(schema.readStates.channelId, channelId)))
    .get()?.lastReadMessageId;
}

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false });
  const { readStateRoutes } = await import('./readStates.js');
  await app.register(readStateRoutes);
  await app.ready();
  return app;
}

describe('bulk mark as read', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    hoisted.sent.length = 0;
    hoisted.relayed.length = 0;
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    testDb = drizzle(sqlite, { schema });
    applyMigrations(sqlite);
    for (const id of ['alice', 'bob', 'carol']) addUser(id);
    seedSpace();
    currentUserId = 'alice';
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
  });

  describe('POST /api/spaces/:spaceId/ack', () => {
    it('moves every channel to its latest message and announces each one', async () => {
      addMessage('100', 'ch-1');
      addMessage('250', 'ch-1');
      addMessage('90', 'ch-2');
      const res = await app.inject({ method: 'POST', url: '/api/spaces/sp-1/ack' });
      expect(res.statusCode).toBe(200);
      const body = res.json() as BulkAckResponse;
      expect(body.acked).toEqual(expect.arrayContaining([
        { channelId: 'ch-1', messageId: '250' },
        { channelId: 'ch-2', messageId: '90' },
      ]));
      expect(body.acked).toHaveLength(2);
      expect(pointer('alice', 'ch-1')).toBe('250');
      expect(pointer('alice', 'ch-2')).toBe('90');
      expect(hoisted.sent).toEqual(expect.arrayContaining([
        { userId: 'alice', event: { type: 'channel_ack', channelId: 'ch-1', messageId: '250' } },
        { userId: 'alice', event: { type: 'channel_ack', channelId: 'ch-2', messageId: '90' } },
      ]));
      expect(hoisted.sent).toHaveLength(2);
      expect(hoisted.relayed).toHaveLength(2);
    });

    it('compares message ids as numbers, not text', async () => {
      addMessage('900', 'ch-1');
      addMessage('1000', 'ch-1');
      const res = await app.inject({ method: 'POST', url: '/api/spaces/sp-1/ack' });
      expect((res.json() as BulkAckResponse).acked).toEqual([{ channelId: 'ch-1', messageId: '1000' }]);
    });

    it('never moves a pointer backwards and stays silent for channels already read', async () => {
      addMessage('100', 'ch-1');
      addMessage('200', 'ch-2');
      testDb.insert(schema.readStates).values({ userId: 'alice', channelId: 'ch-1', lastReadMessageId: '100', updatedAt: 1 }).run();
      testDb.insert(schema.readStates).values({ userId: 'alice', channelId: 'ch-2', lastReadMessageId: '500', updatedAt: 1 }).run();
      const res = await app.inject({ method: 'POST', url: '/api/spaces/sp-1/ack' });
      expect((res.json() as BulkAckResponse).acked).toEqual([]);
      expect(pointer('alice', 'ch-2')).toBe('500');
      expect(hoisted.sent).toEqual([]);
    });

    it('skips a channel the caller cannot see', async () => {
      addMessage('100', 'ch-1');
      addMessage('300', 'ch-2');
      testDb.insert(schema.channelOverrides).values({
        channelId: 'ch-2', targetType: 'role', targetId: 'sp-1',
        allow: '0', deny: PermissionBits.VIEW_CHANNEL.toString(),
      }).run();
      const res = await app.inject({ method: 'POST', url: '/api/spaces/sp-1/ack' });
      expect((res.json() as BulkAckResponse).acked).toEqual([{ channelId: 'ch-1', messageId: '100' }]);
      expect(pointer('alice', 'ch-2')).toBeUndefined();
      expect(hoisted.sent).toHaveLength(1);
    });

    it('answers an empty space with nothing acked', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/spaces/sp-1/ack' });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ acked: [] });
      expect(hoisted.sent).toEqual([]);
    });

    it('refuses a caller who is not a member', async () => {
      addMessage('100', 'ch-1');
      currentUserId = 'carol';
      const res = await app.inject({ method: 'POST', url: '/api/spaces/sp-1/ack' });
      expect(res.statusCode).toBe(403);
      expect(res.json()).toMatchObject({ code: 'not_space_member' });
      expect(pointer('carol', 'ch-1')).toBeUndefined();
      expect(hoisted.sent).toEqual([]);
    });

    it('answers 404 for an unknown space', async () => {
      const res = await app.inject({ method: 'POST', url: '/api/spaces/nope/ack' });
      expect(res.statusCode).toBe(404);
      expect(res.json()).toMatchObject({ code: 'space_not_found' });
    });
  });

  describe('POST /api/dm/ack', () => {
    it('marks the open DMs read and leaves closed and foreign ones alone', async () => {
      addDm('dm-open', [{ userId: 'alice' }, { userId: 'bob' }]);
      addDm('dm-closed', [{ userId: 'alice', closed: 1 }, { userId: 'bob' }]);
      addDm('dm-foreign', [{ userId: 'bob' }, { userId: 'carol' }]);
      addDm('dm-empty', [{ userId: 'alice' }, { userId: 'bob' }]);
      addDmMessage('10', 'dm-open');
      addDmMessage('20', 'dm-open');
      addDmMessage('30', 'dm-closed');
      addDmMessage('40', 'dm-foreign');
      const res = await app.inject({ method: 'POST', url: '/api/dm/ack' });
      expect(res.statusCode).toBe(200);
      expect((res.json() as BulkAckResponse).acked).toEqual([{ channelId: 'dm-open', messageId: '20' }]);
      expect(pointer('alice', 'dm-open')).toBe('20');
      expect(pointer('alice', 'dm-closed')).toBeUndefined();
      expect(pointer('alice', 'dm-foreign')).toBeUndefined();
      expect(hoisted.sent).toEqual([{ userId: 'alice', event: { type: 'channel_ack', channelId: 'dm-open', messageId: '20' } }]);
      expect(hoisted.relayed).toEqual([{ channelId: 'dm-open', messageId: '20', userId: 'alice' }]);
    });
  });
});
