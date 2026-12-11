import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SPACE_AUDIT_ACTIONS, type SpaceAuditAction, type SpaceAuditEntry } from '@backspace/shared/src/auditLog';
import { useFormatters } from '../../../i18n/formatters';
import { describeError } from '../../../i18n/errors';
import { Avatar } from '../../ui/Avatar';
import { useSpaceStore, getApiForOrigin } from '../../../stores/spaceStore';

/** Entries fetched per page. */
export const AUDIT_LOG_PANEL_PAGE_SIZE = 50;

interface AuditLogPanelProps {
  spaceId: string;
}

/** The entry fields a sentence fills in. */
type SentenceValues = {
  actor: string;
  target: string;
  role: string;
  channel: string;
  override: string;
  until: string;
};

/** The space, role, channel, category and member fields an update can report. */
const KNOWN_FIELDS = [
  'name', 'topic', 'position', 'categoryId', 'voiceBitrateKbps', 'slowmodeSeconds', 'color', 'permissions',
  'icon', 'banner', 'avatarColor', 'visibility', 'description', 'directoryListed', 'ownerTitle', 'nickname',
] as const;
type KnownField = typeof KNOWN_FIELDS[number];

function isKnownField(field: string): field is KnownField {
  return (KNOWN_FIELDS as readonly string[]).includes(field);
}

function userName(user: { username: string; displayName?: string | null } | null): string | null {
  if (!user) return null;
  return user.displayName?.trim() || user.username;
}

/**
 * Space Settings > Audit log: the space's moderation and configuration actions,
 * newest first (docs/systems/audit-log.md). The log lives on the instance that
 * hosts the space, so every request goes to that instance.
 */
