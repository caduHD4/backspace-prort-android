import { create } from 'zustand';
import { persist, type PersistStorage, type StorageValue } from 'zustand/middleware';
import { MAX_MESSAGE_LENGTH } from '@backspace/shared';
import { DraftStorage } from '../utils/draftStorage';
import { getChannelOrigin } from './spaceStore';

export interface ComposerState {
  draftText: string;
  replyTo: { id: string; userId: string; content: string | null } | null;
  stagedTransferIds: string[];
}

interface ComposerStoreState {
  states: Map<string, ComposerState>;
  /**
   * The signed-in user whose drafts are kept (`selfIdentityOf(...).key`), or
   * null when signed out. Drafts are saved and restored only while it is set.
   */
  draftUserKey: string | null;
}

interface ComposerStoreActions {
  get: (channelId: string) => ComposerState;
  attach: (channelId: string, transferId: string) => void;
  removeStaged: (channelId: string, transferId: string) => void;
  setDraft: (channelId: string, draft: string) => void;
  setReplyTo: (channelId: string, replyTo: ComposerState['replyTo']) => void;
  clear: (channelId: string) => void;
  /** Start keeping drafts for `userKey` (null stops). Called by authStore on sign-in. */
  bindDraftUser: (userKey: string | null) => void;
  /**
   * Fill the composer of `channelId` from its saved draft, when the composer is
   * empty. Writes the store only: it never goes through the typing handler, so
   * a restore sends no typing indicator and no message.
   */
  restoreDraft: (channelId: string) => void;
  /** Delete the signed-in user's saved drafts (sign-out, account deletion). */
  forgetDrafts: () => void;
  /** Empty the in-memory composers and unbind the user. Saved drafts stay. */
  reset: () => void;
}

type ComposerStore = ComposerStoreState & ComposerStoreActions;

const EMPTY: ComposerState = { draftText: '', replyTo: null, stagedTransferIds: [] };

/**
 * The durable copy of the draft text (utils/draftStorage.ts). It is separate
 * from the `persist` below, which keeps only the staged transfer ids: drafts
 * are scoped to the signed-in user and the channel's origin, bounded and
 * expiring; the staged ids are tied to `transferStore`'s own persisted uploads.
 */
export const draftStorage = new DraftStorage({
  backend: () => (typeof localStorage === 'undefined' ? null : localStorage),
  maxLength: MAX_MESSAGE_LENGTH,
});

/** Strips what is not meant to be persisted here, whatever an older version stored. */
function sanitizeStaged(value: unknown): [string, ComposerState][] {
  if (!Array.isArray(value)) return [];
  const out: [string, ComposerState][] = [];
  for (const item of value) {
    if (!Array.isArray(item) || typeof item[0] !== 'string') continue;
    const staged = (item[1] as { stagedTransferIds?: unknown } | null)?.stagedTransferIds;
    if (!Array.isArray(staged)) continue;
    const ids = staged.filter((id): id is string => typeof id === 'string');
    if (ids.length > 0) out.push([item[0], { ...EMPTY, stagedTransferIds: ids }]);
  }
  return out;
}

// Custom storage that serializes Map<string, ComposerState> as an array of entries.
// Mirrors transferStore's mapAwareStorage pattern. Only the staged transfer ids
// are persisted: draft text has its own scoped store (`draftStorage`), and a
// reply target cannot be restored without its live message.
let lastWritten: string | null = null;

