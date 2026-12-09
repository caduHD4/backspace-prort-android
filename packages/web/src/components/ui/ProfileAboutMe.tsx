import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../../stores/authStore';
import { useUIStore } from '../../stores/uiStore';
import { describeError } from '../../i18n/errors';
import { BioEditor } from './BioEditor';
import { ProfileBio } from './ProfileBio';

interface ProfileAboutMeProps {
  /** The bio the viewed profile carries. */
  bio: string | null | undefined;
  /**
   * The profile is the viewer's own. It then shows the signed-in account's
   * current bio (so an edit made here or in settings shows at once) and a
   * pencil that edits it in place.
   */
  isYou: boolean;
}

/**
 * The "About me" block of the profile card and the full profile. Someone
 * else's empty bio shows nothing; the viewer's own shows an invitation to
 * write one. Saving goes through `updateProfile`, the same path as the
 * account settings, so every instance the account is replicated to gets it.
 */
export function ProfileAboutMe({ bio, isYou }: ProfileAboutMeProps) {
  const { t } = useTranslation(['social', 'settings', 'common']);
  const ownBio = useAuthStore((s) => s.user?.bio ?? null);
  const updateProfile = useAuthStore((s) => s.updateProfile);
  const shown = (isYou ? ownBio : bio) ?? '';
  const [draft, setDraft] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  if (!shown.trim() && !isYou) return null;

  const startEditing = () => { setDraft(shown); setError(''); };
  const cancel = () => { setDraft(null); setError(''); };
  const save = async () => {
    if (draft === null || saving) return;
    if (draft.trim() === shown.trim()) { cancel(); return; }
    setSaving(true);
    setError('');
    try {
      await updateProfile({ bio: draft.trim() });
      setDraft(null);
      useUIStore.getState().addToast(t('settings:account.save.updated'), 'success', 2000);
    } catch (err) {
      setError(err instanceof Error ? describeError(err) : t('settings:account.save.failed'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div>
      <div className="flex items-center justify-between gap-2">
        <span className="text-ui-caption uppercase tracking-wide font-semibold text-txt-tertiary">
          {t('social:profile.aboutMe')}
        </span>
        {isYou && draft === null && (
          <button
            type="button"
            data-icon-motion="press"
            onClick={startEditing}
            aria-label={t('social:profile.editAboutMe')}
            title={t('social:profile.editAboutMe')}
            className="rounded p-1 text-txt-tertiary transition-colors hover:bg-wash/[0.08] hover:text-txt-primary"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9" /><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z" />
            </svg>
          </button>
        )}
      </div>
      {draft !== null ? (
        <div className="mt-1.5 flex flex-col gap-2">
          <BioEditor
            value={draft}
            onChange={setDraft}
            autoFocus
            label={t('social:profile.aboutMe')}
            placeholder={t('settings:account.profile.bio.placeholder')}
            onSubmit={() => { void save(); }}
            onCancel={cancel}
          />
          {error && <p role="alert" className="text-ui-caption text-txt-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={cancel} disabled={saving} className="rounded-md px-3 py-1.5 text-ui-caption font-medium text-txt-secondary hover:text-txt-primary">
              {t('common:actions.cancel')}
            </button>
            <button type="button" onClick={() => { void save(); }} disabled={saving} className="rounded-md bg-accent-primary px-3 py-1.5 text-ui-caption font-semibold text-white hover:opacity-90 disabled:opacity-60">
              {t('common:actions.save')}
            </button>
          </div>
        </div>
      ) : shown.trim() ? (
        <ProfileBio bio={shown} />
      ) : (
        <button
          type="button"
          onClick={startEditing}
          className="mt-1 text-ui-label text-txt-tertiary underline-offset-2 hover:text-txt-primary hover:underline"
        >
          {t('social:profile.addAboutMe')}
        </button>
      )}
    </div>
  );
}
