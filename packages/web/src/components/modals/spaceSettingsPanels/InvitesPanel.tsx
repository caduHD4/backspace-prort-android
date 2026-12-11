import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SpaceInvite, User } from '@backspace/shared';
import { useFormatters } from '../../../i18n/formatters';
import { describeError } from '../../../i18n/errors';
import { Avatar } from '../../ui/Avatar';
import { CopiedCheck } from '../../ui/CopiedCheck';
import { useSpaceStore, getApiForOrigin } from '../../../stores/spaceStore';
import { useCanonicalUserView } from '../../../utils/userViewLookup';
import { parseFederatedUsername } from '../../../utils/identity';
import { spaceInviteUrl } from '../../../utils/inviteParser';

interface InvitesPanelProps {
  spaceId: string;
}

interface InviteRowProps {
  invite: SpaceInvite;
  origin: string;
  revoking: boolean;
  onRevoke: (code: string) => void;
}

/**
 * A row whose creator is known: the creator is shown as the space's
 * instance issued them, through the canonical user view (the id is that
 * instance's row id, docs/systems/client-federation.md).
 */
function InviteRowWithCreator(props: InviteRowProps & { creator: User }) {
  const canonical = useCanonicalUserView(props.creator, props.origin);
  return <InviteRowView {...props} creator={canonical} />;
}

function InviteRow(props: InviteRowProps) {
  return props.invite.creator
    ? <InviteRowWithCreator {...props} creator={props.invite.creator} />
    : <InviteRowView {...props} creator={null} />;
}

function InviteRowView({ invite, origin, revoking, onRevoke, creator }: InviteRowProps & { creator: User | null }) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const [copied, setCopied] = useState(false);

  const uses = invite.maxUses === null
    ? t('spaces:invites.uses', { uses: f.formatNumber(invite.uses) })
    : t('spaces:invites.usesOf', { uses: f.formatNumber(invite.uses), max: f.formatNumber(invite.maxUses) });
  const expiry = invite.expiresAt === null
    ? t('spaces:invites.neverExpires')
    : t('spaces:invites.expires', { when: f.formatRelativeTime(invite.expiresAt) });
  // A link carried over from before invite links had creators, or one whose
  // creator's account is gone, names no one rather than "unknown".
  const by = creator ? creator.displayName ?? parseFederatedUsername(creator.username).baseName : null;
  const details = [by === null ? null : t('spaces:invites.createdBy', { name: by }), uses, expiry]
    .filter((part): part is string => part !== null)
    .join(' · ');

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(spaceInviteUrl(origin, invite.code));
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard denied — the code stays visible to copy by hand */
    }
  };

  return (
    <div className="flex items-center justify-between gap-2 p-2 rounded hover:bg-interactive-hover transition-colors" data-testid={`invite-row-${invite.code}`}>
      <div className="flex items-center gap-2 min-w-0">
        {creator && by !== null ? (
          <Avatar
            src={creator.avatar ?? null}
            name={by}
            size={32}
            userId={creator.homeUserId ?? creator.id}
            avatarColor={creator.avatarColor ?? null}
          />
        ) : (
          <div className="w-8 h-8 rounded-full bg-surface-input flex items-center justify-center flex-shrink-0 text-txt-tertiary" aria-hidden="true">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
            </svg>
          </div>
        )}
        <div className="min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-mono text-txt-primary truncate">{invite.code}</span>
            {invite.isDefault && (
              <span className="glass-pill px-1.5 py-0.5 text-ui-micro text-txt-secondary flex-shrink-0">{t('spaces:invites.defaultBadge')}</span>
            )}
          </div>
          <div className="text-ui-caption text-txt-tertiary truncate">
            {details}
          </div>
        </div>
      </div>
      <div className="flex items-center gap-1 flex-shrink-0">
        <button data-icon-motion="press"
          onClick={() => { void copy(); }}
          className={`inline-flex items-center gap-1 px-2 py-1 text-xs rounded transition-colors hover:bg-surface-base ${copied ? 'text-accent-mint' : 'text-txt-secondary hover:text-txt-primary'}`}
        >
          {copied && <CopiedCheck />}
          {copied ? t('common:actions.copied') : t('common:actions.copy')}
        </button>
        <button data-icon-motion="press"
          onClick={() => onRevoke(invite.code)}
          disabled={revoking}
          className="px-2 py-1 text-xs text-txt-danger hover:bg-accent-rose/10 rounded transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {revoking ? t('spaces:invites.revoking') : t('spaces:invites.revoke')}
        </button>
      </div>
    </div>
  );
}

/**
 * Space Settings → Invites: the space's usable invite links, read from and
 * revoked on the space's own instance. Shown to members with MANAGE_SPACE,
 * whom the server answers with every link (docs/systems/spaces.md).
 */
export function InvitesPanel({ spaceId }: InvitesPanelProps) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const space = useSpaceStore((s) => s.spaces.find((sp) => sp.id === spaceId));
  const origin = space?._instanceOrigin ?? '';

  const [invites, setInvites] = useState<SpaceInvite[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState('');
  const [revoking, setRevoking] = useState<ReadonlySet<string>>(new Set());

  const load = useCallback(async () => {
    setIsLoading(true);
    setError('');
    try {
      setInvites(await getApiForOrigin(origin).spaces.listInvites(spaceId));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setIsLoading(false);
    }
  }, [spaceId, origin]);

  useEffect(() => {
    void load();
  }, [load]);

  const revoke = async (code: string): Promise<void> => {
    setRevoking((prev) => new Set(prev).add(code));
    setError('');
    try {
      await getApiForOrigin(origin).spaces.revokeInvite(spaceId, code);
      setInvites((prev) => prev.filter((i) => i.code !== code));
    } catch (err) {
      setError(describeError(err));
    } finally {
      setRevoking((prev) => {
        const next = new Set(prev);
        next.delete(code);
        return next;
      });
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <div className="text-txt-tertiary text-sm">{t('spaces:invites.loading')}</div>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-txt-primary mb-6">{t('spaces:invites.title')}</h2>
      {error && (
        <div role="alert" className="p-2 bg-accent-rose/10 border border-accent-rose/30 rounded text-txt-danger text-sm">{error}</div>
      )}

      <p className="text-xs text-txt-tertiary">{t('spaces:invites.description')}</p>

      {invites.length === 0 ? (
        <div className="text-center py-8 text-txt-tertiary text-sm">{t('spaces:invites.empty')}</div>
      ) : (
        <div>
          <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
            {t('spaces:invites.listHeading', { total: f.formatNumber(invites.length) })}
          </div>
          <div className="rounded-lg bg-wash/[0.02] p-2">
            <div className="space-y-0.5">
              {invites.map((invite) => (
                <InviteRow
                  key={invite.code}
                  invite={invite}
                  origin={origin}
                  revoking={revoking.has(invite.code)}
                  onRevoke={(code) => { void revoke(code); }}
                />
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
