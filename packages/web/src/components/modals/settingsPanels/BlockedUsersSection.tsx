import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UserBlock } from '@backspace/shared';
import { blockKeyOf, useBlockStore } from '../../../stores/blockStore';
import { useUIStore } from '../../../stores/uiStore';
import { describeError } from '../../../i18n/errors';
import { userDisplayName } from '../../../utils/identity';
import { Avatar } from '../../ui/Avatar';

function blockName(block: UserBlock, unknown: string): string {
  return block.user && !block.user.isDeleted ? userDisplayName(block.user) : unknown;
}

/**
 * The account's blocks, each with Unblock (social.md, "Blocking & privacy").
 * Reloaded from the account's home when the panel opens; a block or unblock
 * elsewhere reaches the list through the store's socket events.
 */
export function BlockedUsersSection() {
  const { t } = useTranslation(['settings', 'common']);
  const blocks = useBlockStore((s) => s.blocks);
  const status = useBlockStore((s) => s.status);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  useEffect(() => {
    void useBlockStore.getState().load();
  }, []);

  const handleUnblock = async (block: UserBlock) => {
    const key = blockKeyOf(block);
    setBusyKey(key);
    try {
      await useBlockStore.getState().unblockEntry(block);
    } catch (error) {
      useUIStore.getState().addToast(describeError(error), 'warning');
    } finally {
      setBusyKey((current) => (current === key ? null : current));
    }
  };

  const unknown = t('settings:privacy.blocked.unknownUser');

  return (
    <div>
      <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
        {t('settings:privacy.blocked.sectionTitle')}
      </div>
      <div className="settings-section">
        <div className="text-xs text-txt-tertiary mb-3">{t('settings:privacy.blocked.description')}</div>
        {status === 'error' && blocks.length === 0 ? (
          <div className="flex items-center justify-between gap-3 text-sm text-txt-secondary">
            <span>{t('settings:privacy.blocked.loadFailed')}</span>
            <button
              type="button"
              className="ui-button ui-button-secondary"
              onClick={() => { void useBlockStore.getState().load(); }}
            >
              {t('settings:privacy.blocked.retry')}
            </button>
          </div>
        ) : status === 'loading' && blocks.length === 0 ? (
          <div className="text-sm text-txt-tertiary">{t('common:states.loading')}</div>
        ) : blocks.length === 0 ? (
          <div className="text-sm text-txt-tertiary">{t('settings:privacy.blocked.empty')}</div>
        ) : (
          <ul className="flex flex-col gap-1" aria-label={t('settings:privacy.blocked.sectionTitle')}>
            {blocks.map((block) => {
              const key = blockKeyOf(block);
              const name = blockName(block, unknown);
              const handle = block.user && !block.user.isDeleted ? block.user.username : `${block.homeUserId}@${block.homeInstance}`;
              return (
                <li key={key} className="flex items-center gap-3 py-1.5">
                  <Avatar src={block.user?.avatar ?? null} name={name} size={32} user={block.user ?? undefined} userId={block.homeUserId} />
                  <div className="flex-1 min-w-0">
                    <div className="text-sm text-txt-primary truncate">{name}</div>
                    <div className="text-xs text-txt-tertiary truncate">{handle}</div>
                  </div>
                  <button
                    type="button"
                    className="ui-button ui-button-secondary flex-shrink-0 disabled:opacity-50"
                    disabled={busyKey === key}
                    aria-label={t('settings:privacy.blocked.unblockName', { name })}
                    onClick={() => { void handleUnblock(block); }}
                  >
                    {t('settings:privacy.blocked.unblock')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
