import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api/client';
import { useUIStore } from '../../../stores/uiStore';
import { describeError } from '../../../i18n/errors';

/** Hands a downloaded file to the browser as a save, then lets the URL go. */
export function saveBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.rel = 'noopener';
  document.body.appendChild(link);
  link.click();
  link.remove();
  // Revoke after the click has been handled, or some browsers cancel the save.
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/**
 * Account settings: "Your data" (docs/systems/auth.md, "Data export"). One
 * button downloads everything this instance holds for the account as JSON.
 * Each instance exports its own data, so the description says which one.
 */
export function AccountDataSection() {
  const { t } = useTranslation(['settings', 'common']);
  const addToast = useUIStore((s) => s.addToast);
  const [downloading, setDownloading] = useState(false);

  const download = async () => {
    setDownloading(true);
    try {
      const { blob, fileName } = await api.users.exportData();
      saveBlob(blob, fileName);
      addToast(t('settings:account.data.ready'), 'success', 3000);
    } catch (err) {
      addToast(describeError(err), 'warning');
    } finally {
      setDownloading(false);
    }
  };

  return (
    <div>
      <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">{t('settings:account.data.sectionTitle')}</div>
      <div className="settings-section space-y-3">
        <p className="text-ui-body text-txt-secondary">{t('settings:account.data.description')}</p>
        <button data-icon-motion="press"
          type="button"
          onClick={() => { void download(); }}
          disabled={downloading}
          className="ui-button ui-button-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {downloading ? t('settings:account.data.preparing') : t('settings:account.data.download')}
        </button>
      </div>
    </div>
  );
}