const mapAwareStorage: PersistStorage<Pick<ComposerStoreState, 'states'>> = {
  getItem: (name) => {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(name) : null;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as { state?: { states?: unknown }; version?: number };
      const stateOut: Pick<ComposerStoreState, 'states'> = {
        states: new Map<string, ComposerState>(sanitizeStaged(parsed.state?.states)),
      };
      return { state: stateOut, version: parsed.version } as StorageValue<Pick<ComposerStoreState, 'states'>>;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    if (typeof localStorage === 'undefined') return;
    const entries = sanitizeStaged(Array.from(value.state.states.entries()));
    const payload = JSON.stringify({ state: { states: entries }, version: value.version });
    // Every draft keystroke changes the store; only a change in the staged ids is worth a write.
    if (payload === lastWritten) return;
    try {
      localStorage.setItem(name, payload);
      lastWritten = payload;
    } catch (err) {
      console.warn(`[composerStore] persist failed:`, err);
    }
  },
  removeItem: (name) => {
    lastWritten = null;
    if (typeof localStorage !== 'undefined') localStorage.removeItem(name);
  },
};

export const useComposerStore = create<ComposerStore>()(
  persist(
    (set, get) => ({
      states: new Map<string, ComposerState>(),
      draftUserKey: null,

      get: (channelId) => get().states.get(channelId) ?? EMPTY,

      attach: (channelId, transferId) =>
        set((s) => {
          const cur = s.states.get(channelId) ?? EMPTY;
          if (cur.stagedTransferIds.includes(transferId)) return s;
          const next = new Map(s.states);
          next.set(channelId, { ...cur, stagedTransferIds: [...cur.stagedTransferIds, transferId] });
          return { states: next };
        }),

      removeStaged: (channelId, transferId) =>
        set((s) => {
          const cur = s.states.get(channelId) ?? EMPTY;
          const next = new Map(s.states);
          next.set(channelId, {
            ...cur,
            stagedTransferIds: cur.stagedTransferIds.filter((t) => t !== transferId),
          });
          return { states: next };
        }),

      setDraft: (channelId, draftText) => {
        set((s) => {
          const cur = s.states.get(channelId) ?? EMPTY;
          const next = new Map(s.states);
          next.set(channelId, { ...cur, draftText });
          return { states: next };
        });
        const userKey = get().draftUserKey;
        if (userKey) draftStorage.set(userKey, getChannelOrigin(channelId), channelId, draftText);
      },

      setReplyTo: (channelId, replyTo) =>
        set((s) => {
          const cur = s.states.get(channelId) ?? EMPTY;
          const next = new Map(s.states);
          next.set(channelId, { ...cur, replyTo });
          return { states: next };
        }),

      clear: (channelId) => {
        set((s) => {
          const next = new Map(s.states);
          next.set(channelId, EMPTY);
          return { states: next };
        });
        const userKey = get().draftUserKey;
        if (userKey) draftStorage.remove(userKey, getChannelOrigin(channelId), channelId);
      },

      bindDraftUser: (userKey) => {
        // Drafts still queued belong to the user that typed them.
        draftStorage.flush();
        if (userKey) draftStorage.prune(userKey);
        set({ draftUserKey: userKey });
      },

      restoreDraft: (channelId) => {
        const userKey = get().draftUserKey;
        if (!userKey) return;
        if (get().get(channelId).draftText !== '') return;
        const saved = draftStorage.get(userKey, getChannelOrigin(channelId), channelId);
        if (saved === null) return;
        set((s) => {
          const cur = s.states.get(channelId) ?? EMPTY;
          if (cur.draftText !== '') return s;
          const next = new Map(s.states);
          next.set(channelId, { ...cur, draftText: saved });
          return { states: next };
        });
      },

      forgetDrafts: () => {
        const userKey = get().draftUserKey;
        if (userKey) draftStorage.forgetUser(userKey);
      },

      reset: () => {
        draftStorage.flush();
        set({ states: new Map<string, ComposerState>(), draftUserKey: null });
      },
    }),
    {
      name: 'composerStore@v1',
      version: 1,
      storage: mapAwareStorage,
      partialize: (s) => ({ states: s.states }),
    },
  ),
);

// Reload and tab close: a draft typed in the last debounce window is saved now.
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => {
    draftStorage.flush();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') draftStorage.flush();
  });
}
