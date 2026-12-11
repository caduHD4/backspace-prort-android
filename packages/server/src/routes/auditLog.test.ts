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
import type { SpaceAuditLogResponse } from '@backspace/shared/src/auditLog.js';

setWorkerId(34);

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

// Every connection-manager call is a no-op; the ones that iterate answer an empty map.
vi.mock('../ws/handler.js', () => {
  const noop = () => new Map();
  const target: Record<string, unknown> = {};
  return {
    connectionManager: new Proxy(target, { get: (t, prop: string) => (prop in t ? t[prop] : noop) }),
  };
});

vi.mock('../utils/embedResolver.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/embedResolver.js')>();
  return { ...actual, resolveEmbeds: vi.fn(async () => {}), reResolveEmbeds: vi.fn(async () => {}) };
});

const SPACE = 'space';
const CHANNEL = 'channel';
const NOW = 1_800_000_000_000;
let app: FastifyInstance;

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
  for (const id of ['owner', 'mod', 'member', 'victim', 'outsider']) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'test', createdAt: NOW }).run();
  }
  testDb.insert(schema.spaces).values({ id: SPACE, name: SPACE, ownerId: 'owner', createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: SPACE, spaceId: SPACE, name: '@everyone', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW }).run();
  const modPerms = PermissionBits.VIEW_AUDIT_LOG | PermissionBits.KICK_MEMBERS | PermissionBits.BAN_MEMBERS
    | PermissionBits.MANAGE_CHANNELS | PermissionBits.MANAGE_ROLES | PermissionBits.MANAGE_MESSAGES
    | PermissionBits.MODERATE_MEMBERS;
  testDb.insert(schema.roles).values({ id: 'modrole', spaceId: SPACE, name: 'Moderator', position: 2, permissions: permissionsToString(modPerms), createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: 'lowrole', spaceId: SPACE, name: 'Low', position: 1, permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW }).run();
  for (const id of ['owner', 'mod', 'member', 'victim']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE, userId: id, joinedAt: NOW }).run();
  }
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE, userId: 'mod', roleId: 'modrole' }).run();
  testDb.insert(schema.channels).values({ id: CHANNEL, spaceId: SPACE, name: 'general', type: 'text', createdAt: NOW }).run();
  currentUserId = 'mod';
  app = Fastify();
  const { spaceRoutes } = await import('./spaces.js');
  const { channelRoutes } = await import('./channels.js');
  const { messageRoutes } = await import('./messages.js');
  const { auditLogRoutes } = await import('./auditLog.js');
  await app.register(spaceRoutes);
  await app.register(channelRoutes);
  await app.register(messageRoutes);
  await app.register(auditLogRoutes);
  await app.ready();
});
afterEach(async () => { await app.close(); sqlite.close(); });

async function readLog(query = ''): Promise<SpaceAuditLogResponse> {
  const res = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/audit-log${query}` });
  expect(res.statusCode).toBe(200);
  return res.json();
}
function rows() {
  return testDb.select().from(schema.spaceAuditLog).all();
}

describe('GET /api/spaces/:id/audit-log permission gate', () => {
  it('is refused without VIEW_AUDIT_LOG, naming the permission', async () => {
    currentUserId = 'member';
    const res = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/audit-log` });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ code: 'missing_permission', details: { permission: 'VIEW_AUDIT_LOG' } });
  });

  it('answers 404 for an unknown space and for a non-member', async () => {
    const unknown = await app.inject({ method: 'GET', url: '/api/spaces/nope/audit-log' });
    expect(unknown.statusCode).toBe(404);
    currentUserId = 'outsider';
    const outsider = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/audit-log` });
    expect(outsider.statusCode).toBe(404);
  });

  it('lets the owner read it, and refuses a malformed query', async () => {
    currentUserId = 'owner';
    expect((await readLog()).entries).toEqual([]);
    for (const bad of ['?limit=0', '?limit=101', '?limit=abc', '?action=not_an_action']) {
      const res = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/audit-log${bad}` });
      expect(res.statusCode).toBe(400);
    }
  });
});

