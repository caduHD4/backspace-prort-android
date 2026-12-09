import { useRef, type JSX } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogLayer } from '../../hooks/useDialogLayer';
import { useHubUpdateState } from '../../hooks/useHubUpdateState';
import { useProjectHubStore } from '../../stores/projectHubStore';
import { CHANGELOG_ITEM_IMAGES, changelogToShow } from '../../utils/changelog';
import { releaseNotesUrl } from '../../utils/projectLinks';

/**
 * Tells the user what changed, once, right after the instance updated.
 *
 * Opens when `useHubUpdateState` says `updated` and the running version has a
 * changelog entry; closing records the version as seen, which clears the
 * dialog, the update dot and the What's new card's "Updated to" line together
 * (visiting the Backspace page does the same). The text is bundled with the
 * app (`utils/changelog.ts`), so nothing is fetched.
 */
export function WhatsNewModal(): JSX.Element | null {
  const { t } = useTranslation('project');
  const { state, version } = useHubUpdateState();
  const seenVersion = useProjectHubStore((s) => s.seenVersion);
  const markSeen = useProjectHubStore((s) => s.markSeen);
  const dialogRef = useRef<HTMLDivElement>(null);

  const entries = state === 'updated' ? changelogToShow(seenVersion, version) : [];
  const open = entries.length > 0 && version !== null;
  const close = (): void => {
    if (version !== null) markSeen(version);
  };
  useDialogLayer(dialogRef, { open, onClose: close, dismissible: true, label: t('whatsNewModal.title') });
  if (!open || version === null) return null;

  return (
    <div ref={dialogRef} className="fixed inset-0 z-modal flex items-center justify-center animate-fade-in">
      <div className="absolute inset-0 bg-black/50" onClick={close} />
      <div className="glass-modal relative max-w-lg w-full mx-4 p-5 rounded-xl flex flex-col gap-4 animate-slide-up max-h-[calc(85*var(--app-vh))]">
        <div className="flex flex-col gap-1">
          <h2 className="text-lg font-bold text-txt-primary">{t('whatsNewModal.title')}</h2>
          <p className="text-sm text-txt-secondary">{t('whatsNewModal.updatedTo', { version })}</p>
        </div>
        <div className="flex flex-col gap-4 overflow-y-auto min-h-0">
          {entries.map((entry) => (
            <section key={entry.version} className="flex flex-col gap-2">
              {entries.length > 1 && (
                <h3 className="text-xs font-semibold uppercase tracking-wide text-txt-tertiary">{entry.version}</h3>
              )}
              <ul className="flex flex-col gap-5">
                {entry.items.map((item) => {
                  const image = CHANGELOG_ITEM_IMAGES[item];
                  const title = t(`whatsNewModal.items.${item}.title`);
                  return (
                    <li key={item} className="flex flex-col gap-0.5">
                      <span className="text-sm font-semibold text-txt-primary">{title}</span>
                      <span className="text-sm text-txt-secondary">{t(`whatsNewModal.items.${item}.body`)}</span>
                      {image && (
                        <img src={image} alt={title} loading="lazy" draggable={false}
                          className="mt-1.5 mx-auto block max-w-full max-h-72 w-auto rounded-lg border border-wash/[0.08] bg-surface-base" />
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
        </div>
        <div className="flex gap-2 justify-end pt-1">
          <a href={releaseNotesUrl(version)} target="_blank" rel="noopener noreferrer"
            className="ui-button ui-button-secondary transition-colors">
            {t('whatsNewModal.fullNotes')}
          </a>
          <button type="button" data-icon-motion="press" className="ui-button ui-button-primary transition-colors" onClick={close}>
            {t('whatsNewModal.gotIt')}
          </button>
        </div>
      </div>
    </div>
  );
}
