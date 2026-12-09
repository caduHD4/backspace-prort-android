import { useTranslation } from 'react-i18next';
import { useStreamPreviews } from '../../utils/streamPreviews';
import { Tooltip } from '../ui/Tooltip';

/**
 * The LIVE badge. `preview` (default) adds a hover tooltip with the in-call
 * preview frame; a row that shows the preview itself on hover (the voice
 * channel list, `StreamPreviewHoverCard`) turns it off so the two never stack.
 */
export function StreamLiveBadge({ userId, large = false, preview: withPreview = true }: { userId: string; large?: boolean; preview?: boolean }) {
  const { t } = useTranslation('voice');
  const preview = useStreamPreviews((state) => (withPreview ? state.images[state.identities[userId] ?? '']?.image : undefined));
  const badge = <span className={`bg-accent-rose text-white font-bold rounded ${large ? 'px-1.5 py-0.5 text-ui-caption uppercase tracking-wide' : 'text-[9px] px-1 leading-[14px]'}`}>{t('badges.live')}</span>;
  if (!preview) return badge;
  return <Tooltip position="right" content={<img src={preview} alt={t('badges.live')} className="w-60 aspect-video object-contain rounded bg-black" />}>{badge}</Tooltip>;
}
