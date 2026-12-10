import { useTranslation } from 'react-i18next';
import { REDUCED_MOTION_SETTINGS, useReducedMotionStore } from '../../../stores/reducedMotionStore';

export function ReducedMotionSection() {
  const { t } = useTranslation('settings');
  const setting = useReducedMotionStore(state => state.setting);
  const setSetting = useReducedMotionStore(state => state.setSetting);

  return (
    <div>
      <span id="reduced-motion-label" className="block text-ui-caption font-semibold text-txt-tertiary uppercase tracking-wider mb-1.5">
        {t('reducedMotion.label')}
      </span>
      <div className="settings-section">
        <p id="reduced-motion-description" className="text-xs text-txt-tertiary mb-3">{t('reducedMotion.description')}</p>
        <div role="radiogroup" aria-labelledby="reduced-motion-label" aria-describedby="reduced-motion-description"
          className="grid grid-cols-1 desktop:grid-cols-3 gap-3">
          {REDUCED_MOTION_SETTINGS.map(id => {
            const selected = setting === id;
            return (
              <button key={id} type="button" role="radio" aria-checked={selected} onClick={() => setSetting(id)}
                className={`text-left rounded-lg p-2.5 bg-wash/5 hover:bg-wash/10 transition-colors ring-2 ${selected ? 'ring-accent-primary' : 'ring-transparent'}`}>
                <span className="block text-sm font-medium text-txt-primary">{t(`reducedMotion.options.${id}.name`)}</span>
                <span className="block text-xs text-txt-tertiary">{t(`reducedMotion.options.${id}.description`)}</span>
              </button>
            );
          })}
        </div>
      </div>
    </div>
  );
}
