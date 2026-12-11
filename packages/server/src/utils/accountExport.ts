import { and, asc, eq, gt, inArray } from 'drizzle-orm';
import { ACCOUNT_EXPORT_FORMAT, ACCOUNT_EXPORT_VERSION } from '@backspace/shared/src/constants.js';
import { getDb, schema } from '../db/index.js';
import { getOurOrigin } from './federationAuth.js';
import { sanitizeUser } from './sanitize.js';

/**
 * The account data export (docs/systems/auth.md, "Data export"): everything
 * the signed-in account wrote or chose on this instance, as one JSON document.
 *
 * It holds the account's own data only: its profile (self projection, so the
 * recovery address and privacy settings are in it), settings, memberships,
 * friends and blocks, bookmarks, personal stickers, poll votes, and every
 * message and reaction it wrote, in space channels and direct messages. Other
 * people appear by id, username and display name, never with their private
 * fields; the password hash, tokens, sessions and federation credentials are
 * never part of it. Each instance exports what it holds: a federated user
 * exports from every instance they use.
 *
 * Messages are read in pages by id and written as they are read, so a large
 * history is never held in memory at once.
 */

type Db = ReturnType<typeof getDb>;

/** Rows read per query while writing the message sections. */
export const EXPORT_PAGE_SIZE = 500;

interface ExportAttachment {
  originalName: string;
  mimetype: string;
  size: number;
  url: string;
}

function uploadUrl(filename: string): string {
  return `${getOurOrigin()}/api/uploads/${encodeURIComponent(filename)}`;
}

function publicPerson(row: typeof schema.users.$inferSelect | undefined, id: string): { id: string; username: string | null; displayName: string | null } {
  if (!row || row.isDeleted === 1) return { id, username: null, displayName: null };
  return { id: row.id, username: row.username, displayName: row.displayName ?? null };
}

function attachmentsFor(db: Db, column: 'messageId' | 'dmMessageId', ids: string[]): Map<string, ExportAttachment[]> {
  const out = new Map<string, ExportAttachment[]>();
  if (ids.length === 0) return out;
  const rows = db.select().from(schema.attachments).where(inArray(schema.attachments[column], ids)).all();
  for (const row of rows) {
    const key = row[column];
    if (!key) continue;
    const list = out.get(key) ?? [];
    list.push({ originalName: row.originalName, mimetype: row.mimetype, size: row.size, url: uploadUrl(row.filename) });
    out.set(key, list);
  }
  return out;
}

