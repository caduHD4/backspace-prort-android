import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AVATAR_FRAMES, type AvatarFrame, type User } from '@backspace/shared';
import { Avatar } from './Avatar';
import { Modal } from './Modal';
import { isArtFrame } from './avatarFrameArt';

type ShopTab = 'all' | 'classic' | 'elaborate';

interface AvatarFrameShopProps {
  /** The signed-in user, whose own picture wears every sample. */
  user: User;
  /** The picture the samples show (an unsaved upload, or the saved one). */
  avatarSrc: string | null;
  name: string;
  /** The frame chosen in the profile form (saved or not). */
  value: AvatarFrame | null;
  onChange: (frame: AvatarFrame | null) => void;
}

/** Fitting-room size: large enough that every frame draws its art. */
const FITTING_SIZE = 96;
/** Shelf sample size, the smallest at which elaborate art is drawn. */
const SHELF_SIZE = 48;

function FreeTag() {
  const { t } = useTranslation('settings');
  return (
    <span className="rounded-full bg-accent-mint/15 px-2 py-0.5 text-ui-micro font-bold uppercase tracking-wide text-accent-mint">
      {t('account.profile.avatarFrame.shop.free')}
    </span>
  );
}

function useFrameLabel() {
  const { t } = useTranslation('settings');
  return (frame: AvatarFrame | null) =>
    frame ? t(`account.profile.avatarFrame.names.${frame}`) : t('account.profile.avatarFrame.none');
}

/**
 * The frame shop window: a fitting room on one side showing the user's own
 * picture in the frame being looked at, and the shelf on the other, every
 * frame as a card with its sample, name and price (all free). Looking at a
 * card only changes the fitting room; "Equip" hands the choice to the
 * profile form, which saves it with the rest of the profile.
 */
function AvatarFrameShopWindow({ user, avatarSrc, name, value, onEquip }: Omit<AvatarFrameShopProps, 'onChange'> & { onEquip: (frame: AvatarFrame | null) => void }) {
  const { t } = useTranslation('settings');
  const label = useFrameLabel();
  const [tab, setTab] = useState<ShopTab>('all');
  const [trying, setTrying] = useState<AvatarFrame | null>(value);

  const shelf = useMemo(
    () => AVATAR_FRAMES.filter((frame) => tab === 'all' || (tab === 'elaborate') === isArtFrame(frame)),
    [tab],
  );
  const tabs: Array<{ id: ShopTab; label: string }> = [
    { id: 'all', label: t('account.profile.avatarFrame.shop.tabs.all') },
    { id: 'classic', label: t('account.profile.avatarFrame.groups.classic') },
    { id: 'elaborate', label: t('account.profile.avatarFrame.groups.elaborate') },
  ];
  const tryingIsEquipped = trying === value;

  return (
    <div className="flex flex-col gap-4 desktop:grid desktop:grid-cols-[240px_1fr] desktop:gap-5">
      {/* Fitting room */}
      <section aria-label={t('account.profile.avatarFrame.shop.fittingRoom')} className="flex flex-col items-center gap-3 rounded-xl bg-wash/[0.03] border border-border-soft px-4 pt-14 pb-4 desktop:sticky desktop:top-0 desktop:self-start">
        <Avatar src={avatarSrc} name={name} size={FITTING_SIZE} userId={user.homeUserId ?? user.id} user={user} frame={trying} />
        <div className="mt-10 flex flex-col items-center gap-1.5 text-center">
          <span className="text-ui-label font-semibold text-txt-primary">{label(trying)}</span>
          <span className="flex items-center gap-1.5">
            {trying && <span className="text-ui-caption text-txt-tertiary">{isArtFrame(trying) ? t('account.profile.avatarFrame.groups.elaborate') : t('account.profile.avatarFrame.groups.classic')}</span>}
            <FreeTag />
          </span>
        </div>
        <button
          type="button"
          data-icon-motion="press"
          onClick={() => onEquip(trying)}
          disabled={tryingIsEquipped}
          className="w-full rounded-lg bg-accent-primary px-3 py-2 text-ui-label font-semibold text-white transition-opacity hover:opacity-90 disabled:cursor-default disabled:bg-wash/[0.08] disabled:text-txt-tertiary"
        >
          {tryingIsEquipped ? t('account.profile.avatarFrame.shop.equipped') : t('account.profile.avatarFrame.shop.equip')}
        </button>
        {value !== null && (
          <button
            type="button"
            data-icon-motion="press"
            onClick={() => onEquip(null)}
            className="text-ui-caption text-txt-tertiary hover:text-txt-primary underline-offset-2 hover:underline"
          >
            {t('account.profile.avatarFrame.shop.remove')}
          </button>
        )}
        <p className="text-ui-micro text-txt-tertiary text-center">{t('account.profile.avatarFrame.shop.saveHint')}</p>
      </section>

      {/* Shelf */}
      <section aria-label={t('account.profile.avatarFrame.shop.shelf')} className="flex min-w-0 flex-col gap-3">
        <div role="tablist" aria-label={t('account.profile.avatarFrame.shop.shelf')} className="flex gap-1 rounded-lg bg-wash/[0.04] p-1 w-fit">
          {tabs.map((item) => (
            <button
              key={item.id}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              onClick={() => setTab(item.id)}
              className={`rounded-md px-3 py-1 text-ui-caption font-medium transition-colors ${tab === item.id ? 'bg-accent-primary/20 text-txt-primary' : 'text-txt-tertiary hover:text-txt-primary'}`}
            >
              {item.label}
            </button>
          ))}
        </div>
        <div role="radiogroup" aria-label={t('account.profile.avatarFrame.label')} className="grid grid-cols-[repeat(auto-fill,minmax(128px,1fr))] gap-3">
          {shelf.map((frame) => {
            const looking = trying === frame;
            const equipped = value === frame;
            return (
              <button
                key={frame}
                type="button"
                role="radio"
                aria-checked={looking}
                onClick={() => setTrying(frame)}
                onDoubleClick={() => onEquip(frame)}
                title={label(frame)}
                className={`relative flex flex-col items-center gap-2 rounded-xl border px-2 pt-8 pb-2.5 transition-colors ${looking ? 'border-accent-primary bg-accent-primary/10' : 'border-border-soft bg-wash/[0.02] hover:bg-wash/[0.05]'}`}
              >
                {equipped && (
                  <span className="absolute left-2 top-2 rounded-full bg-accent-primary px-1.5 text-ui-micro font-semibold leading-[16px] text-white">
                    {t('account.profile.avatarFrame.shop.equipped')}
                  </span>
                )}
                <Avatar src={avatarSrc} name={name} size={SHELF_SIZE} userId={user.homeUserId ?? user.id} user={user} frame={frame} frameMotion="hover" />
                <span className="mt-4 max-w-full truncate text-ui-caption font-medium text-txt-primary">{label(frame)}</span>
                <FreeTag />
              </button>
            );
          })}
        </div>
      </section>
    </div>
  );
}

