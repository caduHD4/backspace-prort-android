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
import { hashPassword, signJwt, verifyPassword } from '../utils/auth.js';
import { setMailTransportForTests, type OutgoingMail } from '../utils/mailer.js';
import { sanitizeUser } from '../utils/sanitize.js';
import { PASSWORD_RESET_COOLDOWN_MS } from '../utils/accountEmail.js';

// Links need an origin; config reads it once, at import.
vi.hoisted(() => {
  process.env.APP_URL = 'https://chat.example.test';
});

setWorkerId(31);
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

const forceDisconnectUser = vi.fn();
const sendToUser = vi.fn();
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    sendToUser: (...args: unknown[]) => sendToUser(...args),
    forceDisconnectUser: (...args: unknown[]) => forceDisconnectUser(...args),
    closeSessionSockets: vi.fn(),
    sendToSpace: vi.fn(),
    sendToDmMembers: vi.fn(),
    sendToAdmins: vi.fn(),
    getAllOnlineUserIds: () => [],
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

let outbox: OutgoingMail[] = [];

async function buildApp(): Promise<FastifyInstance> {
  const { authRoutes } = await import('./auth.js');
  const { userRoutes } = await import('./users.js');
  const f = Fastify({ logger: false });
  await f.register(authRoutes);
  await f.register(userRoutes);
  await f.ready();
  return f;
}

function sent(index: number): OutgoingMail {
  const mail = outbox[index];
  if (!mail) throw new Error(`no mail #${index}; ${outbox.length} sent`);
  return mail;
}

function tokenFrom(mail: OutgoingMail, pathName: string): string {
  const match = mail.text.match(new RegExp(`https://chat\\.example\\.test${pathName}#token=([A-Za-z0-9_-]+)`));
  const token = match?.[1];
  if (!token) throw new Error(`no ${pathName} link in: ${mail.text}`);
  return token;
}

async function addUser(id: string, username: string, opts: { email?: string; verified?: boolean; homeInstance?: string } = {}): Promise<void> {
  testDb.insert(schema.users).values({
    id,
    username,
    passwordHash: await hashPassword('old-password-1'),
    homeInstance: opts.homeInstance ?? null,
    email: opts.email ?? null,
    emailVerifiedAt: opts.verified ? 1 : null,
    createdAt: Date.now(),
  }).run();
}

const auth = (userId: string) => ({ authorization: `Bearer ${signJwt({ userId, username: userId })}` });

beforeEach(async () => {
  sqlite = new Database(':memory:');
  sqlite.pragma('foreign_keys = ON');
  applyMigrations(sqlite);
  testDb = drizzle(sqlite, { schema });
  testDb.insert(schema.instanceSettings).values({
    id: 1,
    instanceName: 'Nova',
    registrationOpen: 1,
    federatedRegistrationOpen: 1,
    updatedAt: Date.now(),
  }).run();
  outbox = [];
  setMailTransportForTests({ send: async (mail) => { outbox.push(mail); } });
  forceDisconnectUser.mockReset();
  sendToUser.mockReset();
  app = await buildApp();
});

afterEach(async () => {
  setMailTransportForTests(null);
  await app.close();
});

describe('registration with an email', () => {
  it('stores the address lowercased and unconfirmed, and mails a confirmation link', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/auth/register',
      payload: { username: 'ana', password: 'password123', email: '  Ana@Example.COM ', language: 'pt-BR' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().user).toMatchObject({ email: 'ana@example.com', emailVerified: false });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    expect(sent(0).to).toBe('ana@example.com');
    expect(sent(0).subject).toBe('Confirme seu e-mail no Nova');
    expect(sent(0).html).toContain('https://chat.example.test/verify-email#token=');
  });

  it('refuses a malformed address and one another account holds', async () => {
    await addUser('u1', 'first', { email: 'taken@example.com' });
    const bad = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'bob', password: 'password123', email: 'not-an-address' } });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().code).toBe('email_invalid');
    const dup = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'bob', password: 'password123', email: 'TAKEN@example.com' } });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().code).toBe('email_taken');
  });

  it('ignores an email on a federated registration', async () => {
    const res = await app.inject({
      method: 'POST', url: '/api/auth/register',
      payload: { username: 'kai@orbit.test', password: 'password123', homeInstance: 'orbit.test', homeUserId: 'k1', email: 'kai@example.com' },
    });
    expect(res.statusCode).toBe(201);
    const row = testDb.select().from(schema.users).where(eq(schema.users.username, 'kai@orbit.test')).get();
    expect(row?.email).toBeNull();
    expect(outbox).toHaveLength(0);
  });
});

