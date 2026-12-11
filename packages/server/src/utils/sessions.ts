import { randomBytes } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { and, eq, isNull, lt, ne, or } from 'drizzle-orm';
import type { SessionClient, UserSession } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { signJwt, SESSION_LAST_SEEN_INTERVAL_MS } from './auth.js';

/**
 * Signed-in sessions (docs/systems/auth.md, "Sessions").
 *
 * Every token this instance issues names a `user_sessions` row in its `jti`
 * claim. A token is accepted while its row exists, belongs to the token's
 * user, is not revoked and has not expired, so the owner can list where they
 * are signed in and end one session, or every other one, without changing the
 * password. Tokens issued before sessions existed carry no `jti`: they are
 * accepted until they expire unless issued before
 * `users.legacy_sessions_revoked_at`, which "sign out other sessions" sets.
 * The check itself is `sessionStands` in `auth.ts`, next to the rest of token
 * verification.
 *
 * Sessions belong to this instance only. A federated user signed in to
 * several instances has a separate list on each.
 */

type Db = ReturnType<typeof getDb>;
type UserRow = typeof schema.users.$inferSelect;
type SessionRow = typeof schema.userSessions.$inferSelect;

/** Revoked and expired rows are deleted this long after they end. */
export const SESSION_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
/** The longest device label stored. */
const MAX_DEVICE_LENGTH = 80;

export interface DeviceInfo {
  device: string;
  client: SessionClient;
}

const BROWSERS: [RegExp, string][] = [
  [/\bEdg(?:e|A|iOS)?\//, 'Edge'],
  [/\bOPR\/|\bOpera\b/, 'Opera'],
  [/\bSamsungBrowser\//, 'Samsung Internet'],
  [/\bFirefox\/|\bFxiOS\//, 'Firefox'],
  [/\bChrome\/|\bCriOS\//, 'Chrome'],
  [/\bSafari\//, 'Safari'],
];

const SYSTEMS: [RegExp, string][] = [
  [/\bAndroid\b/, 'Android'],
  [/\biPhone\b|\biPad\b|\biPod\b/, 'iOS'],
  [/\bCrOS\b/, 'ChromeOS'],
  [/\bWindows\b/, 'Windows'],
  [/\bMac OS X\b|\bMacintosh\b/, 'macOS'],
  [/\bLinux\b/, 'Linux'],
];

/**
 * A short label for the device a User-Agent describes, and which client it
 * is: "Backspace Desktop on Windows", "Firefox on Linux", "Safari on iOS".
 * An unknown or missing User-Agent gives an empty label; the client shows a
 * generic name for it.
 */
export function describeUserAgent(userAgent: string | undefined | null): DeviceInfo {
  const ua = (userAgent ?? '').slice(0, 512);
  const system = SYSTEMS.find(([re]) => re.test(ua))?.[1] ?? null;
  const mobile = system === 'Android' || system === 'iOS' || /\bMobile\b/.test(ua);
  if (/\bElectron\//.test(ua)) {
    return { device: system ? `Backspace Desktop · ${system}` : 'Backspace Desktop', client: 'desktop' };
  }
  const browser = BROWSERS.find(([re]) => re.test(ua))?.[1] ?? null;
  const parts = [browser, system].filter((p): p is string => p !== null);
  return { device: parts.join(' · ').slice(0, MAX_DEVICE_LENGTH), client: mobile ? 'mobile' : 'web' };
}

function newSessionId(): string {
  return randomBytes(16).toString('hex');
}

/**
 * Start a session for `user` and return its token. The row's expiry is the
 * token's own `exp`, so the two always end together. Old ended rows of the
 * user are swept on the way.
 */
export function issueSessionToken(
  user: Pick<UserRow, 'id' | 'username'>,
  userAgent: string | undefined | null,
  now = Date.now(),
  db: Db = getDb(),
): { token: string; sessionId: string } {
  const sessionId = newSessionId();
  const token = signJwt({ userId: user.id, username: user.username, jti: sessionId });
  const decoded = jwt.decode(token) as { exp?: number } | null;
  const expiresAt = typeof decoded?.exp === 'number' ? decoded.exp * 1000 : now + SESSION_RETENTION_MS;
  const { device, client } = describeUserAgent(userAgent);
  db.delete(schema.userSessions).where(and(
    eq(schema.userSessions.userId, user.id),
    or(lt(schema.userSessions.expiresAt, now - SESSION_RETENTION_MS), lt(schema.userSessions.revokedAt, now - SESSION_RETENTION_MS)),
  )).run();
  db.insert(schema.userSessions).values({
    id: sessionId, userId: user.id, device, client, createdAt: now, lastSeenAt: now, expiresAt,
  }).run();
  return { token, sessionId };
}

function toWire(row: SessionRow, currentId: string | null): UserSession {
  const client: SessionClient = row.client === 'desktop' || row.client === 'mobile' ? row.client : 'web';
  return {
    id: row.id,
    device: row.device,
    client,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
    current: row.id === currentId,
  };
}

/** The account's live sessions, the current one first, then the most recently seen. */
export function listSessions(userId: string, currentId: string | null, now = Date.now(), db: Db = getDb()): UserSession[] {
  const rows = db.select().from(schema.userSessions)
    .where(and(eq(schema.userSessions.userId, userId), isNull(schema.userSessions.revokedAt)))
    .all()
    .filter((row) => row.expiresAt > now);
  rows.sort((a, b) => (a.id === currentId ? -1 : b.id === currentId ? 1 : b.lastSeenAt - a.lastSeenAt));
  return rows.map((row) => toWire(row, currentId));
}

/** Revoke one live session of the account. False when it names none. */
export function revokeSession(userId: string, sessionId: string, now = Date.now(), db: Db = getDb()): boolean {
  const result = db.update(schema.userSessions).set({ revokedAt: now }).where(and(
    eq(schema.userSessions.id, sessionId),
    eq(schema.userSessions.userId, userId),
    isNull(schema.userSessions.revokedAt),
  )).run();
  return result.changes > 0;
}

/**
 * Revoke every session of the account but `keepId` (every one when null),
 * and refuse the tokens issued before sessions existed. Returns the ids
 * revoked, so their sockets can be closed.
 */
export function revokeOtherSessions(userId: string, keepId: string | null, now = Date.now(), db: Db = getDb()): string[] {
  return db.transaction((tx) => {
    const live = tx.select({ id: schema.userSessions.id }).from(schema.userSessions).where(and(
      eq(schema.userSessions.userId, userId),
      isNull(schema.userSessions.revokedAt),
      ...(keepId ? [ne(schema.userSessions.id, keepId)] : []),
    )).all().map((r) => r.id);
    if (live.length > 0) {
      tx.update(schema.userSessions).set({ revokedAt: now }).where(and(
        eq(schema.userSessions.userId, userId),
        isNull(schema.userSessions.revokedAt),
        ...(keepId ? [ne(schema.userSessions.id, keepId)] : []),
      )).run();
    }
    tx.update(schema.users).set({ legacySessionsRevokedAt: now }).where(eq(schema.users.id, userId)).run();
    return live;
  });
}

export { SESSION_LAST_SEEN_INTERVAL_MS };
