# Keyboard shortcuts

The fixed, app-level shortcuts of the desktop web layout, and where they live.
The configurable voice keybinds (mute, deafen, push to talk, ...) are a
separate system: `stores/keybindStore.ts` and `hooks/useKeybinds.ts`, with
global capture in the desktop app (see desktop.md). Nothing here can collide
with them: they are recorded key combinations, these use Ctrl/Cmd+K, Ctrl/Cmd+/
and Alt(+Shift)+Arrow, which the handler matches only as exact modifier sets.

## Shortcuts

| Keys | Action |
|------|--------|
| Ctrl/Cmd+K | Quick switcher (toggle) |
| Ctrl/Cmd+/ | Keyboard shortcuts dialog (toggle). Also "View all shortcuts" in Settings, Keybinds |
| Alt+Up / Alt+Down | Previous / next text channel of the open space, or previous / next DM while the DMs are open |
| Alt+Shift+Up / Alt+Shift+Down | Previous / next conversation with unread messages |

Rules:
- Ctrl/Cmd+K and Ctrl/Cmd+/ work wherever the focus is. Alt+Arrow does not fire
  in inputs, textareas or contenteditable elements, except in the message
  composer (`data-composer="message"`) while it is empty.
- Channel order is the visible sidebar order: uncategorized channels, then
  categories by position; channels the user cannot view, voice channels and
  channels of collapsed categories (read from the sidebar's localStorage record,
  `collapsedCategoriesKey`) are skipped. Both ends wrap.
- Unread navigation walks the open context first (open space or the DM list),
  then falls back to every space of every reachable instance, then DMs.
- Nothing fires while a modal or dialog is open (`activeModal`, image preview,
  or any `[role="dialog"][aria-modal="true"]`), except toggling the dialog that
  is already open.
- Nothing fires on the mobile layout (`uiStore.isMobile`). The quick switcher
  is mounted only in the desktop layout; the shortcuts dialog is mounted in both
  so the Keybinds settings button works on mobile.
- Cmd replaces Ctrl on macOS (`isMacPlatform()` / `isElectronMac()`).

## Quick switcher

Matches text and voice channels of every space the user is in (with the space
name), DM conversations (title and every participant), and spaces, from
`spaceStore.spaceChannelIndex`, `dmChannels` and `spaces`. Scores come from
`fuzzyScore` (substring beats subsequence; prefix and word boundaries beat
mid-word). A leading `#`, `!`, `@` or `*` limits the list to text channels,
voice channels, DMs or spaces. An empty query lists unread conversations, then
the channel last open in each space (`uiStore.lastChannelPerSpace`), then DMs.

Navigation uses the sidebar's routes (`/channels/<spaceId>/<channelId>`,
`/channels/@me/<dmId>`, `/channels/<spaceId>`); ids are per owning instance, and
`AppLayout`'s route effect resolves the origin. A space or channel of a
disconnected or errored instance is refused with the same "Reconnecting"
toast the space sidebar shows. Opening a voice channel navigates to it; it does
not join the call (the sidebar click does).

## Where the code is

- Handler: `hooks/useAppShortcuts.ts`, one `keydown` listener on `window`,
  registered once in `components/layout/AppLayout.tsx`.
- Pure helpers (unit tested): `utils/appShortcuts.ts` (classification and focus
  rules), `utils/channelNavigation.ts` (`nextChannelId`, `nextUnreadId`,
  `visibleTextChannelOrder`), `utils/fuzzyMatch.ts`, `utils/quickSwitcherItems.ts`,
  `utils/conversationRoutes.ts` (routes, unreachable origins, global order),
  `utils/shortcutCatalog.ts` (what the help dialog lists).
- UI: `components/modals/QuickSwitcher.tsx`, `components/modals/ShortcutsHelpModal.tsx`;
  `uiStore` modal types `quickSwitcher` and `shortcuts`.
- Strings: `search:switcher.*`, `settings:shortcuts.*`, `settings:keybinds.viewAll`.

Existing Escape behaviours the help dialog lists are unchanged: dialogs, menus
and pickers close (`useDialogLayer`, per-component handlers), and Escape cancels
editing a message; Up in an empty composer edits the last own message.

## Known limits

- Voice channels are not part of Alt+Arrow or unread navigation.
- No mention indicator in the switcher: no store holds mention counts, so only
  the unread dot or count is shown.
