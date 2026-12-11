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

setWorkerId(7);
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
    authenticate: async (req: { userId?: string }) => { req.userId = currentUserId; },
  };
});

const sendToUser = vi.fn();
const setCurrentUsername = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (...args: unknown[]) => sendToUser(...args),
    setCurrentUsername: (...args: unknown[]) => setCurrentUsername(...args),
    sendToSpace: vi.fn(),
    sendToChannel: vi.fn(),
    getAllOnlineUserIds: () => [],
  },
}));

const queueProfileRelay = vi.fn();
vi.mock('../utils/profileRelay.js', () => ({
  queueProfileRelay: (...args: unknown[]) => queueProfileRelay(...args),
}));

const PASSWORD = 'Correct#Horse1';
const DAY = 24 * 60 * 60 * 1000;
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
  const { hashPassword } = await vi.importActual<typeof import('../utils/auth.js')>('../utils/auth.js');
  const hash = await hashPassword(PASSWORD);
  testDb.insert(schema.users).values([
    { id: 'ana', username: 'ana', passwordHash: hash, profileUpdatedAt: 100, createdAt: 1 },
    { id: 'bia', username: 'bia', passwordHash: hash, createdAt: 1 },
    { id: 'fed', username: 'fed@orbit.test', passwordHash: hash, homeInstance: 'orbit.test', homeUserId: 'h1', createdAt: 1 },
    { id: 'det', username: 'det@gone.test', passwordHash: hash, federationHomeOrphaned: 1, createdAt: 1 },
  ]).run();
  currentUserId = 'ana';
  sendToUser.mockClear();
  setCurrentUsername.mockClear();
  queueProfileRelay.mockClear();
  app = Fastify();
  const { usernameRoutes } = await import('./username.js');
  const { authRoutes } = await import('./auth.js');
  await app.register(usernameRoutes);
  await app.register(authRoutes);
  await app.ready();
});
afterEach(async () => { vi.useRealTimers(); await app.close(); sqlite.close(); });

function change(username: string, currentPassword = PASSWORD) {
  return app.inject({ method: 'PATCH', url: '/api/users/@me/username', payload: { username, currentPassword } });
}
const userRow = (id: string) => testDb.select().from(schema.users).where(eq(schema.users.id, id)).get()!;

describe('PATCH /api/users/@me/username', () => {
  it('renames the account, holds the old name, bumps the profile version and relays it', async () => {
    const res = await change('  Ana_Clara ');
    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ id: 'ana', username: 'ana_clara' });
    expect(res.json().usernameChangedAt).toEqual(expect.any(Number));
    const row = userRow('ana');
    expect(row.username).toBe('ana_clara');
    expect(row.profileUpdatedAt).toBeGreaterThan(100);
    expect(testDb.select().from(schema.usernameHolds).all()).toEqual([
      expect.objectContaining({ username: 'ana', userId: 'ana' }),
    ]);
    expect(queueProfileRelay).toHaveBeenCalledWith(expect.objectContaining({ id: 'ana', username: 'ana_clara' }));
    expect(setCurrentUsername).toHaveBeenCalledWith('ana', 'ana_clara');
    expect(sendToUser).toHaveBeenCalledWith('ana', expect.objectContaining({ type: 'user_updated' }));
  });

  it('refuses a wrong password, a bad name, the same name and a taken one', async () => {
    expect((await change('ana_new', 'wrong')).json().code).toBe('current_password_incorrect');
    expect((await change('ab')).json().code).toBe('username_length_invalid');
    expect((await change('ana-new')).json().code).toBe('username_characters_invalid');
    expect((await change('ana')).json().code).toBe('username_unchanged');
    const taken = await change('bia');
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('username_taken');
    expect(userRow('ana').username).toBe('ana');
  });

  it('allows one change per cooldown', async () => {
    expect((await change('ana_one')).statusCode).toBe(200);
    const again = await change('ana_two');
    expect(again.statusCode).toBe(429);
    expect(again.json().code).toBe('username_change_too_soon');
    expect(again.json().details.availableAt).toBe(userRow('ana').usernameChangedAt! + 30 * DAY);
  });

  it('keeps the old name from others but lets its owner take it back', async () => {
    await change('ana_new');
    currentUserId = 'bia';
    const res = await change('ana');
    expect(res.statusCode).toBe(409);
    expect(res.json().code).toBe('username_taken');

    // After the cooldown, ana takes her old name back and the hold ends.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 31 * DAY);
    currentUserId = 'ana';
    expect((await change('ana')).statusCode).toBe(200);
    const holds = testDb.select().from(schema.usernameHolds).all();
    expect(holds.map(h => h.username)).toEqual(['ana_new']);
  });

  it('keeps a held name from registration and the availability check', async () => {
    await change('ana_new');
    const check = await app.inject({ method: 'GET', url: '/api/auth/check-username?username=ana' });
    expect(check.json()).toEqual({ available: false });
    const register = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'ana', password: PASSWORD } });
    expect(register.statusCode).toBe(409);
    expect(register.json().code).toBe('username_taken');
  });

  it('refuses a federated account and a detached one', async () => {
    currentUserId = 'fed';
    expect((await change('fed_new')).json().code).toBe('username_managed_by_home');
    currentUserId = 'det';
    expect((await change('det_new')).json().code).toBe('username_change_unavailable');
  });
});
