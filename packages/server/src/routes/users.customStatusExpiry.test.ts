import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import { signJwt } from '../utils/auth.js';
import { CUSTOM_STATUS_MAX_EXPIRY_MS } from '@backspace/shared/src/constants.js';

setWorkerId(32);
const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;
let app: FastifyInstance;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

const sendToUser = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (...args: unknown[]) => sendToUser(...args),
    forceDisconnectUser: vi.fn(),
    sendToSpace: vi.fn(),
    sendToDmMembers: vi.fn(),
    sendToAdmins: vi.fn(),
    getAllOnlineUserIds: () => [],
    getUserStatus: () => 'online',
    getUserActivities: () => [],
    evictFederatedCallsForHost: vi.fn(),
    federatedCalls: new Map(),
    isUserOnline: vi.fn(),
    lateBindFederatedCall: vi.fn(),
  },
}));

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

const auth = (userId: string) => ({ authorization: `Bearer ${signJwt({ userId, username: userId })}` });

function row(id: string) {
  const found = testDb.select().from(schema.users).where(eq(schema.users.id, id)).get();
  if (!found) throw new Error(`no user ${id}`);
  return found;
}

function patch(userId: string, payload: Record<string, unknown>) {
  return app.inject({ method: 'PATCH', url: '/api/users/@me', headers: auth(userId), payload });
}

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  for (const [id, username] of [['u1', 'ana'], ['u2', 'bia']] as const) {
    testDb.insert(schema.users).values({ id, username, passwordHash: 'x', createdAt: Date.now() }).run();
  }
  sendToUser.mockReset();
  const { userRoutes } = await import('./users.js');
  app = Fastify({ logger: false });
  await app.register(userRoutes);
  await app.ready();
});

afterEach(async () => {
  await app.close();
});

describe('PATCH /api/users/@me with a custom status expiry', () => {
  it('stores the expiry with the status and shows it only to the owner', async () => {
    const expiresAt = Date.now() + 60 * 60 * 1000;
    const res = await patch('u1', { customStatus: 'lunch', customStatusExpiresAt: expiresAt });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ customStatus: 'lunch', customStatusExpiresAt: expiresAt });
    expect(row('u1').customStatusExpiresAt).toBe(expiresAt);

    const selfEvents = sendToUser.mock.calls.filter(([uid]) => uid === 'u1');
    expect(selfEvents.length).toBeGreaterThan(0);
    for (const [, event] of selfEvents) expect(event.user.customStatusExpiresAt).toBe(expiresAt);
    for (const [uid, event] of sendToUser.mock.calls) {
      if (uid !== 'u1') expect(event.user).not.toHaveProperty('customStatusExpiresAt');
    }
  });

  it('drops the expiry when a new status is set without one, and when the status is cleared', async () => {
    await patch('u1', { customStatus: 'lunch', customStatusExpiresAt: Date.now() + 60_000 });
    await patch('u1', { customStatus: 'working' });
    expect(row('u1')).toMatchObject({ customStatus: 'working', customStatusExpiresAt: null });

    await patch('u1', { customStatus: 'lunch', customStatusExpiresAt: Date.now() + 60_000 });
    await patch('u1', { customStatus: '' });
    expect(row('u1')).toMatchObject({ customStatus: null, customStatusExpiresAt: null });
  });

  it('re-times the status already set, and stores nothing without a status', async () => {
    await patch('u1', { customStatus: 'lunch' });
    const later = Date.now() + 2 * 60 * 60 * 1000;
    expect((await patch('u1', { customStatusExpiresAt: later })).statusCode).toBe(200);
    expect(row('u1')).toMatchObject({ customStatus: 'lunch', customStatusExpiresAt: later });

    expect((await patch('u2', { customStatusExpiresAt: later })).statusCode).toBe(200);
    expect(row('u2').customStatusExpiresAt).toBeNull();
  });

  it('refuses an expiry in the past, too far ahead, or not a whole number', async () => {
    for (const bad of [Date.now() - 1000, Date.now() + CUSTOM_STATUS_MAX_EXPIRY_MS + 60_000, Date.now() + 1.5, 'tomorrow']) {
      const res = await patch('u1', { customStatus: 'lunch', customStatusExpiresAt: bad });
      expect(res.statusCode).toBe(400);
      expect(res.json().code).toBe('custom_status_expiry_invalid');
    }
    expect(row('u1').customStatus).toBeNull();
  });
});

describe('expireCustomStatuses', () => {
  it('clears due statuses, tells the owner, and leaves the rest', async () => {
    const { expireCustomStatuses } = await import('../utils/customStatusExpiry.js');
    const now = Date.now();
    testDb.update(schema.users).set({ customStatus: 'brb', customStatusExpiresAt: now - 1 }).where(eq(schema.users.id, 'u1')).run();
    testDb.update(schema.users).set({ customStatus: 'away', customStatusExpiresAt: now + 60_000 }).where(eq(schema.users.id, 'u2')).run();

    expect(expireCustomStatuses(now)).toEqual(['u1']);
    expect(row('u1')).toMatchObject({ customStatus: null, customStatusExpiresAt: null });
    expect(row('u2')).toMatchObject({ customStatus: 'away', customStatusExpiresAt: now + 60_000 });
    expect(sendToUser).toHaveBeenCalledWith('u1', expect.objectContaining({
      type: 'user_updated',
      user: expect.objectContaining({ id: 'u1', customStatus: null }),
    }));

    sendToUser.mockReset();
    expect(expireCustomStatuses(now)).toEqual([]);
    expect(sendToUser).not.toHaveBeenCalled();
  });
});
