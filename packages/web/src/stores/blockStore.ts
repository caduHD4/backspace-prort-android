import { create } from 'zustand';
import type { UserBlock } from '@backspace/shared';
import { api, type BackspaceApiClient, type BlockTarget } from '../api/client';
import { getFriendsHomeOrigin, useInstanceStore } from './instanceStore';
import { normalizeUserAssets } from '../utils/assetUrls';
import i18n from '../i18n';
import { homeHostOf, homeIdentityOf, userKey, type IdentityFields } from '../utils/identity';

/**
 * The signed-in account's blocks (docs/systems/social.md, "Blocking &
 * privacy").
 *
 * Blocks live on the account's home, the instance that holds its friendships
 * and opens its DMs (`getFriendsHomeOrigin`): every request goes there, and
 * the list it answers is the whole list. A block names a person by federated
 * identity, so `keys` holds `<home host>:<home user id>`, the same string
 * `userKey` gives any instance's row of that person: one lookup answers "is
 * this row someone I blocked" whichever instance issued the row.
 *
 * Sources: `load` (on the home's `ready` and when the privacy settings open),
 * the REST answers to the user's own block and unblock, and `user_block_added`
 * / `user_block_removed` from the home's socket, which keep a second tab in
 * step.
 */

/** The key of a blocked identity, comparable with `userKey`. */
export function blockKeyOf(block: Pick<UserBlock, 'homeUserId' | 'homeInstance'>): string {
  return `${homeHostOf(block.homeInstance)}:${block.homeUserId}`;
}

/** Whether `row`, as `origin` issued it, is a person in `keys`. */
export function isBlockedRow(keys: ReadonlySet<string>, row: IdentityFields, origin: string): boolean {
  if (keys.size === 0) return false;
  return homeIdentityOf(row, origin) !== null && keys.has(userKey(row, origin));
}

/**
 * The account's home: its origin (`''` = the page's instance) and API client.
 * Blocks and the privacy settings are read and written there.
 */
export function accountHome(): { origin: string; api: BackspaceApiClient } {
  const origin = getFriendsHomeOrigin();
  if (!origin) return { origin: '', api };
  const instance = useInstanceStore.getState().instances.find((entry) => entry.origin === origin);
  return instance ? { origin, api: instance.api } : { origin: '', api };
}

/**
 * How to name `row` (issued by `origin`) to the home at `homeOrigin`: by its
 * id when the home issued it and it is native there, else by its identity.
 * Null for a row that names no identity (a legacy stub), which cannot be
 * blocked.
 */
export function blockTargetFor(row: IdentityFields, origin: string, homeOrigin: string): BlockTarget | null {
  const identity = homeIdentityOf(row, origin);
  if (!identity) return null;
  if (origin === homeOrigin && !row.homeInstance) return { userId: row.id };
  return { homeUserId: identity.userId, homeInstance: identity.host };
}

/** True when the home answered 404 for the list: it runs a version without blocks. */
function lacksBlocks(err: unknown): boolean {
  return typeof err === 'object' && err !== null && 'status' in err && err.status === 404;
}

function withAssets(block: UserBlock, origin: string): UserBlock {
  return block.user ? { ...block, user: normalizeUserAssets({ ...block.user }, origin) } : block;
}

function keysOf(blocks: readonly UserBlock[]): ReadonlySet<string> {
  return new Set(blocks.map(blockKeyOf));
}

export type BlockListStatus = 'idle' | 'loading' | 'loaded' | 'error';

/** A person a block is about: their identity fields and the names the dialog shows. */
export type BlockSubject = IdentityFields & { username: string; displayName?: string | null };

/** A block the user asked for and has not confirmed yet. */
export interface PendingBlock {
  user: BlockSubject;
  origin: string;
}

interface BlockState {
  blocks: readonly UserBlock[];
  keys: ReadonlySet<string>;
  status: BlockListStatus;
  /** The person the confirmation dialog asks about, or null when it is closed. */
  pending: PendingBlock | null;
  load: () => Promise<void>;
  /** An instance at `origin` sent `ready`: reload when it is the account's home. */
  loadOnReady: (origin: string) => void;
  /** Ask to block `user` (issued by `origin`): opens the confirmation dialog. */
  requestBlock: (user: BlockSubject, origin: string) => void;
  closeConfirm: () => void;
  block: (user: IdentityFields, origin: string) => Promise<void>;
  unblock: (row: IdentityFields, origin: string) => Promise<void>;
  /** Lift a block as the list names it (the person may have no row left). */
  unblockEntry: (block: Pick<UserBlock, 'homeUserId' | 'homeInstance'>) => Promise<void>;
  applyAdded: (block: UserBlock, origin: string) => void;
  applyRemoved: (homeUserId: string, homeInstance: string) => void;
  reset: () => void;
}

let loadSeq = 0;

export const useBlockStore = create<BlockState>()((set, get) => ({
  blocks: [],
  keys: new Set<string>(),
  status: 'idle',
  pending: null,

  load: async () => {
    const seq = ++loadSeq;
    const target = accountHome();
    set((state) => ({ status: state.status === 'loaded' ? 'loaded' : 'loading' }));
    try {
      const blocks = (await target.api.users.blocks()).map((block) => withAssets(block, target.origin));
      if (seq !== loadSeq) return;
      set({ blocks, keys: keysOf(blocks), status: 'loaded' });
    } catch (err) {
      if (seq !== loadSeq) return;
      if (lacksBlocks(err)) set({ blocks: [], keys: new Set<string>(), status: 'loaded' });
      else set({ status: 'error' });
    }
  },

  loadOnReady: (origin) => {
    if (origin === accountHome().origin) void get().load();
  },

  requestBlock: (user, origin) => set({ pending: { user, origin } }),
  closeConfirm: () => set({ pending: null }),

  block: async (user, origin) => {
    const target = accountHome();
    const request = blockTargetFor(user, origin, target.origin);
    if (!request) throw new Error(i18n.t('errors:block_target_invalid'));
    const block = await target.api.users.block(request);
    get().applyAdded(block, target.origin);
  },

  unblock: async (row, origin) => {
    const identity = homeIdentityOf(row, origin);
    if (!identity) return;
    await get().unblockEntry({ homeUserId: identity.userId, homeInstance: identity.host });
  },

  unblockEntry: async (entry) => {
    const target = accountHome();
    await target.api.users.unblock({ homeUserId: entry.homeUserId, homeInstance: entry.homeInstance });
    get().applyRemoved(entry.homeUserId, entry.homeInstance);
  },

  applyAdded: (block, origin) => {
    const key = blockKeyOf(block);
    const rest = get().blocks.filter((entry) => blockKeyOf(entry) !== key);
    const blocks = [withAssets(block, origin), ...rest];
    set({ blocks, keys: keysOf(blocks) });
  },

  applyRemoved: (homeUserId, homeInstance) => {
    const key = blockKeyOf({ homeUserId, homeInstance });
    if (!get().keys.has(key)) return;
    const blocks = get().blocks.filter((entry) => blockKeyOf(entry) !== key);
    set({ blocks, keys: keysOf(blocks) });
  },

  reset: () => {
    loadSeq++;
    set({ blocks: [], keys: new Set<string>(), status: 'idle', pending: null });
  },
}));

/** Whether the signed-in account blocked the person `row` (issued by `origin`) is. */
export function useIsBlocked(row: IdentityFields | null | undefined, origin: string): boolean {
  return useBlockStore((state) => (row ? isBlockedRow(state.keys, row, origin) : false));
}
