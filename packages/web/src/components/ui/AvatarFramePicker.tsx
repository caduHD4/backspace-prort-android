import { useTranslation } from 'react-i18next';
import { AVATAR_FRAMES, type AvatarFrame, type User } from '@backspace/shared';
import { Avatar } from './Avatar';
import { ART_FRAMES, isArtFrame } from './avatarFrameArt';

interface AvatarFramePickerProps {
  /** The signed-in user, whose own picture is shown inside every sample. */
  user: User;
  /** The picture the samples show (an unsaved upload, or the saved one). */
  avatarSrc: string | null;
  name: string;
  value: AvatarFrame | null;
  onChange: (frame: AvatarFrame | null) => void;
}

const SAMPLE_SIZE = 48;

/** The ring frames, in their catalogue order, after "none". */
const CLASSIC_OPTIONS: ReadonlyArray<AvatarFrame | null> = [null, ...AVATAR_FRAMES.filter((frame) => !isArtFrame(frame))];

/**
 * Every frame, each worn by the user's own picture, in two labelled groups:
 * the classic rings (with "none") and the elaborate illustrated scenes. An
 * elaborate sample draws up to half its size beyond each edge, so its tiles
 * are wider, padded and never clip their art.
 */
export function AvatarFramePicker({ user, avatarSrc, name, value, onChange }: AvatarFramePickerProps) {
  const { t } = useTranslation('settings');

  const renderOption = (frame: AvatarFrame | null, elaborate: boolean) => {
    const selected = value === frame;
    const label = frame ? t(`account.profile.avatarFrame.names.${frame}`) : t('account.profile.avatarFrame.none');
    return (
      <button
        key={frame ?? 'none'}
        type="button"
        role="radio"
        aria-checked={selected}
        onClick={() => onChange(frame)}
        title={label}
        className={`flex flex-col items-center rounded-lg px-1 border transition-colors overflow-visible ${
          elaborate ? 'gap-6 pt-7 pb-1.5' : 'gap-1.5 pt-3 pb-1.5'
        } ${selected ? 'border-accent-primary bg-accent-primary/10' : 'border-transparent hover:bg-wash/[0.05]'}`}
      >
        <Avatar
          src={avatarSrc}
          name={name}
          size={SAMPLE_SIZE}
          userId={user.homeUserId ?? user.id}
          user={user}
          frame={frame}
        />
        <span className="text-ui-caption text-txt-secondary leading-tight truncate max-w-full">{label}</span>
      </button>
    );
  };

  return (
    <div role="radiogroup" aria-label={t('account.profile.avatarFrame.label')} className="flex flex-col gap-4">
      <section className="flex flex-col gap-2">
        <h4 className="text-ui-caption font-semibold uppercase tracking-wide text-txt-tertiary">{t('account.profile.avatarFrame.groups.classic')}</h4>
        <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
          {CLASSIC_OPTIONS.map((frame) => renderOption(frame, false))}
        </div>
      </section>
      <section className="flex flex-col gap-2">
        <h4 className="text-ui-caption font-semibold uppercase tracking-wide text-txt-tertiary">{t('account.profile.avatarFrame.groups.elaborate')}</h4>
        <div className="grid grid-cols-3 sm:grid-cols-4 gap-x-3 gap-y-2 px-3">
          {ART_FRAMES.map((frame) => renderOption(frame, true))}
        </div>
      </section>
    </div>
  );
}
