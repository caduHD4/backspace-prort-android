import type { FederationProfileUpdatePayload } from '@backspace/shared';
import type { schema } from '../db/index.js';
import { appendMutationLog, isFederationRelayEnabled, queueOutboxEvent } from './federationOutbox.js';
import { getOurOrigin } from './federationAuth.js';

type UserRow = typeof schema.users.$inferSelect;

/**
 * The `profile_update` a native user's home relays to its peers: the durable
 * profile, the username (the handle receivers name their rows after) and the
 * version (`profileUpdatedAt`) receivers compare, so an older snapshot never
 * replaces a newer one (federation.md, "Profile sync").
 */
export function buildProfileUpdatePayload(user: UserRow): FederationProfileUpdatePayload {
  const origin = getOurOrigin();
  const asset = (value: string | null): string | null =>
    value && !value.startsWith('http') ? `${origin}/api/uploads/${value}` : value;
  return {
    homeUserId: user.id,
    homeInstance: origin,
    profileUpdatedAt: user.profileUpdatedAt ?? Date.now(),
    username: user.username,
    displayName: user.displayName,
    avatar: asset(user.avatar),
    banner: asset(user.banner),
    accentColor: user.accentColor,
    avatarFrame: user.avatarFrame,
    avatarColor: user.avatarColor,
    bio: user.bio,
  };
}

/**
 * Logs the user's profile and queues it to every peer. A native user only:
 * a replicated row's profile belongs to its home. The queue is keyed by user
 * (`profile:<id>`), so a newer snapshot replaces one still waiting.
 */
export function queueProfileRelay(user: UserRow): void {
  if (user.homeInstance || !isFederationRelayEnabled()) return;
  const body = JSON.stringify({ profileUpdate: buildProfileUpdatePayload(user) });
  appendMutationLog(user.id, user.id, 'profile_update', body, 'profile');
  queueOutboxEvent(
    user.id,   // entityId: the user (queue `profile:<id>`)
    user.id,   // contextId: user-scoped
    'profile_update',
    body,
    undefined, // targetPeerOrigins: every active and unreachable peer
    'profile', // contextType
  );
}
