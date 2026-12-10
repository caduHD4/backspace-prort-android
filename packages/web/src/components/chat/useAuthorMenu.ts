import { profileMenuItems, userSocialMenuItems } from '../layout/memberMenu/memberSocialActions';
import type { KeyboardEvent, MouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useChannelPokeStore } from '../../stores/channelPokeStore';
import { menuPositionFor, useContextMenuStore, type ContextMenuItem } from '../../stores/contextMenuStore';
import { useUIStore } from '../../stores/uiStore';
import { wsSend } from '../../hooks/useWebSocket';
import { resolveChannelUser } from '../../utils/channelUser';
import { spaceMemberName } from '../../utils/identity';
import { insertComposerMention } from './useComposerMention';
import { memberRolesMenuItems } from '../layout/memberMenu/memberRolesMenu';

interface Options {
  /** The channel or DM the message is in. */
  channelId: string;
  /** The author's id on `origin`: the message's `userId`. */
  authorId: string;
  /** The instance that issued the channel's ids ('' is the page's own). */
  origin: string;
  isDm: boolean;
  /**
   * The viewer can write in the channel and the message is sent: not still
   * sending, SEND_MESSAGES in a space channel, a DM whose partner still has
   * an account.
   */
  canSend: boolean;
  /** The viewer wrote the message. */
  isAuthor: boolean;
}

/**
 * The right-click handler of a message author's avatar and name, also run for
 * the menu key or Shift+F10 on the focused name: a menu of what the viewer
 * can do with the author, kept apart from the message menu. The viewer's own
 * message has none of these items.
 *
 * - View profile, and under it Send DM (`profileMenuItems`): whenever the
 *   author is one of the channel's people. Reading a profile or writing to
 *   the author privately does not depend on writing in this channel. A DM's
 *   menu has no Send DM: the viewer is already writing to them.
 * - Mention (`@name`): adds a `<@id>` token for the author to the channel's
 *   composer. The id is the message's `userId`, the channel origin's id, which
 *   is the id the mention picker inserts and the sent message's badge
 *   resolves. Offered when the author is one of the channel's people as
 *   `utils/channelUser` knows them, so the composer and the sent message can
 *   name them.
 * - Poke: space channels only, where the space's instance offered pokes in
 *   its `ready`.
 * - Roles: space channels only, the space's "Roles" submenu when the viewer
 *   may edit the author's roles (`memberRolesMenuItems`). Unlike the two
 *   above it does not need `canSend`.
 *
 * With no item it does nothing, so the right click reaches the message row
 * and opens the message menu.
 */
export function useAuthorMenu({ channelId, authorId, origin, isDm, canSend, isAuthor }: Options) {
  const { t } = useTranslation('chat');
  const pokeSupported = useChannelPokeStore(s => s.hosts[origin] === true);
  return (event: MouseEvent | KeyboardEvent) => {
    if (!channelId || isAuthor) return;
    const items: ContextMenuItem[] = [];
    const author = resolveChannelUser(channelId, authorId);
    const point = menuPositionFor(event);
    if (author) {
      items.push(...profileMenuItems({
        user: author.user, origin, placement: 'right',
        // The card opens where the menu did.
        anchor: { top: point.y, bottom: point.y, left: point.x, right: point.x, width: 0, height: 0 },
        member: author.member ? { spaceId: author.member.spaceId, userId: author.member.userId } : undefined,
        // In a DM the viewer is already writing to the author.
        self: false, dm: !isDm,
      }));
    }
    if (canSend && author) {
      items.push(...userSocialMenuItems(author.user, origin));
      items.push({
        type: 'action', key: 'mention-author', label: '@' + spaceMemberName(author.member, author.user),
        onClick: () => insertComposerMention(channelId, authorId),
      });
    }
    if (canSend && !isDm && pokeSupported) {
      items.push({
        type: 'action', key: 'poke-author', label: t('poke.action'),
        onClick: () => {
          if (!wsSend({ type: 'channel_poke', channelId, targetUserId: authorId }, origin)) {
            useUIStore.getState().addToast(t('poke.disconnected'), 'warning');
          }
        },
      });
    }
    // Managing the author's roles does not depend on writing in the channel.
    if (!isDm && author?.member) {
      const roles = memberRolesMenuItems(author.member.spaceId, author.member.userId);
      if (roles.length && items.length) items.push({ type: 'separator', key: 'roles-separator' });
      items.push(...roles);
    }
    if (items.length === 0) return;
    event.preventDefault();
    event.stopPropagation();
    useContextMenuStore.getState().open(point, items);
  };
}
