import type { ReactNode } from 'react';
import { useWhisperHold } from '../../hooks/useWhisperHold';

interface WhisperHoldAreaProps {
  /** LiveKit identity of the participant the row stands for; none while not in the call. */
  identity: string | undefined;
  enabled: boolean;
  children: ReactNode;
}

/**
 * Makes a voice-channel row whisper-able: holding the left button on it
 * whispers to that participant. It adds no box of its own (`display: contents`),
 * so the row keeps its layout, and the hold's trailing click is swallowed
 * before it reaches the row's own click handler.
 */
export function WhisperHoldArea({ identity, enabled, children }: WhisperHoldAreaProps) {
  const hold = useWhisperHold(identity, enabled);
  return (
    <div className="contents" onPointerDown={hold.onPointerDown} onClickCapture={hold.onClickCapture}>
      {children}
    </div>
  );
}
