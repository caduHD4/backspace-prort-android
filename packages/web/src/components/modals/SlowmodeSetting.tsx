import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SLOWMODE_OPTIONS_SECONDS, isSlowmodeSeconds, type SlowmodeSeconds } from '@backspace/shared/src/constants';
import { useFormatters } from '../../i18n/formatters';

interface SlowmodeSettingProps {
  /** The stored setting in seconds; a channel from an older server has none, which is off. */
  value: number | undefined;
  /** Without it the stored setting is shown and cannot be changed. */
  canEdit: boolean;
  /**
   * Persists the choice. Rejects on failure: the caller shows the error and
   * the field goes back to the stored value.
   */
  onSave: (seconds: SlowmodeSeconds) => Promise<void>;
}

/**
 * The slowmode choice of a text channel's settings Overview: one of the
 * `SLOWMODE_OPTIONS_SECONDS` presets, saved as soon as it is picked. It
 * follows the stored value, so a change another moderator makes arrives
 * through `channel_updated`; while a save is in flight the field is disabled.
 */
export function SlowmodeSetting({ value, canEdit, onSave }: SlowmodeSettingProps) {
  const { t } = useTranslation('spaces');
  const { formatSpan } = useFormatters();
  const fieldId = useId();
  const [pending, setPending] = useState<SlowmodeSeconds | null>(null);

  const stored = value ?? 0;
  const selected = pending ?? stored;

  const choose = async (raw: string): Promise<void> => {
    const seconds = Number(raw);
    if (!canEdit || pending !== null || !isSlowmodeSeconds(seconds) || seconds === stored) return;
    setPending(seconds);
    try {
      await onSave(seconds);
    } catch {
      // The caller shows the error; the field returns to the stored value.
    } finally {
      setPending(null);
    }
  };

  return (
    <div>
      <label htmlFor={fieldId} className="block text-xs font-bold text-txt-secondary uppercase mb-2">
        {t('channel.settings.slowmode.label')}
      </label>
      <select
        id={fieldId}
        value={selected}
        disabled={!canEdit || pending !== null}
        onChange={(e) => { void choose(e.target.value); }}
        aria-describedby={`${fieldId}-hint`}
        className="ui-select w-full"
      >
        {SLOWMODE_OPTIONS_SECONDS.map((seconds) => (
          <option key={seconds} value={seconds}>
            {seconds === 0 ? t('channel.settings.slowmode.off') : formatSpan(seconds)}
          </option>
        ))}
      </select>
      <p id={`${fieldId}-hint`} className="text-xs text-txt-tertiary mt-2">{t('channel.settings.slowmode.hint')}</p>
    </div>
  );
}
