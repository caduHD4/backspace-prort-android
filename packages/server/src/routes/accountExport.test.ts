import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';

setWorkerId(43);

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
    authenticate: async (req: { userId?: string }) => {
      req.userId = currentUserId;
    },
  };
});

vi.mock('../utils/federationAuth.js', async (importActual) => {
  const actual = await importActual<typeof import('../utils/federationAuth.js')>();
  return { ...actual, getOurOrigin: () => 'https://chat.example.com' };
});

const NOW = 1_800_000_000_000;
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
    { id: 'ana', username: 'ana', displayName: 'Ana', passwordHash: 'secret-hash', email: 'ana@example.com', emailVerifiedAt: NOW, createdAt: NOW },
    { id: 'bia', username: 'bia', passwordHash: 'other-hash', email: 'bia@example.com', createdAt: NOW },
  ]).run();
  testDb.insert(schema.spaces).values({ id: 's1', name: 'Teste', ownerId: 'ana', createdAt: NOW }).run();
  testDb.insert(schema.spaceMembers).values([
    { spaceId: 's1', userId: 'ana', nickname: 'Aninha', joinedAt: NOW },
    { spaceId: 's1', userId: 'bia', joinedAt: NOW },
  ]).run();
  testDb.insert(schema.channels).values({ id: 'c1', spaceId: 's1', name: 'general', type: 'text', createdAt: NOW }).run();
  testDb.insert(schema.messages).values([
    { id: 'm1', channelId: 'c1', userId: 'ana', content: 'oi', createdAt: NOW },
    { id: 'm2', channelId: 'c1', userId: 'bia', content: 'mensagem da bia', createdAt: NOW + 1 },
    { id: 'm3', channelId: 'c1', userId: 'ana', content: 'com anexo', createdAt: NOW + 2 },
  ]).run();
  testDb.insert(schema.attachments).values({ id: 'a1', messageId: 'm3', uploaderId: 'ana', filename: 'f1.png', originalName: 'foto.png', mimetype: 'image/png', size: 10, createdAt: NOW }).run();
  testDb.insert(schema.reactions).values({ id: 'r1', messageId: 'm2', userId: 'ana', emoji: '👍', createdAt: NOW }).run();
  testDb.insert(schema.dmChannels).values({ id: 'd1', createdAt: NOW }).run();
  testDb.insert(schema.dmMembers).values([{ dmChannelId: 'd1', userId: 'ana' }, { dmChannelId: 'd1', userId: 'bia' }]).run();
  testDb.insert(schema.dmMessages).values([
    { id: 'dm1', dmChannelId: 'd1', userId: 'ana', content: 'oi bia', createdAt: NOW },
    { id: 'dm2', dmChannelId: 'd1', userId: 'bia', content: 'resposta privada', createdAt: NOW + 1 },
  ]).run();
  testDb.insert(schema.friends).values({ userId: 'ana', friendId: 'bia', createdAt: NOW }).run();
  currentUserId = 'ana';
  app = Fastify();
  const { accountExportRoutes } = await import('./accountExport.js');
  await app.register(accountExportRoutes);
  await app.ready();
});
afterEach(async () => { await app.close(); sqlite.close(); });

