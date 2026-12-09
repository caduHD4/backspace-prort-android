import { useEffect } from 'react';
import { create } from 'zustand';
import type { StreamPreviewSnapshot } from '@backspace/shared';
import { getApiForOrigin, getChannelOrigin } from '../stores/spaceStore';
import { useVoiceStore } from '../stores/voiceStore';
import { PREVIEW_INTERVAL, useStreamPreviews } from './streamPreviews';

/**
 * Screen-share previews for people who are not in the call.
 *
 * Inside a call the frames arrive over LiveKit's data channel
 * (`useStreamPreviews`). Outside it, the sharer's client has handed its frame
 * to the instance hosting the voice channel, and this store reads them from
 * there: `GET /api/channels/:channelId/stream-previews` on the channel's
 * origin, one request for every sharer in the channel, only while something
 * on screen asks for that channel (a hover card, an Active now card).
 */

interface ChannelEntry {
  previews: Record<string, StreamPreviewSnapshot>;
  fetchedAt: number;
}

const useOutsideStreamPreviewStore = create<{ channels: Record<string, ChannelEntry> }>(() => ({ channels: {} }));

/** A channel read this recently is not read again when another viewer mounts. */
const FRESH_MS = 20_000;
const EMPTY: Record<string, StreamPreviewSnapshot> = {};
const inFlight = new Map<string, Promise<void>>();

/**
 * Read `channelId`'s previews from its instance unless a read younger than
 * `FRESH_MS` is stored (or `force`). A failed read stores an empty answer:
 * the channel may have gone, or the viewer lost access to it, and a stale
 * frame is not kept on screen for either.
 */
export function refreshOutsideStreamPreviews(channelId: string, force = false): Promise<void> {
  const stored = useOutsideStreamPreviewStore.getState().channels[channelId];
  if (!force && stored && Date.now() - stored.fetchedAt < FRESH_MS) return Promise.resolve();
  const pending = inFlight.get(channelId);
  if (pending) return pending;
  const request = getApiForOrigin(getChannelOrigin(channelId)).livekit.streamPreviews(channelId)
    .then(({ previews }) => {
      useOutsideStreamPreviewStore.setState((state) => ({
        channels: { ...state.channels, [channelId]: { previews, fetchedAt: Date.now() } },
      }));
    })
    .catch(() => {
      useOutsideStreamPreviewStore.setState((state) => ({
        channels: { ...state.channels, [channelId]: { previews: {}, fetchedAt: Date.now() } },
      }));
    })
    .finally(() => { inFlight.delete(channelId); });
  inFlight.set(channelId, request);
  return request;
}

/**
 * Keeps `channelId`'s relayed previews current while `active`: read now
 * (unless fresh), then once per sharer refresh interval. Returns them keyed by
 * the sharer's id on the channel's instance.
 */
export function useOutsideChannelStreamPreviews(channelId: string | null, active: boolean): Record<string, StreamPreviewSnapshot> {
  useEffect(() => {
    if (!channelId || !active) return;
    void refreshOutsideStreamPreviews(channelId);
    // Not forced: with several viewers of one channel mounted (two sharers'
    // cards), the first tick reads and the others find it fresh.
    const timer = setInterval(() => { void refreshOutsideStreamPreviews(channelId); }, PREVIEW_INTERVAL);
    return () => clearInterval(timer);
  }, [channelId, active]);
  return useOutsideStreamPreviewStore((state) => (channelId ? state.channels[channelId]?.previews : undefined) ?? EMPTY);
}

export type StreamPreviewView =
  | { state: 'loading' }
  | { state: 'none' }
  | { state: 'ready'; image: string; blurred: boolean };

/**
 * The preview of `userId`'s share in voice channel `channelId`, whoever asks:
 * from the call's data channel when the viewer is in that call, otherwise
 * from the channel's instance. `userId` is the sharer's id on the channel's
 * instance, the id the channel's voice state and LiveKit participants carry.
 */
export function useStreamPreviewFor(channelId: string, userId: string, active: boolean): StreamPreviewView {
  const inCall = useVoiceStore((state) => state.currentVoiceChannelId === channelId);
  const inCallPreview = useStreamPreviews((state) => state.images[state.identities[userId] ?? '']);
  const relayed = useOutsideChannelStreamPreviews(channelId, active && !(inCall && inCallPreview));
  const fetched = useOutsideStreamPreviewStore((state) => state.channels[channelId] !== undefined);
  if (inCall && inCallPreview) return { state: 'ready', image: inCallPreview.image, blurred: inCallPreview.mode === 'blurred' };
  const snapshot = relayed[userId];
  if (snapshot) return { state: 'ready', image: snapshot.image, blurred: snapshot.mode === 'blurred' };
  return fetched ? { state: 'none' } : { state: 'loading' };
}
