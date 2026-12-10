import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId, generateSnowflake } from '../utils/snowflake.js';
import {
  DEFAULT_EVERYONE_PERMISSIONS,
  PermissionBits,
  permissionsToString,
} from '@backspace/shared/src/permissions.js';
import { MAX_CHANNEL_PINS, type MessageWithUser } from '@backspace/shared';
import { parseChannelSystemEvent } from '@backspace/shared/src/channelSystemEvents.js';

setWorkerId(5);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'owner';

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (req: { userId?: string }) => {
    req.userId = currentUserId;
  },
}));

const sendToChannel = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: vi.fn(),
    sendToChannel: (...args: unknown[]) => sendToChannel(...args),
    sendToSpace: vi.fn(),
    sendToDmMembers: vi.fn(),
    sendToRoom: vi.fn(),
    sendToAdmins: vi.fn(),
    getUserRoom: () => undefined,
    getRoom: () => undefined,
    getAllRooms: () => new Map(),
    getAllOnlineUserIds: () => [],
  },
}));

vi.mock('../utils/embedResolver.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/embedResolver.js')>();
  return { ...actual, resolveEmbeds: vi.fn(async () => {}), reResolveEmbeds: vi.fn(async () => {}) };
});

let app: FastifyInstance;
const SPACE = 'space';
const CHANNEL = 'channel';
const OTHER_CHANNEL = 'other-channel';
const NOW = 1_800_000_000_000;

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const dir = path.resolve(__dirname, '../../drizzle');
  for (const file of fs.readdirSync(dir).filter(f => f.endsWith('.sql')).sort()) {
    for (const sql of fs.readFileSync(path.join(dir, file), 'utf8').split(/-->\s*statement-breakpoint/)) {
      if (sql.trim()) sqlite.exec(sql);
    }
  }
  testDb = drizzle(sqlite, { schema });
  for (const id of ['owner', 'member', 'mod', 'blind']) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'test', createdAt: NOW }).run();
  }
  testDb.insert(schema.spaces).values({ id: SPACE, name: SPACE, ownerId: 'owner', createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: SPACE, spaceId: SPACE, name: '@everyone', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: 'mods', spaceId: SPACE, name: 'mods', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS | PermissionBits.MANAGE_MESSAGES), createdAt: NOW }).run();
  for (const userId of ['member', 'mod', 'blind']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE, userId, joinedAt: NOW }).run();
  }
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE, userId: 'mod', roleId: 'mods' }).run();
  testDb.insert(schema.channels).values({ id: CHANNEL, spaceId: SPACE, name: CHANNEL, type: 'text', createdAt: NOW }).run();
  testDb.insert(schema.channels).values({ id: OTHER_CHANNEL, spaceId: SPACE, name: OTHER_CHANNEL, type: 'text', createdAt: NOW }).run();
  currentUserId = 'mod';
  sendToChannel.mockClear();
  app = Fastify();
  const { pinRoutes } = await import('./pins.js');
  const { messageRoutes } = await import('./messages.js');
  await app.register(pinRoutes);
  await app.register(messageRoutes);
  await app.ready();
});
afterEach(async () => { await app.close(); sqlite.close(); });

let clock = NOW;
function seed(content: string, channelId = CHANNEL, type: 'user' | 'system' = 'user'): string {
  const id = generateSnowflake();
  testDb.insert(schema.messages).values({ id, channelId, userId: 'member', type, content, createdAt: clock++ }).run();
  return id;
}

const pinUrl = (messageId: string, channelId = CHANNEL) => `/api/channels/${channelId}/pins/${messageId}`;
const pinCount = () => testDb.select().from(schema.messagePins).all().length;

