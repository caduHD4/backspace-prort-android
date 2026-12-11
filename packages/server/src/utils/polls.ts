import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  POLL_DURATIONS_HOURS,
  POLL_MAX_OPTIONS,
  POLL_MAX_OPTION_LENGTH,
  POLL_MAX_QUESTION_LENGTH,
  POLL_MIN_OPTIONS,
  type CreatePollRequest,
  type Poll,
  type PollDurationHours,
} from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { generateSnowflake } from './snowflake.js';

/**
 * Polls carried by space channel messages (docs/systems/polls.md).
 *
 * A poll lives on the instance hosting the space, like the message that
 * carries it, so nothing here is relayed: a member from another instance
 * votes through their row on this instance.
 */

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface ValidPoll {
  question: string;
  options: string[];
  allowMultiple: boolean;
  durationHours: PollDurationHours;
}

function isDuration(value: unknown): value is PollDurationHours {
  return typeof value === 'number' && (POLL_DURATIONS_HOURS as readonly number[]).includes(value);
}

/**
 * The poll of a create-message body, trimmed, or null when it breaks a rule:
 * a question of 1 to 300 characters, 2 to 10 distinct options of 1 to 100
 * characters, and one of the offered durations.
 */
export function readPollRequest(body: unknown): ValidPoll | null {
  if (typeof body !== 'object' || body === null) return null;
  const input = body as Partial<Record<keyof CreatePollRequest, unknown>>;
  if (typeof input.question !== 'string') return null;
  const question = input.question.trim();
  if (question.length === 0 || question.length > POLL_MAX_QUESTION_LENGTH) return null;
  if (!Array.isArray(input.options)) return null;
  if (input.options.length < POLL_MIN_OPTIONS || input.options.length > POLL_MAX_OPTIONS) return null;
  const options: string[] = [];
  for (const option of input.options) {
    if (typeof option !== 'string') return null;
    const text = option.trim();
    if (text.length === 0 || text.length > POLL_MAX_OPTION_LENGTH) return null;
    options.push(text);
  }
  // Two options that read the same would split one answer's votes.
  if (new Set(options.map((o) => o.toLocaleLowerCase())).size !== options.length) return null;
  if (input.allowMultiple !== undefined && typeof input.allowMultiple !== 'boolean') return null;
  if (!isDuration(input.durationHours)) return null;
  return { question, options, allowMultiple: input.allowMultiple === true, durationHours: input.durationHours };
}

/** Stores the poll of a message being created, inside its transaction. */
export function insertPoll(tx: Tx, messageId: string, poll: ValidPoll, now: number): void {
  const pollId = generateSnowflake();
  tx.insert(schema.polls).values({
    id: pollId,
    messageId,
    question: poll.question,
    allowMultiple: poll.allowMultiple,
    expiresAt: now + poll.durationHours * 60 * 60 * 1000,
    closedAt: null,
    createdAt: now,
  }).run();
  poll.options.forEach((text, position) => {
    tx.insert(schema.pollOptions).values({ id: generateSnowflake(), pollId, position, text }).run();
  });
}

/**
 * The polls of these messages, by message id. With a `viewerId`, each poll
 * carries that reader's choices in `myOptionIds`; without one (a broadcast to
 * many readers) the field is left out.
 */
export function fetchPollsForMessages(messageIds: string[], viewerId: string | null = null): Map<string, Poll> {
  const result = new Map<string, Poll>();
  if (messageIds.length === 0) return result;
  const db = getDb();
  const pollRows = db.select().from(schema.polls).where(inArray(schema.polls.messageId, messageIds)).all();
  if (pollRows.length === 0) return result;
  const pollIds = pollRows.map((p) => p.id);

  const optionRows = db.select().from(schema.pollOptions)
    .where(inArray(schema.pollOptions.pollId, pollIds))
    .orderBy(schema.pollOptions.position)
    .all();
  const counts = db.select({ optionId: schema.pollVotes.optionId, votes: sql<number>`count(*)` })
    .from(schema.pollVotes)
    .where(inArray(schema.pollVotes.pollId, pollIds))
    .groupBy(schema.pollVotes.optionId)
    .all();
  const countByOption = new Map(counts.map((c) => [c.optionId, Number(c.votes)]));
  const voters = db.select({ pollId: schema.pollVotes.pollId, voters: sql<number>`count(distinct ${schema.pollVotes.userId})` })
    .from(schema.pollVotes)
    .where(inArray(schema.pollVotes.pollId, pollIds))
    .groupBy(schema.pollVotes.pollId)
    .all();
  const votersByPoll = new Map(voters.map((v) => [v.pollId, Number(v.voters)]));
  const mine = new Map<string, string[]>();
  if (viewerId) {
    const rows = db.select({ pollId: schema.pollVotes.pollId, optionId: schema.pollVotes.optionId })
      .from(schema.pollVotes)
      .where(and(inArray(schema.pollVotes.pollId, pollIds), eq(schema.pollVotes.userId, viewerId)))
      .all();
    for (const row of rows) {
      const list = mine.get(row.pollId) ?? [];
      list.push(row.optionId);
      mine.set(row.pollId, list);
    }
  }

  for (const row of pollRows) {
    const poll: Poll = {
      id: row.id,
      question: row.question,
      options: optionRows
        .filter((o) => o.pollId === row.id)
        .map((o) => ({ id: o.id, text: o.text, votes: countByOption.get(o.id) ?? 0 })),
      allowMultiple: row.allowMultiple,
      expiresAt: row.expiresAt,
      closedAt: row.closedAt,
      voterCount: votersByPoll.get(row.id) ?? 0,
    };
    if (viewerId) poll.myOptionIds = mine.get(row.id) ?? [];
    result.set(row.messageId, poll);
  }
  return result;
}

/** The poll and the channel of the message carrying it. */
export function findPoll(pollId: string): { poll: typeof schema.polls.$inferSelect; channelId: string; authorId: string } | null {
  const row = getDb().select({ poll: schema.polls, channelId: schema.messages.channelId, authorId: schema.messages.userId })
    .from(schema.polls)
    .innerJoin(schema.messages, eq(schema.messages.id, schema.polls.messageId))
    .where(eq(schema.polls.id, pollId))
    .get();
  return row ?? null;
}

/**
 * Replaces the reader's choices with `optionIds` (an empty list takes the
 * vote back). Returns false when an id is not one of the poll's options, or
 * when a single-choice poll is given more than one.
 */
export function replaceVotes(poll: typeof schema.polls.$inferSelect, userId: string, optionIds: string[], now: number): boolean {
  const unique = [...new Set(optionIds)];
  if (!poll.allowMultiple && unique.length > 1) return false;
  const db = getDb();
  const valid = new Set(db.select({ id: schema.pollOptions.id }).from(schema.pollOptions)
    .where(eq(schema.pollOptions.pollId, poll.id)).all().map((o) => o.id));
  if (unique.some((id) => !valid.has(id))) return false;
  db.transaction((tx) => {
    tx.delete(schema.pollVotes)
      .where(and(eq(schema.pollVotes.pollId, poll.id), eq(schema.pollVotes.userId, userId)))
      .run();
    for (const optionId of unique) {
      tx.insert(schema.pollVotes).values({ id: generateSnowflake(), pollId: poll.id, optionId, userId, createdAt: now }).run();
    }
  });
  return true;
}
