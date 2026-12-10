/**
 * The fixed shortcuts the help dialog lists. The dialog (`ShortcutsHelpModal`)
 * turns each key token into a label for the platform; the configurable voice
 * keybinds are not here, they come from `keybindStore`.
 */

/** `mod` is Ctrl, or Cmd on macOS; `alt` is Alt, or Option on macOS. */
export type KeyToken = 'mod' | 'alt' | 'shift' | 'esc' | 'up' | 'down' | 'K' | '/';

export type NavigationShortcutId =
  | 'quickSwitcher'
  | 'shortcutsHelp'
  | 'channelPrevious'
  | 'channelNext'
  | 'unreadPrevious'
  | 'unreadNext';

export type MessageShortcutId = 'editLast' | 'closePopup' | 'cancelEdit';

export interface ShortcutEntry<Id extends string> {
  id: Id;
  keys: readonly KeyToken[];
}

export const NAVIGATION_SHORTCUTS: ReadonlyArray<ShortcutEntry<NavigationShortcutId>> = [
  { id: 'quickSwitcher', keys: ['mod', 'K'] },
  { id: 'shortcutsHelp', keys: ['mod', '/'] },
  { id: 'channelPrevious', keys: ['alt', 'up'] },
  { id: 'channelNext', keys: ['alt', 'down'] },
  { id: 'unreadPrevious', keys: ['alt', 'shift', 'up'] },
  { id: 'unreadNext', keys: ['alt', 'shift', 'down'] },
];

/** Behaviours that already existed: the message composer's and the dialogs' own keys. */
export const MESSAGE_SHORTCUTS: ReadonlyArray<ShortcutEntry<MessageShortcutId>> = [
  { id: 'editLast', keys: ['up'] },
  { id: 'closePopup', keys: ['esc'] },
  { id: 'cancelEdit', keys: ['esc'] },
];
