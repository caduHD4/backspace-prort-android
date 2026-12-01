import { useCallback, useEffect, useRef } from 'react';
import { getActiveRoom } from './useLiveKit';
import { useVoiceStore } from '../stores/voiceStore';
import { startWhisper, stopWhisper } from '../utils/whisper';

/** How long the button must be held before it is a whisper and not a click. */
export const WHISPER_HOLD_MS = 250;

/**
 * Hold the left mouse button on a participant to whisper to them: while it is
 * held only they hear the microphone. Returns the handlers to spread on the
 * participant's element. A hold that became a whisper swallows the click that
 * follows the release, so it does not also open the profile.
 */
export function useWhisperHold(identity: string | undefined, enabled: boolean) {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const whispering = useRef(false);
  const swallowClick = useRef(false);
  const cleanup = useRef<(() => void) | null>(null);

  const end = useCallback(() => {
    if (timer.current !== null) { clearTimeout(timer.current); timer.current = null; }
    cleanup.current?.();
    cleanup.current = null;
    if (whispering.current) {
      whispering.current = false;
      swallowClick.current = true;
      stopWhisper(getActiveRoom());
    }
  }, []);

  useEffect(() => end, [end]);

  const onPointerDown = useCallback((event: React.PointerEvent) => {
    if (event.button !== 0 || !enabled || !identity) return;
    swallowClick.current = false;
    const release = (): void => end();
    window.addEventListener('pointerup', release);
    window.addEventListener('pointercancel', release);
    window.addEventListener('blur', release);
    cleanup.current = () => {
      window.removeEventListener('pointerup', release);
      window.removeEventListener('pointercancel', release);
      window.removeEventListener('blur', release);
    };
    timer.current = setTimeout(() => {
      timer.current = null;
      const room = getActiveRoom();
      if (!room || !startWhisper(room, identity)) return;
      whispering.current = true;
      const voice = useVoiceStore.getState();
      if (!voice.whisperIntroSeen) voice.openWhisperIntro();
    }, WHISPER_HOLD_MS);
  }, [enabled, identity, end]);

  const onClickCapture = useCallback((event: React.MouseEvent) => {
    if (!swallowClick.current) return;
    swallowClick.current = false;
    event.preventDefault();
    event.stopPropagation();
  }, []);

  return { onPointerDown, onClickCapture };
}
