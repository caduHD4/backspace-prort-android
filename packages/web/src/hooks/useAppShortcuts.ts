import { useEffect } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router-dom';
import { useUIStore } from '../stores/uiStore';
import { useSpaceStore } from '../stores/spaceStore';
import { useChatStore } from '../stores/chatStore';
import { useInstanceStore } from '../stores/instanceStore';
import { isElectronMac } from '../platform/platform';
import { isMacPlatform, matchAppShortcut, mayFireOnTarget, type AppShortcut } from '../utils/appShortcuts';
import {
  nextChannelId,
  nextUnreadId,
  readCollapsedCategories,
  visibleTextChannelOrder,
  type NavDirection,
} from '../utils/channelNavigation';
import { conversationRoute, globalConversationOrder } from '../utils/conversationRoutes';

/** A modal or dialog (settings, confirm, image preview) is on screen. */
function overlayOpen(): boolean {
  const ui = useUIStore.getState();
  return ui.activeModal !== null
    || ui.imagePreviewUrl !== null
    || document.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

/**
 * The conversations Alt+Up/Down walks, in the order the sidebar shows them:
 * the DM list while the DMs are open, otherwise the text channels of the open
 * space. Empty when the open space's channels have not loaded.
 */
function currentContextOrder(): string[] {
  const space = useSpaceStore.getState();
  if (useUIStore.getState().showDms) return space.dmChannels.map((dm) => dm.id);
  if (!space.currentSpaceId) return [];
  // `channels` is the open space's list; a stale list from the previous space
  // is the one AppLayout also guards against, so it is checked the same way.
  const first = space.channels[0];
  if (first && space.channelToSpaceMap.get(first.id) !== space.currentSpaceId) return [];
  return visibleTextChannelOrder(
    space.channels,
    space.categories,
    readCollapsedCategories(space.currentSpaceId),
    space.channelPermissions,
  );
}

function openConversation(navigate: NavigateFunction, id: string): void {
  const space = useSpaceStore.getState();
  const dmIds = new Set(space.dmChannels.map((dm) => dm.id));
  const route = conversationRoute(id, space.spaceChannelIndex, dmIds);
  if (route) navigate(route);
}

function stepChannel(navigate: NavigateFunction, direction: NavDirection): void {
  const target = nextChannelId(currentContextOrder(), useChatStore.getState().currentChannelId, direction);
  if (target) openConversation(navigate, target);
}

function stepUnread(navigate: NavigateFunction, direction: NavDirection): void {
  const currentId = useChatStore.getState().currentChannelId;
  const unread = useChatStore.getState().unreadChannels;
  const inContext = nextUnreadId(currentContextOrder(), currentId, direction, unread);
  if (inContext) {
    openConversation(navigate, inContext);
    return;
  }
  const space = useSpaceStore.getState();
  const everywhere = globalConversationOrder({
    spaces: space.spaces,
    index: space.spaceChannelIndex,
    permissions: space.channelPermissions,
    dmIds: space.dmChannels.map((dm) => dm.id),
    instances: useInstanceStore.getState().instances,
  });
  const target = nextUnreadId(everywhere, currentId, direction, unread);
  if (target) openConversation(navigate, target);
}

/**
 * The one app-level handler for the fixed keyboard shortcuts documented in
 * docs/systems/keyboard-shortcuts.md: Ctrl/Cmd+K (quick switcher), Ctrl/Cmd+/
 * (shortcut help), Alt+Up/Down (previous/next channel or DM) and
 * Alt+Shift+Up/Down (previous/next unread). Mounted once, in `AppLayout`.
 *
 * Classification and the focus rules are pure (`utils/appShortcuts.ts`,
 * `utils/channelNavigation.ts`); this only reads the stores at key time, so it
 * never re-renders. It does nothing on the mobile layout (a touch device has
 * no such keys, and the mobile shell has its own navigation). The configurable
 * voice keybinds are a different system (`hooks/useKeybinds.ts`) and none of
 * these combinations can be recorded for them as a plain key press.
 */
export function useAppShortcuts(): void {
  const navigate = useNavigate();

  useEffect(() => {
    const mac = isMacPlatform() || isElectronMac();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.defaultPrevented || event.isComposing) return;
      const shortcut: AppShortcut | null = matchAppShortcut(event, mac);
      if (!shortcut || !mayFireOnTarget(shortcut, event.target)) return;
      const ui = useUIStore.getState();
      if (ui.isMobile) return;

      switch (shortcut) {
        case 'quickSwitcher':
        case 'shortcutsHelp': {
          const modal = shortcut === 'quickSwitcher' ? 'quickSwitcher' : 'shortcuts';
          event.preventDefault();
          if (event.repeat) return;
          if (ui.activeModal === modal) ui.closeModal();
          else if (!overlayOpen()) ui.openModal(modal);
          return;
        }
        case 'channelPrevious':
        case 'channelNext':
        case 'unreadPrevious':
        case 'unreadNext': {
          if (overlayOpen()) return;
          event.preventDefault();
          const direction: NavDirection = shortcut === 'channelNext' || shortcut === 'unreadNext' ? 1 : -1;
          if (shortcut === 'channelPrevious' || shortcut === 'channelNext') stepChannel(navigate, direction);
          else stepUnread(navigate, direction);
          return;
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [navigate]);
}
