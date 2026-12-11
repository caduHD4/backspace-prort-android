import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useBlockStore } from '../../stores/blockStore';
import { useUIStore } from '../../stores/uiStore';
import { describeError } from '../../i18n/errors';
import { userDisplayName } from '../../utils/identity';

/**
 * The confirmation before blocking someone (social.md, "Blocking & privacy").
 * Mounted once per layout; any surface asks for it through
 * `useBlockStore.requestBlock(user, origin)`, so a context menu item, which
 * cannot hold a dialog of its own, can still confirm.
 */
export function BlockUserDialog() {
  const { t } = useTranslation(['social', 'common']);
  const pending = useBlockStore((state) => state.pending);
  const closeConfirm = useBlockStore((state) => state.closeConfirm);
  const [loading, setLoading] = useState(false);

  const name = pending ? userDisplayName(pending.user) : '';

  const handleConfirm = async () => {
    if (!pending) return;
    setLoading(true);
    try {
      await useBlockStore.getState().block(pending.user, pending.origin);
      useUIStore.getState().addToast(t('social:block.blocked', { name }), 'success');
      closeConfirm();
    } catch (error) {
      useUIStore.getState().addToast(describeError(error), 'warning');
    } finally {
      setLoading(false);
    }
  };

  return (
    <ConfirmDialog
      isOpen={pending !== null}
      onClose={closeConfirm}
      onConfirm={handleConfirm}
      title={t('social:block.confirmTitle', { name })}
      description={t('social:block.confirmBody')}
      confirmLabel={t('social:block.confirm')}
      variant="danger"
      loading={loading}
    />
  );
}