export function AuditLogPanel({ spaceId }: AuditLogPanelProps) {
  const { t } = useTranslation(['spaces', 'common']);
  const f = useFormatters();
  const space = useSpaceStore((s) => s.spaces.find((sp) => sp.id === spaceId));
  const origin = space?._instanceOrigin ?? '';
  const spaceApi = useMemo(() => getApiForOrigin(origin), [origin]);

  const [entries, setEntries] = useState<SpaceAuditEntry[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<SpaceAuditAction | ''>('');
  // The newest request wins: a filter switched while a page is loading must
  // not have the older answer land on top of it.
  const requestSeq = useRef(0);

  const loadFirstPage = useCallback(async () => {
    const seq = ++requestSeq.current;
    setIsLoading(true);
    setError('');
    try {
      const page = await spaceApi.spaces.auditLog(spaceId, {
        limit: AUDIT_LOG_PANEL_PAGE_SIZE,
        ...(filter ? { action: filter } : {}),
      });
      if (seq !== requestSeq.current) return;
      setEntries(page.entries);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq !== requestSeq.current) return;
      setEntries([]);
      setHasMore(false);
      setError(describeError(err));
    } finally {
      if (seq === requestSeq.current) setIsLoading(false);
    }
  }, [spaceApi, spaceId, filter]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const loadMore = async () => {
    const oldest = entries[entries.length - 1];
    if (!oldest || isLoadingMore) return;
    const seq = requestSeq.current;
    setIsLoadingMore(true);
    setError('');
    try {
      const page = await spaceApi.spaces.auditLog(spaceId, {
        before: oldest.id,
        limit: AUDIT_LOG_PANEL_PAGE_SIZE,
        ...(filter ? { action: filter } : {}),
      });
      if (seq !== requestSeq.current) return;
      setEntries((prev) => [...prev, ...page.entries]);
      setHasMore(page.hasMore);
    } catch (err) {
      if (seq === requestSeq.current) setError(describeError(err));
    } finally {
      setIsLoadingMore(false);
    }
  };

  const actionLabel = useCallback((action: SpaceAuditAction): string => {
    switch (action) {
      case 'member_kick': return t('spaces:auditLog.actions.memberKick');
      case 'member_ban': return t('spaces:auditLog.actions.memberBan');
      case 'member_unban': return t('spaces:auditLog.actions.memberUnban');
      case 'member_update': return t('spaces:auditLog.actions.memberUpdate');
      case 'member_role_add': return t('spaces:auditLog.actions.memberRoleAdd');
      case 'member_role_remove': return t('spaces:auditLog.actions.memberRoleRemove');
      case 'member_timeout': return t('spaces:auditLog.actions.memberTimeout');
      case 'role_create': return t('spaces:auditLog.actions.roleCreate');
      case 'role_update': return t('spaces:auditLog.actions.roleUpdate');
      case 'role_delete': return t('spaces:auditLog.actions.roleDelete');
      case 'role_reorder': return t('spaces:auditLog.actions.roleReorder');
      case 'channel_create': return t('spaces:auditLog.actions.channelCreate');
      case 'channel_update': return t('spaces:auditLog.actions.channelUpdate');
      case 'channel_delete': return t('spaces:auditLog.actions.channelDelete');
      case 'channel_overrides_update': return t('spaces:auditLog.actions.overridesUpdate');
      case 'category_create': return t('spaces:auditLog.actions.categoryCreate');
      case 'category_update': return t('spaces:auditLog.actions.categoryUpdate');
      case 'category_delete': return t('spaces:auditLog.actions.categoryDelete');
      case 'space_update': return t('spaces:auditLog.actions.spaceUpdate');
      case 'space_ownership_transfer': return t('spaces:auditLog.actions.ownershipTransfer');
      case 'message_delete': return t('spaces:auditLog.actions.messageDelete');
      case 'message_pin': return t('spaces:auditLog.actions.messagePin');
      case 'message_unpin': return t('spaces:auditLog.actions.messageUnpin');
      case 'invite_create': return t('spaces:auditLog.actions.inviteCreate');
      case 'invite_revoke': return t('spaces:auditLog.actions.inviteRevoke');
    }
  }, [t]);

  const fieldLabel = useCallback((field: KnownField): string => {
    switch (field) {
      case 'name': return t('spaces:auditLog.fields.name');
      case 'topic': return t('spaces:auditLog.fields.topic');
      case 'position': return t('spaces:auditLog.fields.position');
      case 'categoryId': return t('spaces:auditLog.fields.category');
      case 'voiceBitrateKbps': return t('spaces:auditLog.fields.bitrate');
      case 'slowmodeSeconds': return t('spaces:auditLog.fields.slowmode');
      case 'color': return t('spaces:auditLog.fields.color');
      case 'permissions': return t('spaces:auditLog.fields.permissions');
      case 'icon': return t('spaces:auditLog.fields.icon');
      case 'banner': return t('spaces:auditLog.fields.banner');
      case 'avatarColor': return t('spaces:auditLog.fields.iconColor');
      case 'visibility': return t('spaces:auditLog.fields.visibility');
      case 'description': return t('spaces:auditLog.fields.description');
      case 'directoryListed': return t('spaces:auditLog.fields.directory');
      case 'ownerTitle': return t('spaces:auditLog.fields.ownerTitle');
      case 'nickname': return t('spaces:auditLog.fields.nickname');
    }
  }, [t]);

  const sentence = (entry: SpaceAuditEntry): string => {
    const unknown = t('spaces:auditLog.unknownTarget');
    const v: SentenceValues = {
      actor: userName(entry.actor) ?? t('spaces:auditLog.unknownActor'),
      target: entry.targetLabel ?? unknown,
      role: entry.details?.roleName ?? unknown,
      channel: entry.details?.channelName ?? unknown,
      override: entry.details?.overrideTargetLabel ?? unknown,
      until: typeof entry.details?.timedOutUntil === 'number' ? f.formatDateTime(entry.details.timedOutUntil) : unknown,
    };
    switch (entry.action) {
      case 'member_kick': return t('spaces:auditLog.sentences.memberKick', v);
      case 'member_ban': return t('spaces:auditLog.sentences.memberBan', v);
      case 'member_unban': return t('spaces:auditLog.sentences.memberUnban', v);
      case 'member_update': return t('spaces:auditLog.sentences.memberUpdate', v);
      case 'member_role_add': return t('spaces:auditLog.sentences.memberRoleAdd', v);
      case 'member_role_remove': return t('spaces:auditLog.sentences.memberRoleRemove', v);
      case 'member_timeout': return entry.details?.timedOutUntil === null
        ? t('spaces:auditLog.sentences.memberTimeoutRemove', v)
        : t('spaces:auditLog.sentences.memberTimeout', v);
      case 'role_create': return t('spaces:auditLog.sentences.roleCreate', v);
      case 'role_update': return t('spaces:auditLog.sentences.roleUpdate', v);
      case 'role_delete': return t('spaces:auditLog.sentences.roleDelete', v);
      case 'role_reorder': return t('spaces:auditLog.sentences.roleReorder', v);
      case 'channel_create': return t('spaces:auditLog.sentences.channelCreate', v);
      case 'channel_update': return t('spaces:auditLog.sentences.channelUpdate', v);
      case 'channel_delete': return t('spaces:auditLog.sentences.channelDelete', v);
      case 'channel_overrides_update': {
        const removed = entry.details?.removed === true;
        if (entry.targetType === 'category') {
          return removed
            ? t('spaces:auditLog.sentences.categoryOverridesRemove', v)
            : t('spaces:auditLog.sentences.categoryOverridesSet', v);
        }
        return removed
          ? t('spaces:auditLog.sentences.channelOverridesRemove', v)
          : t('spaces:auditLog.sentences.channelOverridesSet', v);
      }
      case 'category_create': return t('spaces:auditLog.sentences.categoryCreate', v);
      case 'category_update': return t('spaces:auditLog.sentences.categoryUpdate', v);
      case 'category_delete': return t('spaces:auditLog.sentences.categoryDelete', v);
      case 'space_update': return t('spaces:auditLog.sentences.spaceUpdate', v);
      case 'space_ownership_transfer': return t('spaces:auditLog.sentences.ownershipTransfer', v);
      case 'message_delete': return t('spaces:auditLog.sentences.messageDelete', v);
      case 'message_pin': return t('spaces:auditLog.sentences.messagePin', v);
      case 'message_unpin': return t('spaces:auditLog.sentences.messageUnpin', v);
      case 'invite_create': return t('spaces:auditLog.sentences.inviteCreate', v);
      case 'invite_revoke': return t('spaces:auditLog.sentences.inviteRevoke', v);
      default: return t('spaces:auditLog.sentences.unknown', v);
    }
  };

  /** The second line: which fields changed, or a ban's reason. */
  const detailLine = (entry: SpaceAuditEntry): string | null => {
    const changes = entry.details?.changes?.filter(isKnownField) ?? [];
    if (changes.length > 0) {
      return t('spaces:auditLog.changed', { fields: f.formatList(changes.map(fieldLabel)) });
    }
    if (entry.details?.reason) {
      return t('spaces:auditLog.reason', { reason: entry.details.reason });
    }
    return null;
  };

  return (
    <div className="space-y-4">
      <h2 className="text-lg font-semibold text-txt-primary mb-6">{t('spaces:auditLog.title')}</h2>
      <p className="text-xs text-txt-tertiary">{t('spaces:auditLog.description')}</p>

      <div>
        <label htmlFor="audit-log-filter" className="block text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
          {t('spaces:auditLog.filterLabel')}
        </label>
        <select
          id="audit-log-filter"
          className="ui-select w-full text-sm"
          value={filter}
          onChange={(e) => setFilter(e.target.value as SpaceAuditAction | '')}
        >
          <option value="">{t('spaces:auditLog.filterAll')}</option>
          {SPACE_AUDIT_ACTIONS.map((action) => (
            <option key={action} value={action}>{actionLabel(action)}</option>
          ))}
        </select>
      </div>

      {error && (
        <div role="alert" className="p-2 bg-accent-rose/10 border border-accent-rose/30 rounded text-txt-danger text-sm">{error}</div>
      )}

      {isLoading ? (
        <div className="flex items-center justify-center py-8">
          <div className="text-txt-tertiary text-sm">{t('spaces:auditLog.loading')}</div>
        </div>
      ) : entries.length === 0 ? (
        !error && <div className="text-center py-8 text-txt-tertiary text-sm">{t('spaces:auditLog.empty')}</div>
      ) : (
        <div className="rounded-lg bg-wash/[0.02] p-2">
          <ul className="space-y-0.5" aria-label={t('spaces:auditLog.title')}>
            {entries.map((entry) => {
              const actorName = userName(entry.actor) ?? t('spaces:auditLog.unknownActor');
              const detail = detailLine(entry);
              return (
                <li key={entry.id} className="flex items-start gap-2 p-2 rounded hover:bg-interactive-hover transition-colors">
                  <Avatar
                    src={entry.actor?.avatar ?? null}
                    name={actorName}
                    size={32}
                    userId={entry.actor?.id}
                    avatarColor={entry.actor?.avatarColor ?? null}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-sm text-txt-primary break-words">{sentence(entry)}</div>
                    {detail && <div className="text-ui-caption text-txt-tertiary break-words">{detail}</div>}
                  </div>
                  <time
                    dateTime={new Date(entry.createdAt).toISOString()}
                    title={f.formatDateTime(entry.createdAt)}
                    className="text-ui-caption text-txt-tertiary flex-shrink-0 whitespace-nowrap"
                  >
                    {f.formatRelativeTime(entry.createdAt)}
                  </time>
                </li>
              );
            })}
          </ul>
          {hasMore && (
            <div className="flex justify-center pt-2">
              <button
                type="button"
                data-icon-motion="press"
                onClick={() => { void loadMore(); }}
                disabled={isLoadingMore}
                className="ui-button ui-button-secondary px-3 py-1.5 text-sm rounded-md disabled:opacity-50"
              >
                {isLoadingMore ? t('spaces:auditLog.loadingMore') : t('spaces:auditLog.loadMore')}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
