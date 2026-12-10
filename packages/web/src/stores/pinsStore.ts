import { create } from 'zustand';
import type { MessageWithUser } from '@backspace/shared';
import i18n from '../i18n';
import { describeError } from '../i18n/errors';
import { normalizeMessageAssets } from '../utils/assetUrls';
import { getApiForOrigin, getChannelOrigin, useSpaceStore } from './spaceStore';
import { useChatStore } from './chatStore';
import { useUIStore } from './uiStore';

/**
 * The pinned messages of space text channels (docs/systems/pins.md), read
 * lazily from the instance hosting each channel when the list is opened and
 * kept current by `channel_pins_update`. The pin state shown on a message in
 * the timeline is not here: it is `pinnedAt` on the message itself.
 */

export interface ChannelPins {
  status: 'loading' | 'ready' | 'error';
  /** Newest pin first. */
  messages: MessageWithUser[];
  /** A change arrived while a read was in flight, so the read may predate it and runs again. */
  stale: boolean;
}

/** The fields of a `channel_pins_update` event a client applies. */
export interface PinUpdate {
  channelId: string;
  messageId: string;
  pinned: boolean;
  pinnedAt: number | null;
  /** The hydrated message, sent with a pin. */
  message?: MessageWithUser;
}

interface PinsState {
  byChannel: Map<string, ChannelPins>;
  /** Read the channel's pins from its origin; a second call while one is in flight is a no-op. */
  load: (channelId: string) => Promise<void>;
  /** Apply a `channel_pins_update` delivered by the instance at `origin`. */
  applyUpdate: (origin: string, update: PinUpdate) => void;
  /** A held pinned message was edited. */
  onMessageUpdated: (message: MessageWithUser) => void;
  /** A message was deleted; its pin went with it on the server. */
  onMessageDeleted: (channelId: string, messageId: string) => void;
  /** Forget what was read from `origin` (its socket reconnected, so events may have been missed). */
  invalidateOrigin: (origin: string) => void;
  /** Pin or unpin a message; a failure is shown as a toast. */
  setPinned: (channelId: string, messageId: string, pinned: boolean) => Promise<void>;
}

function byNewestPin(a: MessageWithUser, b: MessageWithUser): number {
  const diff = (b.pinnedAt ?? 0) - (a.pinnedAt ?? 0);
  return diff !== 0 ? diff : b.id.localeCompare(a.id);
}

export const usePinsStore = create<PinsState>((set, get) => {
  const patch = (channelId: string, fn: (entry: ChannelPins) => ChannelPins): void => {
    set((state) => {
      const entry = state.byChannel.get(channelId);
      if (!entry) return state;
      const next = fn(entry);
      if (next === entry) return state;
      const byChannel = new Map(state.byChannel);
      byChannel.set(channelId, next);
      return { byChannel };
    });
  };

  return {
    byChannel: new Map(),

    load: async (channelId) => {
      if (get().byChannel.get(channelId)?.status === 'loading') return;
      const known = get().byChannel.get(channelId);
      set((state) => {
        const byChannel = new Map(state.byChannel);
        byChannel.set(channelId, { status: 'loading', messages: known?.messages ?? [], stale: false });
        return { byChannel };
      });
      const origin = getChannelOrigin(channelId);
      try {
        const messages = await getApiForOrigin(origin).pins.list(channelId);
        if (origin) for (const message of messages) normalizeMessageAssets(message, origin);
        const sorted = [...messages].sort(byNewestPin);
        for (const message of sorted) useSpaceStore.getState().upsertUserView(message.user, origin);
        const stale = get().byChannel.get(channelId)?.stale === true;
        if (stale) {
          // A change landed during the read; read again instead of showing a list that may predate it.
          set((state) => {
            const byChannel = new Map(state.byChannel);
            byChannel.set(channelId, { status: 'ready', messages: sorted, stale: false });
            return { byChannel };
          });
          await get().load(channelId);
          return;
        }
        set((state) => {
          const byChannel = new Map(state.byChannel);
          byChannel.set(channelId, { status: 'ready', messages: sorted, stale: false });
          return { byChannel };
        });
      } catch {
        patch(channelId, (entry) => ({ ...entry, status: 'error' }));
      }
    },

    applyUpdate: (origin, update) => {
      useChatStore.getState().setMessagePinned(update.channelId, update.messageId, update.pinned ? update.pinnedAt : null);
      if (update.pinned && !update.message) {
        // A pin that came without its message cannot join the list; forget the
        // list so the next open (or the one showing) reads it again.
        set((state) => {
          if (!state.byChannel.has(update.channelId)) return state;
          const byChannel = new Map(state.byChannel);
          byChannel.delete(update.channelId);
          return { byChannel };
        });
        return;
      }
      // The delivered message is shaped like the ones the list reads.
      let pinned: MessageWithUser | null = null;
      if (update.pinned && update.message) {
        pinned = normalizeMessageAssets({ ...update.message, pinnedAt: update.pinnedAt }, origin);
        useSpaceStore.getState().upsertUserView(pinned.user, origin);
      }
      patch(update.channelId, (entry) => {
        if (entry.status === 'loading') return { ...entry, stale: true };
        const rest = entry.messages.filter((m) => m.id !== update.messageId);
        if (!pinned) return rest.length === entry.messages.length ? entry : { ...entry, messages: rest };
        return { ...entry, messages: [pinned, ...rest].sort(byNewestPin) };
      });
    },

    onMessageUpdated: (message) => {
      patch(message.channelId, (entry) => {
        if (!entry.messages.some((m) => m.id === message.id)) return entry;
        return {
          ...entry,
          messages: entry.messages.map((m) => (m.id === message.id ? { ...message, pinnedAt: m.pinnedAt } : m)),
        };
      });
    },

    onMessageDeleted: (channelId, messageId) => {
      patch(channelId, (entry) => (
        entry.messages.some((m) => m.id === messageId)
          ? { ...entry, messages: entry.messages.filter((m) => m.id !== messageId) }
          : entry
      ));
    },

    invalidateOrigin: (origin) => {
      set((state) => {
        let byChannel = state.byChannel;
        for (const channelId of state.byChannel.keys()) {
          if (getChannelOrigin(channelId) !== origin) continue;
          if (byChannel === state.byChannel) byChannel = new Map(state.byChannel);
          byChannel.delete(channelId);
        }
        return byChannel === state.byChannel ? state : { byChannel };
      });
    },

    setPinned: async (channelId, messageId, pinned) => {
      try {
        const api = getApiForOrigin(getChannelOrigin(channelId));
        const state = pinned ? await api.pins.pin(channelId, messageId) : await api.pins.unpin(channelId, messageId);
        useChatStore.getState().setMessagePinned(channelId, messageId, state.pinned ? state.pinnedAt : null);
      } catch (err) {
        useUIStore.getState().addToast(
          i18n.t(pinned ? 'chat:pins.pinFailed' : 'chat:pins.unpinFailed', { reason: describeError(err) }),
          'warning',
        );
      }
    },
  };
});
