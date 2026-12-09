import { useTranslation } from 'react-i18next';
import { useStreamPreviewFor } from '../../utils/outsideStreamPreviews';

interface StreamPreviewImageProps {
  /** The voice channel the share runs in. */
  channelId: string;
  /** The sharer's id on the channel's instance. */
  userId: string;
  /** The sharer's name, for the image's text alternative. */
  name: string;
  /** Keep the preview current while mounted. Off, it shows what is already known. */
  active?: boolean;
}

/**
 * A 16:9 still of someone's screen share, for anyone who can see the voice
 * channel, in the call or not (`useStreamPreviewFor`). The sharer decides
 * what it shows (`previewMode`): the frame, a frame blurred on their side, or
 * nothing, which reads as "No preview yet".
 */
export function StreamPreviewImage({ channelId, userId, name, active = true }: StreamPreviewImageProps) {
  const { t } = useTranslation('voice');
  const view = useStreamPreviewFor(channelId, userId, active);
  return (
    <div className="relative w-full aspect-video overflow-hidden rounded-md bg-black">
      {view.state === 'ready' ? (
        <img src={view.image} alt={t('streamPreview.label', { name })} className="absolute inset-0 h-full w-full object-contain" draggable={false} />
      ) : view.state === 'loading' ? (
        <div className="absolute inset-0 animate-pulse bg-wash/[0.06]" aria-hidden="true" />
      ) : (
        <div className="absolute inset-0 flex items-center justify-center px-3 text-center text-ui-caption text-txt-tertiary">
          {t('streamPreview.unavailable')}
        </div>
      )}
    </div>
  );
}

/**
 * The hover card of a sharer in a voice channel's member list: the preview
 * with the LIVE badge and their name under it. Mounted only while the hover
 * tooltip is open, so the channel's previews are read only then.
 */
export function StreamPreviewHoverCard({ channelId, userId, name }: Omit<StreamPreviewImageProps, 'active'>) {
  const { t } = useTranslation('voice');
  return (
    <div className="w-60">
      <StreamPreviewImage channelId={channelId} userId={userId} name={name} />
      <div className="mt-1.5 flex min-w-0 items-center gap-1.5">
        <span className="flex-shrink-0 rounded bg-accent-rose px-1 text-[9px] font-bold leading-[14px] text-white">{t('badges.live')}</span>
        <span className="truncate text-ui-caption font-medium text-txt-primary">{name}</span>
      </div>
    </div>
  );
}
