import { useTranslation } from 'react-i18next';

interface BlockedMessageRowProps {
  /** Whether the message itself is shown below the row. */
  revealed: boolean;
  onToggle: () => void;
}

/**
 * The row a space message from someone the user blocked is collapsed into
 * (social.md, "Blocking & privacy"): "Blocked message", and Show to read it
 * anyway, or Hide once it is shown. The server still delivers the message;
 * only this client folds it away.
 */
export function BlockedMessageRow({ revealed, onToggle }: BlockedMessageRowProps) {
  const { t } = useTranslation(['chat']);
  return (
    <div
      data-testid="blocked-message-row"
      className="flex items-center gap-2 pl-4 compact:pl-6 pr-4 py-1 text-ui-caption text-txt-tertiary select-none"
    >
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true" className="flex-shrink-0 opacity-70">
        <circle cx="12" cy="12" r="9" />
        <path d="M5.6 5.6l12.8 12.8" />
      </svg>
      <span>{t('chat:blockedMessage.label')}</span>
      <span aria-hidden="true">·</span>
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={revealed}
        className="font-medium text-txt-secondary hover:text-txt-primary hover:underline focus-visible:underline"
      >
        {revealed ? t('chat:blockedMessage.hide') : t('chat:blockedMessage.show')}
      </button>
    </div>
  );
}