/** The parts of the document that are small enough to build at once. */
export function buildAccountSummary(userId: string, db: Db = getDb()) {
  const user = db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (!user) return null;

  const memberships = db.select({
    spaceId: schema.spaceMembers.spaceId,
    nickname: schema.spaceMembers.nickname,
    joinedAt: schema.spaceMembers.joinedAt,
    spaceName: schema.spaces.name,
  }).from(schema.spaceMembers)
    .innerJoin(schema.spaces, eq(schema.spaces.id, schema.spaceMembers.spaceId))
    .where(eq(schema.spaceMembers.userId, userId)).all();

  const friendRows = db.select().from(schema.friends).where(eq(schema.friends.userId, userId)).all();
  const friendUsers = friendRows.length === 0 ? [] : db.select().from(schema.users)
    .where(inArray(schema.users.id, friendRows.map((f) => f.friendId))).all();
  const friendById = new Map(friendUsers.map((u) => [u.id, u]));

  const blocks = db.select().from(schema.userBlocks).where(eq(schema.userBlocks.blockerId, userId)).all();
  const bookmarks = db.select().from(schema.messageBookmarks).where(eq(schema.messageBookmarks.userId, userId)).all();
  // Polls the account created (docs/systems/polls.md) and the choices it made.
  const createdPolls = db.select({ poll: schema.polls, channelId: schema.messages.channelId })
    .from(schema.polls)
    .innerJoin(schema.messages, eq(schema.messages.id, schema.polls.messageId))
    .where(eq(schema.messages.userId, userId)).all();
  const createdOptions = createdPolls.length === 0 ? [] : db.select().from(schema.pollOptions)
    .where(inArray(schema.pollOptions.pollId, createdPolls.map((p) => p.poll.id)))
    .orderBy(schema.pollOptions.position).all();
  const pollVotes = db.select({
    pollId: schema.pollVotes.pollId,
    messageId: schema.polls.messageId,
    question: schema.polls.question,
    option: schema.pollOptions.text,
    createdAt: schema.pollVotes.createdAt,
  })
    .from(schema.pollVotes)
    .innerJoin(schema.polls, eq(schema.polls.id, schema.pollVotes.pollId))
    .innerJoin(schema.pollOptions, eq(schema.pollOptions.id, schema.pollVotes.optionId))
    .where(eq(schema.pollVotes.userId, userId)).all();
  const notificationSettings = db.select().from(schema.notificationSettings).where(eq(schema.notificationSettings.userId, userId)).all();
  const folders = db.select().from(schema.spaceFolders).where(eq(schema.spaceFolders.userId, userId)).all();
  const layout = db.select().from(schema.userSpaceLayout).where(eq(schema.userSpaceLayout.userId, userId)).get();
  const stickers = db.select({ name: schema.personalStickers.name, createdAt: schema.personalStickers.createdAt, stickerId: schema.personalStickers.stickerId })
    .from(schema.personalStickers)
    .where(eq(schema.personalStickers.userId, userId)).all();
  const connections = db.select({
    origin: schema.userFederationRegistry.origin,
    label: schema.userFederationRegistry.label,
    username: schema.userFederationRegistry.username,
    status: schema.userFederationRegistry.status,
    addedAt: schema.userFederationRegistry.addedAt,
  }).from(schema.userFederationRegistry).where(eq(schema.userFederationRegistry.userId, userId)).all();

  let parsedLayout: unknown = [];
  if (layout) {
    try { parsedLayout = JSON.parse(layout.layout); } catch { parsedLayout = []; }
  }

  return {
    account: { ...sanitizeUser(user, true), createdAt: user.createdAt },
    settings: {
      notifications: notificationSettings.map((n) => ({
        spaceId: n.spaceId,
        channelId: n.channelId,
        level: n.level,
        muted: n.muted === 1,
        mutedUntil: n.mutedUntil,
        suppressEveryone: n.suppressEveryone === 1,
        suppressRoles: n.suppressRoles === 1,
      })),
      spaceFolders: folders.map((f) => ({ id: f.id, name: f.name, color: f.color, position: f.position })),
      spaceLayout: parsedLayout,
    },
    connections,
    spaces: memberships,
    friends: friendRows.map((f) => ({ ...publicPerson(friendById.get(f.friendId), f.friendId), since: f.createdAt })),
    blocks: blocks.map((b) => ({ homeUserId: b.blockedHomeUserId, homeInstance: b.blockedHomeInstance, createdAt: b.createdAt })),
    bookmarks: bookmarks.map((b) => ({
      kind: b.kind,
      messageId: b.messageId,
      channelId: b.channelId,
      spaceName: b.spaceName,
      channelName: b.channelName,
      authorName: b.authorName,
      content: b.content,
      instanceOrigin: b.instanceOrigin,
      messageCreatedAt: b.messageCreatedAt,
      savedAt: b.createdAt,
    })),
    personalStickers: stickers.map((s) => ({ name: s.name, url: `${getOurOrigin()}/api/stickers/assets/${s.stickerId}.webp`, createdAt: s.createdAt })),
    polls: createdPolls.map(({ poll, channelId }) => ({
      id: poll.id,
      messageId: poll.messageId,
      channelId,
      question: poll.question,
      options: createdOptions.filter((o) => o.pollId === poll.id).map((o) => o.text),
      allowMultiple: poll.allowMultiple,
      expiresAt: poll.expiresAt,
      closedAt: poll.closedAt,
      createdAt: poll.createdAt,
    })),
    pollVotes,
  };
}

/** The account's space-channel messages, oldest first, one page at a time. */
export function* spaceMessagePages(userId: string, db: Db = getDb()): Generator<unknown[]> {
  let after = '';
  for (;;) {
    const rows = db.select({
      id: schema.messages.id,
      content: schema.messages.content,
      replyToId: schema.messages.replyToId,
      createdAt: schema.messages.createdAt,
      editedAt: schema.messages.editedAt,
      channelId: schema.messages.channelId,
      channelName: schema.channels.name,
      spaceId: schema.channels.spaceId,
      spaceName: schema.spaces.name,
    }).from(schema.messages)
      .innerJoin(schema.channels, eq(schema.channels.id, schema.messages.channelId))
      .innerJoin(schema.spaces, eq(schema.spaces.id, schema.channels.spaceId))
      .where(and(eq(schema.messages.userId, userId), eq(schema.messages.type, 'user'), gt(schema.messages.id, after)))
      .orderBy(asc(schema.messages.id))
      .limit(EXPORT_PAGE_SIZE).all();
    if (rows.length === 0) return;
    const files = attachmentsFor(db, 'messageId', rows.map((r) => r.id));
    yield rows.map((r) => ({ ...r, attachments: files.get(r.id) ?? [] }));
    after = rows[rows.length - 1]!.id;
    if (rows.length < EXPORT_PAGE_SIZE) return;
  }
}

/**
 * The account's direct messages, oldest first. Each names its conversation
 * by id, group name (null for a 1-on-1) and the other participants.
 */
