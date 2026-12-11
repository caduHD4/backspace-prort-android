import { and, eq, gt, lte } from 'drizzle-orm';
import { USERNAME_MAX, USERNAME_MIN } from '@backspace/shared/src/constants.js';
import type { ErrorCode } from '@backspace/shared/src/errors';
import { getDb, schema } from '../db/index.js';

type Db = ReturnType<typeof getDb>;
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** The characters a local username may have; replicated names add `@domain`. */
const LOCAL_USERNAME = /^[a-z0-9_]+$/;

/**
 * Why a local username (already trimmed and lowercased) breaks the rules,
 * or null when it follows them: registration, the availability check and a
 * username change all use this one rule.
 */
export function localUsernameProblem(username: string): { code: ErrorCode; details?: Record<string, number> } | null {
  if (username.length < USERNAME_MIN || username.length > USERNAME_MAX) {
    return { code: 'username_length_invalid', details: { min: USERNAME_MIN, max: USERNAME_MAX } };
  }
  if (!LOCAL_USERNAME.test(username)) return { code: 'username_characters_invalid' };
  return null;
}

/**
 * Whether someone other than `userId` may not take `username` yet: an account
 * gave it up in a username change less than the hold ago (auth.md, "Username
 * change"). The account that gave it up may take it back. Pass null for
 * `userId` when nobody is signed in (registration).
 */
export function isUsernameHeld(username: string, userId: string | null, now: number = Date.now(), db: Db = getDb()): boolean {
  const hold = db.select({ userId: schema.usernameHolds.userId })
    .from(schema.usernameHolds)
    .where(and(eq(schema.usernameHolds.username, username), gt(schema.usernameHolds.expiresAt, now)))
    .get();
  return hold !== undefined && hold.userId !== userId;
}

/**
 * Keeps `username` for `userId` until `expiresAt`, replacing an older hold
 * of the same name, and drops holds that have run out.
 */
export function holdUsername(tx: Db | Tx, username: string, userId: string, expiresAt: number, now: number): void {
  tx.delete(schema.usernameHolds).where(lte(schema.usernameHolds.expiresAt, now)).run();
  tx.insert(schema.usernameHolds)
    .values({ username, userId, expiresAt })
    .onConflictDoUpdate({ target: schema.usernameHolds.username, set: { userId, expiresAt } })
    .run();
}

/** Drops the account's hold on `username`: it has the name again. */
export function releaseHold(tx: Db | Tx, username: string, userId: string): void {
  tx.delete(schema.usernameHolds)
    .where(and(eq(schema.usernameHolds.username, username), eq(schema.usernameHolds.userId, userId)))
    .run();
}
