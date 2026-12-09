import type { FastifyInstance } from 'fastify';
import { eq } from 'drizzle-orm';
import {
  isStreamPreviewImage,
  isStreamPreviewMode,
  type StreamPreviewSnapshot,
  type StreamPreviewsResponse,
} from '@backspace/shared';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { hasPermission, PermissionBits } from '../utils/permissions.js';
import { getDb, schema } from '../db/index.js';
import { connectionManager } from '../ws/handler.js';
import { dropStreamPreview, getStreamPreview, putStreamPreview } from '../utils/streamPreviewStore.js';

/** The space voice channel `channelId`, or null when it is not one. */
function findVoiceChannel(channelId: string): { id: string; spaceId: string } | null {
  const channel = getDb()
    .select({ id: schema.channels.id, spaceId: schema.channels.spaceId, type: schema.channels.type })
    .from(schema.channels)
    .where(eq(schema.channels.id, channelId))
    .get();
  if (!channel || channel.type !== 'voice' || !channel.spaceId) return null;
  return { id: channel.id, spaceId: channel.spaceId };
}

/** `userId` is in the space room `channelId` and says they are sharing their screen. */
function isSharingIn(userId: string, channelId: string): boolean {
  const room = connectionManager.getUserRoom(userId);
  if (!room || room.roomId !== channelId || room.room.roomType !== 'space') return false;
  return connectionManager.getVoiceUserStatus(userId)?.isScreenSharing === true;
}

/**
 * Screen-share preview relay for people outside the call (voice.md,
 * "Stream previews outside the call"). Space voice channels only: a DM call's
 * screen is never offered to anyone outside it.
 */
export async function streamPreviewRoutes(app: FastifyInstance): Promise<void> {
  /**
   * The sharer's latest frame. Only someone in that voice channel's room may
   * send one; `image: null` (and every `hidden` upload) withdraws it.
   */
  app.put<{ Params: { channelId: string }; Body: unknown }>('/api/channels/:channelId/stream-preview', {
    preHandler: authenticate,
    bodyLimit: 16 * 1024,
  }, async (request, reply) => {
    const { channelId } = request.params;
    const channel = findVoiceChannel(channelId);
    if (!channel) return sendError(reply, 404, 'channel_not_found');

    const body = request.body as { image?: unknown; mode?: unknown } | null;
    if (!body || typeof body !== 'object' || !isStreamPreviewMode(body.mode)) {
      return sendError(reply, 400, 'validation_failed');
    }
    const { mode, image } = body;
    if (image !== null && !isStreamPreviewImage(image)) return sendError(reply, 400, 'validation_failed');
    if (mode === 'hidden' && image !== null) return sendError(reply, 400, 'validation_failed');

    const room = connectionManager.getUserRoom(request.userId);
    if (!room || room.roomId !== channelId || room.room.roomType !== 'space') {
      return sendError(reply, 403, 'forbidden');
    }
    if (!hasPermission(request.userId, channel.spaceId, PermissionBits.STREAM, channelId)) {
      return sendError(reply, 403, 'forbidden');
    }

    if (image === null || mode === 'hidden') {
      dropStreamPreview(request.userId);
      return reply.code(200).send({ success: true });
    }
    // The first frame can arrive before the `voice_status` that says the
    // share started, so the sharing flag is checked when the frame is read,
    // not here.
    if (!putStreamPreview(request.userId, channelId, { image, mode })) {
      return sendError(reply, 429, 'rate_limited');
    }
    return reply.code(200).send({ success: true });
  });

  /**
   * The previews of everyone sharing in a voice channel, for anyone who can
   * see the channel. Keys are user ids on this instance, the ids its voice
   * state carries.
   */
  app.get<{ Params: { channelId: string } }>('/api/channels/:channelId/stream-previews', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { channelId } = request.params;
    const channel = findVoiceChannel(channelId);
    if (!channel) return sendError(reply, 404, 'channel_not_found');
    if (!hasPermission(request.userId, channel.spaceId, PermissionBits.VIEW_CHANNEL, channelId)) {
      return sendError(reply, 404, 'channel_not_found');
    }

    const previews: Record<string, StreamPreviewSnapshot> = {};
    for (const userId of connectionManager.getRoomParticipants(channelId)) {
      if (!isSharingIn(userId, channelId)) continue;
      const preview = getStreamPreview(userId, channelId);
      if (preview) previews[userId] = preview;
    }
    const response: StreamPreviewsResponse = { previews };
    reply.header('Cache-Control', 'no-store');
    return reply.code(200).send(response);
  });
}
