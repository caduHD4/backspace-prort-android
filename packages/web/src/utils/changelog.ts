/**
 * What shipped in each release, as the in-app "What's new" dialog tells it.
 *
 * The data lives in the app, not on GitHub: the dialog opens right after an
 * update and must work offline and on an instance nobody lets reach github.com
 * (see docs/systems/project-hub.md). An entry names its items by id; the text
 * is `project:whatsNewModal.items.<id>.title` / `.body` in every language, so
 * adding a release is one entry here plus those strings.
 *
 * Newest first. Only releases with something a user can see belong here.
 */
/** Every item id a changelog entry can list; each has a title and body in `project:whatsNewModal.items`. */
export type ChangelogItemId =
  | 'avatarFrames' | 'blueGirlRedGirl' | 'whisper'
  | 'frameShop' | 'aboutMe' | 'streamPeek' | 'activeNowStreams' | 'quickRoles' | 'streamsOnly' | 'tidyLists'
  | 'quickDm' | 'sendDm' | 'lighterFrames' | 'lighterStreams' | 'startWithPc'
  | 'shareAudioFix' | 'cleanerStreamAudio' | 'louderStreams'
  | 'passwordRecovery' | 'polls' | 'pinnedMessages' | 'quickSwitcher' | 'blocks' | 'moderation' | 'accountControl'
  | 'echoFix' | 'textVoiceMic';

/**
 * A screenshot shown under an item's text, served from `public/` (so bundled
 * with the app, like the text). Optional: an item without one is text only.
 * Keep them small WebP files, about 900 px wide.
 */
export const CHANGELOG_ITEM_IMAGES: Partial<Record<ChangelogItemId, string>> = {
  frameShop: '/changelog/1.22.0/frame-shop.webp',
  aboutMe: '/changelog/1.22.0/about-me.webp',
  streamPeek: '/changelog/1.22.0/stream-hover.webp',
  activeNowStreams: '/changelog/1.22.0/active-now-streams.webp',
  quickRoles: '/changelog/1.22.0/roles-menu.webp',
  streamsOnly: '/changelog/1.22.0/streams-only.webp',
  quickDm: '/changelog/1.23.0/quick-dm.webp',
  sendDm: '/changelog/1.23.0/send-dm-menu.webp',
};

export interface ChangelogEntry {
  version: string;
  /** Item ids, in the order they are listed. */
  items: readonly ChangelogItemId[];
}

export const CHANGELOG: readonly ChangelogEntry[] = [
  // A release with nothing new to tell (a fix) still gets an entry with no items,
  // so its version is known and the releases before it are still listed.
  { version: '1.25.0', items: ['echoFix', 'textVoiceMic'] },
  { version: '1.24.0', items: ['passwordRecovery', 'polls', 'pinnedMessages', 'quickSwitcher', 'blocks', 'moderation', 'accountControl'] },
  { version: '1.23.2', items: ['cleanerStreamAudio', 'louderStreams'] },
  { version: '1.23.1', items: ['shareAudioFix'] },
  { version: '1.23.0', items: ['quickDm', 'sendDm', 'lighterFrames', 'lighterStreams', 'startWithPc'] },
  { version: '1.22.0', items: ['frameShop', 'aboutMe', 'streamPeek', 'activeNowStreams', 'quickRoles', 'streamsOnly', 'tidyLists'] },
  { version: '1.21.2', items: [] },
  { version: '1.21.1', items: [] },
  { version: '1.21.0', items: ['avatarFrames', 'blueGirlRedGirl'] },
  { version: '1.20.0', items: ['whisper'] },
];

/** The most releases one dialog lists, so a long absence stays readable. */
export const MAX_CHANGELOG_ENTRIES = 3;

/**
 * The entries to tell a user who last saw `seenVersion` and now runs `version`.
 *
 * - The running version has no entry (a fork, a dev build): nothing.
 * - Entries with no items are skipped; if nothing is left, nothing is shown.
 * - The seen version is unknown or not older than the running one (first sight,
 *   a rollback, a fork's own numbering): only the running version's entry.
 * - Otherwise every release in between, newest first, up to
 *   `MAX_CHANGELOG_ENTRIES`.
 */
export function changelogToShow(
  seenVersion: string | null,
  version: string | null,
  entries: readonly ChangelogEntry[] = CHANGELOG,
): readonly ChangelogEntry[] {
  if (version === null) return [];
  const current = entries.findIndex((e) => e.version === version);
  if (current === -1) return [];
  const seen = seenVersion === null ? -1 : entries.findIndex((e) => e.version === seenVersion);
  const range = seen === -1 || seen <= current
    ? entries.slice(current, current + 1)
    : entries.slice(current, Math.min(seen, current + MAX_CHANGELOG_ENTRIES));
  return range.filter((e) => e.items.length > 0);
}