describe('pin permissions', () => {
  it('refuses pin and unpin without MANAGE_MESSAGES', async () => {
    const id = seed('hello');
    currentUserId = 'member';
    const put = await app.inject({ method: 'PUT', url: pinUrl(id) });
    expect(put.statusCode).toBe(403);
    expect(put.json()).toMatchObject({ code: 'missing_permission' });
    const del = await app.inject({ method: 'DELETE', url: pinUrl(id) });
    expect(del.statusCode).toBe(403);
    expect(pinCount()).toBe(0);
    expect(sendToChannel).not.toHaveBeenCalled();
  });

  it('answers a channel the caller cannot see as not found', async () => {
    const id = seed('hello');
    testDb.insert(schema.channelOverrides).values({
      channelId: CHANNEL, targetType: 'member', targetId: 'mod',
      allow: '0', deny: permissionsToString(PermissionBits.VIEW_CHANNEL),
    }).run();
    const res = await app.inject({ method: 'PUT', url: pinUrl(id) });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toMatchObject({ code: 'channel_not_found' });
  });

  it('lets the space owner pin', async () => {
    currentUserId = 'owner';
    const res = await app.inject({ method: 'PUT', url: pinUrl(seed('hello')) });
    expect(res.statusCode).toBe(200);
  });

  it('refuses a message of another channel and a system row', async () => {
    const foreign = seed('elsewhere', OTHER_CHANNEL);
    const missing = await app.inject({ method: 'PUT', url: pinUrl(foreign) });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ code: 'message_not_found' });
    const notice = seed('{"event":"channel_poke"}', CHANNEL, 'system');
    const system = await app.inject({ method: 'PUT', url: pinUrl(notice) });
    expect(system.statusCode).toBe(400);
    expect(system.json()).toMatchObject({ code: 'message_not_pinnable' });
    expect(pinCount()).toBe(0);
  });
});

describe('pin and unpin', () => {
  it('is idempotent in both directions and broadcasts once per change', async () => {
    const id = seed('keep this');
    const first = await app.inject({ method: 'PUT', url: pinUrl(id) });
    const again = await app.inject({ method: 'PUT', url: pinUrl(id) });
    expect(first.statusCode).toBe(200);
    expect(again.json()).toEqual(first.json());
    expect(pinCount()).toBe(1);
    expect(sendToChannel).toHaveBeenCalledTimes(1);

    expect((await app.inject({ method: 'DELETE', url: pinUrl(id) })).json()).toMatchObject({ pinned: false });
    expect((await app.inject({ method: 'DELETE', url: pinUrl(id) })).statusCode).toBe(200);
    expect(pinCount()).toBe(0);
    expect(sendToChannel).toHaveBeenCalledTimes(2);
  });

  it('emits channel_pins_update to the channel audience with a pin notice', async () => {
    const id = seed('keep this');
    await app.inject({ method: 'PUT', url: pinUrl(id) });
    expect(sendToChannel).toHaveBeenCalledWith(SPACE, CHANNEL, expect.objectContaining({
      type: 'channel_pins_update', channelId: CHANNEL, messageId: id, pinned: true, pinnedBy: 'mod',
    }));
    const event = sendToChannel.mock.calls[0]![2] as { systemMessage: MessageWithUser; message: MessageWithUser };
    expect(event.message.pinnedAt).toEqual(expect.any(Number));
    expect(event.systemMessage).toMatchObject({ type: 'system', userId: 'mod' });
    expect(parseChannelSystemEvent(event.systemMessage.content)).toEqual({ event: 'channel_pin', messageId: id });
    expect(testDb.select().from(schema.messages).where(eq(schema.messages.type, 'system')).all()).toHaveLength(1);

    await app.inject({ method: 'DELETE', url: pinUrl(id) });
    expect(sendToChannel).toHaveBeenLastCalledWith(SPACE, CHANNEL, expect.objectContaining({
      type: 'channel_pins_update', messageId: id, pinned: false, pinnedBy: null, pinnedAt: null,
    }));
    expect(testDb.select().from(schema.messages).where(eq(schema.messages.type, 'system')).all()).toHaveLength(1);
  });

  it('refuses the pin past the limit and takes it again after an unpin', async () => {
    const ids: string[] = [];
    for (let i = 0; i < MAX_CHANNEL_PINS; i++) {
      const id = seed(`m${i}`);
      ids.push(id);
      expect((await app.inject({ method: 'PUT', url: pinUrl(id) })).statusCode).toBe(200);
    }
    const extra = seed('one too many');
    const refused = await app.inject({ method: 'PUT', url: pinUrl(extra) });
    expect(refused.statusCode).toBe(409);
    expect(refused.json()).toMatchObject({ code: 'pin_limit_reached', details: { max: MAX_CHANNEL_PINS } });
    // An already pinned message still answers, the limit does not apply to it.
    expect((await app.inject({ method: 'PUT', url: pinUrl(ids[0]!) })).statusCode).toBe(200);
    await app.inject({ method: 'DELETE', url: pinUrl(ids[0]!) });
    expect((await app.inject({ method: 'PUT', url: pinUrl(extra) })).statusCode).toBe(200);
    // The limit is per channel.
    expect((await app.inject({ method: 'PUT', url: pinUrl(seed('there', OTHER_CHANNEL), OTHER_CHANNEL) })).statusCode).toBe(200);
  });
});

