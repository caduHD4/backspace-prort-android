import { describe, it, expect, beforeEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { seedSpaceInvite } from '../testing/spaceInviteFixture.js';
import { setWorkerId } from '../utils/snowflake.js';
import { DEFAULT_EVERYONE_PERMISSIONS, PermissionBits, permissionsToString } from '@backspace/shared/src/permissions.js';
import type { SpaceInvite } from '@backspace/shared';

setWorkerId(41);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MIGRATIONS_DIR = path.resolve(__dirname, '../../drizzle');
/** Matched by suffix: the migration's number changes when branches merge. */
const SPACE_INVITES_MIGRATION = /_space_invites\.sql$/;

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
  // A request may name its user in `x-test-user`, so concurrent requests
  // from different users do not race on `currentUserId`.
  authenticate: async (req: { userId?: string; headers: Record<string, string | string[] | undefined> }) => {
    const named = req.headers['x-test-user'];
    req.userId = typeof named === 'string' ? named : currentUserId;
  },
}));

vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    addUserSpace: vi.fn(),
    sendToSpace: vi.fn(),
    sendToUser: vi.fn(),
    announceSpaceAccessChange: vi.fn(),
  },
}));

function runMigrationFile(db: Database.Database, file: string): void {
  const sqlText = fs.readFileSync(path.join(MIGRATIONS_DIR, file), 'utf8');
  for (const stmt of sqlText.split(/-->\s*statement-breakpoint/)) {
    const clean = stmt.trim();
    if (clean) db.exec(clean);
  }
}

function migrationFiles(): string[] {
  return fs.readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort();
}

const SPACE = 'space-1';
const NOW = 1_700_000_000_000;
const USERS = ['owner', 'manager', 'member', 'plain', 'joiner', 'joiner2', 'outsider'] as const;

async function buildApp(): Promise<FastifyInstance> {
  const { spaceRoutes } = await import('./spaces.js');
  const f = Fastify();
  await f.register(spaceRoutes);
  return f;
}

let app: FastifyInstance;

function addMember(userId: string): void {
  testDb.insert(schema.spaceMembers).values({ spaceId: SPACE, userId, joinedAt: NOW }).run();
}

function isMember(userId: string): boolean {
  return testDb.select().from(schema.spaceMembers).all()
    .some(m => m.spaceId === SPACE && m.userId === userId);
}

function inviteRow(code: string) {
  return testDb.select().from(schema.spaceInvites).where(eq(schema.spaceInvites.code, code)).get();
}

/**
 * The space: owner; `manager` holds a role with MANAGE_SPACE; `member` holds
 * @everyone's defaults (CREATE_INVITE included); `plain` is a member of a
 * space whose @everyone lacks CREATE_INVITE once `dropEveryoneInvite` runs.
 */
function seedSpace(): void {
  for (const id of USERS) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'x', createdAt: NOW }).run();
  }
  testDb.insert(schema.spaces).values({
    id: SPACE, name: 'Space', ownerId: 'owner', inviteCode: null, visibility: 'private', createdAt: NOW,
  }).run();
  testDb.insert(schema.roles).values([
    { id: SPACE, spaceId: SPACE, name: '@everyone', position: 0, permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW },
    { id: 'r-manage', spaceId: SPACE, name: 'Managers', position: 1, permissions: permissionsToString(PermissionBits.MANAGE_SPACE), createdAt: NOW },
  ]).run();
  for (const id of ['owner', 'manager', 'member', 'plain']) addMember(id);
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE, userId: 'manager', roleId: 'r-manage' }).run();
}

function dropEveryoneInvite(): void {
  const bits = DEFAULT_EVERYONE_PERMISSIONS & ~PermissionBits.CREATE_INVITE;
  testDb.update(schema.roles).set({ permissions: permissionsToString(bits) }).where(eq(schema.roles.id, SPACE)).run();
}

