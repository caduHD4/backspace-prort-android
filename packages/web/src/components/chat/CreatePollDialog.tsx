import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  POLL_DURATIONS_HOURS,
  POLL_MAX_OPTIONS,
  POLL_MAX_OPTION_LENGTH,
  POLL_MAX_QUESTION_LENGTH,
  POLL_MIN_OPTIONS,
  type PollDurationHours,
} from '@backspace/shared';
import { Modal } from '../ui/Modal';
import { Toggle } from '../ui/Toggle';
import { useChatStore } from '../../stores/chatStore';
import { describeError } from '../../i18n/errors';
import { useFormatters } from '../../i18n/formatters';

interface CreatePollDialogProps {
  channelId: string;
  onClose: () => void;
}

const DEFAULT_DURATION: PollDurationHours = 24;

/** What keeps the form from being sent, or null when it can go. */
export function pollFormProblem(question: string, options: string[]): 'question' | 'options' | 'duplicate' | null {
  if (question.trim().length === 0) return 'question';
  const filled = options.map((o) => o.trim()).filter((o) => o.length > 0);
  if (filled.length < POLL_MIN_OPTIONS) return 'options';
  if (new Set(filled.map((o) => o.toLocaleLowerCase())).size !== filled.length) return 'duplicate';
  return null;
}

/**
 * The composer's "Poll" dialog (docs/systems/polls.md): a question, 2 to 10
 * options, one or several choices, and how long it stays open. Empty option
 * rows are left out when it is sent.
 */
export function CreatePollDialog({ channelId, onClose }: CreatePollDialogProps) {
  const { t } = useTranslation(['chat', 'common']);
  const { formatSpan } = useFormatters();
  const sendPoll = useChatStore((s) => s.sendPoll);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [allowMultiple, setAllowMultiple] = useState(false);
  const [durationHours, setDurationHours] = useState<PollDurationHours>(DEFAULT_DURATION);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const problem = pollFormProblem(question, options);

  const setOption = (index: number, value: string) => {
    setOptions((list) => list.map((o, i) => (i === index ? value : o)));
  };
  const removeOption = (index: number) => {
    setOptions((list) => list.filter((_, i) => i !== index));
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (problem || sending) return;
    setSending(true);
    setError(null);
    try {
      await sendPoll(channelId, {
        question: question.trim(),
        options: options.map((o) => o.trim()).filter((o) => o.length > 0),
        allowMultiple,
        durationHours,
      });
      onClose();
    } catch (err) {
      setError(describeError(err));
      setSending(false);
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={t('chat:poll.create.title')} mobileStyle="sheet">
      <form onSubmit={(e) => void handleSubmit(e)}>
        {error && (
          <div role="alert" className="mb-3 p-2 bg-accent-rose/10 border border-accent-rose/30 rounded text-txt-danger text-sm">
            {error}
          </div>
        )}

        <div className="mb-4">
          <label htmlFor="poll-question" className="block text-xs font-bold text-txt-secondary uppercase mb-2">
            {t('chat:poll.create.question')}
          </label>
          <input
            id="poll-question"
            type="text"
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            maxLength={POLL_MAX_QUESTION_LENGTH}
            placeholder={t('chat:poll.create.questionPlaceholder')}
            disabled={sending}
            className="input-standard w-full"
            autoFocus
          />
        </div>

        <fieldset className="mb-4">
          <legend className="block text-xs font-bold text-txt-secondary uppercase mb-2">{t('chat:poll.create.options')}</legend>
          <div className="space-y-2">
            {options.map((option, index) => (
              <div key={index} className="flex items-center gap-2">
                <input
                  type="text"
                  value={option}
                  onChange={(e) => setOption(index, e.target.value)}
                  maxLength={POLL_MAX_OPTION_LENGTH}
                  placeholder={t('chat:poll.create.optionPlaceholder', { number: index + 1 })}
                  aria-label={t('chat:poll.create.optionPlaceholder', { number: index + 1 })}
                  disabled={sending}
                  className="input-standard w-full"
                />
                {options.length > POLL_MIN_OPTIONS && (
                  <button data-icon-motion="press"
                    type="button"
                    onClick={() => removeOption(index)}
                    disabled={sending}
                    aria-label={t('chat:poll.create.removeOption', { number: index + 1 })}
                    className="p-1.5 rounded text-txt-tertiary hover:text-txt-danger transition-colors flex-shrink-0 disabled:opacity-50"
                  >
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                      <path d="M18.4 4L12 10.4L5.6 4L4 5.6L10.4 12L4 18.4L5.6 20L12 13.6L18.4 20L20 18.4L13.6 12L20 5.6L18.4 4Z" />
                    </svg>
                  </button>
                )}
              </div>
            ))}
          </div>
          {options.length < POLL_MAX_OPTIONS && (
            <button data-icon-motion="press"
              type="button"
              onClick={() => setOptions((list) => [...list, ''])}
              disabled={sending}
              className="mt-2 text-sm text-txt-link hover:underline disabled:opacity-50"
            >
              {t('chat:poll.create.addOption')}
            </button>
          )}
          {problem === 'duplicate' && (
            <p className="mt-2 text-ui-caption text-txt-danger">{t('chat:poll.create.duplicate')}</p>
          )}
        </fieldset>

        <div className="mb-4 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="text-sm text-txt-primary">{t('chat:poll.create.allowMultiple')}</div>
            <div className="text-ui-caption text-txt-tertiary">{t('chat:poll.create.allowMultipleHint')}</div>
          </div>
          <Toggle enabled={allowMultiple} onChange={setAllowMultiple} ariaLabel={t('chat:poll.create.allowMultiple')} />
        </div>

        <div className="mb-2">
          <label htmlFor="poll-duration" className="block text-xs font-bold text-txt-secondary uppercase mb-2">
            {t('chat:poll.create.duration')}
          </label>
          <select
            id="poll-duration"
            value={durationHours}
            onChange={(e) => setDurationHours(Number(e.target.value) as PollDurationHours)}
            disabled={sending}
            className="input-standard w-full"
          >
            {POLL_DURATIONS_HOURS.map((hours) => (
              <option key={hours} value={hours}>{formatSpan(hours * 3600)}</option>
            ))}
          </select>
        </div>

        <div className="sticky bottom-0 z-10 pointer-events-none">
          <div className="flex justify-center pt-3 pb-1">
            <div className="glass-bubble rounded-full px-3 py-2 flex items-center gap-3 pointer-events-auto">
              <button data-icon-motion="press"
                type="button"
                onClick={onClose}
                disabled={sending}
                className="px-3 py-1 text-sm text-txt-tertiary hover:text-txt-secondary transition-colors disabled:opacity-50"
              >
                {t('common:actions.cancel')}
              </button>
              <button data-icon-motion="press"
                type="submit"
                disabled={sending || problem !== null}
                className="ui-button ui-button-primary transition-colors disabled:opacity-50"
              >
                {sending ? t('common:states.pleaseWait') : t('chat:poll.create.send')}
              </button>
            </div>
          </div>
        </div>
      </form>
    </Modal>
  );
}
