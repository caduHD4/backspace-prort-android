import { useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useDialogLayer } from '../../hooks/useDialogLayer';
import { useVoiceStore } from '../../stores/voiceStore';

/** Explains whispering the first time someone holds a participant to do it. */
export function WhisperIntroModal() {
  const { t } = useTranslation(['voice']);
  const isOpen = useVoiceStore((s) => s.whisperIntroOpen);
  const dialogRef = useRef<HTMLDivElement>(null);
  const close = (): void => useVoiceStore.getState().closeWhisperIntro(false);
  useDialogLayer(dialogRef, { open: isOpen, onClose: close, dismissible: true, label: t('voice:whisper.introTitle') });
  if (!isOpen) return null;

  return (
    <div ref={dialogRef} className="fixed inset-0 z-modal flex items-center justify-center animate-fade-in">
      <div className="absolute inset-0 bg-black/50" onClick={close} />
      <div className="glass-modal relative max-w-sm w-full mx-4 p-5 rounded-xl flex flex-col gap-3 animate-slide-up">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className="w-3 h-3 rounded-full ring-[3px] ring-orange-500" />
          <h2 className="text-lg font-bold text-txt-primary">{t('voice:whisper.introTitle')}</h2>
        </div>
        <p className="text-sm text-txt-secondary">{t('voice:whisper.introBody')}</p>
        <div className="flex gap-2 justify-end pt-1">
          <button type="button" data-icon-motion="press" className="ui-button ui-button-secondary transition-colors"
            onClick={() => useVoiceStore.getState().closeWhisperIntro(true)}>
            {t('voice:whisper.dontShowAgain')}
          </button>
          <button type="button" data-icon-motion="press" className="ui-button ui-button-primary transition-colors" onClick={close}>
            {t('voice:whisper.gotIt')}
          </button>
        </div>
      </div>
    </div>
  );
}
