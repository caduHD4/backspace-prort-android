import type { FastifyInstance } from 'fastify';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { listSessions, revokeOtherSessions, revokeSession } from '../utils/sessions.js';
import { connectionManager } from '../ws/handler.js';

/**
 * The signed-in account's sessions on this instance (auth.md, "Sessions"):
 * list them, end one, end every other one, and end the current one on log
 * out. Ending a session closes its sockets at once; its token is refused
 * from then on.
 */
export async function sessionRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/users/@me/sessions — live sessions, the current one first
  app.get('/api/users/@me/sessions', { preHandler: authenticate }, async (request, reply) => {
    return reply.code(200).send(listSessions(request.userId, request.sessionId));
  });

  // DELETE /api/users/@me/sessions/:id — end another session
  app.delete<{ Params: { id: string } }>('/api/users/@me/sessions/:id', {
    preHandler: authenticate,
    config: { rateLimit: { max: 30, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const { id } = request.params;
    if (id === request.sessionId) return sendError(reply, 400, 'session_is_current');
    if (!revokeSession(request.userId, id)) return sendError(reply, 404, 'session_not_found');
    connectionManager.closeSessionSockets(request.userId, [id]);
    return reply.code(200).send({ success: true });
  });

  // POST /api/users/@me/sessions/revoke-others — end every session but this one
  app.post('/api/users/@me/sessions/revoke-others', {
    preHandler: authenticate,
    config: { rateLimit: { max: 10, timeWindow: '15 minutes' } },
  }, async (request, reply) => {
    const ended = revokeOtherSessions(request.userId, request.sessionId);
    connectionManager.closeSessionSockets(request.userId, ended);
    return reply.code(200).send({ revoked: ended.length });
  });

  // POST /api/auth/logout — end the session the request belongs to. A token
  // from before sessions has none to end; the client forgets it either way.
  app.post('/api/auth/logout', { preHandler: authenticate }, async (request, reply) => {
    if (request.sessionId) revokeSession(request.userId, request.sessionId);
    return reply.code(200).send({ success: true });
  });
}