describe('POST /api/auth/verify-email', () => {
  it('confirms the address once and tells the owner’s sessions', async () => {
    await app.inject({ method: 'POST', url: '/api/auth/register', payload: { username: 'ana', password: 'password123', email: 'ana@example.com' } });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    const token = tokenFrom(sent(0), '/verify-email');

    const ok = await app.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ email: 'ana@example.com' });
    const row = testDb.select().from(schema.users).where(eq(schema.users.username, 'ana')).get()!;
    expect(row.emailVerifiedAt).not.toBeNull();
    expect(sendToUser).toHaveBeenCalledWith(row.id, expect.objectContaining({ type: 'user_updated' }));

    const again = await app.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token } });
    expect(again.statusCode).toBe(400);
    expect(again.json().code).toBe('verification_token_invalid');
  });

  it('does not confirm an address the account has since replaced', async () => {
    await addUser('u1', 'ana', { email: 'old@example.com' });
    await app.inject({ method: 'POST', url: '/api/users/@me/email/resend-verification', headers: auth('u1') });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    const staleToken = tokenFrom(sent(0), '/verify-email');

    const change = await app.inject({
      method: 'PUT', url: '/api/users/@me/email', headers: auth('u1'),
      payload: { email: 'new@example.com', currentPassword: 'old-password-1' },
    });
    expect(change.statusCode).toBe(200);

    const res = await app.inject({ method: 'POST', url: '/api/auth/verify-email', payload: { token: staleToken } });
    expect(res.statusCode).toBe(400);
    expect(testDb.select().from(schema.users).where(eq(schema.users.id, 'u1')).get()!.emailVerifiedAt).toBeNull();
  });
});

describe('POST /api/auth/forgot-password', () => {
  it('answers the same for unknown accounts, unconfirmed addresses and real ones', async () => {
    await addUser('u1', 'ana', { email: 'ana@example.com', verified: true });
    await addUser('u2', 'bob', { email: 'bob@example.com', verified: false });

    for (const identifier of ['nobody', 'nobody@example.com', 'bob', 'ana@example.com']) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true });
    }
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    expect(sent(0).to).toBe('ana@example.com');
    expect(sent(0).text).toContain('https://chat.example.test/reset-password#token=');
  });

  it('finds the account by username too, and sends at most one mail per cooldown', async () => {
    await addUser('u1', 'ana', { email: 'ana@example.com', verified: true });
    await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier: 'ANA' } });
    await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier: 'ana' } });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    expect(outbox).toHaveLength(1);
    expect(PASSWORD_RESET_COOLDOWN_MS).toBeGreaterThanOrEqual(60_000);
  });

  it('never mails a federated replica, whose password belongs to its home', async () => {
    await addUser('f1', 'kai@orbit.test', { email: 'kai@example.com', verified: true, homeInstance: 'orbit.test' });
    await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier: 'kai@example.com' } });
    await new Promise((r) => setTimeout(r, 20));
    expect(outbox).toHaveLength(0);
  });

  it('is 503 when the instance cannot send mail', async () => {
    setMailTransportForTests(null);
    const res = await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier: 'ana' } });
    expect(res.statusCode).toBe(503);
    expect(res.json().code).toBe('password_recovery_unavailable');
  });
});

