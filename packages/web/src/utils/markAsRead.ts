import i18n from '../i18n';
import { describeCodedError } from '../i18n/errors';
import { useChatStore } from '../stores/chatStore';
import { getApiForOrigin, getChannelOrigin, useSpaceStore } from '../stores/spaceStore';
import { useUIStore } from '../stores/uiStore';
import type { BulkAckResponse } from '@backspace/shared';

/**
 * Bulk "mark as read" (docs/systems/websocket.md, "Read state"). The request
 * goes to the instance that serves the channels: a space on a remote origin is
 * acked there, never on the home instance. The unread dots clear at once; the
 * server answers with one `channel_ack` per moved channel, which sets the real
 * pointers (and the counts), and a failed request puts the dots back.
 */

/** The unread channels of a space, matched on its origin so equal ids on two instances never mix. */
export function unreadChannelIdsOfSpace(spaceId: string, origin: string): string[] {
  const { channelToSpaceMap, channelOriginMap } = useSpaceStore.getState();
  const { unreadChannels } = useChatStore.getState();
  const ids: string[] = [];
  for (const channelId of unreadChannels) {
    if (channelToSpaceMap.get(channelId) !== spaceId) continue;
    if ((channelOriginMap.get(channelId) ?? '') !== origin) continue;
    ids.push(channelId);
  }
  return ids;
}

/** The unread open DMs, grouped by the origin that serves each. */
export function unreadDmIdsByOrigin(): Map<string, string[]> {
  const { unreadChannels } = useChatStore.getState();
  const byOrigin = new Map<string, string[]>();
  for (const dm of useSpaceStore.getState().dmChannels) {
    if (!unreadChannels.has(dm.id)) continue;
    const origin = getChannelOrigin(dm.id);
    const ids = byOrigin.get(origin);
    if (ids) ids.push(dm.id);
    else byOrigin.set(origin, [dm.id]);
  }
  return byOrigin;
}

/**
 * Clear `channelIds` optimistically, run `request`, reconcile with its answer.
 * On failure, a channel comes back as unread only if its read pointer did not
 * move meanwhile (an ack event may have landed before the error).
 */
async function ackOptimistically(channelIds: readonly string[], request: () => Promise<BulkAckResponse>): Promise<void> {
  if (channelIds.length === 0) return;
  const chat = useChatStore.getState();
  const pointersBefore = new Map(channelIds.map((id) => [id, chat.readStates.get(id)]));
  chat.setChannelsUnread(channelIds, false);
  try {
    const { acked } = await request();
    const { onChannelAck } = useChatStore.getState();
    for (const { channelId, messageId } of acked) onChannelAck(channelId, messageId);
  } catch (err) {
    const { readStates, setChannelsUnread } = useChatStore.getState();
    setChannelsUnread(channelIds.filter((id) => readStates.get(id) === pointersBefore.get(id)), true);
    useUIStore.getState().addToast(describeCodedError(err, i18n.t('spaces:markRead.failed')), 'warning', 3000);
  }
}

/** Mark every channel of a space as read on the instance that hosts it. */
export async function markSpaceAsRead(spaceId: string, origin: string): Promise<void> {
  await ackOptimistically(
    unreadChannelIdsOfSpace(spaceId, origin),
    () => getApiForOrigin(origin).readStates.ackSpace(spaceId),
  );
}

/** Mark every open DM as read, one request per instance that serves some of them. */
export async function markAllDmsAsRead(): Promise<void> {
  await Promise.all([...unreadDmIdsByOrigin()].map(([origin, ids]) => ackOptimistically(
    ids,
    () => getApiForOrigin(origin).readStates.ackAllDms(),
  )));
}
