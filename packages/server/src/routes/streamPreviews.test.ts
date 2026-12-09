import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';

const state = vi.hoisted(() => ({
  /** userId → the room they are in. */
  rooms: new Map<string, { roomId: string; roomType: 'space' | 'dm' }>(),
  /** userId → isScreenSharing. */
  sharing: new Map<string, boolean>(),
  /** `${userId}:${bit}` pairs that are denied. */
  denied: new Set<string>(),
  channels: new Map<string, { id: string; spaceId: string; type: string }>(),
}));

vi.mock('../utils/auth.js', () => ({
  authenticate: async (request: { userId: string; headers: Record<string, string | undefined> }) => {
    request.userId = request.headers['x-user'] ?? 'viewer';
  },
}));
vi.mock('../utils/permissions.js', () => ({
  PermissionBits: { VIEW_CHANNEL: 1n, STREAM: 2n },
  hasPermission: (userId: string, _spaceId: string, bit: bigint) => !state.denied.has(`${userId}:${bit}`),
}));
vi.mock('../db/index.js', () => ({
  schema: { channels: { id: 'id', spaceId: 'spaceId', type: 'type' } },
  getDb: () => ({
    select: () => ({ from: () => ({ where: (cond: { value: string }) => ({ get: () => state.channels.get(cond.value) }) }) }),
  }),
}));
vi.mock('drizzle-orm', () => ({ eq: (_column: unknown, value: string) => ({ value }) }));
vi.mock('../ws/handler.js', () => ({
  connectionManager: {
    getUserRoom: (userId: string) => {
      const room = state.rooms.get(userId);
      return room ? { roomId: room.roomId, room: { roomType: room.roomType } } : null;
    },
    getVoiceUserStatus: (userId: string) => (state.sharing.has(userId) ? { isScreenSharing: state.sharing.get(userId) } : undefined),
    getRoomParticipants: (roomId: string) => new Set([...state.rooms].filter(([, room]) => room.roomId === roomId).map(([userId]) => userId)),
  },
}));

const { streamPreviewRoutes } = await import('./streamPreviews.js');
const { resetStreamPreviews, dropStreamPreview } = await import('../utils/streamPreviewStore.js');

const app = Fastify();
await app.register(streamPreviewRoutes);
await app.ready();
afterAll(async () => { await app.close(); });

const IMAGE = 'data:image/webp;base64,UklGRg==';

function upload(userId: string, payload: unknown, channelId = 'voice') {
  return app.inject({ method: 'PUT', url: `/api/channels/${channelId}/stream-preview`, headers: { 'x-user': userId }, payload: payload as Record<string, unknown> });
}
function read(userId = 'viewer', channelId = 'voice') {
  return app.inject({ method: 'GET', url: `/api/channels/${channelId}/stream-previews`, headers: { 'x-user': userId } });
}

beforeEach(() => {
  resetStreamPreviews();
  state.rooms.clear();
  state.sharing.clear();
  state.denied.clear();
  state.channels.clear();
  state.channels.set('voice', { id: 'voice', spaceId: 'space', type: 'voice' });
  state.channels.set('text', { id: 'text', spaceId: 'space', type: 'text' });
  state.rooms.set('sharer', { roomId: 'voice', roomType: 'space' });
  state.sharing.set('sharer', true);
});

describe('stream preview relay', () => {
  it('serves a sharer\'s frame to someone outside the call who can see the channel', async () => {
    expect((await upload('sharer', { image: IMAGE, mode: 'blurred' })).statusCode).toBe(200);
    const res = await read();
    expect(res.statusCode).toBe(200);
    expect(res.json().previews.sharer).toMatchObject({ image: IMAGE, mode: 'blurred' });
  });

  it('hides the channel from someone without VIEW_CHANNEL', async () => {
    await upload('sharer', { image: IMAGE, mode: 'normal' });
    state.denied.add('viewer:1');
    expect((await read()).statusCode).toBe(404);
  });

  it('refuses frames from someone not in that voice channel, or for a channel that is not voice', async () => {
    expect((await upload('outsider', { image: IMAGE, mode: 'normal' })).statusCode).toBe(403);
    state.rooms.set('dm-caller', { roomId: 'voice', roomType: 'dm' });
    expect((await upload('dm-caller', { image: IMAGE, mode: 'normal' })).statusCode).toBe(403);
    expect((await upload('sharer', { image: IMAGE, mode: 'normal' }, 'text')).statusCode).toBe(404);
  });

  it('refuses frames from someone without STREAM', async () => {
    state.denied.add('sharer:2');
    expect((await upload('sharer', { image: IMAGE, mode: 'normal' })).statusCode).toBe(403);
  });

  it('validates the image and the mode', async () => {
    expect((await upload('sharer', { image: 'data:image/png;base64,AAAA', mode: 'normal' })).statusCode).toBe(400);
    expect((await upload('sharer', { image: IMAGE, mode: 'loud' })).statusCode).toBe(400);
    expect((await upload('sharer', { image: IMAGE, mode: 'hidden' })).statusCode).toBe(400);
    expect((await upload('sharer', { image: `data:image/webp;base64,${'A'.repeat(12_000)}`, mode: 'normal' })).statusCode).toBe(400);
  });

  it('withdraws the frame on hidden or null', async () => {
    await upload('sharer', { image: IMAGE, mode: 'normal' });
    expect((await upload('sharer', { image: null, mode: 'hidden' })).statusCode).toBe(200);
    expect((await read()).json().previews).toEqual({});
  });

  it('stops serving a frame once the share ends or the sharer leaves the room', async () => {
    await upload('sharer', { image: IMAGE, mode: 'normal' });
    state.sharing.set('sharer', false);
    expect((await read()).json().previews).toEqual({});
    state.sharing.set('sharer', true);
    state.rooms.set('sharer', { roomId: 'other-voice', roomType: 'space' });
    expect((await read()).json().previews).toEqual({});
  });

  it('accepts at most one frame per sharer every few seconds', async () => {
    expect((await upload('sharer', { image: IMAGE, mode: 'normal' })).statusCode).toBe(200);
    expect((await upload('sharer', { image: IMAGE, mode: 'normal' })).statusCode).toBe(429);
    // A mode change is not throttled: it replaces what viewers see.
    expect((await upload('sharer', { image: IMAGE, mode: 'blurred' })).statusCode).toBe(200);
    dropStreamPreview('sharer');
    expect((await upload('sharer', { image: IMAGE, mode: 'blurred' })).statusCode).toBe(200);
  });
});
