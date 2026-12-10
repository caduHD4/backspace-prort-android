/**
 * Classification of the app-level keyboard shortcuts (quick switcher, shortcut
 * help, channel navigation). Pure: the handler in `hooks/useAppShortcuts.ts`
 * feeds it events and decides what to do. The configurable voice keybinds are
 * a separate system (`stores/keybindStore.ts`, `hooks/useKeybinds.ts`) and are
 * never matched here: those are bound to full key combinations the user
 * records, these are fixed.
 */

export type AppShortcut =
  | 'quickSwitcher'
  | 'shortcutsHelp'
  | 'channelPrevious'
  | 'channelNext'
  | 'unreadPrevious'
  | 'unreadNext';

/** The parts of a keyboard event the classifier reads. */
export interface ShortcutKeyEvent {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}

/** Whether the platform's primary modifier is Cmd (macOS) rather than Ctrl. */
export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const platform = navigator.platform || navigator.userAgent || '';
  return /Mac|iPhone|iPad/i.test(platform);
}

/** The shortcut `event` is, or null. `mac` selects Cmd over Ctrl as the primary modifier. */
export function matchAppShortcut(event: ShortcutKeyEvent, mac: boolean): AppShortcut | null {
  const primary = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;

  if (primary && !event.altKey) {
    if (key === 'k' && !event.shiftKey) return 'quickSwitcher';
    // `/` needs Shift on some layouts, so Shift is not part of the match.
    if (key === '/') return 'shortcutsHelp';
    return null;
  }

  if (event.altKey && !event.ctrlKey && !event.metaKey) {
    if (key === 'ArrowUp') return event.shiftKey ? 'unreadPrevious' : 'channelPrevious';
    if (key === 'ArrowDown') return event.shiftKey ? 'unreadNext' : 'channelNext';
  }
  return null;
}

/** Marker the message composer's textarea carries, read by `isEmptyComposer`. */
export const COMPOSER_ATTRIBUTE = 'data-composer';

/** Whether `target` takes typed text: an input, a textarea or a contenteditable. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target instanceof HTMLInputElement
    || target instanceof HTMLTextAreaElement
    || target instanceof HTMLSelectElement
    || target.isContentEditable;
}

/** Whether `target` is the message composer with nothing typed in it. */
export function isEmptyComposer(target: EventTarget | null): boolean {
  return target instanceof HTMLTextAreaElement
    && target.hasAttribute(COMPOSER_ATTRIBUTE)
    && target.value.length === 0;
}

/**
 * Whether `shortcut` may fire with the keyboard focus on `target`. The
 * modifier shortcuts (switcher, help) work from anywhere. Channel navigation
 * would otherwise take the arrow keys away from text editing, so it fires
 * only outside editable elements, and in the message composer while it is
 * empty (there is no caret movement to lose).
 */
export function mayFireOnTarget(shortcut: AppShortcut, target: EventTarget | null): boolean {
  if (shortcut === 'quickSwitcher' || shortcut === 'shortcutsHelp') return true;
  if (!isEditableTarget(target)) return true;
  return isEmptyComposer(target);
}
