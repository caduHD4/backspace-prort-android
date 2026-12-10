import { create } from 'zustand';

/**
 * When this tab may next send in each slowed channel (epoch ms). Session
 * only: the server counts from the member's latest message and refuses
 * anything sooner, so a fresh tab learns the rest from its first refusal.
 */
interface SlowmodeCooldownState {
  until: Record<string, number>;
  start: (channelId: string, seconds: number, now?: number) => void;
  clear: (channelId: string) => void;
}

export const useSlowmodeCooldownStore = create<SlowmodeCooldownState>((set) => ({
  until: {},
  start: (channelId, seconds, now = Date.now()) => set((s) => ({ until: { ...s.until, [channelId]: now + seconds * 1000 } })),
  clear: (channelId) => set((s) => {
    if (!(channelId in s.until)) return s;
    const rest = { ...s.until };
    delete rest[channelId];
    return { until: rest };
  }),
}));
