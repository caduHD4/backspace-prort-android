import crypto from 'node:crypto';
import { and, eq, isNull, lt, or, sql, desc, gte, isNotNull } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import type { DBHandle } from '../db/index.js';
import type { SpaceInvite } from '@backspace/shared';
import { sanitizeUser } from './sanitize.js';

/**
 * Space invite links (docs/systems/spaces.md, "Invite System"). The
 * `space_invites` table alone decides whether a code admits anyone;
 * `spaces.invite_code` points at the space's default link, the never
 * expiring, unlimited one the legacy `POST /api/spaces/:id/invite` hands out.
 */

export type SpaceInviteRow = typeof schema.spaceInvites.$inferSelect;

/** Why a stored code admits no one. A revoked code answers like an unknown one. */
export type SpaceInviteUnusable = 'invite_not_found' | 'invite_expired' | 'invite_max_uses';

/** How long a finished (expired, used-up or revoked) link is kept before the sweep deletes it. */
export const FINISHED_INVITE_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;

const CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
const CODE_LENGTH = 10;
const MAX_CODE_ATTEMPTS = 5;

/**
 * A fresh invite code: 10 characters from [A-Za-z0-9], drawn with
 * `crypto.randomInt` (about 59 bits). Letters and digits only, so the code
 * survives being pasted into chat, markdown or a URL path untouched.
 */
export function generateSpaceInviteCode(): string {
  let code = '';
  for (let i = 0; i < CODE_LENGTH; i += 1) {
    code += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)];
  }
  return code;
}

/**
 * Why `row` admits no one at `now`, or null when it is usable. Precedence:
 * revoked, then expired, then used up.
 */
export function spaceInviteUnusable(row: SpaceInviteRow, now: number): SpaceInviteUnusable | null {
  if (row.revokedAt !== null) return 'invite_not_found';
  if (row.expiresAt !== null && row.expiresAt <= now) return 'invite_expired';
  if (row.maxUses !== null && row.uses >= row.maxUses) return 'invite_max_uses';
  return null;
}

export function findSpaceInvite(code: string, db: DBHandle = getDb()): SpaceInviteRow | undefined {
  return db.select().from(schema.spaceInvites).where(eq(schema.spaceInvites.code, code)).get();
}

/**
 * Delete this space's links that stopped working more than
 * `FINISHED_INVITE_RETENTION_MS` ago: revoked or expired before the cutoff,
 * or used up and created before it (the row does not record when the last
 * use happened). Run on every create, so a space's table stays bounded by
 * what it hands out. A deleted code answers `invite_not_found`.
 */
export function sweepFinishedSpaceInvites(spaceId: string, now: number, db: DBHandle = getDb()): void {
  const cutoff = now - FINISHED_INVITE_RETENTION_MS;
  db.delete(schema.spaceInvites).where(and(
    eq(schema.spaceInvites.spaceId, spaceId),
    or(
      lt(schema.spaceInvites.revokedAt, cutoff),
      lt(schema.spaceInvites.expiresAt, cutoff),
      and(
        isNotNull(schema.spaceInvites.maxUses),
        gte(schema.spaceInvites.uses, schema.spaceInvites.maxUses),
        lt(schema.spaceInvites.createdAt, cutoff),
      ),
    ),
  )).run();
}

export interface NewSpaceInvite {
  spaceId: string;
  creatorId: string | null;
  now: number;
  /** Epoch ms, or null for never. */
  expiresAt: number | null;
  /** Null for unlimited. */
  maxUses: number | null;
}

/**
 * Insert a new link with a fresh code, retrying on the (astronomically
 * unlikely) primary-key collision. Returns the stored row.
 */
export function insertSpaceInvite(invite: NewSpaceInvite, db: DBHandle = getDb()): SpaceInviteRow {
  for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
    const code = generateSpaceInviteCode();
    if (findSpaceInvite(code, db)) continue;
    const row: SpaceInviteRow = {
      code,
      spaceId: invite.spaceId,
      creatorId: invite.creatorId,
      createdAt: invite.now,
      expiresAt: invite.expiresAt,
      maxUses: invite.maxUses,
      uses: 0,
      revokedAt: null,
    };
    db.insert(schema.spaceInvites).values(row).run();
    return row;
  }
  throw new Error('Could not generate a unique space invite code');
}