async function createInvite(body: Record<string, unknown> | undefined, as = 'owner') {
  currentUserId = as;
  return app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invites`, payload: body ?? {} });
}

async function join(code: string, as: string, url = '/api/spaces/join') {
  currentUserId = as;
  return app.inject({ method: 'POST', url, payload: { inviteCode: code } });
}

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  for (const f of migrationFiles()) runMigrationFile(sqlite, f);
  testDb = drizzle(sqlite, { schema });
  seedSpace();
  currentUserId = 'owner';
  app = await buildApp();
});

describe('POST /api/spaces/:id/invites', () => {
  it('creates a link with an expiry and a use limit', async () => {
    const before = Date.now();
    const res = await createInvite({ expiresIn: 3600, maxUses: 5 });
    expect(res.statusCode).toBe(201);
    const invite = res.json() as SpaceInvite;
    expect(invite.code).toMatch(/^[A-Za-z0-9]{10}$/);
    expect(invite.spaceId).toBe(SPACE);
    expect(invite.maxUses).toBe(5);
    expect(invite.uses).toBe(0);
    expect(invite.isDefault).toBe(false);
    expect(invite.creator?.id).toBe('owner');
    expect(invite.creator).not.toHaveProperty('passwordHash');
    expect(invite.expiresAt).toBeGreaterThanOrEqual(before + 3_600_000);
    expect(invite.expiresAt).toBeLessThanOrEqual(Date.now() + 3_600_000);
    expect(inviteRow(invite.code)).toMatchObject({ creatorId: 'owner', maxUses: 5, uses: 0, revokedAt: null });
  });

  it('creates a never-expiring, unlimited link when the body names neither', async () => {
    const res = await createInvite({});
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ expiresAt: null, maxUses: null });
  });

  it('refuses values outside the presets', async () => {
    const badExpiry = await createInvite({ expiresIn: 60 });
    expect(badExpiry.statusCode).toBe(400);
    expect(badExpiry.json().code).toBe('invite_expires_in_invalid');
    const badUses = await createInvite({ maxUses: 0 });
    expect(badUses.statusCode).toBe(400);
    expect(badUses.json().code).toBe('invite_max_uses_invalid');
    const textUses = await createInvite({ maxUses: '5' });
    expect(textUses.statusCode).toBe(400);
    expect(textUses.json().code).toBe('invite_max_uses_invalid');
  });

  it('lets a member with CREATE_INVITE create a link', async () => {
    const res = await createInvite({ maxUses: 1 }, 'member');
    expect(res.statusCode).toBe(201);
  });

  it('refuses a member without CREATE_INVITE and a non-member', async () => {
    dropEveryoneInvite();
    const plain = await createInvite({}, 'plain');
    expect(plain.statusCode).toBe(403);
    expect(plain.json()).toMatchObject({ code: 'missing_permission', details: { permission: 'CREATE_INVITE' } });
    const outsider = await createInvite({}, 'outsider');
    expect(outsider.statusCode).toBe(403);
    expect(outsider.json().code).toBe('not_space_member');
  });

  it('sweeps this space\'s links that stopped working over 30 days ago', async () => {
    const old = Date.now() - 31 * 24 * 60 * 60 * 1000;
    seedSpaceInvite(testDb, SPACE, 'oldexpired', { createdAt: old, expiresAt: old + 1000 });
    seedSpaceInvite(testDb, SPACE, 'oldrevoked', { createdAt: old, revokedAt: old });
    seedSpaceInvite(testDb, SPACE, 'oldusedup', { createdAt: old, maxUses: 1, uses: 1 });
    seedSpaceInvite(testDb, SPACE, 'oldactive', { createdAt: old });
    seedSpaceInvite(testDb, SPACE, 'newexpired', { createdAt: Date.now() - 5000, expiresAt: Date.now() - 1000 });
    const res = await createInvite({});
    expect(res.statusCode).toBe(201);
    expect(inviteRow('oldexpired')).toBeUndefined();
    expect(inviteRow('oldrevoked')).toBeUndefined();
    expect(inviteRow('oldusedup')).toBeUndefined();
    expect(inviteRow('oldactive')).toBeDefined();
    expect(inviteRow('newexpired')).toBeDefined();
  });
});

describe('GET /api/spaces/:id/invites', () => {
  beforeEach(() => {
    seedSpaceInvite(testDb, SPACE, 'byowner01', { creatorId: 'owner', createdAt: NOW + 1, asDefault: true });
    seedSpaceInvite(testDb, SPACE, 'bymember1', { creatorId: 'member', createdAt: NOW + 2, maxUses: 10, uses: 3 });
    seedSpaceInvite(testDb, SPACE, 'expired01', { creatorId: 'member', expiresAt: Date.now() - 1000 });
    seedSpaceInvite(testDb, SPACE, 'usedup001', { creatorId: 'member', maxUses: 1, uses: 1 });
    seedSpaceInvite(testDb, SPACE, 'revoked01', { creatorId: 'member', revokedAt: NOW });
  });

  it('lists every usable link, newest first, to a manager', async () => {
    currentUserId = 'manager';
    const res = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/invites` });
    expect(res.statusCode).toBe(200);
    const list = res.json() as SpaceInvite[];
    expect(list.map(i => i.code)).toEqual(['bymember1', 'byowner01']);
    expect(list[0]).toMatchObject({ uses: 3, maxUses: 10, isDefault: false });
    expect(list[0]!.creator?.username).toBe('member');
    expect(list[1]).toMatchObject({ isDefault: true });
  });

  it('lists only their own links to a member with CREATE_INVITE', async () => {
    currentUserId = 'member';
    const res = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/invites` });
    expect(res.statusCode).toBe(200);
    expect((res.json() as SpaceInvite[]).map(i => i.code)).toEqual(['bymember1']);
  });

  it('refuses a member without CREATE_INVITE and a non-member', async () => {
    dropEveryoneInvite();
    currentUserId = 'plain';
    const plain = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/invites` });
    expect(plain.statusCode).toBe(403);
    expect(plain.json().code).toBe('missing_permission');
    currentUserId = 'outsider';
    const outsider = await app.inject({ method: 'GET', url: `/api/spaces/${SPACE}/invites` });
    expect(outsider.statusCode).toBe(403);
    expect(outsider.json().code).toBe('not_space_member');
  });
});

