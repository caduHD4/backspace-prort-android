import type { AvatarColor, InvitePreview, SpaceVisibility } from '@backspace/shared';
import { eq } from 'drizzle-orm';
import { getDb, schema } from '../db/index.js';
import { safeFetch } from './ssrf.js';
import { findSpaceInvite, spaceInviteUnusable, type SpaceInviteUnusable } from './spaceInvites.js';

export interface SpaceInviteSnapshot {
  spaceId: string;
  spaceName: string;
  description: string | null;
  icon: string | null;
  avatarColor: AvatarColor | null;
  memberCount: number;
  instanceName: string;
}

export type LocalInvitePreviewResult =
  | { ok: true; preview: InvitePreview }
  | { ok: false; code: SpaceInviteUnusable };

/**
 * The invite preview for a code on this instance. This is what
 * `GET /api/spaces/invite/:code/preview` answers: the snapshot fields plus
 * the space's current visibility and the link's limits, read on every call
 * so a link follows the space's visibility at the time it is opened. A code
 * that admits no one is not previewed: unknown or revoked answers
 * `invite_not_found`, expired `invite_expired`, used up `invite_max_uses`.
 */
export function getLocalInvitePreview(inviteCode: string): LocalInvitePreviewResult {
  const db = getDb();
  const invite = findSpaceInvite(inviteCode);
  if (!invite) return { ok: false, code: 'invite_not_found' };
  const unusable = spaceInviteUnusable(invite, Date.now());
  if (unusable) return { ok: false, code: unusable };
  const space = db.select().from(schema.spaces)
    .where(eq(schema.spaces.id, invite.spaceId)).get();
  if (!space) return { ok: false, code: 'invite_not_found' };

  const memberCount = db.select().from(schema.spaceMembers)
    .where(eq(schema.spaceMembers.spaceId, space.id)).all().length;

  const settings = db.select().from(schema.instanceSettings)
    .where(eq(schema.instanceSettings.id, 1)).get();
  const instanceName = settings?.instanceName ?? 'Backspace';

  return {
    ok: true,
    preview: {
      spaceId: space.id,
      spaceName: space.name,
      description: space.description ?? null,
      icon: space.icon ?? null,
      avatarColor: (space.avatarColor as AvatarColor | null) ?? null,
      memberCount,
      instanceName,
      visibility: (space.visibility ?? 'private') as SpaceVisibility,
      expiresAt: invite.expiresAt,
      maxUses: invite.maxUses,
      uses: invite.uses,
    },
  };
}

/**
 * Build a local invite snapshot directly from the DB. Used when the space
 * lives on this instance — avoids an HTTP roundtrip through our own domain
 * (which fails inside Docker due to NAT loopback) and is faster anyway.
 *
 * Returns the same shape as `fetchSpaceInviteSnapshot` so callers don't
 * branch downstream of the snapshot lookup.
 */
export function getLocalInviteSnapshot(inviteCode: string): SpaceInviteSnapshot | null {
  const result = getLocalInvitePreview(inviteCode);
  if (!result.ok) return null;
  const { preview } = result;
  return {
    spaceId: preview.spaceId,
    spaceName: preview.spaceName,
    description: preview.description,
    icon: preview.icon,
    avatarColor: preview.avatarColor,
    memberCount: preview.memberCount,
    instanceName: preview.instanceName,
  };
}

/**
 * Fetch a space invite preview from a (possibly remote) instance.
 * Returns null on 4xx, network error, or timeout — caller should treat as
 * "invite no longer valid".
 *
 * Uses a 5s default timeout so a slow/unreachable Z does not stall the
 * caller-instance request.
 */
export async function fetchSpaceInviteSnapshot(
  spaceInstanceOrigin: string,
  inviteCode: string,
  timeoutMs = 5000,
): Promise<SpaceInviteSnapshot | null> {
  const url = `${spaceInstanceOrigin}/api/spaces/invite/${encodeURIComponent(inviteCode)}/preview`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await safeFetch(url, { signal: controller.signal });
    if (!res.ok) return null;
    const data = await res.json() as Partial<SpaceInviteSnapshot>;
    if (typeof data?.spaceId !== 'string' || typeof data?.spaceName !== 'string') return null;
    return {
      spaceId: data.spaceId,
      spaceName: data.spaceName,
      description: data.description ?? null,
      icon: data.icon ?? null,
      avatarColor: data.avatarColor ?? null,
      memberCount: typeof data.memberCount === 'number' ? data.memberCount : 0,
      instanceName: data.instanceName ?? 'Backspace',
    };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
