import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { User } from '@backspace/shared';
import { isPlausibleEmail } from '@backspace/shared/src/constants';
import { api, RateLimitError } from '../../../api/client';
import { useAuthStore } from '../../../stores/authStore';
import { useUIStore } from '../../../stores/uiStore';
import { useHomeInstanceInfo } from '../../../hooks/useHomeInstanceInfo';
import { describeError } from '../../../i18n/errors';

interface AccountEmailSectionProps {
  user: User;
}

/**
 * Account settings: the recovery address (docs/systems/auth.md §5c).
 *
 * Shown for accounts whose password lives on this instance (native and
 * detached; `homeInstance` is null for both). A replicated federated account
 * recovers its password on its home instance, so the section is not shown.
 *
 * Changing or removing the address asks for the current password, as the
 * server does: the address decides who can take the account over.
 */
export function AccountEmailSection({ user }: AccountEmailSectionProps) {
  const { t, i18n } = useTranslation(['settings', 'common', 'errors']);
  const setUser = useAuthStore((s) => s.setUser);
  const addToast = useUIStore((s) => s.addToast);
  const info = useHomeInstanceInfo();
  const recoveryAvailable = info?.passwordRecoveryAvailable === true;

  const currentEmail = user.email ?? null;
  const verified = user.emailVerified === true;

  const [editing, setEditing] = useState(false);
  const [email, setEmail] = useState(currentEmail ?? '');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [resending, setResending] = useState(false);

  // Another tab or the confirmation link may change the address under us.
  useEffect(() => {
    if (!editing) setEmail(currentEmail ?? '');
  }, [currentEmail, editing]);

  if (user.homeInstance) return null;

  const language = i18n.resolvedLanguage ?? i18n.language;

  const cancel = () => {
    setEditing(false);
    setEmail(currentEmail ?? '');
    setPassword('');
    setError('');
  };

  const save = async (next: string | null) => {
    setError('');
    if (next !== null && !isPlausibleEmail(next.trim().toLowerCase())) {
      setError(t('errors:email_invalid'));
      return;
    }
    if (!password) {
      setError(t('settings:account.email.passwordRequired'));
      return;
    }
    setSaving(true);
    try {
      const updated = await api.users.updateEmail({ email: next === null ? null : next.trim(), currentPassword: password, language });
      setUser(updated);
      setEditing(false);
      setPassword('');
      if (next === null) {
        addToast(t('settings:account.email.removedToast'), 'success');
      } else if (updated.emailVerified) {
        addToast(t('settings:account.email.savedToast'), 'success');
      } else {
        addToast(recoveryAvailable ? t('settings:account.email.sentToast', { email: updated.email ?? '' }) : t('settings:account.email.savedToast'), 'success');
      }
    } catch (err) {
      setError(err instanceof RateLimitError ? t('errors:rate_limited') : describeError(err));
    } finally {
      setSaving(false);
    }
  };

  const resend = async () => {
    setResending(true);
    try {
      await api.users.resendEmailVerification(language);
      addToast(t('settings:account.email.sentToast', { email: currentEmail ?? '' }), 'success');
    } catch (err) {
      addToast(err instanceof RateLimitError ? t('errors:rate_limited') : describeError(err), 'warning');
    } finally {
      setResending(false);
    }
  };

  return (
    <div>
      <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">{t('settings:account.email.title')}</div>
      <div className="settings-section space-y-3">
        {!editing ? (
          <>
            <div className="flex items-center gap-3 flex-wrap">
              <div className="min-w-0 flex-1">
                <div className="text-sm text-txt-primary truncate">
                  {currentEmail ?? <span className="text-txt-tertiary">{t('settings:account.email.none')}</span>}
                </div>
                {currentEmail && (
                  <div className={`text-xs mt-0.5 ${verified ? 'text-accent-mint' : 'text-accent-amber'}`}>
                    {verified ? t('settings:account.email.verified') : t('settings:account.email.unverified')}
                  </div>
                )}
              </div>
              {currentEmail && !verified && recoveryAvailable && (
                <button
                  data-icon-motion="press"
                  type="button"
                  onClick={resend}
                  disabled={resending}
                  className="ui-button ui-button-secondary text-sm disabled:opacity-50"
                >
                  {resending ? t('settings:account.email.resending') : t('settings:account.email.resend')}
                </button>
              )}
              <button
                data-icon-motion="press"
                type="button"
                onClick={() => setEditing(true)}
                className="ui-button ui-button-secondary text-sm"
              >
                {currentEmail ? t('settings:account.email.change') : t('settings:account.email.add')}
              </button>
            </div>
            <p className="text-xs text-txt-tertiary">
              {recoveryAvailable ? t('settings:account.email.explanation') : t('settings:account.email.unavailable')}
            </p>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void save(email); }} className="space-y-3" noValidate>
            <input type="text" autoComplete="username" value={user.username} readOnly tabIndex={-1} className="sr-only" />
            <div>
              <label htmlFor="account-email" className="block text-xs text-txt-secondary mb-1.5">{t('settings:account.email.addressLabel')}</label>
              <input
                id="account-email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="input-standard w-full"
                autoComplete="email"
                inputMode="email"
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="account-email-password" className="block text-xs text-txt-secondary mb-1.5">{t('settings:account.password.current.label')}</label>
              <input
                id="account-email-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-standard w-full"
                autoComplete="current-password"
              />
            </div>
            {error && <p role="alert" className="text-xs text-txt-danger">{error}</p>}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                data-icon-motion="press"
                type="submit"
                disabled={saving || !email.trim()}
                className="ui-button ui-button-primary text-sm disabled:opacity-50"
              >
                {saving ? t('common:states.saving') : t('common:actions.save')}
              </button>
              <button data-icon-motion="press" type="button" onClick={cancel} className="ui-button ui-button-secondary text-sm">
                {t('common:actions.cancel')}
              </button>
              {currentEmail && (
                <button
                  data-icon-motion="press"
                  type="button"
                  onClick={() => void save(null)}
                  disabled={saving}
                  className="ui-button ui-button-danger text-sm ml-auto disabled:opacity-50"
                >
                  {t('settings:account.email.remove')}
                </button>
              )}
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
