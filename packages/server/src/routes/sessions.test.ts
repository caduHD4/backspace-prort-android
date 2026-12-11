import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { UserSession } from '@backspace/shared';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';

setWorkerId(44);

const __dirname = path.dirname(fileURLToPath(import.meta.url));

type TestDb = ReturnType<typeof drizzle<typeof schema>>;
let sqlite: Database.Database;
let testDb: TestDb;

vi.mock('../db/index.js', () => ({
  getDb: () => testDb,
  getRawDb: () => sqlite,
  schema,
}));

const closeSessionSockets = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: { closeSessionSockets: (...args: unknown[]) => closeSessionSockets(...args) },
}));

const NOW = 1_800_000_000_000;
const FIREFOX = 'Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0';
const DESKTOP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Backspace/1.23.2 Chrome/138.0 Electron/43.0.0 Safari/537.36';
let app: FastifyInstance;

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  const dir = path.resolve(__dirname, '../../drizzle');
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    for (const sql of fs.readFileSync(path.join(dir, file), 'utf8').split(/-->\s*statement-breakpoint/)) {
      if (sql.trim()) sqlite.exec(sql);
    }
  }
  testDb = drizzle(sqlite, { schema });
  testDb.insert(schema.users).values([
    { id: 'ana', username: 'ana', passwordHash: 'h', createdAt: NOW },
    { id: 'bia', username: 'bia', passwordHash: 'h', createdAt: NOW },
  ]).run();
  closeSessionSockets.mockReset();
  app = Fastify();
  const { sessionRoutes } = await import('./sessions.js');
  await app.register(sessionRoutes);
  await app.ready();
});
afterEach(async () => { await app.close(); sqlite.close(); });

async function signIn(userId: string, ua: string): Promise<{ token: string; sessionId: string }> {
  const { issueSessionToken } = await import('../utils/sessions.js');
  const user = testDb.select().from(schema.users).where(eq(schema.users.id, userId)).get()!;
  return issueSessionToken(user, ua);
}

function auth(token: string) {
  return { authorization: `Bearer ${token}` };
}

describe('describeUserAgent', () => {
  it('names the browser and system, and tells the desktop app and phones apart', async () => {
    const { describeUserAgent } = await import('../utils/sessions.js');
    expect(describeUserAgent(FIREFOX)).toEqual({ device: 'Firefox · Linux', client: 'web' });
    expect(describeUserAgent(DESKTOP)).toEqual({ device: 'Backspace Desktop · Windows', client: 'desktop' });
    expect(describeUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'))
      .toEqual({ device: 'Safari · iOS', client: 'mobile' });
    expect(describeUserAgent('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'))
      .toEqual({ device: 'Edge · Windows', client: 'web' });
    expect(describeUserAgent(undefined)).toEqual({ device: '', client: 'web' });
  });
});

describe('sessions', () => {
  it('lists the account\'s sessions with the current one first and marked', async () => {
    const laptop = await signIn('ana', FIREFOX);
    await signIn('ana', DESKTOP);
    await signIn('bia', FIREFOX);
    const res = await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(laptop.token) });
    expect(res.statusCode).toBe(200);
    const list = res.json() as UserSession[];
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: laptop.sessionId, current: true, device: 'Firefox · Linux', client: 'web' });
    expect(list[1]).toMatchObject({ current: false, client: 'desktop' });
  });

  it('ends another session: its token is refused and its sockets close', async () => {
    const laptop = await signIn('ana', FIREFOX);
    const desktop = await signIn('ana', DESKTOP);
    const res = await app.inject({ method: 'DELETE', url: `/api/users/@me/sessions/${desktop.sessionId}`, headers: auth(laptop.token) });
    expect(res.statusCode).toBe(200);
    expect(closeSessionSockets).toHaveBeenCalledWith('ana', [desktop.sessionId]);
    const refused = await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(desktop.token) });
    expect(refused.statusCode).toBe(401);
    expect(refused.json().code).toBe('session_revoked');
    const still = await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(laptop.token) });
    expect((still.json() as UserSession[]).map((s) => s.id)).toEqual([laptop.sessionId]);
  });

  it('refuses to end the current session, and another account\'s session', async () => {
    const laptop = await signIn('ana', FIREFOX);
    const bia = await signIn('bia', FIREFOX);
    const self = await app.inject({ method: 'DELETE', url: `/api/users/@me/sessions/${laptop.sessionId}`, headers: auth(laptop.token) });
    expect(self.statusCode).toBe(400);
    expect(self.json().code).toBe('session_is_current');
    const other = await app.inject({ method: 'DELETE', url: `/api/users/@me/sessions/${bia.sessionId}`, headers: auth(laptop.token) });
    expect(other.statusCode).toBe(404);
    expect(other.json().code).toBe('session_not_found');
    const biaStill = await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(bia.token) });
    expect(biaStill.statusCode).toBe(200);
  });

  it('signs out every other session, and the tokens from before sessions', async () => {
    const { signJwt } = await import('../utils/auth.js');
    const legacy = signJwt({ userId: 'ana', username: 'ana' });
    const laptop = await signIn('ana', FIREFOX);
    const desktop = await signIn('ana', DESKTOP);
    expect((await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(legacy) })).statusCode).toBe(200);
    // The cutoff compares whole seconds: the legacy token must be older than it.
    vi.useFakeTimers({ now: Date.now() + 2000, toFake: ['Date'] });
    try {
      const res = await app.inject({ method: 'POST', url: '/api/users/@me/sessions/revoke-others', headers: auth(laptop.token) });
      expect(res.json()).toEqual({ revoked: 1 });
      expect(closeSessionSockets).toHaveBeenCalledWith('ana', [desktop.sessionId]);
      expect((await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(desktop.token) })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(legacy) })).statusCode).toBe(401);
      expect((await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(laptop.token) })).statusCode).toBe(200);
    } finally {
      vi.useRealTimers();
    }
  });

  it('logging out ends the current session', async () => {
    const laptop = await signIn('ana', FIREFOX);
    expect((await app.inject({ method: 'POST', url: '/api/auth/logout', headers: auth(laptop.token) })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(laptop.token) })).statusCode).toBe(401);
  });

  it('accepts a token from before sessions until the owner signs out other sessions', async () => {
    const { signJwt } = await import('../utils/auth.js');
    const legacy = signJwt({ userId: 'ana', username: 'ana' });
    const res = await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(legacy) });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual([]);
  });

  it('marks a session seen at most every five minutes', async () => {
    const laptop = await signIn('ana', FIREFOX);
    const { SESSION_LAST_SEEN_INTERVAL_MS } = await import('../utils/auth.js');
    const seen = () => testDb.select().from(schema.userSessions).where(eq(schema.userSessions.id, laptop.sessionId)).get()!.lastSeenAt;
    const first = seen();
    await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(laptop.token) });
    expect(seen()).toBe(first);
    vi.useFakeTimers({ now: Date.now() + SESSION_LAST_SEEN_INTERVAL_MS + 1000, toFake: ['Date'] });
    try {
      await app.inject({ method: 'GET', url: '/api/users/@me/sessions', headers: auth(laptop.token) });
      expect(seen()).toBeGreaterThan(first);
    } finally {
      vi.useRealTimers();
    }
  });
});
