import { hasPermissionBit, PermissionBits } from './permissions';
import type { SpaceChannelIndex } from '../stores/spaceChannels';
import type { ConnectedInstance } from '../stores/instanceStore';

/**
 * Where a conversation lives in the address bar, shared by the quick switcher
 * and the channel-navigation shortcuts. These are the same routes the sidebar
 * navigates to: `/channels/<spaceId>/<channelId>` for a space channel,
 * `/channels/@me/<dmId>` for a DM and `/channels/<spaceId>` for a space. The
 * ids are the ones the instance that owns the space issued, so a space of a
 * remote instance routes exactly like a home one; the route effect in
 * `AppLayout` resolves the origin from the id (`getChannelOrigin`).
 */

export function spaceRoute(spaceId: string): string {
  return `/channels/${spaceId}`;
}

export function spaceChannelRoute(spaceId: string, channelId: string): string {
  return `/channels/${spaceId}/${channelId}`;
}

export function dmRoute(dmId: string): string {
  return `/channels/@me/${dmId}`;
}

/**
 * The route of the conversation `id`: a space channel when the index holds it,
 * otherwise a DM. Null for a space-less id the caller did not say is a DM.
 */
export function conversationRoute(id: string, index: SpaceChannelIndex, dmIds: ReadonlySet<string>): string | null {
  const entry = index.get(id);
  if (entry) return spaceChannelRoute(entry.spaceId, id);
  return dmIds.has(id) ? dmRoute(id) : null;
}

/**
 * Whether the instance at `origin` cannot be reached right now. The space
 * sidebar refuses to open its spaces in that state and says it is
 * reconnecting; navigation from the keyboard follows the same rule. The home
 * instance (origin '') is never in this list.
 */
export function isOriginUnavailable(origin: string, instances: readonly Pick<ConnectedInstance, 'origin' | 'status'>[]): boolean {
  if (!origin) return false;
  return instances.some((inst) => inst.origin === origin && (inst.status === 'disconnected' || inst.status === 'error'));
}

export interface GlobalOrderInput {
  spaces: ReadonlyArray<{ id: string; _instanceOrigin: string }>;
  index: SpaceChannelIndex;
  permissions: ReadonlyMap<string, string>;
  dmIds: readonly string[];
  instances: readonly Pick<ConnectedInstance, 'origin' | 'status'>[];
}

/**
 * Every text conversation the user can open, in the order the sidebars list
 * the spaces, then the DMs: the walk the unread shortcuts fall back to when
 * the open space (or the DM list) has nothing unread. Spaces of an
 * unreachable instance are left out.
 */
export function globalConversationOrder({ spaces, index, permissions, dmIds, instances }: GlobalOrderInput): string[] {
  const bySpace = new Map<string, string[]>();
  for (const [channelId, entry] of index) {
    if (entry.type === 'voice') continue;
    if (!hasPermissionBit(permissions.get(channelId), PermissionBits.VIEW_CHANNEL)) continue;
    let list = bySpace.get(entry.spaceId);
    if (!list) { list = []; bySpace.set(entry.spaceId, list); }
    list.push(channelId);
  }
  const order: string[] = [];
  for (const space of spaces) {
    if (isOriginUnavailable(space._instanceOrigin, instances)) continue;
    order.push(...(bySpace.get(space.id) ?? []));
  }
  order.push(...dmIds);
  return order;
}
