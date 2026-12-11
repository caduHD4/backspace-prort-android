import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as schema from '../db/schema.js';
import { setWorkerId } from '../utils/snowflake.js';
import {
  DEFAULT_EVERYONE_PERMISSIONS,
  PermissionBits,
  permissionsToString,
} from '@backspace/shared/src/permissions.js';
import type { MessageWithUser, Poll } from '@backspace/shared';
import { _resetChannelMessageCreateLimit } from '../utils/channelMessageRateLimit.js';

setWorkerId(6);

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
  for (const id of ['owner', 'member', 'mod', 'other', 'blind']) {
    testDb.insert(schema.users).values({ id, username: id, passwordHash: 'test', createdAt: NOW }).run();
  }
  testDb.insert(schema.spaces).values({ id: SPACE, name: SPACE, ownerId: 'owner', createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: SPACE, spaceId: SPACE, name: '@everyone', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS), createdAt: NOW }).run();
  testDb.insert(schema.roles).values({ id: 'mods', spaceId: SPACE, name: 'mods', permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS | PermissionBits.MANAGE_MESSAGES), createdAt: NOW }).run();
  for (const userId of ['member', 'mod', 'other', 'blind']) {
    testDb.insert(schema.spaceMembers).values({ spaceId: SPACE, userId, joinedAt: NOW }).run();
  }
  testDb.insert(schema.memberRoles).values({ spaceId: SPACE, userId: 'mod', roleId: 'mods' }).run();
  testDb.insert(schema.channels).values({ id: CHANNEL, spaceId: SPACE, name: CHANNEL, type: 'text', createdAt: NOW }).run();
  testDb.insert(schema.channelOverrides).values({
    channelId: CHANNEL, targetType: 'member', targetId: 'blind',
    allow: '0', deny: permissionsToString(PermissionBits.VIEW_CHANNEL),
  }).run();
  currentUserId = 'member';
  sendToChannel.mockClear();
  _resetChannelMessageCreateLimit();
  app = Fastify();
  const { pollRoutes } = await import('./polls.js');
  const { messageRoutes } = await import('./messages.js');
  await app.register(pollRoutes);
  await app.register(messageRoutes);
  await app.ready();
});
afterEach(async () => { vi.useRealTimers(); await app.close(); sqlite.close(); });

const POLL = { question: '  Pizza or tacos?  ', options: ['Pizza', 'Tacos', 'Both'], durationHours: 24 };

async function createPoll(body: Record<string, unknown> = { content: '', poll: POLL }): Promise<MessageWithUser> {
  const res = await app.inject({ method: 'POST', url: `/api/channels/${CHANNEL}/messages`, payload: body });
  expect(res.statusCode).toBe(201);
  return res.json() as MessageWithUser;
}

/** The id of a poll's option at `index`; fails the test when there is none. */
function optionId(poll: Poll | null | undefined, index: number): string {
  const option = poll?.options[index];
  if (!option) throw new Error(`no option ${index}`);
  return option.id;
}

function vote(pollId: string, optionIds: string[]) {
  return app.inject({ method: 'PUT', url: `/api/polls/${pollId}/votes`, payload: { optionIds } });
}

