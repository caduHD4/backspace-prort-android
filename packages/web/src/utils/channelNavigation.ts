import type { Channel, ChannelCategory } from '@backspace/shared';
import { hasPermissionBit, PermissionBits } from './permissions';

/**
 * Pure helpers behind the channel-navigation shortcuts (Alt+Up/Down and
 * Alt+Shift+Up/Down): the order the sidebar shows, and the neighbour of the
 * open conversation in that order. Nothing here touches a store or the DOM,
 * apart from reading the sidebar's collapsed-category record.
 */

export type NavDirection = 1 | -1;

/** localStorage key the channel sidebar keeps a space's collapsed categories under. */
export function collapsedCategoriesKey(spaceId: string | null): string {
  return `backspace:collapsed-categories:${spaceId}`;
}

/** The category ids the user collapsed in `spaceId`; empty when none or unreadable. */
export function readCollapsedCategories(spaceId: string | null): Set<string> {
  try {
    const stored = localStorage.getItem(collapsedCategoriesKey(spaceId));
    if (!stored) return new Set();
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? new Set(parsed.filter((id): id is string => typeof id === 'string')) : new Set();
  } catch {
    return new Set();
  }
}

/**
 * The text channels of one space in the order the sidebar lists them:
 * uncategorized channels first, then each category by position with its
 * channels by position. Channels the user cannot view and channels inside a
 * collapsed category are left out, as they are not on screen. Voice channels
 * are not part of the walk: moving onto one would not open a conversation.
 */
export function visibleTextChannelOrder(
  channels: readonly Channel[],
  categories: readonly ChannelCategory[],
  collapsed: ReadonlySet<string>,
  permissions: ReadonlyMap<string, string>,
): string[] {
  const viewable = channels.filter(
    (ch) => ch.type !== 'voice' && hasPermissionBit(permissions.get(ch.id), PermissionBits.VIEW_CHANNEL),
  );
  const byPosition = (a: Channel, b: Channel) => a.position - b.position;
  const order: string[] = viewable.filter((ch) => !ch.categoryId).sort(byPosition).map((ch) => ch.id);
  for (const category of [...categories].sort((a, b) => a.position - b.position)) {
    if (collapsed.has(category.id)) continue;
    for (const ch of viewable.filter((c) => c.categoryId === category.id).sort(byPosition)) order.push(ch.id);
  }
  return order;
}

/**
 * The id next to `currentId` in `order`, wrapping at both ends. When
 * `currentId` is not in the list (a voice channel, a collapsed category, no
 * channel open) the walk starts at its first item going down and at its last
 * going up. Null when the list is empty or holds only the current item.
 */
export function nextChannelId(order: readonly string[], currentId: string | null, direction: NavDirection): string | null {
  if (order.length === 0) return null;
  const at = currentId === null ? -1 : order.indexOf(currentId);
  if (at === -1) return direction === 1 ? order[0]! : order[order.length - 1]!;
  if (order.length === 1) return null;
  return order[(at + direction + order.length) % order.length]!;
}

/**
 * The nearest id with unread messages from `currentId` in `direction`,
 * wrapping at the ends and never returning `currentId` itself. Null when
 * nothing else is unread.
 */
export function nextUnreadId(
  order: readonly string[],
  currentId: string | null,
  direction: NavDirection,
  unread: ReadonlySet<string>,
): string | null {
  if (order.length === 0) return null;
  const at = currentId === null ? -1 : order.indexOf(currentId);
  for (let step = 1; step <= order.length; step++) {
    const index = at === -1
      ? (direction === 1 ? step - 1 : order.length - step)
      : (((at + direction * step) % order.length) + order.length) % order.length;
    const id = order[index]!;
    if (id !== currentId && unread.has(id)) return id;
  }
  return null;
}
