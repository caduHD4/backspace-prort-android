import type { DmChannel } from '@backspace/shared';
import { hasPermissionBit, PermissionBits } from './permissions';
import { rankFuzzy } from './fuzzyMatch';
import { spaceChannelRoute, dmRoute, spaceRoute, isOriginUnavailable } from './conversationRoutes';
import type { SpaceChannelIndex } from '../stores/spaceChannels';
import type { ConnectedInstance } from '../stores/instanceStore';

/**
 * What the quick switcher lists and how it filters it. Pure: the component
 * gathers the store state into `SwitcherSources`, this module builds and
 * ranks the items.
 */

export type SwitcherKind = 'text' | 'voice' | 'dm' | 'space';

export interface SwitcherItem {
  /** Unique across kinds; channel, DM and space ids never overlap but the kind is still part of it. */
  key: string;
  /** The space, channel or DM id the item opens. */
  id: string;
  kind: SwitcherKind;
  /** The channel, person, group or space name. */
  title: string;
  /** The space a channel belongs to, or the instance label of a space on another instance. */
  subtitle: string | null;
  route: string;
  /** The instance that issued the id ('' is home); a space of an unreachable one cannot be opened. */
  origin: string;
  unread: boolean;
  /** The unread count the owning instance reported; 0 when it sent none. */
  unreadCount: number;
  /** Strings the item can be found by, with a weight each. */
  searchTexts: ReadonlyArray<{ text: string; weight: number }>;
}

export interface SwitcherSources {
  spaces: ReadonlyArray<{ id: string; name: string; _instanceOrigin: string }>;
  spaceChannelIndex: SpaceChannelIndex;
  channelPermissions: ReadonlyMap<string, string>;
  dmChannels: readonly DmChannel[];
  /** The name a DM is shown under. */
  dmTitle: (dm: DmChannel) => string;
  /** Every person in a DM other than the viewer, by display name. */
  dmParticipants: (dm: DmChannel) => readonly string[];
  /** DM id → instance that issued it. */
  channelOriginMap: ReadonlyMap<string, string>;
  unreadChannels: ReadonlySet<string>;
  /** Origin → channel or DM id → unread count (`unreadCountStore`). */
  unreadCounts: Readonly<Record<string, Readonly<Record<string, number>>>>;
  /** The instance label shown under a remote space; null for home. */
  originLabel: (origin: string) => string | null;
}

function countFor(sources: SwitcherSources, origin: string, id: string): number {
  return sources.unreadCounts[origin]?.[id] ?? 0;
}

/** Every conversation and space the user can open, in sidebar-ish order: spaces, their channels, DMs. */
export function buildSwitcherItems(sources: SwitcherSources): SwitcherItem[] {
  const items: SwitcherItem[] = [];
  const spaceById = new Map(sources.spaces.map((space) => [space.id, space]));
  const unreadSpaces = new Set<string>();
  for (const id of sources.unreadChannels) {
    const entry = sources.spaceChannelIndex.get(id);
    if (entry) unreadSpaces.add(entry.spaceId);
  }

  for (const space of sources.spaces) {
    const label = sources.originLabel(space._instanceOrigin);
    items.push({
      key: `space:${space.id}`,
      id: space.id,
      kind: 'space',
      title: space.name,
      subtitle: label,
      route: spaceRoute(space.id),
      origin: space._instanceOrigin,
      unread: unreadSpaces.has(space.id),
      unreadCount: 0,
      searchTexts: [{ text: space.name, weight: 1 }],
    });
  }

  for (const [channelId, entry] of sources.spaceChannelIndex) {
    const space = spaceById.get(entry.spaceId);
    if (!space || !entry.name) continue;
    if (!hasPermissionBit(sources.channelPermissions.get(channelId), PermissionBits.VIEW_CHANNEL)) continue;
    const unread = entry.type !== 'voice' && sources.unreadChannels.has(channelId);
    items.push({
      key: `channel:${channelId}`,
      id: channelId,
      kind: entry.type === 'voice' ? 'voice' : 'text',
      title: entry.name,
      subtitle: space.name,
      route: spaceChannelRoute(entry.spaceId, channelId),
      origin: entry.origin,
      unread,
      unreadCount: unread ? countFor(sources, entry.origin, channelId) : 0,
      searchTexts: [
        { text: entry.name, weight: 1 },
        { text: `${space.name} ${entry.name}`, weight: 0.6 },
        { text: space.name, weight: 0.3 },
      ],
    });
  }

  for (const dm of sources.dmChannels) {
    const title = sources.dmTitle(dm);
    const participants = sources.dmParticipants(dm);
    // A 1-on-1 whose partner is gone has nobody to open; the DM list hides it too.
    if (!dm.ownerId && participants.length === 0) continue;
    const origin = sources.channelOriginMap.get(dm.id) ?? '';
    const unread = sources.unreadChannels.has(dm.id);
    items.push({
      key: `dm:${dm.id}`,
      id: dm.id,
      kind: 'dm',
      title,
      subtitle: dm.ownerId ? participants.join(', ') || null : null,
      route: dmRoute(dm.id),
      origin,
      unread,
      unreadCount: unread ? countFor(sources, origin, dm.id) : 0,
      searchTexts: [
        { text: title, weight: 1 },
        { text: participants.join(' '), weight: 0.8 },
        ...participants.map((name) => ({ text: name, weight: 0.8 })),
      ],
    });
  }
  return items;
}

