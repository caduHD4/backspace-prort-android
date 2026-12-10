import type { FastifyInstance } from 'fastify';
import { and, desc, eq, inArray, lt } from 'drizzle-orm';
import {
  AUDIT_LOG_PAGE_DEFAULT,
  AUDIT_LOG_PAGE_MAX,
  SPACE_AUDIT_ACTIONS,
  type SpaceAuditAction,
  type SpaceAuditLogResponse,
} from '@backspace/shared/src/auditLog.js';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { hasPermission, isMember, PermissionBits } from '../utils/permissions.js';
import { sendError } from '../utils/httpErrors.js';
import { auditRowToEntry } from '../utils/auditLog.js';

interface AuditLogQuery {
  before?: unknown;
  limit?: unknown;
  action?: unknown;
  actorId?: unknown;
}

/** A query value that is a non-empty string, or undefined; null when it is present but not one. */
function optionalString(value: unknown): string | undefined | null {
  if (value === undefined) return undefined;
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/**
 * The page size of a request: the default when it names none, otherwise a whole
 * number from 1 to the maximum. Null when it is anything else.
 */
function pageSize(value: unknown): number | null {
  if (value === undefined) return AUDIT_LOG_PAGE_DEFAULT;
  if (typeof value !== 'string' || !/^[0-9]+$/.test(value)) return null;
  const parsed = Number(value);
  return parsed >= 1 && parsed <= AUDIT_LOG_PAGE_MAX ? parsed : null;
}

function isAuditAction(value: string): value is SpaceAuditAction {
  return (SPACE_AUDIT_ACTIONS as readonly string[]).includes(value);
}

/**
 * The space audit log (docs/systems/audit-log.md). The instance hosting the
 * space owns the log; entries are never relayed to other instances.
 */
export async function auditLogRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/spaces/:id/audit-log - the space's audit log, newest first (keyset by entry id)
  app.get<{ Params: { id: string }; Querystring: AuditLogQuery }>('/api/spaces/:id/audit-log', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const db = getDb();

    const space = db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!space || !isMember(id, request.userId)) {
      return sendError(reply, 404, 'space_not_found');
    }
    if (!hasPermission(request.userId, id, PermissionBits.VIEW_AUDIT_LOG)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'VIEW_AUDIT_LOG' });
    }

    const limit = pageSize(request.query.limit);
    const before = optionalString(request.query.before);
    const action = optionalString(request.query.action);
    const actorId = optionalString(request.query.actorId);
    if (limit === null || before === null || action === null || actorId === null) {
      return sendError(reply, 400, 'validation_failed');
    }
    if (action !== undefined && !isAuditAction(action)) {
      return sendError(reply, 400, 'validation_failed');
    }

    const conditions = [eq(schema.spaceAuditLog.spaceId, id)];
    if (before !== undefined) conditions.push(lt(schema.spaceAuditLog.id, before));
    if (action !== undefined) conditions.push(eq(schema.spaceAuditLog.action, action));
    if (actorId !== undefined) conditions.push(eq(schema.spaceAuditLog.actorId, actorId));

    // One row past the page says whether there is another page.
    const rows = db.select().from(schema.spaceAuditLog)
      .where(and(...conditions))
      .orderBy(desc(schema.spaceAuditLog.id))
      .limit(limit + 1)
      .all();
    const hasMore = rows.length > limit;
    const page = hasMore ? rows.slice(0, limit) : rows;

    const actorIds = [...new Set(page.map(r => r.actorId).filter((v): v is string => v !== null))];
    const actors = actorIds.length > 0
      ? db.select().from(schema.users).where(inArray(schema.users.id, actorIds)).all()
      : [];
    const actorMap = new Map(actors.map(u => [u.id, u]));

    const body: SpaceAuditLogResponse = {
      entries: page.map(r => auditRowToEntry(r, r.actorId ? actorMap.get(r.actorId) : undefined)),
      hasMore,
    };
    return reply.code(200).send(body);
  });
}
