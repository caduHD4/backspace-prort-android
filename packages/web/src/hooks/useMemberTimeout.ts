import { useEffect, useRef, useState } from 'react';
import { isTimeoutActive } from '../utils/permissions';
import { getMyUserIdForOrigin } from '../stores/authStore';
import { useSpaceStore } from '../stores/spaceStore';

/** The longest delay `setTimeout` keeps; a longer one fires at once. A 28-day timeout is longer. */
const MAX_TIMER_DELAY_MS = 2_147_483_647;

/**
 * `until` while it is still in the future, else null. Re-renders when it
 * passes, and then calls `onExpire` once (permissions.md, "Member timeouts").
 */
export function useActiveTimeout(until: number | null | undefined, onExpire?: () => void): number | null {
  const [now, setNow] = useState(() => Date.now());
  const onExpireRef = useRef(onExpire);
  useEffect(() => {
    onExpireRef.current = onExpire;
  }, [onExpire]);

  useEffect(() => {
    if (typeof until !== 'number') return;
    const remaining = until - Date.now();
    if (remaining <= 0) {
      // A value that was already over when it arrived: refresh `now` so it
      // does not read as active against an older clock reading. Only while
      // `now` still reads it as active, so this settles after one update.
      if (now < until) setNow(Date.now());
      return;
    }
    const timer = setTimeout(() => {
      const current = Date.now();
      setNow(current);
      if (current >= until) onExpireRef.current?.();
    }, Math.min(remaining, MAX_TIMER_DELAY_MS));
    return () => clearTimeout(timer);
  }, [until, now]);

  return isTimeoutActive(until, now) ? until : null;
}

/**
 * When the viewer is timed out in the space a channel belongs to, the moment
 * it ends; null otherwise (a DM, another space than the loaded one, no
 * timeout). The member row is the viewer's on the space's own instance. When
 * it ends, the space detail is refetched quietly, so the permissions the
 * viewer has again arrive without waiting for the server's expiry broadcast.
 */
export function useOwnTimeoutInChannel(channelId: string): number | null {
  // Members are loaded for the current space only.
  const spaceId = useSpaceStore((s) => {
    const owner = s.channelToSpaceMap.get(channelId);
    return owner !== undefined && owner === s.currentSpaceId ? owner : null;
  });
  const until = useSpaceStore((s) => {
    if (!spaceId) return null;
    const space = s.spaces.find((item) => item.id === spaceId);
    if (!space) return null;
    const myId = getMyUserIdForOrigin(space._instanceOrigin);
    return s.members.find((m) => m.spaceId === spaceId && m.userId === myId)?.timedOutUntil ?? null;
  });
  return useActiveTimeout(until, () => {
    if (spaceId) void useSpaceStore.getState().loadSpaceDetail(spaceId, { quiet: true });
  });
}
