import { useTranslation } from 'react-i18next';
import { useFormatters } from '../../i18n/formatters';
import { useActiveTimeout } from '../../hooks/useMemberTimeout';
import { Tooltip } from './Tooltip';

/**
 * A small clock after a member's name while they are timed out in the space
 * (permissions.md, "Member timeouts"), with the end in its tooltip and its
 * accessible name. Renders nothing otherwise, and goes away by itself when
 * the timeout runs out.
 */
export function MemberTimeoutBadge({ until }: { until: number | null | undefined }) {
  const { t } = useTranslation(['spaces']);
  const { formatDateTime } = useFormatters();
  const active = useActiveTimeout(until);
  if (active === null) return null;
  const label = t('spaces:members.timedOutUntil', { time: formatDateTime(active) });
  return (
    <Tooltip content={label} position="top">
      <span
        role="img"
        aria-label={label}
        data-testid="member-timeout-badge"
        className="inline-flex items-center justify-center flex-shrink-0 text-accent-amber"
      >
        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5"
          strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      </span>
    </Tooltip>
  );
}