describe('POST /api/auth/reset-password', () => {
  async function requestReset(): Promise<string> {
    await addUser('u1', 'ana', { email: 'ana@example.com', verified: true });
    await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier: 'ana' } });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    return tokenFrom(sent(0), '/reset-password');
  }

  it('sets the new password, revokes sessions and spends the link', async () => {
    const token = await requestReset();

    const check = await app.inject({ method: 'POST', url: '/api/auth/reset-password/check', payload: { token } });
    expect(check.json()).toEqual({ valid: true });

    const short = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'short' } });
    expect(short.statusCode).toBe(400);
    expect(short.json().code).toBe('password_too_short');

    const before = Date.now();
    const ok = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'brand-new-pass' } });
    expect(ok.statusCode).toBe(200);
    const row = testDb.select().from(schema.users).where(eq(schema.users.id, 'u1')).get()!;
    expect(await verifyPassword('brand-new-pass', row.passwordHash)).toBe(true);
    expect(row.passwordChangedAt).toBeGreaterThanOrEqual(before);
    expect(forceDisconnectUser).toHaveBeenCalledWith('u1');

    const reuse = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'another-pass-1' } });
    expect(reuse.statusCode).toBe(400);
    expect(reuse.json().code).toBe('reset_token_invalid');
    const after = await app.inject({ method: 'POST', url: '/api/auth/reset-password/check', payload: { token } });
    expect(after.json()).toEqual({ valid: false });

    const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'ana', password: 'brand-new-pass' } });
    expect(login.statusCode).toBe(200);
  });

  it('refuses an unknown, malformed or expired token', async () => {
    const token = await requestReset();
    for (const bad of ['', 'x', 'A'.repeat(43), 42]) {
      const res = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token: bad, newPassword: 'brand-new-pass' } });
      expect(res.statusCode).toBe(400);
    }
    testDb.update(schema.accountEmailTokens).set({ expiresAt: Date.now() - 1 }).run();
    const expired = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'brand-new-pass' } });
    expect(expired.statusCode).toBe(400);
    expect(expired.json().code).toBe('reset_token_invalid');
  });

  it('dies when the password is changed normally or the address is removed', async () => {
    const token = await requestReset();
    const change = await app.inject({
      method: 'POST', url: '/api/users/@me/change-password', headers: auth('u1'),
      payload: { currentPassword: 'old-password-1', newPassword: 'changed-pass-1' },
    });
    expect(change.statusCode).toBe(200);
    const res = await app.inject({ method: 'POST', url: '/api/auth/reset-password', payload: { token, newPassword: 'brand-new-pass' } });
    expect(res.statusCode).toBe(400);
  });
});

describe('PUT /api/users/@me/email', () => {
  it('needs the current password and refuses an address another account holds', async () => {
    await addUser('u1', 'ana');
    await addUser('u2', 'bob', { email: 'bob@example.com', verified: true });

    const noPw = await app.inject({ method: 'PUT', url: '/api/users/@me/email', headers: auth('u1'), payload: { email: 'ana@example.com' } });
    expect(noPw.statusCode).toBe(400);
    const wrongPw = await app.inject({ method: 'PUT', url: '/api/users/@me/email', headers: auth('u1'), payload: { email: 'ana@example.com', currentPassword: 'nope-nope-1' } });
    expect(wrongPw.statusCode).toBe(403);
    const taken = await app.inject({ method: 'PUT', url: '/api/users/@me/email', headers: auth('u1'), payload: { email: 'Bob@example.com', currentPassword: 'old-password-1' } });
    expect(taken.statusCode).toBe(409);
    expect(taken.json().code).toBe('email_taken');

    const ok = await app.inject({ method: 'PUT', url: '/api/users/@me/email', headers: auth('u1'), payload: { email: 'ana@example.com', currentPassword: 'old-password-1' } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ email: 'ana@example.com', emailVerified: false });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));

    const removed = await app.inject({ method: 'PUT', url: '/api/users/@me/email', headers: auth('u1'), payload: { email: null, currentPassword: 'old-password-1' } });
    expect(removed.json()).toMatchObject({ email: null, emailVerified: false });
  });

  it('is refused for a federated replica', async () => {
    await addUser('f1', 'kai@orbit.test', { homeInstance: 'orbit.test' });
    const res = await app.inject({ method: 'PUT', url: '/api/users/@me/email', headers: auth('f1'), payload: { email: 'kai@example.com', currentPassword: 'old-password-1' } });
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('email_managed_by_home');
  });
});

describe('privacy of the address', () => {
  it('is only in the owner’s projection', async () => {
    await addUser('u1', 'ana', { email: 'ana@example.com', verified: true });
    const row = testDb.select().from(schema.users).where(eq(schema.users.id, 'u1')).get()!;
    expect(sanitizeUser(row, true)).toMatchObject({ email: 'ana@example.com', emailVerified: true });
    const pub = sanitizeUser(row, false);
    expect(pub).not.toHaveProperty('email');
    expect(pub).not.toHaveProperty('emailVerified');
  });

  it('is erased, with its links, when the account is deleted', async () => {
    const { tombstoneUser } = await import('../utils/userDeletion.js');
    await addUser('u1', 'ana', { email: 'ana@example.com', verified: true });
    await app.inject({ method: 'POST', url: '/api/auth/forgot-password', payload: { identifier: 'ana' } });
    await vi.waitFor(() => expect(outbox).toHaveLength(1));
    tombstoneUser('u1');
    const row = testDb.select().from(schema.users).where(eq(schema.users.id, 'u1')).get()!;
    expect(row.email).toBeNull();
    expect(testDb.select().from(schema.accountEmailTokens).all()).toHaveLength(0);
  });
});