/** The kinds a leading character restricts the list to, Discord style. */
const PREFIX_KINDS: Readonly<Record<string, SwitcherKind>> = {
  '#': 'text',
  '!': 'voice',
  '@': 'dm',
  '*': 'space',
};

/** Splits a query into the kind its first character selects (if any) and the rest. */
export function parseSwitcherQuery(raw: string): { kind: SwitcherKind | null; text: string } {
  const trimmed = raw.trimStart();
  const kind = PREFIX_KINDS[trimmed.charAt(0)];
  return kind ? { kind, text: trimmed.slice(1).trim() } : { kind: null, text: trimmed.trim() };
}

/** The items matching `rawQuery`, best match first. A restricted query with no text lists that kind. */
export function filterSwitcherItems(items: readonly SwitcherItem[], rawQuery: string): SwitcherItem[] {
  const { kind, text } = parseSwitcherQuery(rawQuery);
  const pool = kind ? items.filter((item) => item.kind === kind) : items;
  if (text.length === 0) return [...pool];
  return rankFuzzy(pool, text, (item) => item.searchTexts).map((ranked) => ranked.item);
}

export interface EmptyQueryInput {
  items: readonly SwitcherItem[];
  /** The channel last open in each space, newest visit state the client keeps (`uiStore.lastChannelPerSpace`). */
  lastChannelPerSpace: Readonly<Record<string, string>>;
  /** The open conversation, left out of the list: it is already on screen. */
  currentId: string | null;
  limit: number;
}

/**
 * What the switcher shows before anything is typed: conversations with unread
 * messages first, then the channel last open in each space, then the DMs in
 * the order the DM list has them (most recent first), up to `limit`.
 */
export function emptyQueryItems({ items, lastChannelPerSpace, currentId, limit }: EmptyQueryInput): SwitcherItem[] {
  const open = (item: SwitcherItem) => item.key !== `channel:${currentId}` && item.key !== `dm:${currentId}`;
  const conversations = items.filter((item) => item.kind !== 'space' && open(item));
  const picked: SwitcherItem[] = [];
  const seen = new Set<string>();
  const take = (item: SwitcherItem) => {
    if (seen.has(item.key) || picked.length >= limit) return;
    seen.add(item.key);
    picked.push(item);
  };

  conversations.filter((item) => item.unread && item.kind !== 'voice').forEach(take);
  for (const channelId of Object.values(lastChannelPerSpace)) {
    const item = conversations.find((candidate) => candidate.key === `channel:${channelId}`);
    if (item) take(item);
  }
  conversations.filter((item) => item.kind === 'dm').forEach(take);
  return picked;
}

/** Whether the item can be opened right now: a space or channel of a disconnected instance cannot. */
export function isItemAvailable(item: SwitcherItem, instances: readonly Pick<ConnectedInstance, 'origin' | 'status'>[]): boolean {
  return !isOriginUnavailable(item.origin, instances);
}
