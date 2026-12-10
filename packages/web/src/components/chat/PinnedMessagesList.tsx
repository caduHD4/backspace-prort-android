import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { formatters } from '../../i18n/formatters';
import type { MessageWithUser, User } from '@backspace/shared';
import { getChannelOrigin, useSpaceStore } from '../../stores/spaceStore';
import { usePinsStore } from '../../stores/pinsStore';
import { Avatar } from '../ui/Avatar';
import { PinIcon } from '../ui/PinIcon';
import { messageTextForPreview } from '../../utils/stickerMessages';
import { useEmojiShortcodeNames } from '../../utils/emojiShortcodes';
import { useCanonicalUserView } from '../../utils/userViewLookup';
import { hasPermissionBit, PermissionBits } from '../../utils/permissions';

const FALLBACK_USER = { id: '', username: '', createdAt: 0, isAdmin: false, replicatedInstances: [] } as unknown as User;

interface PinnedRowProps {
  message: MessageWithUser;
  /** The instance that issued the message (its channel's). */
  origin: string;
  canUnpin: boolean;
  onJump: (messageId: string) => void;
  onUnpin: (messageId: string) => void;
}

function PinnedRow({ message, origin, canUnpin, onJump, onUnpin }: PinnedRowProps) {
  useEmojiShortcodeNames();
  const { t } = useTranslation(['chat', 'common']);
  const author = useCanonicalUserView(message.user ?? FALLBACK_USER, origin);
  const displayName = author.displayName ?? author.username ?? '?';
  const hasAttachments = (message.attachments?.length ?? 0) > 0;
  const text = messageTextForPreview(message.content ?? '');
  return (
    <li className="px-3 py-2.5 hover:bg-interactive-hover transition-colors flex items-start gap-2.5" data-testid="pinned-row">
      <div className="flex-shrink-0 mt-0.5">
        <Avatar src={message.user ? author.avatar : undefined} name={displayName} size={28} user={message.user ? author : undefined} />
      </div>
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-1.5">
          <span className="text-ui-label font-semibold text-txt-primary truncate">{displayName}</span>
          <span className="text-ui-micro text-txt-tertiary flex-shrink-0">{formatters.formatDateTime(message.createdAt)}</span>
        </div>
        {text && (
          <div className="text-ui-label text-txt-secondary leading-[1.4] line-clamp-3 mt-0.5 break-words">{text}</div>
        )}
        {hasAttachments && (
          <div className="mt-1 text-ui-caption text-txt-tertiary">{t('chat:pins.attachment')}</div>
        )}
        <div className="flex items-center gap-3 mt-1.5">
          <button data-icon-motion="press"
            type="button"
            onClick={() => onJump(message.id)}
            className="text-ui-caption font-medium text-accent-primary hover:text-accent-primary-hover transition-colors"
          >
            {t('chat:pins.jump')}
          </button>
          {canUnpin && (
            <button data-icon-motion="press"
              type="button"
              onClick={() => onUnpin(message.id)}
              className="text-ui-caption font-medium text-txt-tertiary hover:text-txt-danger transition-colors"
            >
              {t('chat:pins.unpin')}
            </button>
          )}
        </div>
      </div>
    </li>
  );
}

interface PinnedMessagesListProps {
  channelId: string;
  /** Opens the channel at the message; the caller closes whatever shows the list. */
  onJump: (messageId: string) => void;
}

/**
 * The pinned messages of a space channel, newest pin first. It reads them from
 * the channel's instance when first shown and follows `channel_pins_update`
 * from then on (stores/pinsStore.ts). Shared by the desktop popover and the
 * mobile screen.
 */
export function PinnedMessagesList({ channelId, onJump }: PinnedMessagesListProps) {
  const { t } = useTranslation(['chat', 'common']);
  const entry = usePinsStore((s) => s.byChannel.get(channelId));
  const load = usePinsStore((s) => s.load);
  const setPinned = usePinsStore((s) => s.setPinned);
  const origin = getChannelOrigin(channelId);
  const canUnpin = useSpaceStore((s) => hasPermissionBit(s.channelPermissions.get(channelId), PermissionBits.MANAGE_MESSAGES));

  // Read on first show, and again when the entry was forgotten (a reconnect).
  useEffect(() => {
    if (!entry) void load(channelId);
  }, [entry, channelId, load]);

  if (!entry || (entry.status === 'loading' && entry.messages.length === 0)) {
    return (
      <div className="flex items-center justify-center py-8" role="status" aria-label={t('common:states.loading')}>
        <div className="w-5 h-5 border-2 border-txt-tertiary border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (entry.status === 'error' && entry.messages.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center gap-2 py-8 px-4 text-center">
        <span className="text-txt-tertiary text-ui-label">{t('chat:pins.loadFailed')}</span>
        <button data-icon-motion="press"
          type="button"
          onClick={() => { void load(channelId); }}
          className="text-ui-label font-medium text-accent-primary hover:text-accent-primary-hover transition-colors"
        >
          {t('common:actions.retry')}
        </button>
      </div>
    );
  }

  if (entry.messages.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-8 px-4 text-center">
        <PinIcon size={40} className="text-txt-tertiary/50 mb-2" />
        <span className="text-txt-secondary text-ui-label font-medium">{t('chat:pins.empty')}</span>
        <span className="text-txt-tertiary text-ui-caption mt-1">{t('chat:pins.emptyHint')}</span>
      </div>
    );
  }

  return (
    <ul>
      {entry.messages.map((message) => (
        <PinnedRow
          key={message.id}
          message={message}
          origin={origin}
          canUnpin={canUnpin}
          onJump={onJump}
          onUnpin={(messageId) => { void setPinned(channelId, messageId, false); }}
        />
      ))}
    </ul>
  );
}