describe('creating a poll', () => {
  it('stores the poll with the message, its question as the text, and broadcasts it', async () => {
    const message = await createPoll();
    expect(message.content).toBe('Pizza or tacos?');
    const poll = message.poll as Poll;
    expect(poll.question).toBe('Pizza or tacos?');
    expect(poll.options.map(o => o.text)).toEqual(['Pizza', 'Tacos', 'Both']);
    expect(poll.options.every(o => o.votes === 0)).toBe(true);
    expect(poll.allowMultiple).toBe(false);
    expect(poll.expiresAt - message.createdAt).toBe(24 * 60 * 60 * 1000);
    expect(poll.closedAt).toBeNull();
    expect(sendToChannel).toHaveBeenCalledWith(SPACE, CHANNEL, expect.objectContaining({ type: 'message_created' }));
  });

  it('refuses a poll that breaks the rules', async () => {
    const bad = [
      { ...POLL, options: ['Only one'] },
      { ...POLL, options: Array.from({ length: 11 }, (_, i) => `o${i}`) },
      { ...POLL, options: ['Same', 'same'] },
      { ...POLL, options: ['ok', '   '] },
      { ...POLL, question: '' },
      { ...POLL, question: 'q'.repeat(301) },
      { ...POLL, options: ['ok', 'x'.repeat(101)] },
      { ...POLL, durationHours: 5 },
      { ...POLL, allowMultiple: 'yes' },
    ];
    for (const poll of bad) {
      _resetChannelMessageCreateLimit();
      const res = await app.inject({ method: 'POST', url: `/api/channels/${CHANNEL}/messages`, payload: { content: '', poll } });
      expect(res.statusCode, JSON.stringify(poll)).toBe(400);
      expect(res.json().code).toBe('poll_invalid');
    }
    expect(testDb.select().from(schema.polls).all()).toHaveLength(0);
    expect(testDb.select().from(schema.messages).all()).toHaveLength(0);
  });

  it('needs SEND_MESSAGES like any message', async () => {
    testDb.insert(schema.channelOverrides).values({
      channelId: CHANNEL, targetType: 'member', targetId: 'other',
      allow: '0', deny: permissionsToString(PermissionBits.SEND_MESSAGES),
    }).run();
    currentUserId = 'other';
    const res = await app.inject({ method: 'POST', url: `/api/channels/${CHANNEL}/messages`, payload: { content: '', poll: POLL } });
    expect(res.statusCode).toBe(403);
  });

  it('cannot be edited', async () => {
    const message = await createPoll();
    const res = await app.inject({ method: 'PATCH', url: `/api/messages/${message.id}`, payload: { content: 'changed' } });
    expect(res.statusCode).toBe(403);
    expect(res.json().code).toBe('poll_not_editable');
  });

  it('goes with its message', async () => {
    const message = await createPoll();
    await vote(message.poll!.id, [optionId(message.poll, 0)]);
    const res = await app.inject({ method: 'DELETE', url: `/api/messages/${message.id}` });
    expect(res.statusCode).toBeLessThan(300);
    expect(testDb.select().from(schema.polls).all()).toHaveLength(0);
    expect(testDb.select().from(schema.pollOptions).all()).toHaveLength(0);
    expect(testDb.select().from(schema.pollVotes).all()).toHaveLength(0);
  });
});