describe('DELETE /api/spaces/:id/invites/:code', () => {
  beforeEach(() => {
    seedSpaceInvite(testDb, SPACE, 'default01', { creatorId: 'owner', asDefault: true });
    seedSpaceInvite(testDb, SPACE, 'bymember1', { creatorId: 'member' });
  });

  it('lets a manager revoke any link, and clears the default pointer', async () => {
    currentUserId = 'manager';
    const res = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/default01` });
    expect(res.statusCode).toBe(200);
    expect(inviteRow('default01')?.revokedAt).not.toBeNull();
    const space = testDb.select().from(schema.spaces).where(eq(schema.spaces.id, SPACE)).get();
    expect(space?.inviteCode).toBeNull();
  });

  it('lets the creator revoke their own link but no one else\'s', async () => {
    currentUserId = 'member';
    const own = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/bymember1` });
    expect(own.statusCode).toBe(200);
    const other = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/default01` });
    expect(other.statusCode).toBe(403);
    expect(other.json()).toMatchObject({ code: 'missing_permission', details: { permission: 'MANAGE_SPACE' } });
    expect(inviteRow('default01')?.revokedAt).toBeNull();
  });

  it('answers invite_not_found for a code of another space', async () => {
    testDb.insert(schema.spaces).values({ id: 'other', name: 'Other', ownerId: 'owner', createdAt: NOW }).run();
    seedSpaceInvite(testDb, 'other', 'elsewhere');
    const res = await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/elsewhere` });
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('invite_not_found');
  });

  it('a revoked link stops admitting and is no longer previewed', async () => {
    await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/bymember1` });
    const res = await join('bymember1', 'joiner');
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('invite_not_found');
    expect(isMember('joiner')).toBe(false);
    const preview = await app.inject({ method: 'GET', url: '/api/spaces/invite/bymember1/preview' });
    expect(preview.statusCode).toBe(404);
    expect(preview.json().code).toBe('invite_not_found');
  });
});

describe('joining with a limited link', () => {
  it('counts a use per join, on both join routes', async () => {
    seedSpaceInvite(testDb, SPACE, 'fiveuses1', { maxUses: 5 });
    expect((await join('fiveuses1', 'joiner')).statusCode).toBe(200);
    expect((await join('fiveuses1', 'joiner2', `/api/spaces/${SPACE}/join`)).statusCode).toBe(200);
    expect(inviteRow('fiveuses1')?.uses).toBe(2);
    expect(isMember('joiner')).toBe(true);
    expect(isMember('joiner2')).toBe(true);
  });

  it('refuses a join once the limit is reached', async () => {
    seedSpaceInvite(testDb, SPACE, 'oneuse001', { maxUses: 1 });
    expect((await join('oneuse001', 'joiner')).statusCode).toBe(200);
    const second = await join('oneuse001', 'joiner2');
    expect(second.statusCode).toBe(410);
    expect(second.json().code).toBe('invite_max_uses');
    expect(isMember('joiner2')).toBe(false);
    expect(inviteRow('oneuse001')?.uses).toBe(1);
    const preview = await app.inject({ method: 'GET', url: '/api/spaces/invite/oneuse001/preview' });
    expect(preview.statusCode).toBe(410);
    expect(preview.json().code).toBe('invite_max_uses');
  });

  it('admits exactly one of two joins racing for the last use', async () => {
    seedSpaceInvite(testDb, SPACE, 'raceuse01', { maxUses: 1 });
    const [a, b] = await Promise.all(['joiner', 'joiner2'].map(user => app.inject({
      method: 'POST',
      url: '/api/spaces/join',
      payload: { inviteCode: 'raceuse01' },
      headers: { 'x-test-user': user },
    })));
    const statuses = [a!.statusCode, b!.statusCode].sort();
    expect(statuses).toEqual([200, 410]);
    expect(inviteRow('raceuse01')?.uses).toBe(1);
    const joined = ['joiner', 'joiner2'].filter(isMember);
    expect(joined).toHaveLength(1);
  });

  it('refuses an expired link', async () => {
    seedSpaceInvite(testDb, SPACE, 'expired01', { expiresAt: Date.now() - 1000 });
    const res = await join('expired01', 'joiner');
    expect(res.statusCode).toBe(410);
    expect(res.json().code).toBe('invite_expired');
    expect(isMember('joiner')).toBe(false);
    const preview = await app.inject({ method: 'GET', url: '/api/spaces/invite/expired01/preview' });
    expect(preview.statusCode).toBe(410);
    expect(preview.json().code).toBe('invite_expired');
  });

  it('previews a usable link with its limits', async () => {
    const expiresAt = Date.now() + 60_000;
    seedSpaceInvite(testDb, SPACE, 'preview01', { expiresAt, maxUses: 10, uses: 4 });
    const res = await app.inject({ method: 'GET', url: '/api/spaces/invite/preview01/preview' });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ spaceId: SPACE, expiresAt, maxUses: 10, uses: 4 });
  });

  it('spends no use on a banned user or a member', async () => {
    seedSpaceInvite(testDb, SPACE, 'oneuse002', { maxUses: 1 });
    testDb.insert(schema.bans).values({ spaceId: SPACE, userId: 'outsider', bannedBy: 'owner', createdAt: NOW }).run();
    const banned = await join('oneuse002', 'outsider');
    expect(banned.statusCode).toBe(403);
    expect(banned.json().code).toBe('user_banned');
    const member = await join('oneuse002', 'member');
    expect(member.statusCode).toBe(409);
    expect(inviteRow('oneuse002')?.uses).toBe(0);
  });

  it('refuses a code of another space on /:id/join', async () => {
    testDb.insert(schema.spaces).values({ id: 'other', name: 'Other', ownerId: 'owner', createdAt: NOW }).run();
    seedSpaceInvite(testDb, 'other', 'elsewhere');
    const res = await join('elsewhere', 'joiner', `/api/spaces/${SPACE}/join`);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('invite_not_found');
  });
});

describe('the legacy POST /api/spaces/:id/invite', () => {
  it('creates a default link once and returns it after', async () => {
    const first = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invite` });
    expect(first.statusCode).toBe(200);
    const code = first.json().inviteCode as string;
    expect(inviteRow(code)).toMatchObject({ expiresAt: null, maxUses: null, creatorId: 'owner' });
    const second = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invite` });
    expect(second.json().inviteCode).toBe(code);
    expect((await join(code, 'joiner')).statusCode).toBe(200);
  });

  it('replaces a revoked default with a new one', async () => {
    seedSpaceInvite(testDb, SPACE, 'default01', { asDefault: true });
    await app.inject({ method: 'DELETE', url: `/api/spaces/${SPACE}/invites/default01` });
    const res = await app.inject({ method: 'POST', url: `/api/spaces/${SPACE}/invite` });
    const code = res.json().inviteCode as string;
    expect(code).not.toBe('default01');
    const space = testDb.select().from(schema.spaces).where(eq(schema.spaces.id, SPACE)).get();
    expect(space?.inviteCode).toBe(code);
  });

  it('gives a new space its default link on creation', async () => {
    const res = await app.inject({ method: 'POST', url: '/api/spaces', payload: { name: 'Fresh' } });
    expect(res.statusCode).toBe(201);
    const created = testDb.select().from(schema.spaces).where(eq(schema.spaces.name, 'Fresh')).get();
    expect(created?.inviteCode).toBeTruthy();
    expect(inviteRow(created!.inviteCode!)).toMatchObject({ spaceId: created!.id, creatorId: 'owner', expiresAt: null, maxUses: null });
  });
});

describe('the space_invites migration', () => {
  it('carries every existing space code over, so old links keep working', async () => {
    sqlite = new Database(':memory:');
    sqlite.pragma('foreign_keys = ON');
    const files = migrationFiles();
    const target = files.find(f => SPACE_INVITES_MIGRATION.test(f));
    expect(target).toBeDefined();
    for (const f of files.filter(f => f < target!)) runMigrationFile(sqlite, f);
    sqlite.prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)').run('owner', 'owner', 'x', NOW);
    sqlite.prepare('INSERT INTO users (id, username, password_hash, created_at) VALUES (?, ?, ?, ?)').run('joiner', 'joiner', 'x', NOW);
    sqlite.prepare('INSERT INTO spaces (id, name, owner_id, invite_code, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('legacy', 'Legacy', 'owner', 'a3f1b2c4', 'private', NOW);
    sqlite.prepare('INSERT INTO spaces (id, name, owner_id, invite_code, visibility, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('nocode', 'No code', 'owner', null, 'private', NOW);
    sqlite.prepare('INSERT INTO space_members (space_id, user_id, joined_at) VALUES (?, ?, ?)').run('legacy', 'owner', NOW);
    runMigrationFile(sqlite, target!);
    for (const f of files.filter(f => f > target!)) runMigrationFile(sqlite, f);
    testDb = drizzle(sqlite, { schema });

    const rows = testDb.select().from(schema.spaceInvites).all();
    expect(rows).toEqual([{
      code: 'a3f1b2c4', spaceId: 'legacy', creatorId: null, createdAt: NOW,
      expiresAt: null, maxUses: null, uses: 0, revokedAt: null,
    }]);

    currentUserId = 'owner';
    const legacy = await app.inject({ method: 'POST', url: '/api/spaces/legacy/invite' });
    expect(legacy.json().inviteCode).toBe('a3f1b2c4');
    const preview = await app.inject({ method: 'GET', url: '/api/spaces/invite/a3f1b2c4/preview' });
    expect(preview.statusCode).toBe(200);
    expect(preview.json()).toMatchObject({ spaceId: 'legacy', expiresAt: null, maxUses: null, uses: 0 });
    const res = await join('a3f1b2c4', 'joiner');
    expect(res.statusCode).toBe(200);
    expect(testDb.select().from(schema.spaceInvites).where(eq(schema.spaceInvites.code, 'a3f1b2c4')).get()?.uses).toBe(1);
  });
});
