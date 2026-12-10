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
  PermissionBits,
  DEFAULT_EVERYONE_PERMISSIONS,
  permissionsToString,
} from '@backspace/shared/src/permissions.js';

setWorkerId(33);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'member';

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

const sendToUser = vi.fn();
const sendToChannel = vi.fn();
const sendToSpace = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (...args: unknown[]) => sendToUser(...args),
    sendToChannel: (...args: unknown[]) => sendToChannel(...args),
    sendToSpace: (...args: unknown[]) => sendToSpace(...args),
    sendToDmMembers: vi.fn(),
    sendToRoom: vi.fn(),
    sendToAdmins: vi.fn(),
    getUserRoom: () => undefined,
    getRoom: () => undefined,
    getAllRooms: () => new Map(),
    getAllOnlineUserIds: () => [],
  },
}));

// Embed resolution performs network work; the mass-mention rules are unrelated to it.
vi.mock('../utils/embedResolver.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/embedResolver.js')>();
  return {
    ...actual,
    resolveEmbeds: vi.fn(async () => {}),
    reResolveEmbeds: vi.fn(async () => {}),
  };
});


let app: FastifyInstance;
const SPACE = 'space';
const CHANNEL = 'channel';
const VOICE = 'voice';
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
  for (const id of ['owner', 'member']) testDb.insert(schema.users).values({ id, username: id, passwordHash: 'test', createdAt: NOW }).run();
  testDb.insert(schema.spaces).values({ id: SPACE, name: SPACE, ownerId: 'owner', createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: SPACE, spaceId: SPACE, name: '@everyone', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW }).run();
  testDb.insert(schema.spaceMembers).values({ spaceId: SPACE, userId: 'member', joinedAt: NOW }).run();
  testDb.insert(schema.channels).values({ id: CHANNEL, spaceId: SPACE, name: CHANNEL, type: 'text', createdAt: NOW }).run();
  testDb.insert(schema.channels).values({ id: VOICE, spaceId: SPACE, name: VOICE, type: 'voice', createdAt: NOW }).run();
  currentUserId = 'member';
  sendToUser.mockClear(); sendToChannel.mockClear(); sendToSpace.mockClear();
  app = Fastify();
  const { messageRoutes } = await import('./messages.js');
  const { channelRoutes } = await import('./channels.js');
  await app.register(messageRoutes);
  await app.register(channelRoutes);
  await app.ready();
});
afterEach(async () => { await app.close(); sqlite.close(); });

function setSlowmode(seconds: number): void {
  testDb.update(schema.channels).set({ slowmodeSeconds: seconds }).where(eq(schema.channels.id, CHANNEL)).run();
}
function seedOwnMessage(agoMs: number, userId = 'member'): void {
  testDb.insert(schema.messages).values({ id: generateSnowflake(), channelId: CHANNEL, userId, content: 'earlier', createdAt: Date.now() - agoMs }).run();
}
function messageCount(): number {
  return testDb.select().from(schema.messages).all().length;
}
function post(content = 'hello') {
  return app.inject({ method: 'POST', url: '/api/channels/' + CHANNEL + '/messages', payload: { content } });
}
async function ws(event: Record<string, unknown>): Promise<void> {
  const { handleClientEvent } = await import('../ws/events.js');
  handleClientEvent(event, currentUserId, currentUserId, {} as never, false);
}

describe('slowmode on sending', () => {
  it('lets messages through when the channel has none', async () => {
    seedOwnMessage(10);
    expect((await post()).statusCode).toBe(201);
  });

  it('refuses a REST send inside the window with the seconds left, and stores nothing', async () => {
    setSlowmode(10);
    seedOwnMessage(3_000);
    const res = await post();
    expect(res.statusCode).toBe(429);
    expect(res.json()).toMatchObject({ code: 'slowmode_active', retryAfter: 7 });
    expect(res.headers['retry-after']).toBe('7');
    expect(messageCount()).toBe(1);
  });

  it('admits the first message, then refuses the next one', async () => {
    setSlowmode(30);
    expect((await post('one')).statusCode).toBe(201);
    const second = await post('two');
    expect(second.statusCode).toBe(429);
    expect(second.json().retryAfter).toBeGreaterThanOrEqual(29);
  });

  it('admits a send once the window has passed', async () => {
    setSlowmode(10);
    seedOwnMessage(11_000);
    expect((await post()).statusCode).toBe(201);
  });

  it('counts only the sender\'s own messages', async () => {
    setSlowmode(10);
    seedOwnMessage(1_000, 'owner');
    expect((await post()).statusCode).toBe(201);
  });

  it('exempts MANAGE_MESSAGES, MANAGE_CHANNELS and the owner', async () => {
    setSlowmode(60);
    seedOwnMessage(1_000);
    for (const bit of [PermissionBits.MANAGE_MESSAGES, PermissionBits.MANAGE_CHANNELS]) {
      testDb.update(schema.roles).set({ permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS | bit) }).where(eq(schema.roles.id, SPACE)).run();
      expect((await post()).statusCode).toBe(201);
    }
    testDb.update(schema.roles).set({ permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS) }).where(eq(schema.roles.id, SPACE)).run();
    currentUserId = 'owner';
    seedOwnMessage(1_000, 'owner');
    expect((await post()).statusCode).toBe(201);
  });

  it('holds the WebSocket send path to the same rule', async () => {
    setSlowmode(10);
    seedOwnMessage(2_000);
    await ws({ type: 'message_create', channelId: CHANNEL, content: 'over ws' });
    expect(messageCount()).toBe(1);
    expect(sendToUser).toHaveBeenCalledWith('member', expect.objectContaining({ type: 'error', code: 'slowmode_active', retryAfter: 8 }));
  });
});

describe('PATCH /api/channels/:id slowmodeSeconds', () => {
  function patch(id: string, payload: Record<string, unknown>) {
    return app.inject({ method: 'PATCH', url: '/api/channels/' + id, payload });
  }

  it('needs MANAGE_CHANNELS', async () => {
    const res = await patch(CHANNEL, { slowmodeSeconds: 30 });
    expect(res.statusCode).toBe(403);
  });

  it('stores a preset and returns it on the channel', async () => {
    currentUserId = 'owner';
    const res = await patch(CHANNEL, { slowmodeSeconds: 30 });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: CHANNEL, slowmodeSeconds: 30 });
    expect(testDb.select().from(schema.channels).where(eq(schema.channels.id, CHANNEL)).get()?.slowmodeSeconds).toBe(30);
    expect((await patch(CHANNEL, { slowmodeSeconds: 0 })).json()).toMatchObject({ slowmodeSeconds: 0 });
  });

  it('refuses a value outside the presets and a voice channel', async () => {
    currentUserId = 'owner';
    for (const bad of [7, -5, '30', 86_400]) {
      const res = await patch(CHANNEL, { slowmodeSeconds: bad });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('slowmode_invalid');
    }
    const voice = await patch(VOICE, { slowmodeSeconds: 30 });
    expect(voice.statusCode).toBe(400);
    expect(voice.json().code).toBe('slowmode_voice_channel');
  });

  it('never shows slowmode on a voice channel', async () => {
    const { rowToChannel } = await import('../utils/channelProjection.js');
    const voice = testDb.select().from(schema.channels).where(eq(schema.channels.id, VOICE)).get();
    if (!voice) throw new Error('no voice channel');
    expect(rowToChannel(voice)).not.toHaveProperty('slowmodeSeconds');
  });
});
