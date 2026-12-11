import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { eq } from 'drizzle-orm';
import { config } from '../config.js';
import { getDb, schema } from '../db/index.js';
import type { FastifyRequest, FastifyReply } from 'fastify';
import type { ErrorCode } from '@backspace/shared/src/errors';

export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, config.passwordHashCost);
}

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

export interface JwtPayload {
  userId: string;
  username: string;
  /** The `user_sessions` row the token belongs to (auth.md, "Sessions"); absent on tokens from before sessions. */
  jti?: string;
  iat?: number;
}

/** `user_sessions.last_seen_at` is written at most this often per session, so requests do not each write. */
export const SESSION_LAST_SEEN_INTERVAL_MS = 5 * 60 * 1000;

/**
 * Whether a verified token's session still stands (auth.md, "Sessions"). A
 * token with a `jti` needs its live row: present, the token's user's, not
 * revoked, not expired. One without (issued before sessions existed) is
 * refused only when issued before the owner signed out their other sessions.
 * Marks the session seen, at most every `SESSION_LAST_SEEN_INTERVAL_MS`.
 */
export function sessionStands(
  payload: JwtPayload,
  user: { id: string; legacySessionsRevokedAt: number | null },
  now = Date.now(),
): boolean {
  if (!payload.jti) {
    if (user.legacySessionsRevokedAt && payload.iat !== undefined) {
      return payload.iat * 1000 >= user.legacySessionsRevokedAt;
    }
    return true;
  }
  const db = getDb();
  const row = db.select().from(schema.userSessions).where(eq(schema.userSessions.id, payload.jti)).get();
  if (!row || row.userId !== user.id || row.revokedAt !== null || row.expiresAt <= now) return false;
  if (now - row.lastSeenAt >= SESSION_LAST_SEEN_INTERVAL_MS) {
    db.update(schema.userSessions).set({ lastSeenAt: now }).where(eq(schema.userSessions.id, row.id)).run();
  }
  return true;
}

export function signJwt(payload: JwtPayload): string {
  const options: jwt.SignOptions = {
    expiresIn: config.jwtExpiresIn as unknown as jwt.SignOptions['expiresIn'],
  };
  return jwt.sign(payload, config.jwtSecret, options);
}

export function verifyJwt(token: string): JwtPayload {
  const decoded = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] }) as JwtPayload;
  return decoded;
}

/**
 * AuthError carries an HTTP status code so raw-IncomingMessage paths
 * (e.g. tus hooks) can re-throw with a status the caller maps onto
 * its own response object.
 */
export class AuthError extends Error {
  statusCode: number;
  /** Stable code for the client; the message stays the English log text. */
  code: ErrorCode;
  constructor(message: string, statusCode: number, code: ErrorCode = 'unauthorized') {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
  }
}

/**
 * Verify a JWT token AND confirm the user still exists, isn't deleted,
 * and the token hasn't been revoked by a password change. Returns the
 * resolved user identity. Throws AuthError (statusCode = 401) on any
 * failure.
 *
 * Used by Fastify's `authenticate` preHandler AND by raw-IncomingMessage
 * paths (tus hooks) that can't go through the preHandler pipeline.
 */
export async function verifyJwtAndUser(token: string): Promise<{
  userId: string;
  username: string;
  homeInstance: string | null;
  sessionId: string | null;
}> {
  let payload: JwtPayload;
  try {
    payload = verifyJwt(token);
  } catch {
    throw new AuthError('Invalid or expired token', 401);
  }

  const db = getDb();
  const user = db.select({
    id: schema.users.id,
    isDeleted: schema.users.isDeleted,
    username: schema.users.username,
    passwordChangedAt: schema.users.passwordChangedAt,
    legacySessionsRevokedAt: schema.users.legacySessionsRevokedAt,
    homeInstance: schema.users.homeInstance,
  }).from(schema.users).where(eq(schema.users.id, payload.userId)).get();

  if (!user || user.isDeleted === 1) {
    throw new AuthError('This account has been deleted', 401, 'account_deleted');
  }

  // Reject tokens issued before the last password change (token revocation).
  // JWT `iat` is in seconds; passwordChangedAt is in milliseconds.
  if (user.passwordChangedAt && payload.iat) {
    if (payload.iat < Math.floor(user.passwordChangedAt / 1000)) {
      throw new AuthError('Token has been revoked — please log in again', 401);
    }
  }

  // A session signed out from the session list (or by "sign out others").
  if (!sessionStands(payload, user)) {
    throw new AuthError('This session has been signed out', 401, 'session_revoked');
  }

  return {
    userId: payload.userId,
    // The account's current name, not the one in the token: a rename keeps
    // existing sessions.
    username: user.username,
    homeInstance: user.homeInstance ?? null,
    sessionId: payload.jti ?? null,
  };
}

export async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const authHeader = request.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    reply.code(401).send({ error: 'Missing or invalid authorization header', code: 'unauthorized', statusCode: 401 });
    return;
  }

  const token = authHeader.slice(7);
  try {
    const identity = await verifyJwtAndUser(token);
    (request as FastifyRequest & { userId: string; username: string }).userId = identity.userId;
    (request as FastifyRequest & { userId: string; username: string }).username = identity.username;
    (request as FastifyRequest & { userId: string; username: string }).homeInstance = identity.homeInstance;
    request.sessionId = identity.sessionId;
  } catch (err) {
    if (err instanceof AuthError) {
      return reply.code(err.statusCode).send({ error: err.message, code: err.code, statusCode: err.statusCode });
    }
    return reply.code(401).send({ error: 'Invalid or expired token', code: 'unauthorized', statusCode: 401 });
  }
}

export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  const db = getDb();
  const caller = db.select().from(schema.users).where(eq(schema.users.id, request.userId)).get();
  if (!caller || caller.isAdmin !== 1) {
    return reply.code(403).send({ error: 'Only instance admins can perform this action', code: 'forbidden', statusCode: 403 });
  }
}

export async function requireLocalUser(
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  if (request.homeInstance) {
    return reply.code(403).send({
      error: 'Federated users must use their home instance for DM operations',
      code: 'forbidden',
      statusCode: 403,
    });
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
    username: string;
    homeInstance: string | null;
    /** The session the request's token belongs to; null for a token from before sessions. */
    sessionId: string | null;
  }
}
