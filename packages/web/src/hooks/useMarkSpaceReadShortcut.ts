import { useEffect } from 'react';
import { useSpaceStore } from '../stores/spaceStore';
import { useUIStore } from '../stores/uiStore';
import { markSpaceAsRead } from '../utils/markAsRead';

/**
 * Shift+Esc marks the open space as read, as in Discord. Mounted once, in
 * `AppLayout`. The key is left alone while a modal is open (Esc closes it) or
 * when another handler already took the event, and with no space open (the DM
 * list) nothing happens.
 */
export function useMarkSpaceReadShortcut(): void {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
      if (event.defaultPrevented || useUIStore.getState().activeModal) return;
      const { currentSpaceId, spaces } = useSpaceStore.getState();
      if (!currentSpaceId) return;
      const space = spaces.find((s) => s.id === currentSpaceId);
      if (!space) return;
      event.preventDefault();
      void markSpaceAsRead(currentSpaceId, space._instanceOrigin ?? '');
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);
}
