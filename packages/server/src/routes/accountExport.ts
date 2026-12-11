import type { FastifyInstance } from 'fastify';
import { Readable } from 'node:stream';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { accountExportChunks } from '../utils/accountExport.js';
import { getOurOrigin } from '../utils/federationAuth.js';

/** Exports a client may start per hour, from one address. */
export const ACCOUNT_EXPORT_RATE_LIMIT = 3;

/** `backspace-export-<host>-<yyyy-mm-dd>.json`, safe as a file name on every system. */
export function exportFileName(origin: string, now: number): string {
  let host = origin;
  try { host = new URL(origin).host; } catch { /* keep the raw value */ }
  const safeHost = host.replace(/[^a-zA-Z0-9.-]/g, '_');
  const day = new Date(now).toISOString().slice(0, 10);
  return `backspace-export-${safeHost}-${day}.json`;
}

/**
 * GET /api/users/@me/export — the signed-in account's data on this instance
 * as one JSON file (auth.md, "Data export"). Streamed: the message sections
 * are read and written a page at a time.
 */
export async function accountExportRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/users/@me/export', {
    preHandler: authenticate,
    config: { rateLimit: { max: ACCOUNT_EXPORT_RATE_LIMIT, timeWindow: '1 hour' } },
  }, async (request, reply) => {
    const now = Date.now();
    const chunks = accountExportChunks(request.userId, now);
    if (!chunks) return sendError(reply, 404, 'user_not_found');
    reply
      .header('Content-Type', 'application/json; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${exportFileName(getOurOrigin(), now)}"`)
      .header('Cache-Control', 'no-store');
    return reply.send(Readable.from(chunks, { objectMode: false }));
  });
}