/**
 * The space's default link, created when it has none that works: a code
 * that never expires and has no use limit, which `spaces.invite_code` then
 * names. This is what the legacy `POST /api/spaces/:id/invite` answers and
 * what space creation sets up.
 */
export function ensureDefaultSpaceInvite(spaceId: string, creatorId: string | null, now: number, db: DBHandle = getDb()): string {
  const space = db.select({ inviteCode: schema.spaces.inviteCode }).from(schema.spaces)
    .where(eq(schema.spaces.id, spaceId)).get();
  if (space?.inviteCode) {
    const current = findSpaceInvite(space.inviteCode, db);
    if (current && current.spaceId === spaceId && current.expiresAt === null && current.maxUses === null
      && spaceInviteUnusable(current, now) === null) {
      return current.code;
    }
  }
  const row = insertSpaceInvite({ spaceId, creatorId, now, expiresAt: null, maxUses: null }, db);
  db.update(schema.spaces).set({ inviteCode: row.code }).where(eq(schema.spaces.id, spaceId)).run();
  return row.code;
}

/**
 * Count one use of `code`, atomically: the row is updated only while it is
 * still usable, so two joins racing for the last use of a limited link
 * cannot both get it. Returns whether the use was counted. Run inside the
 * transaction that adds the membership, so a failed insert gives the use back.
 */
export function consumeSpaceInviteUse(code: string, now: number, db: DBHandle): boolean {
  const result = db.update(schema.spaceInvites)
    .set({ uses: sql`${schema.spaceInvites.uses} + 1` })
    .where(and(
      eq(schema.spaceInvites.code, code),
      isNull(schema.spaceInvites.revokedAt),
      or(isNull(schema.spaceInvites.expiresAt), sql`${schema.spaceInvites.expiresAt} > ${now}`),
      or(isNull(schema.spaceInvites.maxUses), sql`${schema.spaceInvites.uses} < ${schema.spaceInvites.maxUses}`),
    ))
    .run();
  return result.changes > 0;
}

/**
 * The space's usable links, newest first, each with its creator as a public
 * user. `creatorId` limits the list to one creator's links (a member who may
 * create invites but not manage the space sees only their own).
 */
export function listActiveSpaceInvites(spaceId: string, now: number, creatorId?: string, db: DBHandle = getDb()): SpaceInvite[] {
  const space = db.select({ inviteCode: schema.spaces.inviteCode }).from(schema.spaces)
    .where(eq(schema.spaces.id, spaceId)).get();
  const rows = db.select({ invite: schema.spaceInvites, creator: schema.users })
    .from(schema.spaceInvites)
    .leftJoin(schema.users, eq(schema.users.id, schema.spaceInvites.creatorId))
    .where(and(
      eq(schema.spaceInvites.spaceId, spaceId),
      creatorId === undefined ? undefined : eq(schema.spaceInvites.creatorId, creatorId),
    ))
    .orderBy(desc(schema.spaceInvites.createdAt))
    .all();
  return rows
    .filter(({ invite }) => spaceInviteUnusable(invite, now) === null)
    .map(({ invite, creator }) => toSpaceInvite(invite, creator, space?.inviteCode ?? null));
}

export function toSpaceInvite(
  invite: SpaceInviteRow,
  creator: typeof schema.users.$inferSelect | null,
  defaultCode: string | null,
): SpaceInvite {
  return {
    code: invite.code,
    spaceId: invite.spaceId,
    creator: creator ? sanitizeUser(creator) : null,
    createdAt: invite.createdAt,
    expiresAt: invite.expiresAt,
    maxUses: invite.maxUses,
    uses: invite.uses,
    isDefault: invite.code === defaultCode,
  };
}

/**
 * Revoke a link. When it is the space's default, `spaces.invite_code` is
 * cleared so `Space.inviteCode` stops naming a dead code; the next legacy
 * `POST /api/spaces/:id/invite` creates a new default.
 */
export function revokeSpaceInvite(invite: SpaceInviteRow, now: number, db: DBHandle = getDb()): void {
  db.update(schema.spaceInvites).set({ revokedAt: now })
    .where(and(eq(schema.spaceInvites.code, invite.code), isNull(schema.spaceInvites.revokedAt)))
    .run();
  db.update(schema.spaces).set({ inviteCode: null })
    .where(and(eq(schema.spaces.id, invite.spaceId), eq(schema.spaces.inviteCode, invite.code)))
    .run();
}
