import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { User } from '@backspace/shared';
import {
  USERNAME_CHANGE_COOLDOWN_DAYS,
  USERNAME_HOLD_DAYS,
  USERNAME_MAX,
  USERNAME_MIN,
} from '@backspace/shared/src/constants';
import { api, HttpError } from '../../../api/client';
import { useAuthStore } from '../../../stores/authStore';
import { useUIStore } from '../../../stores/uiStore';
import { describeError } from '../../../i18n/errors';
import { useFormatters } from '../../../i18n/formatters';

interface AccountUsernameSectionProps {
  user: User;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const LOCAL_USERNAME = /^[a-z0-9_]+$/;

/** When the account may change its username again, or null when it may now. */
export function nextUsernameChangeAt(user: Pick<User, 'usernameChangedAt'>, now: number = Date.now()): number | null {
  if (user.usernameChangedAt === null || user.usernameChangedAt === undefined) return null;
  const at = user.usernameChangedAt + USERNAME_CHANGE_COOLDOWN_DAYS * DAY_MS;
  return at > now ? at : null;
}

/**
 * Account settings: the username (docs/systems/auth.md, "Username change").
 *
 * Native accounts only. A federated account's name is its home handle, and a
 * detached account keeps the name it signs in with, so the section only
 * shows the name for them. A change asks for the password, happens once per
 * cooldown, and keeps the old name reserved for the account for a while.
 */
export function AccountUsernameSection({ user }: AccountUsernameSectionProps) {
  const { t } = useTranslation(['settings', 'common', 'errors']);
  const { formatDateTime } = useFormatters();
  const setUser = useAuthStore((s) => s.setUser);
  const addToast = useUIStore((s) => s.addToast);
  const [editing, setEditing] = useState(false);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const changeable = !user.homeInstance && !user.federationHomeOrphaned && !user.username.includes('@');
  const nextChangeAt = nextUsernameChangeAt(user);

  const cancel = () => {
    setEditing(false);
    setUsername('');
    setPassword('');
    setError('');
  };

  const save = async () => {
    setError('');
    const next = username.trim().toLowerCase();
    if (next.length < USERNAME_MIN || next.length > USERNAME_MAX) {
      setError(t('errors:username_length_invalid', { min: USERNAME_MIN, max: USERNAME_MAX }));
      return;
    }
    if (!LOCAL_USERNAME.test(next)) {
      setError(t('errors:username_characters_invalid'));
      return;
    }
    if (!password) {
      setError(t('settings:account.username.passwordRequired'));
      return;
    }
    setSaving(true);
    try {
      const updated = await api.users.changeUsername({ username: next, currentPassword: password });
      setUser(updated);
      cancel();
      addToast(t('settings:account.username.savedToast', { username: updated.username }), 'success');
    } catch (err) {
      // The cooldown answers 429 with its own code and the time it ends.
      if (err instanceof HttpError && err.code === 'username_change_too_soon' && typeof err.details?.availableAt === 'number') {
        setError(t('errors:username_change_too_soon', { availableAt: formatDateTime(err.details.availableAt) }));
      } else {
        setError(describeError(err));
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">{t('settings:account.username.title')}</div>
      <div className="settings-section space-y-3">
        {!editing ? (
          <>
            <div className="flex items-center gap-3 flex-wrap">
              <div className="min-w-0 flex-1 text-sm text-txt-primary truncate">@{user.username}</div>
              {changeable && (
                <button
                  data-icon-motion="press"
                  type="button"
                  onClick={() => setEditing(true)}
                  disabled={nextChangeAt !== null}
                  className="ui-button ui-button-secondary text-sm disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {t('settings:account.username.change')}
                </button>
              )}
            </div>
            <p className="text-xs text-txt-tertiary">
              {!changeable
                ? t('settings:account.username.notChangeable')
                : nextChangeAt !== null
                  ? t('settings:account.username.cooldown', { when: formatDateTime(nextChangeAt) })
                  : t('settings:account.username.explanation', { cooldown: USERNAME_CHANGE_COOLDOWN_DAYS, hold: USERNAME_HOLD_DAYS })}
            </p>
          </>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); void save(); }} className="space-y-3" noValidate>
            <div>
              <label htmlFor="account-username" className="block text-xs text-txt-secondary mb-1.5">{t('settings:account.username.newLabel')}</label>
              <input
                id="account-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                maxLength={USERNAME_MAX}
                placeholder={user.username}
                className="input-standard w-full"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
              />
            </div>
            <div>
              <label htmlFor="account-username-password" className="block text-xs text-txt-secondary mb-1.5">{t('settings:account.password.current.label')}</label>
              <input
                id="account-username-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="input-standard w-full"
                autoComplete="current-password"
              />
            </div>
            <p className="text-xs text-txt-tertiary">{t('settings:account.username.warning', { cooldown: USERNAME_CHANGE_COOLDOWN_DAYS })}</p>
            {error && <p role="alert" className="text-xs text-txt-danger">{error}</p>}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                data-icon-motion="press"
                type="submit"
                disabled={saving || !username.trim()}
                className="ui-button ui-button-primary text-sm disabled:opacity-50"
              >
                {saving ? t('common:states.saving') : t('common:actions.save')}
              </button>
              <button data-icon-motion="press" type="button" onClick={cancel} className="ui-button ui-button-secondary text-sm">
                {t('common:actions.cancel')}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