export function* directMessagePages(userId: string, db: Db = getDb()): Generator<unknown[]> {
  const participantsCache = new Map<string, { name: string | null; participants: ReturnType<typeof publicPerson>[] }>();
  const conversation = (dmChannelId: string) => {
    const cached = participantsCache.get(dmChannelId);
    if (cached) return cached;
    const channel = db.select({ name: schema.dmChannels.name }).from(schema.dmChannels).where(eq(schema.dmChannels.id, dmChannelId)).get();
    const members = db.select().from(schema.dmMembers)
      .innerJoin(schema.users, eq(schema.users.id, schema.dmMembers.userId))
      .where(eq(schema.dmMembers.dmChannelId, dmChannelId)).all();
    const value = {
      name: channel?.name ?? null,
      participants: members.filter((m) => m.users.id !== userId).map((m) => publicPerson(m.users, m.users.id)),
    };
    participantsCache.set(dmChannelId, value);
    return value;
  };

  let after = '';
  for (;;) {
    const rows = db.select({
      id: schema.dmMessages.id,
      dmChannelId: schema.dmMessages.dmChannelId,
      content: schema.dmMessages.content,
      replyToId: schema.dmMessages.replyToId,
      createdAt: schema.dmMessages.createdAt,
      editedAt: schema.dmMessages.editedAt,
    }).from(schema.dmMessages)
      .where(and(eq(schema.dmMessages.userId, userId), eq(schema.dmMessages.type, 'user'), gt(schema.dmMessages.id, after)))
      .orderBy(asc(schema.dmMessages.id))
      .limit(EXPORT_PAGE_SIZE).all();
    if (rows.length === 0) return;
    const files = attachmentsFor(db, 'dmMessageId', rows.map((r) => r.id));
    yield rows.map((r) => {
      const conv = conversation(r.dmChannelId);
      return {
        id: r.id,
        conversationId: r.dmChannelId,
        conversationName: conv.name,
        participants: conv.participants,
        content: r.content,
        replyToId: r.replyToId,
        createdAt: r.createdAt,
        editedAt: r.editedAt,
        attachments: files.get(r.id) ?? [],
      };
    });
    after = rows[rows.length - 1]!.id;
    if (rows.length < EXPORT_PAGE_SIZE) return;
  }
}

/** Every reaction the account left, in space channels and DMs. */
export function* reactionPages(userId: string, db: Db = getDb()): Generator<unknown[]> {
  let after = '';
  for (;;) {
    const rows = db.select({ id: schema.reactions.id, messageId: schema.reactions.messageId, emoji: schema.reactions.emoji, createdAt: schema.reactions.createdAt })
      .from(schema.reactions)
      .where(and(eq(schema.reactions.userId, userId), gt(schema.reactions.id, after)))
      .orderBy(asc(schema.reactions.id)).limit(EXPORT_PAGE_SIZE).all();
    if (rows.length === 0) break;
    yield rows.map((r) => ({ kind: 'channel', messageId: r.messageId, emoji: r.emoji, createdAt: r.createdAt }));
    after = rows[rows.length - 1]!.id;
    if (rows.length < EXPORT_PAGE_SIZE) break;
  }
  after = '';
  for (;;) {
    const rows = db.select({ id: schema.dmReactions.id, messageId: schema.dmReactions.dmMessageId, emoji: schema.dmReactions.emoji, createdAt: schema.dmReactions.createdAt })
      .from(schema.dmReactions)
      .where(and(eq(schema.dmReactions.userId, userId), gt(schema.dmReactions.id, after)))
      .orderBy(asc(schema.dmReactions.id)).limit(EXPORT_PAGE_SIZE).all();
    if (rows.length === 0) return;
    yield rows.map((r) => ({ kind: 'dm', messageId: r.messageId, emoji: r.emoji, createdAt: r.createdAt }));
    after = rows[rows.length - 1]!.id;
    if (rows.length < EXPORT_PAGE_SIZE) return;
  }
}

/** A JSON array written element by element from pages. */
function* arrayChunks(pages: Iterable<unknown[]>): Generator<string> {
  yield '[';
  let first = true;
  for (const page of pages) {
    for (const item of page) {
      yield (first ? '\n' : ',\n') + JSON.stringify(item);
      first = false;
    }
  }
  yield first ? ']' : '\n]';
}

/**
 * The whole document as text chunks. `null` when the account is gone. The
 * small sections come first, then the message, DM and reaction arrays, each
 * streamed page by page.
 */
export function accountExportChunks(userId: string, now: number, db: Db = getDb()): Iterable<string> | null {
  const summary = buildAccountSummary(userId, db);
  if (!summary) return null;
  const head = {
    format: ACCOUNT_EXPORT_FORMAT,
    version: ACCOUNT_EXPORT_VERSION,
    exportedAt: now,
    instance: getOurOrigin(),
    ...summary,
  };
  return (function* () {
    const headJson = JSON.stringify(head, null, 2);
    yield headJson.slice(0, -2);
    yield ',\n  "messages": ';
    yield* arrayChunks(spaceMessagePages(userId, db));
    yield ',\n  "directMessages": ';
    yield* arrayChunks(directMessagePages(userId, db));
    yield ',\n  "reactions": ';
    yield* arrayChunks(reactionPages(userId, db));
    yield '\n}\n';
  })();
}
