import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isPollClosed, type Poll } from '@backspace/shared';
import { useChatStore } from '../../stores/chatStore';
import { getApiForOrigin, getChannelOrigin } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { describeError } from '../../i18n/errors';
import { useFormatters } from '../../i18n/formatters';

interface PollCardProps {
  poll: Poll;
  messageId: string;
  /** The channel the message is in; its instance hosts the poll. */
  channelId: string;
  /** The reader may react in the channel, which is what voting needs. */
  canVote: boolean;
  /** The reader wrote the poll or may manage messages: they may end it. */
  canClose: boolean;
}

/** Longest a timer may wait (setTimeout's limit, about 24.8 days). */
const MAX_TIMER_MS = 2_147_483_647;

/** Whether the poll is over, turning true by itself when its time runs out. */
function useClosed(poll: Poll): boolean {
  const [now, setNow] = useState(() => Date.now());
  const closed = isPollClosed(poll, now);
  useEffect(() => {
    if (closed) return;
    const wait = Math.min(MAX_TIMER_MS, Math.max(0, poll.expiresAt - Date.now()) + 50);
    const timer = setTimeout(() => setNow(Date.now()), wait);
    return () => clearTimeout(timer);
  }, [closed, poll.expiresAt, now]);
  return closed;
}

/**
 * A poll inside its message (docs/systems/polls.md). A tap on an option votes
 * at once: on a single-choice poll it replaces the reader's choice, on a
 * multiple-choice poll it adds or removes that option. Results show once the
 * reader voted, once the poll is over, or when the reader may not vote.
 */
export function PollCard({ poll, messageId, channelId, canVote, canClose }: PollCardProps) {
  const { t } = useTranslation('chat');
  const { formatPercent, formatRelativeTime } = useFormatters();
  const setMessagePoll = useChatStore((s) => s.setMessagePoll);
  const addToast = useUIStore((s) => s.addToast);
  const [busy, setBusy] = useState(false);
  const closed = useClosed(poll);

  const mine = poll.myOptionIds ?? [];
  const voted = mine.length > 0;
  const open = !closed;
  const showResults = closed || voted || !canVote;
  const totalVotes = poll.options.reduce((sum, o) => sum + o.votes, 0);
  const leading = Math.max(0, ...poll.options.map((o) => o.votes));
  const client = () => getApiForOrigin(getChannelOrigin(channelId));

  const submit = async (optionIds: string[]) => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await client().polls.vote(poll.id, optionIds);
      setMessagePoll(channelId, messageId, updated, updated.myOptionIds ?? optionIds);
    } catch (err) {
      addToast(describeError(err), 'warning');
    } finally {
      setBusy(false);
    }
  };

  const choose = (optionId: string) => {
    if (!open || !canVote) return;
    if (poll.allowMultiple) {
      void submit(mine.includes(optionId) ? mine.filter((id) => id !== optionId) : [...mine, optionId]);
    } else if (!mine.includes(optionId)) {
      void submit([optionId]);
    }
  };

  const end = async () => {
    if (busy) return;
    setBusy(true);
    try {
      const updated = await client().polls.close(poll.id);
      setMessagePoll(channelId, messageId, updated, updated.myOptionIds);
    } catch (err) {
      addToast(describeError(err), 'warning');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-1 max-w-[440px] rounded-xl bg-surface-channel border border-border-soft p-3" data-testid="poll-card">
      <div className="flex items-center gap-1.5 text-ui-caption font-semibold uppercase tracking-wider text-accent-lavender">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path d="M5 9.2h3V19H5V9.2zM10.6 5h2.8v14h-2.8V5zm5.6 8H19v6h-2.8v-6z" />
        </svg>
        {t('poll.label')}
      </div>
      <div className="mt-1 text-txt-primary font-semibold break-words">{poll.question}</div>
      <div className="text-ui-caption text-txt-tertiary mb-2">
        {poll.allowMultiple ? t('poll.chooseMany') : t('poll.chooseOne')}
      </div>

      <div className="space-y-1.5" role="group" aria-label={poll.question}>
        {poll.options.map((option) => {
          const chosen = mine.includes(option.id);
          const percent = totalVotes > 0 ? Math.round((option.votes / totalVotes) * 100) : 0;
          const winner = closed && option.votes > 0 && option.votes === leading;
          return (
            <button data-icon-motion="press"
              key={option.id}
              type="button"
              role={poll.allowMultiple ? 'checkbox' : 'radio'}
              aria-checked={chosen}
              onClick={() => choose(option.id)}
              disabled={!open || !canVote || busy}
              className={`relative w-full overflow-hidden rounded-lg border px-3 py-2 text-left text-sm transition-colors ${
                chosen ? 'border-accent-primary/70' : 'border-border-soft'
              } ${open && canVote ? 'hover:bg-wash/[0.04] cursor-pointer' : 'cursor-default'} disabled:cursor-default`}
            >
              {showResults && (
                <span
                  aria-hidden="true"
                  className={`absolute inset-y-0 left-0 ${winner || chosen ? 'bg-accent-primary/25' : 'bg-wash/[0.06]'} transition-[width] duration-300`}
                  style={{ width: `${percent}%` }}
                />
              )}
              <span className="relative flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className={`flex-shrink-0 w-4 h-4 border flex items-center justify-center ${poll.allowMultiple ? 'rounded' : 'rounded-full'} ${
                    chosen ? 'bg-accent-primary border-accent-primary text-white' : 'border-txt-tertiary'
                  }`}
                >
                  {chosen && (
                    <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.2L4.8 12l-1.4 1.4L9 19 21 7l-1.4-1.4L9 16.2z" /></svg>
                  )}
                </span>
                <span className="flex-1 min-w-0 break-words text-txt-primary">{option.text}</span>
                {showResults && (
                  <span className="flex-shrink-0 text-ui-caption text-txt-secondary tabular-nums">
                    {option.votes === 0 ? t('poll.optionResultNone') : t('poll.optionResult', { count: option.votes, percent: formatPercent(percent) })}
                  </span>
                )}
              </span>
            </button>
          );
        })}
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-caption text-txt-tertiary">
        <span>{poll.voterCount === 0 ? t('poll.votersNone') : t('poll.voters', { count: poll.voterCount })}</span>
        <span aria-hidden="true">·</span>
        <span>
          {poll.closedAt !== null
            ? t('poll.endedEarly')
            : closed
              ? t('poll.ended')
              : t('poll.endsIn', { when: formatRelativeTime(poll.expiresAt) })}
        </span>
        {open && voted && canVote && (
          <button data-icon-motion="press"
            type="button"
            onClick={() => void submit([])}
            disabled={busy}
            className="ml-auto text-txt-link hover:underline disabled:opacity-50"
          >
            {t('poll.removeVote')}
          </button>
        )}
        {open && canClose && (
          <button data-icon-motion="press"
            type="button"
            onClick={() => void end()}
            disabled={busy}
            className={`${open && voted && canVote ? '' : 'ml-auto '}text-txt-danger hover:underline disabled:opacity-50`}
          >
            {t('poll.end')}
          </button>
        )}
      </div>
    </div>
  );
}