describe('what is recorded', () => {
  it('records a kick, with the target label, and not a self-leave', async () => {
    const kick = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/members/victim` });
    expect(kick.statusCode).toBe(200);
    currentUserId = 'member';
    expect((await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/members/member` })).statusCode).toBe(200);
    currentUserId = 'mod';
    const { entries } = await readLog();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: 'member_kick', targetType: 'user', targetId: 'victim', targetLabel: 'victim' });
    expect(entries[0]?.actor?.id).toBe('mod');
  });

  it('records a ban with its reason and an unban', async () => {
    const ban = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/bans`, payload: { userId: 'victim', reason: 'spam' } });
    expect(ban.statusCode).toBe(200);
    const unban = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/bans/victim` });
    expect(unban.statusCode).toBe(200);
    const { entries } = await readLog();
    expect(entries.map(e => e.action)).toEqual(['member_unban', 'member_ban']);
    expect(entries[1]?.details).toEqual({ reason: 'spam' });
  });

  it('records a channel update with the fields that changed, and only those', async () => {
    const res = await app.inject({ method: 'PATCH', url: `/api/channels/${CHANNEL}`, payload: { name: 'lounge', topic: 'hi', slowmodeSeconds: 0 } });
    expect(res.statusCode).toBe(200);
    const { entries } = await readLog();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: 'channel_update', targetId: CHANNEL, targetLabel: 'lounge' });
    expect(entries[0]?.details?.changes).toEqual(['name', 'topic']);
  });

  it('records nothing for a channel or category update that changes no value', async () => {
    expect((await app.inject({ method: 'PATCH', url: `/api/channels/${CHANNEL}`, payload: { name: 'general', slowmodeSeconds: 0 } })).statusCode).toBe(200);
    currentUserId = 'owner';
    const category = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/categories`, payload: { name: 'Text' } });
    const categoryId = category.json().id as string;
    testDb.delete(schema.spaceAuditLog).run();
    expect((await app.inject({ method: 'PATCH', url: `/api/categories/${categoryId}`, payload: { name: 'Text' } })).statusCode).toBe(200);
    expect(rows()).toHaveLength(0);
  });

  it('records a role delete with the role name kept after the role is gone', async () => {
    const res = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/roles/lowrole` });
    expect(res.statusCode).toBe(200);
    const { entries } = await readLog();
    expect(entries[0]).toMatchObject({ action: 'role_delete', targetType: 'role', targetId: 'lowrole', targetLabel: 'Low' });
  });

  it('records a role grant and a revoke', async () => {
    await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/members/victim/roles`, payload: { roleId: 'lowrole' } });
    await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/members/victim/roles/lowrole` });
    const { entries } = await readLog();
    expect(entries.map(e => e.action)).toEqual(['member_role_remove', 'member_role_add']);
    expect(entries[0]?.details).toEqual({ roleId: 'lowrole', roleName: 'Low' });
  });

  it('records a moderator deleting someone else\'s message, but not an author deleting their own', async () => {
    const own = generateSnowflake();
    const other = generateSnowflake();
    testDb.insert(schema.messages).values({ id: own, channelId: CHANNEL, userId: 'mod', content: 'mine', createdAt: NOW }).run();
    testDb.insert(schema.messages).values({ id: other, channelId: CHANNEL, userId: 'victim', content: 'theirs', createdAt: NOW }).run();
    expect((await app.inject({ method: 'DELETE', url: `/api/messages/${own}` })).statusCode).toBe(200);
    expect(rows()).toHaveLength(0);
    expect((await app.inject({ method: 'DELETE', url: `/api/messages/${other}` })).statusCode).toBe(200);
    const { entries } = await readLog();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ action: 'message_delete', targetId: other, targetLabel: 'victim' });
    expect(entries[0]?.details).toMatchObject({ channelId: CHANNEL, channelName: 'general' });
  });

  it('records a space update, a category lifecycle and a role create', async () => {
    currentUserId = 'owner';
    await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE}`, payload: { name: 'Renamed', description: 'about' } });
    const category = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/categories`, payload: { name: 'Text' } });
    const categoryId = category.json().id as string;
    await app.inject({ method: 'DELETE', url: `/api/categories/${categoryId}` });
    await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/roles`, payload: { name: 'Helper' } });
    const { entries } = await readLog();
    expect(entries.map(e => e.action)).toEqual(['role_create', 'category_delete', 'category_create', 'space_update']);
    expect(entries[3]?.details?.changes).toEqual(['name', 'description']);
  });

  it('records a permission override change on a channel', async () => {
    const res = await app.inject({
      method: 'PUT', url: `/api/channels/${CHANNEL}/overrides`,
      payload: { targetType: 'role', targetId: 'lowrole', allow: '0', deny: permissionsToString(PermissionBits.SEND_MESSAGES) },
    });
    expect(res.statusCode).toBe(200);
    const { entries } = await readLog();
    expect(entries[0]).toMatchObject({ action: 'channel_overrides_update', targetType: 'channel', targetLabel: 'general' });
    expect(entries[0]?.details).toMatchObject({ overrideTargetType: 'role', overrideTargetLabel: 'Low' });
  });

  it('records a timeout started and removed, with its end', async () => {
    const until = Date.now() + 60 * 60 * 1000;
    expect((await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE}/members/victim`, payload: { timedOutUntil: until } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PATCH', url: `/api/spaces/${SPACE}/members/victim`, payload: { timedOutUntil: null } })).statusCode).toBe(200);
    const { entries } = await readLog();
    expect(entries.map(e => e.action)).toEqual(['member_timeout', 'member_timeout']);
    expect(entries[1]).toMatchObject({ targetType: 'user', targetId: 'victim', details: { timedOutUntil: until } });
    expect(entries[0]?.details).toEqual({ timedOutUntil: null });
  });

  it('records an invite link created and revoked, and the default link only when it is new', async () => {
    currentUserId = 'owner';
    const created = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invites`, payload: { expiresIn: 3600, maxUses: 5 } });
    expect(created.statusCode).toBe(201);
    const code = created.json().code as string;
    expect((await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/${code}` })).statusCode).toBe(200);
    const first = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invite` });
    const again = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invite` });
    expect(again.json().inviteCode).toBe(first.json().inviteCode);
    const { entries } = await readLog();
    expect(entries.map(e => e.action)).toEqual(['invite_create', 'invite_revoke', 'invite_create']);
    expect(entries[1]).toMatchObject({ targetType: 'invite', targetId: code, targetLabel: code });
    expect(entries[0]?.targetId).toBe(first.json().inviteCode);
  });
});