describe('voting', () => {
  it('counts votes, replaces a single choice, takes a vote back, and broadcasts each change', async () => {
    const { poll } = await createPoll();
    const pizza = { id: optionId(poll, 0) };
    const tacos = { id: optionId(poll, 1) };

    const first = await vote(poll!.id, [pizza.id]);
    expect(first.statusCode).toBe(200);
    expect((first.json() as Poll).myOptionIds).toEqual([pizza.id]);

    currentUserId = 'other';
    await vote(poll!.id, [pizza.id]);
    currentUserId = 'member';
    const changed = (await vote(poll!.id, [tacos.id])).json() as Poll;
    expect(changed.options.find(o => o.id === pizza.id)!.votes).toBe(1);
    expect(changed.options.find(o => o.id === tacos.id)!.votes).toBe(1);
    expect(changed.voterCount).toBe(2);

    const broadcast = sendToChannel.mock.calls.map(c => c[2]).filter(e => e.type === 'poll_update').at(-1);
    expect(broadcast).toMatchObject({ channelId: CHANNEL, voterId: 'member', voterOptionIds: [tacos.id] });
    expect(broadcast.poll.myOptionIds).toBeUndefined();

    const retracted = (await vote(poll!.id, [])).json() as Poll;
    expect(retracted.myOptionIds).toEqual([]);
    expect(retracted.voterCount).toBe(1);
  });

  it('allows several choices only on a multiple-choice poll', async () => {
    const single = (await createPoll()).poll!;
    const two = [optionId(single, 0), optionId(single, 1)];
    expect((await vote(single.id, two)).statusCode).toBe(400);

    _resetChannelMessageCreateLimit();
    const multi = (await createPoll({ content: '', poll: { ...POLL, question: 'Which days?', allowMultiple: true } })).poll!;
    const res = await vote(multi.id, [optionId(multi, 0), optionId(multi, 2)]);
    expect(res.statusCode).toBe(200);
    const result = res.json() as Poll;
    expect(result.voterCount).toBe(1);
    expect(result.options.map(o => o.votes)).toEqual([1, 0, 1]);
  });

  it('refuses an option of another poll', async () => {
    const a = (await createPoll()).poll!;
    const b = (await createPoll({ content: '', poll: { ...POLL, question: 'Another?' } })).poll!;
    const res = await vote(a.id, [optionId(b, 0)]);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('validation_failed');
  });

  it('hides the poll from someone who cannot see the channel', async () => {
    const { poll } = await createPoll();
    currentUserId = 'blind';
    const res = await vote(poll!.id, [optionId(poll, 0)]);
    expect(res.statusCode).toBe(404);
    expect(res.json().code).toBe('poll_not_found');
  });

  it('refuses a member who may not react, and a timed-out member', async () => {
    const { poll } = await createPoll();
    testDb.insert(schema.channelOverrides).values({
      channelId: CHANNEL, targetType: 'member', targetId: 'other',
      allow: '0', deny: permissionsToString(PermissionBits.ADD_REACTIONS),
    }).run();
    currentUserId = 'other';
    const res = await vote(poll!.id, [optionId(poll, 0)]);
    expect(res.statusCode).toBe(403);
    expect(res.json().details).toEqual({ permission: 'ADD_REACTIONS' });

    sqlite.prepare('UPDATE space_members SET timed_out_until = ? WHERE user_id = ?').run(Date.now() + 60_000, 'mod');
    currentUserId = 'mod';
    const timedOut = await vote(poll!.id, [optionId(poll, 0)]);
    expect(timedOut.statusCode).toBe(403);
    expect(timedOut.json().code).toBe('member_timed_out');
  });

  it('refuses votes once the poll has run out of time', async () => {
    const { poll } = await createPoll();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(poll!.expiresAt + 1);
    const res = await vote(poll!.id, [optionId(poll, 0)]);
    expect(res.statusCode).toBe(400);
    expect(res.json().code).toBe('poll_closed');
  });
});

describe('ending a poll', () => {
  it('lets the author end it, after which nobody votes', async () => {
    const { poll } = await createPoll();
    const res = await app.inject({ method: 'POST', url: `/api/polls/${poll!.id}/close` });
    expect(res.statusCode).toBe(200);
    expect((res.json() as Poll).closedAt).not.toBeNull();
    expect(sendToChannel).toHaveBeenCalledWith(SPACE, CHANNEL, expect.objectContaining({ type: 'poll_update', messageId: expect.any(String) }));
    currentUserId = 'other';
    expect((await vote(poll!.id, [optionId(poll, 0)])).json().code).toBe('poll_closed');
    currentUserId = 'member';
    expect((await app.inject({ method: 'POST', url: `/api/polls/${poll!.id}/close` })).json().code).toBe('poll_closed');
  });

  it('lets a moderator end it but not another member', async () => {
    const { poll } = await createPoll();
    currentUserId = 'other';
    const refused = await app.inject({ method: 'POST', url: `/api/polls/${poll!.id}/close` });
    expect(refused.statusCode).toBe(403);
    expect(refused.json().code).toBe('poll_close_forbidden');
    currentUserId = 'mod';
    expect((await app.inject({ method: 'POST', url: `/api/polls/${poll!.id}/close` })).statusCode).toBe(200);
  });
});

describe('reading polls', () => {
  it('fills in the reader\'s own choices in history', async () => {
    const { poll } = await createPoll();
    await vote(poll!.id, [optionId(poll, 1)]);
    const mine = (await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/messages` })).json() as MessageWithUser[];
    expect(mine[0]?.poll?.myOptionIds).toEqual([optionId(poll, 1)]);
    expect(mine[0]?.poll?.options[1]?.votes).toBe(1);
    currentUserId = 'other';
    const theirs = (await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/messages` })).json() as MessageWithUser[];
    expect(theirs[0]?.poll?.myOptionIds).toEqual([]);
  });

  it('gives a plain message a null poll', async () => {
    await createPoll({ content: 'just text' });
    const list = (await app.inject({ method: 'GET', url: `/api/channels/${CHANNEL}/messages` })).json() as MessageWithUser[];
    expect(list[0]?.poll).toBeNull();
  });
});