describe('GET /api/users/@me/export', () => {
  it('sends the account\'s own data as a JSON file, and nothing private of anyone else', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/users/@me/export' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename="backspace-export-chat\.example\.com-\d{4}-\d{2}-\d{2}\.json"$/);
    const doc = JSON.parse(res.body);
    expect(doc).toMatchObject({ format: 'backspace-account-export', version: 1, instance: 'https://chat.example.com' });
    expect(doc.account).toMatchObject({ id: 'ana', username: 'ana', email: 'ana@example.com', emailVerified: true });
    expect(doc.spaces).toEqual([{ spaceId: 's1', spaceName: 'Teste', nickname: 'Aninha', joinedAt: NOW }]);
    expect(doc.friends).toEqual([{ id: 'bia', username: 'bia', displayName: null, since: NOW }]);
    expect(doc.messages.map((m: { id: string }) => m.id)).toEqual(['m1', 'm3']);
    expect(doc.messages[1]).toMatchObject({ channelName: 'general', spaceName: 'Teste', attachments: [{ originalName: 'foto.png', url: 'https://chat.example.com/api/uploads/f1.png' }] });
    expect(doc.directMessages).toEqual([expect.objectContaining({ id: 'dm1', content: 'oi bia', participants: [{ id: 'bia', username: 'bia', displayName: null }] })]);
    expect(doc.reactions).toEqual([{ kind: 'channel', messageId: 'm2', emoji: '👍', createdAt: NOW }]);
    expect(res.body).not.toContain('secret-hash');
    expect(res.body).not.toContain('bia@example.com');
    expect(res.body).not.toContain('resposta privada');
    expect(res.body).not.toContain('mensagem da bia');
  });

  it('includes the polls the account created and the choices it made', async () => {
    testDb.insert(schema.polls).values([
      { id: 'p1', messageId: 'm1', question: 'oi?', allowMultiple: false, expiresAt: NOW + 10, createdAt: NOW },
      { id: 'p2', messageId: 'm2', question: 'da bia?', allowMultiple: true, expiresAt: NOW + 10, createdAt: NOW },
    ]).run();
    testDb.insert(schema.pollOptions).values([
      { id: 'o1', pollId: 'p1', position: 0, text: 'sim' },
      { id: 'o2', pollId: 'p1', position: 1, text: 'não' },
      { id: 'o3', pollId: 'p2', position: 0, text: 'a' },
      { id: 'o4', pollId: 'p2', position: 1, text: 'b' },
    ]).run();
    testDb.insert(schema.pollVotes).values([
      { id: 'v1', pollId: 'p2', optionId: 'o4', userId: 'ana', createdAt: NOW },
      { id: 'v2', pollId: 'p2', optionId: 'o3', userId: 'bia', createdAt: NOW },
    ]).run();
    const doc = JSON.parse((await app.inject({ method: 'GET', url: '/api/users/@me/export' })).body);
    expect(doc.polls).toEqual([expect.objectContaining({ id: 'p1', messageId: 'm1', channelId: 'c1', question: 'oi?', options: ['sim', 'não'] })]);
    expect(doc.pollVotes).toEqual([{ pollId: 'p2', messageId: 'm2', question: 'da bia?', option: 'b', createdAt: NOW }]);
  });

  it('writes every message when the history spans several pages', async () => {
    const { EXPORT_PAGE_SIZE } = await import('../utils/accountExport.js');
    const total = EXPORT_PAGE_SIZE * 2 + 7;
    const rows = Array.from({ length: total }, (_, i) => ({
      id: `x${String(i).padStart(6, '0')}`, channelId: 'c1', userId: 'ana', content: `n${i}`, createdAt: NOW + i,
    }));
    testDb.insert(schema.messages).values(rows).run();
    const res = await app.inject({ method: 'GET', url: '/api/users/@me/export' });
    const doc = JSON.parse(res.body);
    expect(doc.messages).toHaveLength(total + 2);
  });

  it('writes empty arrays for an account with no messages', async () => {
    testDb.insert(schema.users).values({ id: 'new', username: 'new', passwordHash: 'h', createdAt: NOW }).run();
    currentUserId = 'new';
    const doc = JSON.parse((await app.inject({ method: 'GET', url: '/api/users/@me/export' })).body);
    expect(doc.messages).toEqual([]);
    expect(doc.directMessages).toEqual([]);
    expect(doc.reactions).toEqual([]);
  });

  it('answers 404 for an account that no longer exists', async () => {
    currentUserId = 'ghost';
    expect((await app.inject({ method: 'GET', url: '/api/users/@me/export' })).statusCode).toBe(404);
  });
});