describe('paging and filtering', () => {
  function seed(count: number): void {
    for (let i = 0; i < count; i++) {
      testDb.insert(schema.spaceAuditLog).values({
        id: String(1000 + i), spaceId: SPACE, actorId: i % 2 === 0 ? 'mod' : 'owner',
        action: i % 3 === 0 ? 'member_ban' : 'channel_update', targetLabel: `t${i}`, createdAt: NOW + i,
      }).run();
    }
  }

  it('pages newest first by keyset and reports hasMore', async () => {
    seed(5);
    const first = await readLog('?limit=2');
    expect(first.entries.map(e => e.id)).toEqual(['1004', '1003']);
    expect(first.hasMore).toBe(true);
    const second = await readLog('?limit=2&before=1003');
    expect(second.entries.map(e => e.id)).toEqual(['1002', '1001']);
    const last = await readLog('?limit=2&before=1001');
    expect(last.entries.map(e => e.id)).toEqual(['1000']);
    expect(last.hasMore).toBe(false);
  });

  it('filters by action and by actor', async () => {
    seed(6);
    const bans = await readLog('?action=member_ban');
    expect(bans.entries.map(e => e.id)).toEqual(['1003', '1000']);
    const byOwner = await readLog('?actorId=owner');
    expect(byOwner.entries.every(e => e.actor?.id === 'owner')).toBe(true);
    expect(byOwner.entries).toHaveLength(3);
  });

  it('keeps an entry readable after its actor account is removed', async () => {
    seed(1);
    testDb.delete(schema.spaceMembers).where(eq(schema.spaceMembers.userId, 'mod')).run();
    testDb.delete(schema.memberRoles).where(eq(schema.memberRoles.userId, 'mod')).run();
    testDb.delete(schema.users).where(eq(schema.users.id, 'mod')).run();
    currentUserId = 'owner';
    const { entries } = await readLog();
    expect(entries[0]?.actor).toBeNull();
  });
});

describe('retention', () => {
  it('prunes entries beyond the per-space cap and past the age limit', async () => {
    const { pruneAuditLog } = await import('../utils/auditLog.js');
    const { AUDIT_LOG_MAX_ENTRIES_PER_SPACE, AUDIT_LOG_RETENTION_DAYS } = await import('@backspace/shared/src/auditLog.js');
    const insert = sqlite.prepare('INSERT INTO space_audit_log (id, space_id, action, created_at) VALUES (?, ?, ?, ?)');
    const total = AUDIT_LOG_MAX_ENTRIES_PER_SPACE + 5;
    sqlite.transaction(() => {
      for (let i = 0; i < total; i++) insert.run(String(100000 + i), SPACE, 'channel_update', NOW);
      insert.run('099999', SPACE, 'channel_update', NOW - (AUDIT_LOG_RETENTION_DAYS + 1) * 24 * 60 * 60 * 1000);
    })();
    pruneAuditLog(testDb, SPACE, NOW);
    const left = rows();
    expect(left).toHaveLength(AUDIT_LOG_MAX_ENTRIES_PER_SPACE);
    expect(left.some(r => r.id === '099999')).toBe(false);
    expect(left.some(r => r.id === String(100000 + total - 1))).toBe(true);
  });

  it('is removed with its space', () => {
    testDb.insert(schema.spaceAuditLog).values({ id: '1', spaceId: SPACE, action: 'channel_update', createdAt: NOW }).run();
    testDb.delete(schema.spaces).where(eq(schema.spaces.id, SPACE)).run();
    expect(rows()).toHaveLength(0);
  });
});
