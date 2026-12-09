import type { StreamPreviewSnapshot } from '@backspace/shared';

/**
 * Screen-share preview frames relayed for people outside the call.
 *
 * Inside a call, previews travel over LiveKit's data channel and never touch
 * the server. Someone who is not in the room (hovering a sharer in the
 * channel list, or a friend's card under Active now) has no such channel,
 * so the sharer also hands its latest frame to the instance hosting the voice
 * channel, which keeps it here, in memory only: one entry per sharer, at most
 * `STREAM_PREVIEW_MAX_IMAGE_LENGTH` characters, never written to disk.
 *
 * An entry is tied to the room it was sent from. Whether it may still be
 * served (the sharer is in that room and sharing, and the frame is recent) is
 * decided by the reader against the live voice state (`routes/streamPreviews.ts`),
 * so a leave, a move or a crash that skipped a clean-up path still stops it
 * being shown. `dropStreamPreview` frees the entry on the paths that know.
 *
 * This module imports nothing from the WebSocket layer, so the connection
 * manager can call into it without an import cycle.
 */

interface StoredPreview extends StreamPreviewSnapshot {
  roomId: string;
}

/** A frame older than this is not served: the sharer refreshes every 30 s. */
export const STREAM_PREVIEW_TTL_MS = 75_000;

/** The shortest gap between two accepted frames from one sharer. */
export const STREAM_PREVIEW_MIN_INTERVAL_MS = 5_000;

const previews = new Map<string, StoredPreview>();

/**
 * Store `userId`'s frame for `roomId`. Returns false (and stores nothing)
 * when the previous frame for the same room arrived less than
 * `STREAM_PREVIEW_MIN_INTERVAL_MS` ago.
 */
export function putStreamPreview(
  userId: string,
  roomId: string,
  preview: Omit<StreamPreviewSnapshot, 'updatedAt'>,
  now: number = Date.now(),
): boolean {
  const existing = previews.get(userId);
  if (existing && existing.roomId === roomId && existing.mode === preview.mode && now - existing.updatedAt < STREAM_PREVIEW_MIN_INTERVAL_MS) {
    return false;
  }
  previews.set(userId, { ...preview, roomId, updatedAt: now });
  return true;
}

/** The stored frame for `userId` in `roomId`, if any and not expired. */
export function getStreamPreview(userId: string, roomId: string, now: number = Date.now()): StreamPreviewSnapshot | null {
  const stored = previews.get(userId);
  if (!stored || stored.roomId !== roomId) return null;
  if (now - stored.updatedAt > STREAM_PREVIEW_TTL_MS) {
    previews.delete(userId);
    return null;
  }
  return { image: stored.image, mode: stored.mode, updatedAt: stored.updatedAt };
}

/** Forget `userId`'s frame: the share ended, the mode became hidden, or they left voice. */
export function dropStreamPreview(userId: string): void {
  previews.delete(userId);
}

/** Tests only. */
export function resetStreamPreviews(): void {
  previews.clear();
}
