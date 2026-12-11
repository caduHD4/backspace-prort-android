import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { User } from '@backspace/shared';
import { useBlockStore } from '../../stores/blockStore';
import { useUIStore } from '../../stores/uiStore';
import { describeError } from '../../i18n/errors';

interface DmBlockedNoticeProps {
  /** The partner of the 1-on-1, as `origin` issued the row. */
  user: User;
  origin: string;
}

/**
 * Composer replacement in a 1-on-1 with someone the user blocked (social.md,
 * "Blocking & privacy"): the server refuses the user's sends there with
 * `user_blocked`, so the notice says why and offers Unblock. Occupies the same
 * bottom slot as the MessageInput glass bubble.
 */
export function DmBlockedNotice({ user, origin }: DmBlockedNoticeProps) {
  const { t } = useTranslation(['dm', 'common']);
  const [busy, setBusy] = useState(false);

  const handleUnblock = async () => {
    setBusy(true);
    try {
      await useBlockStore.getState().unblock(user, origin);
    } catch (error) {
      useUIStore.getState().addToast(describeError(error), 'warning');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="px-4 pb-4 pt-1">
      <div
        data-testid="dm-blocked-notice"
        className="glass-bubble flex items-center gap-3 px-4 py-2.5 rounded-[14px] text-txt-tertiary text-ui-body justify-center"
      >
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="opacity-70 flex-shrink-0">
          <circle cx="12" cy="12" r="9" />
          <path d="M5.6 5.6l12.8 12.8" />
        </svg>
        <span className="select-none">{t('dm:blockedNotice.text')}</span>
        <button
          type="button"
          onClick={() => { void handleUnblock(); }}
          disabled={busy}
          className="ui-button ui-button-secondary flex-shrink-0 disabled:opacity-50"
        >
          {t('dm:blockedNotice.unblock')}
        </button>
      </div>
    </div>
  );
}
