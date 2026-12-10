import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { MAX_MESSAGE_LENGTH, type User } from '@backspace/shared';
import { openDirectMessage } from '../../utils/openDirectMessage';
import { getApiForOrigin } from '../../utils/crossStoreResolvers';
import { getChannelOrigin } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { describeError } from '../../i18n/errors';

/**
 * Sends a DM from the profile card without leaving the screen: the message
 * goes to the 1-on-1 conversation with this person (created when there is
 * none, through `openDirectMessage`), and the conversation arrives in the DM
 * list over the WebSocket like any other message. "Open conversation" goes
 * there instead.
 *
 * `user` and `origin` are the card's: the row as `origin` issued it, which is
 * what identifies the person to that instance.
 */
export function sendQuickMessage(user: User, origin: string, content: string): Promise<string> {
  return openDirectMessage(user, origin).then(async (rowId) => {
    // The row's own instance: a federated conversation may live on another one.
    await getApiForOrigin(getChannelOrigin(rowId)).dm.sendMessage(rowId, { content });
    return rowId;
  });
}

interface ProfileQuickMessageProps {
  user: User;
  origin: string;
  /** The name shown in the placeholder. */
  name: string;
  /** Opens the conversation (and closes the card). */
  onOpenConversation: () => void;
}

export function ProfileQuickMessage({ user, origin, name, onOpenConversation }: ProfileQuickMessageProps) {
  const { t } = useTranslation('social');
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const content = draft.trim();
  const canSubmit = content.length > 0 && content.length <= MAX_MESSAGE_LENGTH && !sending;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setSending(true);
    try {
      await sendQuickMessage(user, origin, content);
      setDraft('');
      setSent(true);
    } catch (error) {
      // The draft stays, so nothing typed is lost.
      useUIStore.getState().addToast(t('profile.quickMessage.failed', { reason: describeError(error) }), 'warning');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="mt-3">
      <form onSubmit={(event) => void submit(event)}
        className="flex items-center gap-1 rounded-lg bg-surface-input pl-3 pr-1 py-1 focus-within:ring-1 focus-within:ring-accent-primary/60">
        <input
          className="input-embedded min-w-0 flex-1 py-1.5 text-ui-label select-text"
          value={draft}
          maxLength={MAX_MESSAGE_LENGTH}
          disabled={sending}
          onChange={(event) => { setDraft(event.target.value); setSent(false); }}
          placeholder={t('profile.quickMessage.placeholder', { name })}
          aria-label={t('profile.quickMessage.placeholder', { name })}
        />
        <button type="submit" data-icon-motion="send"
          disabled={!canSubmit}
          aria-label={t('profile.quickMessage.send')}
          title={t('profile.quickMessage.send')}
          className="w-8 h-8 shrink-0 flex items-center justify-center rounded-md text-txt-secondary hover:text-white hover:bg-accent-primary disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-txt-secondary transition-colors">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
            <path d="M3.4 20.4l17.45-7.48a1 1 0 000-1.84L3.4 3.6a.993.993 0 00-1.39.91L2 9.12c0 .5.37.93.87.99L17 12 2.87 13.88c-.5.07-.87.5-.87 1l.01 4.61c0 .71.73 1.2 1.39.91z" />
          </svg>
        </button>
      </form>
      <div className="mt-1.5 flex items-center justify-between gap-2 px-1 text-ui-caption">
        <span role="status" className="text-accent-mint">{sent ? t('profile.quickMessage.sent') : ''}</span>
        <button type="button" data-icon-motion="press" onClick={onOpenConversation}
          className="text-txt-tertiary hover:text-txt-primary hover:underline transition-colors">
          {t('profile.quickMessage.openConversation')}
        </button>
      </div>
    </div>
  );
}
