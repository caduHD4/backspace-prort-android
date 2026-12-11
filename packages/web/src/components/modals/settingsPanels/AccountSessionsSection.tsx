import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SessionClient, UserSession } from '@backspace/shared';
import { api } from '../../../api/client';
import { useUIStore } from '../../../stores/uiStore';
import { describeError } from '../../../i18n/errors';
import { useFormatters } from '../../../i18n/formatters';

function ClientIcon({ client }: { client: SessionClient }) {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {client === 'mobile' ? (
        <>
          <rect x="7" y="2" width="10" height="20" rx="2" />
          <path d="M11 18h2" />
        </>
      ) : client === 'desktop' ? (
        <>
          <rect x="2" y="4" width="20" height="13" rx="2" />
          <path d="M8 21h8M12 17v4" />
        </>
      ) : (
        <>
          <circle cx="12" cy="12" r="9" />
          <path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18" />
        </>
      )}
    </svg>
  );
}

/**
 * Account settings: where the account is signed in on this instance
 * (docs/systems/auth.md, "Sessions"). Lists the sessions, the current one
 * first; ends one, or every other one. Each instance keeps its own list, so
 * the description says the list covers this instance.
 */
export function AccountSessionsSection() {
  const { t } = useTranslation(['settings', 'common']);
  const f = useFormatters();
  const addToast = useUIStore((s) => s.addToast);
  const [sessions, setSessions] = useState<UserSession[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      setSessions(await api.users.sessions());
      setLoadFailed(false);
    } catch {
      setLoadFailed(true);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const revoke = async (id: string) => {
    setBusy(id);
    try {
      await api.users.revokeSession(id);
      setSessions((list) => list?.filter((s) => s.id !== id) ?? null);
      addToast(t('settings:account.sessions.signedOut'), 'success', 2000);
    } catch (err) {
      addToast(describeError(err), 'warning');
      void load();
    } finally {
      setBusy(null);
    }
  };

  const revokeOthers = async () => {
    setBusy('others');
    try {
      await api.users.revokeOtherSessions();
      setSessions((list) => list?.filter((s) => s.current) ?? null);
      addToast(t('settings:account.sessions.othersSignedOut'), 'success', 2500);
    } catch (err) {
      addToast(describeError(err), 'warning');
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">{t('settings:account.sessions.sectionTitle')}</div>
      <div className="settings-section space-y-3">
        <p className="text-ui-body text-txt-secondary">{t('settings:account.sessions.description')}</p>
        {loadFailed && <p className="text-ui-caption text-txt-danger">{t('settings:account.sessions.loadFailed')}</p>}
        {sessions === null && !loadFailed && <p className="text-ui-caption text-txt-tertiary">{t('settings:account.sessions.loading')}</p>}
        {sessions !== null && (
          <ul className="space-y-1" aria-label={t('settings:account.sessions.sectionTitle')}>
            {sessions.map((session) => (
              <li key={session.id} className="flex items-center justify-between gap-3 p-2 rounded hover:bg-interactive-hover transition-colors" data-testid={`session-${session.id}`}>
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-8 h-8 rounded-full bg-surface-input flex items-center justify-center flex-shrink-0 text-txt-secondary">
                    <ClientIcon client={session.client} />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="text-sm text-txt-primary truncate">{session.device || t(`settings:account.sessions.unknownDevice.${session.client}`)}</span>
                      {session.current && (
                        <span className="glass-pill px-1.5 py-0.5 text-ui-micro text-accent-mint flex-shrink-0">{t('settings:account.sessions.thisDevice')}</span>
                      )}
                    </div>
                    <div className="text-ui-caption text-txt-tertiary truncate">
                      {session.current
                        ? t('settings:account.sessions.signedInAt', { when: f.formatDateTime(session.createdAt) })
                        : t('settings:account.sessions.lastActive', { when: f.formatRelativeTime(session.lastSeenAt) })}
                    </div>
                  </div>
                </div>
                {!session.current && (
                  <button data-icon-motion="press"
                    type="button"
                    onClick={() => { void revoke(session.id); }}
                    disabled={busy !== null}
                    className="px-2 py-1 text-xs text-txt-danger hover:bg-accent-rose/10 rounded transition-colors flex-shrink-0 disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {busy === session.id ? t('settings:account.sessions.signingOut') : t('settings:account.sessions.signOut')}
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
        <button data-icon-motion="press"
          type="button"
          onClick={() => { void revokeOthers(); }}
          disabled={busy !== null || sessions === null}
          className="ui-button ui-button-secondary transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {busy === 'others' ? t('settings:account.sessions.signingOut') : t('settings:account.sessions.signOutOthers')}
        </button>
      </div>
    </div>
  );
}
