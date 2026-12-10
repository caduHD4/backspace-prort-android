import { useEffect, useState } from 'react';
import { create } from 'zustand';
import { useSpaceStore } from '../stores/spaceStore';
import { hasPermissionBit, PermissionBits } from '../utils/permissions';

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

/** Whole seconds left of a cooldown ending at `until`, or 0. */
export function remainingSeconds(until: number | undefined, now: number): number {
  if (until === undefined) return 0;
  const ms = until - now;
  return ms > 0 ? Math.ceil(ms / 1000) : 0;
}

export interface SlowmodeView {
  /** The channel's slowmode in seconds; 0 when off, in a DM, or on an older server. */
  seconds: number;
  /** Whether the viewer is held to it: on, and without MANAGE_MESSAGES or MANAGE_CHANNELS. */
  applies: boolean;
  /** Seconds this tab must still wait before sending, ticking down once a second. */
  remaining: number;
}

/**
 * The composer's view of a channel's slowmode. The server is the authority
 * (it refuses early sends with `slowmode_active` and a `retryAfter`); this
 * only lets the composer say so before the member tries.
 */
export function useSlowmode(channelId: string): SlowmodeView {
  const seconds = useSpaceStore((s) => s.channels.find((c) => c.id === channelId)?.slowmodeSeconds ?? 0);
  const perms = useSpaceStore((s) => s.channelPermissions.get(channelId));
  const exempt = hasPermissionBit(perms, PermissionBits.MANAGE_MESSAGES) || hasPermissionBit(perms, PermissionBits.MANAGE_CHANNELS);
  const until = useSlowmodeCooldownStore((s) => s.until[channelId]);
  const [now, setNow] = useState(() => Date.now());

  const remaining = remainingSeconds(until, now);
  useEffect(() => {
    setNow(Date.now());
    if (until === undefined || until <= Date.now()) return;
    const timer = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [until]);

  const applies = seconds > 0 && !exempt;
  return { seconds, applies, remaining };
}
