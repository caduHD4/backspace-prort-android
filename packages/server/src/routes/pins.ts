import type { FastifyInstance } from 'fastify';
import { and, desc, eq, sql } from 'drizzle-orm';
import { MAX_CHANNEL_PINS, type MessageWithUser } from '@backspace/shared';
import { channelSystemContent } from '@backspace/shared/src/channelSystemEvents.js';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { generateSnowflake } from '../utils/snowflake.js';
import { getChannelSpaceId, hasPermission, PermissionBits } from '../utils/permissions.js';
import { sendError } from '../utils/httpErrors.js';
import { auditUserLabelById, recordAudit } from '../utils/auditLog.js';
import { connectionManager } from '../ws/handler.js';
import { buildMessageWithUser, hydrateChannelMessages } from './messages.js';

interface PinParams { channelId: string; messageId: string }

/** The answer of a pin or unpin: the state the message is in now. */
interface PinStateResponse {
  pinned: boolean;
  pinnedBy: string | null;
  pinnedAt: number | null;
}

/** Records a pin or unpin; the entry names the message's author and its channel. */
function recordPinAudit(
  spaceId: string,
  actorId: string,
  action: 'message_pin' | 'message_unpin',
  message: { id: string; channelId: string; userId: string },
): void {
  const channel = getDb().select({ name: schema.channels.name }).from(schema.channels)
    .where(eq(schema.channels.id, message.channelId)).get();
  recordAudit(getDb(), {
    spaceId, actorId, action,
    targetType: 'message', targetId: message.id, targetLabel: auditUserLabelById(message.userId),
    details: { channelId: message.channelId, ...(channel ? { channelName: channel.name } : {}) },
  });
}

/**
 * Pinned messages of a space text channel (docs/systems/pins.md). The
 * instance hosting the space owns them; DMs have no pins.
 */
export async function pinRoutes(app: FastifyInstance): Promise<void> {
  // GET /api/channels/:channelId/pins - the channel's pinned messages, newest pin first
  app.get<{ Params: { channelId: string } }>('/api/channels/:channelId/pins', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { channelId } = request.params;
    const spaceId = getChannelSpaceId(channelId);
    if (!spaceId) return sendError(reply, 404, 'channel_not_found');
    if (!hasPermission(request.userId, spaceId, PermissionBits.VIEW_CHANNEL | PermissionBits.READ_MESSAGE_HISTORY, channelId)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'VIEW_CHANNEL or READ_MESSAGE_HISTORY' });
    }

    const db = getDb();
    const rows = db.select({ message: schema.messages })
      .from(schema.messagePins)
      .innerJoin(schema.messages, eq(schema.messages.id, schema.messagePins.messageId))
      .where(eq(schema.messagePins.channelId, channelId))
      .orderBy(desc(schema.messagePins.pinnedAt), desc(schema.messagePins.id))
      .all();
    return reply.code(200).send(hydrateChannelMessages(channelId, rows.map(r => r.message), request.userId));
  });

  // PUT /api/channels/:channelId/pins/:messageId - pin a message (idempotent)
  app.put<{ Params: PinParams }>('/api/channels/:channelId/pins/:messageId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { channelId, messageId } = request.params;
    const spaceId = getChannelSpaceId(channelId);
    if (!spaceId || !hasPermission(request.userId, spaceId, PermissionBits.VIEW_CHANNEL, channelId)) {
      return sendError(reply, 404, 'channel_not_found');
    }
    if (!hasPermission(request.userId, spaceId, PermissionBits.MANAGE_MESSAGES, channelId)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_MESSAGES' });
    }

    const db = getDb();
    const message = db.select().from(schema.messages)
      .where(and(eq(schema.messages.id, messageId), eq(schema.messages.channelId, channelId)))
      .get();
    if (!message) return sendError(reply, 404, 'message_not_found');
    // A system row (a poke, a pin notice) is a notice, not something to keep.
    if (message.type === 'system') return sendError(reply, 400, 'message_not_pinnable');

    const existing = db.select().from(schema.messagePins)
      .where(eq(schema.messagePins.messageId, messageId)).get();
    if (existing) {
      const state: PinStateResponse = { pinned: true, pinnedBy: existing.pinnedBy, pinnedAt: existing.pinnedAt };
      return reply.code(200).send(state);
    }

    const actor = db.select().from(schema.users).where(eq(schema.users.id, request.userId)).get();
    if (!actor) return sendError(reply, 500, 'internal_error');

    const now = Date.now();
    // The limit check, the pin and its notice are one step, so two pins
    // racing for the last slot cannot both fit.
    const stored = db.transaction((tx) => {
      const counted = tx.select({ count: sql<number>`count(*)` }).from(schema.messagePins)
        .where(eq(schema.messagePins.channelId, channelId)).get();
      if ((counted?.count ?? 0) >= MAX_CHANNEL_PINS) return null;
      tx.insert(schema.messagePins).values({
        id: generateSnowflake(), channelId, messageId, pinnedBy: request.userId, pinnedAt: now,
      }).run();
      return tx.insert(schema.messages).values({
        id: generateSnowflake(), channelId, userId: request.userId, type: 'system',
        content: channelSystemContent({ event: 'channel_pin', messageId }),
        createdAt: now,
      }).returning().get();
    });
    if (!stored) return sendError(reply, 409, 'pin_limit_reached', { max: MAX_CHANNEL_PINS });
    recordPinAudit(spaceId, request.userId, 'message_pin', message);

    const hydrated: MessageWithUser | undefined = hydrateChannelMessages(channelId, [message])[0];
    connectionManager.sendToChannel(spaceId, channelId, {
      type: 'channel_pins_update',
      channelId, messageId, pinned: true, pinnedBy: request.userId, pinnedAt: now,
      ...(hydrated ? { message: hydrated } : {}),
      systemMessage: buildMessageWithUser(stored, actor, []),
    });

    const state: PinStateResponse = { pinned: true, pinnedBy: request.userId, pinnedAt: now };
    return reply.code(200).send(state);
  });

  // DELETE /api/channels/:channelId/pins/:messageId - unpin a message (idempotent)
  app.delete<{ Params: PinParams }>('/api/channels/:channelId/pins/:messageId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { channelId, messageId } = request.params;
    const spaceId = getChannelSpaceId(channelId);
    if (!spaceId || !hasPermission(request.userId, spaceId, PermissionBits.VIEW_CHANNEL, channelId)) {
      return sendError(reply, 404, 'channel_not_found');
    }
    if (!hasPermission(request.userId, spaceId, PermissionBits.MANAGE_MESSAGES, channelId)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_MESSAGES' });
    }

    const db = getDb();
    const removed = db.delete(schema.messagePins)
      .where(and(eq(schema.messagePins.messageId, messageId), eq(schema.messagePins.channelId, channelId)))
      .returning().get();
    if (removed) {
      const unpinned = db.select().from(schema.messages).where(eq(schema.messages.id, messageId)).get();
      if (unpinned) recordPinAudit(spaceId, request.userId, 'message_unpin', unpinned);
      connectionManager.sendToChannel(spaceId, channelId, {
        type: 'channel_pins_update',
        channelId, messageId, pinned: false, pinnedBy: null, pinnedAt: null,
      });
    }
    const state: PinStateResponse = { pinned: false, pinnedBy: null, pinnedAt: null };
    return reply.code(200).send(state);
  });
}
