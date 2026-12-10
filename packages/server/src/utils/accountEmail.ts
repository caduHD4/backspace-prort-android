import { createHash, randomBytes } from 'node:crypto';
import { and, eq, isNull, lt, gt } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { generateSnowflake } from './snowflake.js';
import { isPlausibleEmail } from '@backspace/shared/src/constants.js';
import { isMailEnabled, mailLinkOrigin, sendMail, type MailLogger } from './mailer.js';
import { mailLanguage, renderEmailVerificationMail, renderPasswordResetMail } from './mailTemplates.js';

/**
 * Account email: the optional recovery address, its confirmation, and
 * password reset by email (docs/systems/auth.md, "Email and password recovery").
 */

export type AccountEmailPurpose = 'password_reset' | 'email_verification';

/** A reset link is short-lived: it is a password in all but name. */
export const PASSWORD_RESET_TTL_MS = 30 * 60 * 1000;
/** A confirmation link only proves the inbox; it may sit there for a day. */
export const EMAIL_VERIFICATION_TTL_MS = 24 * 60 * 60 * 1000;
/** No second reset mail to the same account within this window, however many requests arrive. */
export const PASSWORD_RESET_COOLDOWN_MS = 60 * 1000;


type UserRow = typeof schema.users.$inferSelect;
type TokenRow = typeof schema.accountEmailTokens.$inferSelect;

/**
 * Trims and lowercases an address and checks its shape. Returns null when it
 * is not an address. The check is deliberately loose (something@something.tld
 * without spaces): the confirmation link is the real test, and a strict
 * pattern refuses valid addresses.
 */
export function normalizeEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const email = raw.trim().toLowerCase();
  return isPlausibleEmail(email) ? email : null;
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

/**
 * Whether the account's password lives on this instance. Native and detached
 * accounts (detached rows are homed here, `homeInstance` null since #310)
 * qualify; a replicated federated row authenticates through its home, and a
 * relay-created stub has no password at all. Same rule as the admin reset.
 */
export function ownsLocalPassword(user: Pick<UserRow, 'homeInstance' | 'federationHomeOrphaned' | 'isDeleted' | 'passwordHash'>): boolean {
  if (user.isDeleted === 1) return false;
  if (user.passwordHash === '!federation-replicated') return false;
  return !user.homeInstance || user.federationHomeOrphaned === 1;
}

/**
 * Issues a token for (user, purpose), replacing any unused one of the same
 * purpose so only the newest link works. Returns the raw token; only its hash
 * is stored.
 */
export function issueToken(userId: string, purpose: AccountEmailPurpose, email: string, ttlMs: number, now = Date.now()): string {
  const db = getDb();
  const token = randomBytes(32).toString('base64url');
  db.transaction((tx) => {
    tx.delete(schema.accountEmailTokens)
      .where(and(
        eq(schema.accountEmailTokens.userId, userId),
        eq(schema.accountEmailTokens.purpose, purpose),
      ))
      .run();
    // Opportunistic janitor, as the attach-proof mint does: expired rows of
    // any user go whenever a token is issued, so the table stays bounded.
    tx.delete(schema.accountEmailTokens)
      .where(lt(schema.accountEmailTokens.expiresAt, now))
      .run();
    tx.insert(schema.accountEmailTokens).values({
      id: generateSnowflake(),
      userId,
      purpose,
      tokenHash: hashToken(token),
      email,
      createdAt: now,
      expiresAt: now + ttlMs,
      usedAt: null,
    }).run();
  });
  return token;
}

/** The live (unused, unexpired) token row for a raw token and purpose, or null. */
export function findLiveToken(token: unknown, purpose: AccountEmailPurpose, now = Date.now()): TokenRow | null {
  if (typeof token !== 'string' || token.length < 16 || token.length > 128) return null;
  const row = getDb().select().from(schema.accountEmailTokens)
    .where(and(
      eq(schema.accountEmailTokens.tokenHash, hashToken(token)),
      eq(schema.accountEmailTokens.purpose, purpose),
      isNull(schema.accountEmailTokens.usedAt),
      gt(schema.accountEmailTokens.expiresAt, now),
    ))
    .get();
  return row ?? null;
}

/** When the newest reset token for this user was issued, or null. */
export function lastResetIssuedAt(userId: string): number | null {
  const row = getDb().select({ createdAt: schema.accountEmailTokens.createdAt })
    .from(schema.accountEmailTokens)
    .where(and(
      eq(schema.accountEmailTokens.userId, userId),
      eq(schema.accountEmailTokens.purpose, 'password_reset'),
    ))
    .get();
  return row?.createdAt ?? null;
}

function instanceName(): string {
  const row = getDb().select({ name: schema.instanceSettings.instanceName })
    .from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, 1))
    .get();
  return row?.name ?? 'Backspace';
}

function linkTo(path: string, token: string): string {
  // The token rides in the fragment: browsers never send it to the server and
  // never put it in a Referer header, so it stays out of access logs.
  return `${mailLinkOrigin()}${path}#token=${token}`;
}

/** Issues a confirmation token for the user's current address and mails it. */
export async function sendVerificationEmail(user: Pick<UserRow, 'id' | 'username' | 'displayName'>, email: string, language: unknown, log: MailLogger): Promise<boolean> {
  if (!isMailEnabled()) return false;
  const token = issueToken(user.id, 'email_verification', email, EMAIL_VERIFICATION_TTL_MS);
  const mail = renderEmailVerificationMail({
    lang: mailLanguage(language),
    instance: instanceName(),
    username: user.displayName || user.username,
    link: linkTo('/verify-email', token),
    hours: EMAIL_VERIFICATION_TTL_MS / (60 * 60 * 1000),
  });
  return sendMail({ to: email, ...mail }, log);
}

/** Issues a reset token for the user's confirmed address and mails it. */
export async function sendPasswordResetEmail(user: Pick<UserRow, 'id' | 'username' | 'displayName'>, email: string, language: unknown, log: MailLogger): Promise<boolean> {
  if (!isMailEnabled()) return false;
  const token = issueToken(user.id, 'password_reset', email, PASSWORD_RESET_TTL_MS);
  const mail = renderPasswordResetMail({
    lang: mailLanguage(language),
    instance: instanceName(),
    username: user.displayName || user.username,
    link: linkTo('/reset-password', token),
    minutes: PASSWORD_RESET_TTL_MS / (60 * 1000),
  });
  return sendMail({ to: email, ...mail }, log);
}

/**
 * Whether a reset mail may go to this account now: it owns a local password,
 * has a confirmed address, and was not sent one within the cooldown.
 */
export function canReceivePasswordReset(user: UserRow, now = Date.now()): user is UserRow & { email: string } {
  if (!ownsLocalPassword(user)) return false;
  if (!user.email || user.emailVerifiedAt === null) return false;
  const last = lastResetIssuedAt(user.id);
  return last === null || now - last >= PASSWORD_RESET_COOLDOWN_MS;
}