describe('listing pins', () => {
  it('returns hydrated messages, newest pin first, with pinnedAt', async () => {
    const a = seed('first'); const b = seed('second'); const c = seed('third');
    testDb.insert(schema.reactions).values({ id: generateSnowflake(), messageId: a, userId: 'owner', emoji: '👍', createdAt: NOW }).run();
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const [i, id] of [b, a, c].entries()) {
        vi.setSystemTime(NOW + 1000 * (i + 1));
        await app.inject({ method: 'PUT', url: pinUrl(id) });
      }
    } finally {
      vi.useRealTimers();
    }
    currentUserId = 'member';
    const res = await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/pins` });
    expect(res.statusCode).toBe(200);
    const body = res.json() as MessageWithUser[];
    expect(body.map(m => m.id)).toEqual([c, a, b]);
    expect(body[0]!.user.username).toBe('member');
    expect(body[1]!.reactions).toHaveLength(1);
    expect(body.every(m => typeof m.pinnedAt === 'number')).toBe(true);
    expect(body.map(m => m.pinnedAt)).toEqual([NOW + 3000, NOW + 2000, NOW + 1000]);
  });

  it('is empty without pins and refuses a viewer without history access', async () => {
    const empty = await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/pins` });
    expect(empty.json()).toEqual([]);
    currentUserId = 'blind';
    testDb.insert(schema.channelOverrides).values({
      channelId: CHANNEL, targetType: 'member', targetId: 'blind',
      allow: '0', deny: permissionsToString(PermissionBits.READ_MESSAGE_HISTORY),
    }).run();
    const res = await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/pins` });
    expect(res.statusCode).toBe(403);
  });

  it('marks pinned messages in the history', async () => {
    const id = seed('pinned');
    seed('plain');
    await app.inject({ method: 'PUT', url: pinUrl(id) });
    const res = await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/messages` });
    const byId = new Map((res.json() as MessageWithUser[]).map(m => [m.id, m]));
    expect(byId.get(id)?.pinnedAt).toEqual(expect.any(Number));
    expect([...byId.values()].filter(m => m.pinnedAt === null)).toHaveLength(2);
  });
});

describe('pins go with their message', () => {
  it('cascades when the message is deleted over REST', async () => {
    const id = seed('doomed');
    await app.inject({ method: 'PUT', url: pinUrl(id) });
    currentUserId = 'mod';
    const res = await app.inject({ method: 'DELETE', url: `/api/messages/${id}` });
    expect(res.statusCode).toBe(200);
    expect(pinCount()).toBe(0);
  });

  it('cascades when the channel is deleted', async () => {
    await app.inject({ method: 'PUT', url: pinUrl(seed('doomed')) });
    testDb.delete(schema.messages).where(eq(schema.messages.channelId, CHANNEL)).run();
    testDb.delete(schema.channels).where(eq(schema.channels.id, CHANNEL)).run();
    expect(pinCount()).toBe(0);
  });

  it('keeps the pin when the pinner is removed', async () => {
    const id = seed('stays');
    await app.inject({ method: 'PUT', url: pinUrl(id) });
    sqlite.prepare('DELETE FROM space_members WHERE user_id = ?').run('mod');
    testDb.delete(schema.messages).where(eq(schema.messages.userId, 'mod')).run();
    sqlite.prepare('DELETE FROM member_roles WHERE user_id = ?').run('mod');
    testDb.delete(schema.users).where(eq(schema.users.id, 'mod')).run();
    const pin = testDb.select().from(schema.messagePins).get();
    expect(pin?.messageId).toBe(id);
    expect(pin?.pinnedBy).toBeNull();
  });
});
