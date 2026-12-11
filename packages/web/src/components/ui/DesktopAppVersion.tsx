import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { isElectron } from '../../platform/platform';
import { useUpdateStore } from '../../stores/updateStore';

/**
 * The desktop app's own version, under the source-code link in the settings
 * sidebar. That link names the version of the instance (the server and its
 * web client); the desktop shell is released on its own, so the Electron
 * client shows both. Renders nothing in a browser, or until the app has
 * answered with its version.
 */
export function DesktopAppVersion({ className }: { className?: string }) {
  const { t } = useTranslation('common');
  const initialize = useUpdateStore((s) => s.initialize);
  const version = useUpdateStore((s) => s.currentVersion);
  const desktop = isElectron();

  useEffect(() => (desktop ? initialize() : undefined), [desktop, initialize]);

  if (!desktop || !version) return null;
  return (
    <div className={`text-xs text-txt-tertiary${className ? ` ${className}` : ''}`} data-testid="desktop-app-version">
      {t('desktopAppVersion', { version })}
    </div>
  );
}
