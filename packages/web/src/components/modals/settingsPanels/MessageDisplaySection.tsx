import { useTranslation } from 'react-i18next';
import {
  CHAT_FONT_SIZE_MAX,
  CHAT_FONT_SIZE_MIN,
  DEFAULT_CHAT_FONT_SIZE,
  MESSAGE_DENSITIES,
  useMessageDisplayStore,
} from '../../../stores/messageDisplayStore';

/**
 * Sample of the two row shapes (author line, then a grouped line), laid out
 * with the same classes as Message.tsx so the density and text size shown here
 * are the ones the chat will use.
 */
function MessagePreview() {
  const { t } = useTranslation('settings');
  const compact = useMessageDisplayStore(state => state.density === 'compact');
  const avatarSize = compact ? 'w-5 h-5 text-[10px]' : 'w-10 h-10 text-base';
  const author = t('messageDisplay.preview.author');
  return (
    <div role="group" aria-label={t('messageDisplay.preview.label')}
      className="rounded-lg bg-surface-chat py-2 mt-3 border border-wash/[0.06]">
      <div className="flex gap-4 compact:gap-2 px-5 py-[3px] compact:py-px">
        <div className="w-10 compact:w-14 flex-shrink-0 flex items-start">
          {compact ? (
            <span className="text-ui-caption text-txt-tertiary w-full text-right whitespace-nowrap leading-[1.375rem]">10:42</span>
          ) : (
            <span aria-hidden="true" className={`${avatarSize} mt-0.5 rounded-full bg-accent-lavender/30 text-accent-lavender flex items-center justify-center font-semibold`}>
              {author.charAt(0)}
            </span>
          )}
        </div>
        <div className="flex-1 min-w-0">
          <div className="flex items-baseline compact:items-center gap-2 mb-0.5 compact:mb-0">
            {compact && (
              <span aria-hidden="true" className={`${avatarSize} rounded-full bg-accent-lavender/30 text-accent-lavender flex items-center justify-center font-semibold shrink-0`}>
                {author.charAt(0)}
              </span>
            )}
            <span className="font-semibold text-chat-message leading-tight text-accent-lavender">{author}</span>
            <span className="text-ui-caption text-txt-tertiary leading-tight compact:hidden">10:42</span>
          </div>
          <div className="text-txt-message text-chat-message break-words">{t('messageDisplay.preview.first')}</div>
        </div>
      </div>
      <div className="flex gap-4 compact:gap-2 px-5 py-[3px] compact:py-px">
        <div className="w-10 compact:w-14 flex-shrink-0 flex items-start">
          <span className="text-ui-caption text-txt-tertiary w-full text-right whitespace-nowrap leading-[1.375rem] opacity-0">10:43</span>
        </div>
        <div className="flex-1 min-w-0 text-txt-message text-chat-message break-words">{t('messageDisplay.preview.second')}</div>
      </div>
    </div>
  );
}

export function MessageDisplaySection() {
  const { t } = useTranslation('settings');
  const density = useMessageDisplayStore(state => state.density);
  const setDensity = useMessageDisplayStore(state => state.setDensity);
  const chatFontSize = useMessageDisplayStore(state => state.chatFontSize);
  const setChatFontSize = useMessageDisplayStore(state => state.setChatFontSize);

  return (
    <div>
      <span className="block text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
        {t('messageDisplay.label')}
      </span>
      <div className="settings-section">
        <p className="text-xs text-txt-tertiary mb-3">{t('messageDisplay.description')}</p>
        <span id="message-density-label" className="block text-sm font-medium text-txt-primary mb-2">
          {t('messageDisplay.density.label')}
        </span>
        <div role="radiogroup" aria-labelledby="message-density-label" className="grid grid-cols-1 desktop:grid-cols-2 gap-3">
          {MESSAGE_DENSITIES.map(id => {
            const selected = density === id;
            return (
              <button key={id} type="button" role="radio" aria-checked={selected} onClick={() => setDensity(id)}
                className={`text-left rounded-lg p-2.5 bg-wash/5 hover:bg-wash/10 transition-colors ring-2 ${selected ? 'ring-accent-primary' : 'ring-transparent'}`}>
                <span className="block text-sm font-medium text-txt-primary">{t(`messageDisplay.density.${id}.name`)}</span>
                <span className="block text-xs text-txt-tertiary">{t(`messageDisplay.density.${id}.description`)}</span>
              </button>
            );
          })}
        </div>
        <div className="mt-4">
          <div className="flex items-center justify-between gap-3 mb-2">
            <label htmlFor="chat-font-size" className="text-sm font-medium text-txt-primary">
              {t('messageDisplay.fontSize.label')}
            </label>
            <span aria-hidden="true" className="text-xs text-txt-tertiary tabular-nums">
              {t('messageDisplay.fontSize.value', { size: chatFontSize })}
            </span>
          </div>
          <div className="flex items-center gap-3">
            <input id="chat-font-size" type="range" className="ui-range flex-1 min-w-0"
              min={CHAT_FONT_SIZE_MIN} max={CHAT_FONT_SIZE_MAX} step={1} value={chatFontSize}
              aria-valuetext={t('messageDisplay.fontSize.value', { size: chatFontSize })}
              onChange={event => setChatFontSize(Number(event.target.value))} />
            <button data-icon-motion="press" type="button" onClick={() => setChatFontSize(DEFAULT_CHAT_FONT_SIZE)}
              disabled={chatFontSize === DEFAULT_CHAT_FONT_SIZE}
              className="px-3 py-2 rounded-md bg-wash/5 hover:bg-wash/10 text-sm text-txt-primary disabled:opacity-50 shrink-0">
              {t('messageDisplay.fontSize.reset')}
            </button>
          </div>
        </div>
        <MessagePreview />
      </div>
    </div>
  );
}
