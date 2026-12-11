import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { and, eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId, generateSnowflake } from '../utils/snowflake.js';
import {
  PermissionBits,
  DEFAULT_EVERYONE_PERMISSIONS,
  MAX_MEMBER_TIMEOUT_MS,
  TIMEOUT_REVOKED_PERMISSIONS,
  permissionsToString,
} from '@backspace/shared/src/permissions.js';

setWorkerId(34);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let currentUserId = 'moderator';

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
const sendToSpace = vi.fn();
const announceUserAccessChange = vi.fn();
const announceSpaceAccessChange = vi.fn();
const setPermissionMuted = vi.fn();
const permissionMuted = new Set<string>();
let rooms = new Map<string, { roomType: string; metadata: { spaceId: string }; participants: Set<string> }>();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (...args: unknown[]) => sendToUser(...args),
    sendToSpace: (...args: unknown[]) => sendToSpace(...args),
    sendToChannel: vi.fn(),
    sendToDmMembers: vi.fn(),
    sendToRoom: vi.fn(),
    sendToAdmins: vi.fn(),
    announceUserAccessChange: (...args: unknown[]) => announceUserAccessChange(...args),
    announceSpaceAccessChange: (...args: unknown[]) => announceSpaceAccessChange(...args),
    isPermissionMuted: (spaceId: string, userId: string) => permissionMuted.has(`${spaceId}:${userId}`),
    setPermissionMuted: (spaceId: string, userId: string, muted: boolean) => {
      setPermissionMuted(spaceId, userId, muted);
      if (muted) permissionMuted.add(`${spaceId}:${userId}`);
      else permissionMuted.delete(`${spaceId}:${userId}`);
    },
    getUserRoom: () => undefined,
    getRoom: () => undefined,
    getAllRooms: () => rooms,
    getAllOnlineUserIds: () => [],
  },
}));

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
const MINUTE = 60 * 1000;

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
  for (const id of ['owner', 'moderator', 'helper', 'member', 'admin', 'senior', 'instanceAdmin']) {
    testDb.insert(schema.users).values({
      id, username: id, passwordHash: 'test', createdAt: NOW, isAdmin: id === 'instanceAdmin' ? 1 : 0,
    }).run();
  }
  testDb.insert(schema.spaces).values({ id: SPACE, name: SPACE, ownerId: 'owner', createdAt: NOW }).run();
  for (const userId of ['owner', 'moderator', 'helper', 'member', 'admin', 'senior', 'instanceAdmin']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE, userId, joinedAt: NOW }).run();
  }
  testDb.insert(schema.roles).values([
    { id: SPACE, spaceId: SPACE, name: '@everyone', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), position: 0, createdAt: NOW },
    // Ranks, most senior first: admin-role 4, senior-role 3, mod-role 2, helper-role 1.
    { id: 'admin-role', spaceId: SPACE, name: 'Admin', permissions: permissionsToString(PermissionBits.ADMINISTRATOR), position: 4, createdAt: NOW },
    { id: 'senior-role', spaceId: SPACE, name: 'Senior', permissions: '0', position: 3, createdAt: NOW },
    { id: 'mod-role', spaceId: SPACE, name: 'Moderator', permissions: permissionsToString(PermissionBits.MODERATE_MEMBERS), position: 2, createdAt: NOW },
    { id: 'helper-role', spaceId: SPACE, name: 'Helper', permissions: '0', position: 1, createdAt: NOW },
  ]).run();
  testDb.insert(schema.memberRoles).values([
    { spaceId: SPACE, userId: 'admin', roleId: 'admin-role' },
    { spaceId: SPACE, userId: 'senior', roleId: 'senior-role' },
    { spaceId: SPACE, userId: 'moderator', roleId: 'mod-role' },
    { spaceId: SPACE, userId: 'helper', roleId: 'helper-role' },
  ]).run();
  testDb.insert(schema.channels).values({ id: CHANNEL, spaceId: SPACE, name: CHANNEL, type: 'text', createdAt: NOW }).run();
  testDb.insert(schema.channels).values({ id: VOICE, spaceId: SPACE, name: VOICE, type: 'voice', createdAt: NOW }).run();
  currentUserId = 'moderator';
  rooms = new Map();
  permissionMuted.clear();
  vi.clearAllMocks();
  app = Fastify();
  const { spaceRoutes } = await import('./spaces.js');
  const { messageRoutes } = await import('./messages.js');
  await app.register(spaceRoutes);
  await app.register(messageRoutes);
  await app.ready();
});

