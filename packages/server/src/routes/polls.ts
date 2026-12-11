import type { FastifyInstance, FastifyReply } from 'fastify';
import { eq } from 'drizzle-orm';
import { isPollClosed, type Poll } from '@backspace/shared';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { hasPermission, getChannelSpaceId, PermissionBits } from '../utils/permissions.js';
import { connectionManager } from '../ws/handler.js';
import { sendError } from '../utils/httpErrors.js';
import { timeoutRefusal } from '../utils/memberTimeout.js';
import { fetchPollsForMessages, findPoll, replaceVotes } from '../utils/polls.js';

/**
 * Voting on and ending polls (docs/systems/polls.md). A poll is created with
 * its message: `poll` in the body of POST /api/channels/:id/messages.
 */
export async function pollRoutes(app: FastifyInstance): Promise<void> {
  /** The poll as `userId` sees it, and its broadcast to the channel. */
  function announce(spaceId: string, channelId: string, messageId: string, voter: { id: string; optionIds: string[] } | null, userId: string): Poll | null {
    const forChannel = fetchPollsForMessages([messageId]).get(messageId);
    if (!forChannel) return null;
    connectionManager.sendToChannel(spaceId, channelId, {
      type: 'poll_update',
      channelId,
      messageId,
      poll: forChannel,
      ...(voter ? { voterId: voter.id, voterOptionIds: voter.optionIds } : {}),
    });
    return fetchPollsForMessages([messageId], userId).get(messageId) ?? null;
  }

  function located(pollId: string, userId: string, reply: FastifyReply) {
    const found = findPoll(pollId);
    const spaceId = found ? getChannelSpaceId(found.channelId) : null;
    // Someone who cannot see the channel does not learn the poll exists.
    if (!found || !spaceId || !hasPermission(userId, spaceId, PermissionBits.VIEW_CHANNEL, found.channelId)) {
      void sendError(reply, 404, 'poll_not_found');
      return null;
    }
    return { ...found, spaceId };
  }

  // PUT /api/polls/:id/votes - Replace the caller's choices (empty: take the vote back)
  app.put<{ Params: { id: string }; Body: { optionIds?: unknown } }>('/api/polls/:id/votes', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const optionIds = request.body?.optionIds;
    if (!Array.isArray(optionIds) || optionIds.some((id) => typeof id !== 'string')) {
      return sendError(reply, 400, 'validation_failed');
    }
    const found = located(request.params.id, request.userId, reply);
    if (!found) return reply;
    const { poll, channelId, spaceId } = found;

    // Voting is answering in the channel, so it follows the reaction bit: a
    // timed-out member, who may not react, may not vote either.
    if (!hasPermission(request.userId, spaceId, PermissionBits.ADD_REACTIONS, channelId)) {
      const timedOut = timeoutRefusal(spaceId, request.userId);
      if (timedOut) return sendError(reply, 403, timedOut);
      return sendError(reply, 403, 'missing_permission', { permission: 'ADD_REACTIONS' });
    }
    const now = Date.now();
    if (isPollClosed(poll, now)) {
      return sendError(reply, 400, 'poll_closed');
    }
    const chosen = [...new Set(optionIds as string[])];
    if (!replaceVotes(poll, request.userId, chosen, now)) {
      return sendError(reply, 400, 'validation_failed');
    }

    const mine = announce(spaceId, channelId, poll.messageId, { id: request.userId, optionIds: chosen }, request.userId);
    if (!mine) return sendError(reply, 404, 'poll_not_found');
    return reply.code(200).send(mine);
  });

  // POST /api/polls/:id/close - End the poll now (its author, or MANAGE_MESSAGES)
  app.post<{ Params: { id: string } }>('/api/polls/:id/close', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const found = located(request.params.id, request.userId, reply);
    if (!found) return reply;
    const { poll, channelId, spaceId, authorId } = found;

    if (authorId !== request.userId && !hasPermission(request.userId, spaceId, PermissionBits.MANAGE_MESSAGES, channelId)) {
      return sendError(reply, 403, 'poll_close_forbidden');
    }
    const now = Date.now();
    if (isPollClosed(poll, now)) {
      return sendError(reply, 400, 'poll_closed');
    }
    getDb().update(schema.polls).set({ closedAt: now }).where(eq(schema.polls.id, poll.id)).run();

    const mine = announce(spaceId, channelId, poll.messageId, null, request.userId);
    if (!mine) return sendError(reply, 404, 'poll_not_found');
    return reply.code(200).send(mine);
  });
}
