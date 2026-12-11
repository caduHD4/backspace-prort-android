import { attentionMuteMenuItems } from '../../../utils/attentionMuteMenu';
import type { ContextMenuItem } from '../../../stores/contextMenuStore';
import type { MouseEvent } from 'react';
import { useContextMenuStore } from '../../../stores/contextMenuStore';
import i18n from '../../../i18n';
import { openDirectMessage } from '../../../utils/openDirectMessage';
import { homeIdentityOf, isMine, selfIdentityOf } from '../../../utils/identity';
import { isBlockedRow, useBlockStore } from '../../../stores/blockStore';
import type { User } from '@backspace/shared';
import type { TFunction } from 'i18next';
import { useAuthStore } from '../../../stores/authStore';
import { useSocialStore } from '../../../stores/socialStore';
import { useUIStore, type ProfileMemberContext } from '../../../stores/uiStore';
import type { AnchorRect, Placement } from '../../../hooks/useFloatingPosition';
import type { ContextMenuAction } from '../../../stores/contextMenuStore';
import { getFriendshipStatus } from '../../../utils/friendshipStatus';
import { friendRequestTarget } from '../../../utils/friendRequestTarget';
import { describeError } from '../../../i18n/errors';
import { appNavigate } from '../../../utils/appNavigation';

export async function runMemberAction(action: () => Promise<unknown>): Promise<void> {
  try { await action(); }
  catch (error) { useUIStore.getState().addToast(describeError(error), 'warning'); }
}

export async function sendMemberMessage(user: User, origin: string, navigate: (path: string) => void): Promise<void> {
  const channelId = await openDirectMessage(user, origin);
  useUIStore.getState().setShowDms(true);
  navigate('/channels/@me/' + channelId);
}

/**
 * "View profile" and, right under it, "Send DM": the head of every menu
 * opened on a person in a space (member list, voice channel rows, call tiles,
 * a message author). The DM item is left out for the viewer themselves.
 * `origin` is the instance that issued the rows. `user` is what the profile
 * card shows (it may be the canonical view); `dmUser` is the row `origin`
 * issued, which `openDirectMessage` resolves the person from (defaults to
 * `user` when they are the same row).
 */
export function profileMenuItems(options: {
  user: User;
  dmUser?: User;
  origin: string;
  anchor: AnchorRect;
  placement?: Placement;
  member?: ProfileMemberContext;
  self: boolean;
  /** Offer Send DM (default). Off where the viewer is already in a DM with them. */
  dm?: boolean;
  /** Defaults to the app router's (`utils/appNavigation`). */
  navigate?: (path: string) => void;
  t?: TFunction<readonly ['spaces', 'social', 'common']>;
}): ContextMenuAction[] {
  const { user, origin, anchor, placement = 'right', member, self, navigate = appNavigate } = options;
  const t = options.t ?? i18n.getFixedT(null, ['spaces', 'social', 'common']);
  const items: ContextMenuAction[] = [{
    type: 'action', key: 'profile', label: t('spaces:members.menu.profile'),
    onClick: () => useUIStore.getState().openUserProfile(user, origin, anchor, placement, member),
  }];
  const dmUser = options.dmUser ?? user;
  if (options.dm !== false && !self && !dmUser.isDeleted) {
    items.push({
      type: 'action', key: 'message', label: t('social:profile.sendDm'),
      onClick: () => { void runMemberAction(() => sendMemberMessage(dmUser, origin, navigate)); },
    });
  }
  return items;
}

export function friendshipMenuItems(user: Pick<User, 'id' | 'username' | 'homeInstance' | 'homeUserId' | 'isDeleted'>, origin: string, t: TFunction<readonly ['spaces', 'social', 'common']> = i18n.getFixedT(null, ['spaces', 'social', 'common'])): ContextMenuAction[] {
  const social = useSocialStore.getState();
  const auth = useAuthStore.getState();
  if (!auth.user || user.isDeleted) return [];
  const friendship = getFriendshipStatus({ viewedUser: user, origin, self: selfIdentityOf(auth.user, auth.myRowIds), ...social });
  const action = (key: string, label: string, run: () => Promise<unknown>): ContextMenuAction => ({
    type: 'action', key, label, onClick: () => { void runMemberAction(run); },
  });
  switch (friendship.state) {
    case 'self': return [];
    case 'friends': return [];
    case 'outbound_pending': return [action('cancel-friend', t('social:request.cancel'), () => social.cancelFriendRequest(friendship.request.id, friendship.request._instanceOrigin, friendship.request.user ?? undefined))];
    case 'inbound_pending': return [
      action('accept-friend', t('common:actions.accept'), () => social.updateFriendRequest(friendship.request.id, friendship.request._instanceOrigin, 'accepted', friendship.request.user ?? undefined)),
      action('decline-friend', t('common:actions.decline'), () => social.updateFriendRequest(friendship.request.id, friendship.request._instanceOrigin, 'declined', friendship.request.user ?? undefined)),
    ];
    case 'none': {
      // A person the viewer blocked is unblocked first (the server refuses with `user_blocked`).
      if (isBlockedRow(useBlockStore.getState().keys, user, origin)) return [];
      // The home identity is authoritative; a replica's username may only be a label.
      return [action('add-friend', t('social:profile.addFriend'), () => social.sendFriendRequest(friendRequestTarget(user, origin)))];
    }
  }
}

/** The fields a social menu reads from a person's row. */
export type SocialMenuUser = Pick<User, 'id' | 'username' | 'homeInstance' | 'homeUserId' | 'isDeleted'> & { displayName?: string | null };

/**
 * "Block" (through the confirmation dialog, `BlockUserDialog`) or "Unblock"
 * for a person who is not the viewer (social.md, "Blocking & privacy").
 * Nothing for a deleted account or a row that names no identity.
 */
export function blockMenuItems(user: SocialMenuUser, origin: string, t: TFunction<readonly ['spaces', 'social', 'common']> = i18n.getFixedT(null, ['spaces', 'social', 'common'])): ContextMenuAction[] {
  const auth = useAuthStore.getState();
  if (!auth.user || user.isDeleted || homeIdentityOf(user, origin) === null) return [];
  if (isMine(user, origin, selfIdentityOf(auth.user, auth.myRowIds))) return [];
  const blocks = useBlockStore.getState();
  if (isBlockedRow(blocks.keys, user, origin)) {
    return [{
      type: 'action', key: 'unblock', label: t('social:block.unblock'),
      onClick: () => { void runMemberAction(() => useBlockStore.getState().unblock(user, origin)); },
    }];
  }
  return [{
    type: 'action', key: 'block', label: t('social:block.block'), danger: true,
    onClick: () => useBlockStore.getState().requestBlock(user, origin),
  }];
}

export function userSocialMenuItems(user: SocialMenuUser, origin: string): ContextMenuItem[] {
  return [...friendshipMenuItems(user, origin), ...attentionMuteMenuItems(user, origin), ...blockMenuItems(user, origin)];
}

export function openUserFriendshipMenu(event: MouseEvent, user: SocialMenuUser, origin: string): void {
  const items = userSocialMenuItems(user, origin);
  if (!items.length) return;
  event.preventDefault(); event.stopPropagation();
  useContextMenuStore.getState().open({ x: event.clientX, y: event.clientY }, items);
}
