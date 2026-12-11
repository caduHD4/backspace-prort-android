import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  DM_POLICIES,
  FRIEND_REQUEST_POLICIES,
  isDmPolicy,
  isFriendRequestPolicy,
  type DmPolicy,
  type FriendRequestPolicy,
  type User,
} from '@backspace/shared';
import { useAuthStore } from '../../../stores/authStore';
import { accountHome } from '../../../stores/blockStore';
import { useUIStore } from '../../../stores/uiStore';
import { describeError } from '../../../i18n/errors';

interface Policies {
  dmPolicy: DmPolicy;
  friendRequestPolicy: FriendRequestPolicy;
}

function policiesOf(user: User | null): Policies {
  return {
    dmPolicy: isDmPolicy(user?.dmPolicy) ? user.dmPolicy : 'everyone',
    friendRequestPolicy: isFriendRequestPolicy(user?.friendRequestPolicy) ? user.friendRequestPolicy : 'everyone',
  };
}

/**
 * Who may open a DM with the account and who may send it a friend request
 * (social.md, "Blocking & privacy"). The settings belong to the account's
 * home, which is where DMs are opened and friend requests arrive: they are
 * read from and written to that instance. When it is the page's own
 * instance, the session row already carries them.
 */
export function ContactPolicySection() {
  const { t } = useTranslation(['settings', 'common']);
  const sessionUser = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const homeOrigin = accountHome().origin;
  const [policies, setPolicies] = useState<Policies>(() => policiesOf(homeOrigin === '' ? sessionUser : null));
  const [saving, setSaving] = useState(false);

  // The page's own instance: follow the session row (another tab's change
  // arrives through it).
  useEffect(() => {
    if (homeOrigin === '') setPolicies(policiesOf(sessionUser));
  }, [homeOrigin, sessionUser]);

  // Another instance is the home: ask it for the account's own view.
  useEffect(() => {
    if (homeOrigin === '') return;
    let cancelled = false;
    accountHome().api.users.me()
      .then((homeUser) => { if (!cancelled) setPolicies(policiesOf(homeUser)); })
      .catch((error: unknown) => { if (!cancelled) useUIStore.getState().addToast(describeError(error), 'warning'); });
    return () => { cancelled = true; };
  }, [homeOrigin]);

  const save = async (next: Partial<Policies>) => {
    const previous = policies;
    setPolicies({ ...policies, ...next });
    setSaving(true);
    try {
      const home = accountHome();
      const updated = await home.api.users.update(next);
      if (home.origin === '') setUser(updated);
      setPolicies(policiesOf(updated));
    } catch (error) {
      setPolicies(previous);
      useUIStore.getState().addToast(describeError(error), 'warning');
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <div>
        <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
          {t('settings:privacy.messages.sectionTitle')}
        </div>
        <div className="settings-section">
          <label className="block py-1">
            <div className="text-sm text-txt-primary">{t('settings:privacy.messages.label')}</div>
            <div className="text-xs text-txt-tertiary mt-0.5 mb-2">{t('settings:privacy.messages.description')}</div>
            <select
              className="ui-select w-full"
              value={policies.dmPolicy}
              disabled={saving}
              onChange={(event) => {
                if (isDmPolicy(event.target.value)) void save({ dmPolicy: event.target.value });
              }}
            >
              {DM_POLICIES.map((policy) => (
                <option key={policy} value={policy}>{t(`settings:privacy.messages.options.${policy}`)}</option>
              ))}
            </select>
          </label>
        </div>
      </div>

      <div>
        <div className="text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
          {t('settings:privacy.friendRequests.sectionTitle')}
        </div>
        <div className="settings-section">
          <label className="block py-1">
            <div className="text-sm text-txt-primary">{t('settings:privacy.friendRequests.label')}</div>
            <div className="text-xs text-txt-tertiary mt-0.5 mb-2">{t('settings:privacy.friendRequests.description')}</div>
            <select
              className="ui-select w-full"
              value={policies.friendRequestPolicy}
              disabled={saving}
              onChange={(event) => {
                if (isFriendRequestPolicy(event.target.value)) void save({ friendRequestPolicy: event.target.value });
              }}
            >
              {FRIEND_REQUEST_POLICIES.map((policy) => (
                <option key={policy} value={policy}>{t(`settings:privacy.friendRequests.options.${policy}`)}</option>
              ))}
            </select>
          </label>
          {saving && <div className="text-xs text-txt-tertiary mt-2">{t('common:states.saving')}</div>}
        </div>
      </div>
    </>
  );
}