afterEach(async () => {
  const { stopMemberTimeoutExpiry } = await import('../utils/memberTimeout.js');
  stopMemberTimeoutExpiry();
  await app.close();
  sqlite.close();
});

function patch(target: string, timedOutUntil: unknown) {
  return app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE}/members/${target}`, payload: { timedOutUntil } });
}
function storedTimeout(userId = 'member'): number | null {
  return testDb.select().from(schema.spaceMembers)
    .where(and(eq(schema.spaceMembers.spaceId, SPACE), eq(schema.spaceMembers.userId, userId))).get()?.timedOutUntil ?? null;
}
function setStoredTimeout(until: number | null, userId = 'member'): void {
  testDb.update(schema.spaceMembers).set({ timedOutUntil: until })
    .where(and(eq(schema.spaceMembers.spaceId, SPACE), eq(schema.spaceMembers.userId, userId))).run();
}
function post(content = 'hello') {
  return app.inject({ method: 'POST', url: `/api/channels/${CHANNEL}/messages`, payload: { content } });
}
function messageCount(): number {
  return testDb.select().from(schema.messages).all().length;
}
async function ws(event: Record<string, unknown>): Promise<void> {
  const { handleClientEvent } = await import('../ws/events.js');
  handleClientEvent(event, currentUserId, currentUserId, {} as never, false);
}
function errorsSentTo(userId: string): Record<string, unknown>[] {
  return sendToUser.mock.calls
    .filter(([id, event]) => id === userId && (event as { type?: string }).type === 'error')
    .map(([, event]) => event as Record<string, unknown>);
}

describe('setting and clearing a timeout', () => {
  it('lets a MODERATE_MEMBERS holder time out a lower-ranked member, and announces it', async () => {
    const until = Date.now() + 10 * MINUTE;
    const res = await patch('member', until);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ userId: 'member', timedOutUntil: until });
    expect(storedTimeout()).toBe(until);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE, expect.objectContaining({
      type: 'member_updated', spaceId: SPACE, member: expect.objectContaining({ userId: 'member', timedOutUntil: until }),
    }));
    // Only the target's permissions changed: they alone are told.
    expect(announceUserAccessChange).toHaveBeenCalledWith('member', [SPACE]);
    expect(announceSpaceAccessChange).not.toHaveBeenCalled();
  });

  it('clears a timeout with null', async () => {
    setStoredTimeout(Date.now() + 10 * MINUTE);
    const res = await patch('member', null);
    expect(res.statusCode).toBe(200);
    expect(res.json().timedOutUntil).toBeNull();
    expect(storedTimeout()).toBeNull();
    expect(announceUserAccessChange).toHaveBeenCalledWith('member', [SPACE]);
  });

  it('shows the timeout in the member list, and an expired one as null', async () => {
    const until = Date.now() + 5 * MINUTE;
    setStoredTimeout(until);
    setStoredTimeout(Date.now() - MINUTE, 'helper');
    const members = (await app.inject(`/api/spaces/${SPACE}/members`)).json() as { userId: string; timedOutUntil: number | null }[];
    expect(members.find(m => m.userId === 'member')?.timedOutUntil).toBe(until);
    expect(members.find(m => m.userId === 'helper')?.timedOutUntil).toBeNull();
  });

  it('refuses a member without MODERATE_MEMBERS', async () => {
    currentUserId = 'senior';
    const res = await patch('member', Date.now() + MINUTE);
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'missing_permission', details: { permission: 'MODERATE_MEMBERS' } });
    expect(storedTimeout()).toBeNull();
  });

  it('refuses a target ranked at or above the moderator, for setting and clearing', async () => {
    const res = await patch('senior', Date.now() + MINUTE);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('role_hierarchy');
    setStoredTimeout(Date.now() + MINUTE, 'senior');
    expect((await patch('senior', null)).json().code).toBe('role_hierarchy');
  });

  it('refuses timing out oneself', async () => {
    const res = await patch('moderator', Date.now() + MINUTE);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('member_timeout_self');
  });

  it.each(['owner', 'admin', 'instanceAdmin'])('never times out %s, even for the owner acting', async (target) => {
    currentUserId = target === 'owner' ? 'instanceAdmin' : 'owner';
    const res = await patch(target, Date.now() + MINUTE);
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('member_timeout_exempt');
    expect(storedTimeout(target)).toBeNull();
  });

  it('lets the owner time out a member regardless of MODERATE_MEMBERS', async () => {
    currentUserId = 'owner';
    expect((await patch('senior', Date.now() + MINUTE)).statusCode).toBe(200);
  });

  it.each([
    ['in the past', () => Date.now() - 1000],
    ['now', () => Date.now() - 1],
    ['beyond 28 days', () => Date.now() + MAX_MEMBER_TIMEOUT_MS + MINUTE],
    ['a string', () => String(Date.now() + MINUTE)],
    ['a fraction', () => Date.now() + MINUTE + 0.5],
  ])('refuses an end %s', async (_label, value) => {
    const res = await patch('member', value());
    expect(res.statusCode).toBe(400);
    expect(res.json()).toMatchObject({ code: 'member_timeout_invalid', details: { max: 28 } });
    expect(storedTimeout()).toBeNull();
  });

  it('accepts the longest timeout, 28 days', async () => {
    const res = await patch('member', Date.now() + MAX_MEMBER_TIMEOUT_MS - 1000);
    expect(res.statusCode).toBe(200);
  });
});

describe('what a timed-out member cannot do', () => {
  beforeEach(() => {
    setStoredTimeout(Date.now() + 10 * MINUTE);
    currentUserId = 'member';
  });

  it('refuses a REST send with member_timed_out and stores nothing', async () => {
    const res = await post();
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('member_timed_out');
    expect(messageCount()).toBe(0);
  });

  it('refuses a send even where a member override allows SEND_MESSAGES', async () => {
    testDb.insert(schema.channelOverrides).values({
      channelId: CHANNEL, targetType: 'member', targetId: 'member',
      allow: permissionsToString(PermissionBits.SEND_MESSAGES | PermissionBits.ADD_REACTIONS), deny: '0',
    }).run();
    expect((await post()).statusCode).toBe(403);
    const { computePermissions } = await import('../utils/permissions.js');
    expect(computePermissions('member', SPACE, CHANNEL) & PermissionBits.SEND_MESSAGES).toBe(0n);
  });

  it('refuses a WebSocket send with member_timed_out', async () => {
    await ws({ type: 'message_create', channelId: CHANNEL, content: 'hi' });
    expect(messageCount()).toBe(0);
    expect(errorsSentTo('member')).toContainEqual(expect.objectContaining({ code: 'member_timed_out' }));
  });

  it('refuses a reaction', async () => {
    const messageId = generateSnowflake();
    testDb.insert(schema.messages).values({ id: messageId, channelId: CHANNEL, userId: 'helper', content: 'x', createdAt: NOW }).run();
    await ws({ type: 'reaction_add', messageId, emoji: '👍' });
    expect(testDb.select().from(schema.reactions).all()).toHaveLength(0);
    expect(errorsSentTo('member')).toContainEqual(expect.objectContaining({ code: 'member_timed_out' }));
  });

  it('loses SPEAK, STREAM and CREATE_INVITE but keeps seeing and connecting', async () => {
    const { computePermissions } = await import('../utils/permissions.js');
    const voice = computePermissions('member', SPACE, VOICE);
    expect(voice & PermissionBits.SPEAK).toBe(0n);
    expect(voice & PermissionBits.STREAM).toBe(0n);
    expect(voice & PermissionBits.CONNECT).toBe(PermissionBits.CONNECT);
    expect(voice & PermissionBits.VIEW_CHANNEL).toBe(PermissionBits.VIEW_CHANNEL);
    const space = computePermissions('member', SPACE);
    expect(space & TIMEOUT_REVOKED_PERMISSIONS).toBe(0n);
    expect(space & PermissionBits.READ_MESSAGE_HISTORY).toBe(PermissionBits.READ_MESSAGE_HISTORY);
  });

  it('permission-mutes the member in voice when the timeout starts and unmutes when it is cleared', async () => {
    setStoredTimeout(null);
    rooms.set(VOICE, { roomType: 'space', metadata: { spaceId: SPACE }, participants: new Set(['member']) });
    currentUserId = 'moderator';
    expect((await patch('member', Date.now() + MINUTE)).statusCode).toBe(200);
    expect(setPermissionMuted).toHaveBeenLastCalledWith(SPACE, 'member', true);
    expect((await patch('member', null)).statusCode).toBe(200);
    expect(setPermissionMuted).toHaveBeenLastCalledWith(SPACE, 'member', false);
  });

  it('may send and react again once the timeout is in the past', async () => {
    setStoredTimeout(Date.now() - 1);
    expect((await post()).statusCode).toBe(201);
    const messageId = generateSnowflake();
    testDb.insert(schema.messages).values({ id: messageId, channelId: CHANNEL, userId: 'helper', content: 'x', createdAt: NOW }).run();
    await ws({ type: 'reaction_add', messageId, emoji: '👍' });
    expect(testDb.select().from(schema.reactions).all()).toHaveLength(1);
  });

  it('answers missing_permission, not member_timed_out, to a member who is not timed out', async () => {
    setStoredTimeout(null);
    testDb.insert(schema.channelOverrides).values({
      channelId: CHANNEL, targetType: 'role', targetId: SPACE, allow: '0', deny: permissionsToString(PermissionBits.SEND_MESSAGES),
    }).run();
    const res = await post();
    expect(res.json()).toMatchObject({ code: 'missing_permission', details: { permission: 'SEND_MESSAGES' } });
  });
});

describe('expiry', () => {
  it('clears run-out timeouts, announces each member, and leaves running ones', async () => {
    const { expireMemberTimeouts, startMemberTimeoutExpiry, stopMemberTimeoutExpiry } = await import('../utils/memberTimeout.js');
    const { announceMemberTimeoutExpired } = await import('./spaceMemberUpdate.js');
    const running = Date.now() + 10 * MINUTE;
    setStoredTimeout(Date.now() - 1000);
    setStoredTimeout(running, 'helper');
    rooms.set(VOICE, { roomType: 'space', metadata: { spaceId: SPACE }, participants: new Set(['member']) });
    permissionMuted.add(`${SPACE}:member`);

    // Starting the worker sweeps once at once, as at boot.
    startMemberTimeoutExpiry(announceMemberTimeoutExpired);
    stopMemberTimeoutExpiry();
    expect(storedTimeout()).toBeNull();
    expect(storedTimeout('helper')).toBe(running);
    expect(announceUserAccessChange).toHaveBeenCalledWith('member', [SPACE]);
    expect(setPermissionMuted).toHaveBeenCalledWith(SPACE, 'member', false);
    expect(sendToSpace).toHaveBeenCalledWith(SPACE, expect.objectContaining({
      type: 'member_updated', member: expect.objectContaining({ userId: 'member', timedOutUntil: null }),
    }));

    expect(expireMemberTimeouts(running + 1)).toEqual([{ spaceId: SPACE, userId: 'helper' }]);
    expect(expireMemberTimeouts(running + 2)).toEqual([]);
  });
});