/**
 * The avatar-frame setting in the account profile: a card with the frame the
 * profile form currently holds and a button that opens the shop. Replaces the
 * old inline grid of every frame.
 */
export function AvatarFrameShop({ user, avatarSrc, name, value, onChange }: AvatarFrameShopProps) {
  const { t } = useTranslation('settings');
  const label = useFrameLabel();
  const [open, setOpen] = useState(false);

  return (
    <>
      <div data-avatar-row="" className="flex items-center gap-4 rounded-xl border border-border-soft bg-wash/[0.03] p-3">
        <div className="flex h-24 w-24 flex-shrink-0 items-center justify-center">
          <Avatar src={avatarSrc} name={name} size={SHELF_SIZE} userId={user.homeUserId ?? user.id} user={user} frame={value} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-ui-caption text-txt-tertiary">{t('account.profile.avatarFrame.shop.current')}</span>
          <span className="truncate text-ui-label font-semibold text-txt-primary">{label(value)}</span>
          <span className="text-ui-caption text-txt-tertiary">{t('account.profile.avatarFrame.shop.count', { count: AVATAR_FRAMES.length })}</span>
        </div>
        <button
          type="button"
          data-icon-motion="press"
          onClick={() => setOpen(true)}
          className="flex flex-shrink-0 items-center gap-2 rounded-lg bg-accent-primary px-3 py-2 text-ui-label font-semibold text-white transition-opacity hover:opacity-90"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M3 9l1.5-5h15L21 9" /><path d="M4 9v11h16V9" /><path d="M3 9a3 3 0 0 0 6 0 3 3 0 0 0 6 0 3 3 0 0 0 6 0" /><path d="M10 20v-5h4v5" />
          </svg>
          {t('account.profile.avatarFrame.shop.open')}
        </button>
      </div>
      <Modal
        isOpen={open}
        onClose={() => setOpen(false)}
        title={t('account.profile.avatarFrame.shop.title')}
        maxWidth="max-w-4xl"
        mobileStyle="fullscreen"
      >
        <p className="-mt-1 mb-4 text-ui-caption text-txt-tertiary">{t('account.profile.avatarFrame.shop.subtitle')}</p>
        <AvatarFrameShopWindow
          user={user}
          avatarSrc={avatarSrc}
          name={name}
          value={value}
          onEquip={(frame) => { onChange(frame); setOpen(false); }}
        />
      </Modal>
    </>
  );
}
