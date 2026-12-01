/**
 * The whisper signal: the one person a whisper is for is told it started and
 * stopped, over a LiveKit data message addressed to them alone. The audio
 * itself never travels in it; it is held back by track permissions
 * (utils/whisper.ts).
 */
export const WHISPER_TOPIC = 'backspace.whisper.v1';

export interface WhisperSignal {
  type: 'whisper';
  active: boolean;
}

export function encodeWhisperSignal(active: boolean): Uint8Array<ArrayBuffer> {
  const payload: WhisperSignal = { type: 'whisper', active };
  return Uint8Array.from(new TextEncoder().encode(JSON.stringify(payload)));
}

/** The signal a data payload carries, or null for anything else. */
export function parseWhisperSignal(payload: Uint8Array): WhisperSignal | null {
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(payload));
    if (typeof parsed !== 'object' || parsed === null) return null;
    const value = parsed as Record<string, unknown>;
    if (value.type !== 'whisper' || typeof value.active !== 'boolean') return null;
    return { type: 'whisper', active: value.active };
  } catch {
    return null;
  }
}
