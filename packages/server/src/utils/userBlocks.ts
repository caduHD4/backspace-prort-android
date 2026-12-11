import { and, eq, isNull, or, sql } from 'drizzle-orm';
import { isDmPolicy, isFriendRequestPolicy, type DmPolicy, type FriendRequestPolicy } from '@backspace/shared';
import type { ErrorCode } from '@backspace/shared/src/errors';
import { getDb, schema } from '../db/index.js';
import { getOurOrigin } from './federationAuth.js';
import { mayBeOneOnOneRow, oneOnOneKey } from './dmConversation.js';
import { extractDomain, isOwnDomain, relayActorOfUser } from '../routes/federation/identity.js';

/**
 * Blocks and the two privacy settings (`dm_policy`, `friend_request_policy`):
 * every rule about who may reach whom, in one place. See docs/systems/social.md,
 * "Blocking & privacy".
 *
 * Identity. A block names a person, not a row: rows are local to an instance,
 * and one person can have several here (a native account and the stub another
 * instance's relay minted for it, or a stub deleted and minted again). The
 * blocked side is stored as the federated identity `relayActorOfUser` gives a
 * row, with the instance reduced to its bare lowercased hostname
 * (`identityHostOf`), the way `sameRelayActor` compares identities. Every
 * check recomputes the identity of the row it is given, so every row of the
 * person is blocked.
 *
 * Where the rules run. On the instance that holds the account whose rule it
 * is: its blocks and settings live there, and DMs and friend requests from
 * other instances reach it through the relay, whose inbound handlers ask the
 * same functions (`events/friends.ts`, `events/dmMessages.ts`).
 */

type Db = ReturnType<typeof getDb>;
type UserRow = typeof schema.users.$inferSelect;
type IdentityRow = Pick<UserRow, 'id' | 'homeUserId' | 'homeInstance'>;

/** A blocked person: their id on their home instance and that instance's bare hostname. */
export interface BlockIdentity {
  homeUserId: string;
  homeInstance: string;
}

/**
 * The bare lowercased hostname that names an instance in a block. Any of this
 * instance's own names (its origin's host or its `DOMAIN`, `isOwnDomain`) is
 * written as its origin's host, so a local user has one spelling whichever
 * name a row or a peer used.
 */
export function identityHostOf(homeInstance: string): string {
  const domain = extractDomain(homeInstance).toLowerCase();
  if (!domain) return '';
  return isOwnDomain(domain) ? extractDomain(getOurOrigin()).toLowerCase() : domain;
}

/**
 * The identity a block of `row` is stored under, or null when the row names
 * none (a legacy stub without a `homeUserId`, which cannot be blocked).
 */
export function blockIdentityOf(row: IdentityRow): BlockIdentity | null {
  const actor = relayActorOfUser(row);
  if (!actor) return null;
  const homeInstance = identityHostOf(actor.homeInstance);
  if (!homeInstance) return null;
  return { homeUserId: actor.homeUserId, homeInstance };
}

/** Whether two block identities are the same person. */
export function sameBlockIdentity(a: BlockIdentity, b: BlockIdentity): boolean {
  return a.homeUserId === b.homeUserId && a.homeInstance === b.homeInstance;
}

/** Whether the account `blockerId` has blocked the person `row` is a row of. */
export function hasBlocked(db: Db, blockerId: string, row: IdentityRow): boolean {
  const identity = blockIdentityOf(row);
  if (!identity) return false;
  const hit = db.select({ id: schema.userBlocks.id })
    .from(schema.userBlocks)
    .where(and(
      eq(schema.userBlocks.blockerId, blockerId),
      eq(schema.userBlocks.blockedHomeUserId, identity.homeUserId),
      eq(schema.userBlocks.blockedHomeInstance, identity.homeInstance),
    ))
    .get();
  return hit !== undefined;
}

/**
 * Whether either of two rows blocked the other: `'first'` when `a` blocked
 * `b`, `'second'` when `b` blocked `a`, null when neither did. `a`'s own
 * block is reported first: it is the one `a` can lift.
 */
export function blockBetween(db: Db, a: IdentityRow, b: IdentityRow): 'first' | 'second' | null {
  if (hasBlocked(db, a.id, b)) return 'first';
  if (hasBlocked(db, b.id, a)) return 'second';
  return null;
}

/**
 * Every live row on this instance that is the person `identity` names: a
 * native row whose own id it is (when the identity is homed here), and any
 * row carrying it as its home pair.
 */
export function localRowsOfIdentity(db: Db, identity: BlockIdentity): UserRow[] {
  const candidates = db.select()
    .from(schema.users)
    .where(and(
      eq(schema.users.isDeleted, 0),
      or(
        eq(schema.users.homeUserId, identity.homeUserId),
        and(eq(schema.users.id, identity.homeUserId), isNull(schema.users.homeInstance)),
      ),
    ))
    .all();
  return candidates.filter((row) => {
    const rowIdentity = blockIdentityOf(row);
    return rowIdentity !== null && sameBlockIdentity(rowIdentity, identity);
  });
}

/** Whether two rows of this instance are friends here. */
export function areFriends(db: Db, aId: string, bId: string): boolean {
  const row = db.select({ userId: schema.friends.userId })
    .from(schema.friends)
    .where(or(
      and(eq(schema.friends.userId, aId), eq(schema.friends.friendId, bId)),
      and(eq(schema.friends.userId, bId), eq(schema.friends.friendId, aId)),
    ))
    .get();
  return row !== undefined;
}

/**
 * Whether two rows of this instance are members of a common space here, the
 * same membership `GET /api/users/:id/mutuals` intersects. A space hosted on
 * another instance is not seen: its members are that instance's rows.
 */
export function shareASpace(db: Db, aId: string, bId: string): boolean {
  const row = db.select({ spaceId: schema.spaceMembers.spaceId })
    .from(schema.spaceMembers)
    .where(and(
      eq(schema.spaceMembers.userId, aId),
      sql`EXISTS (SELECT 1 FROM ${schema.spaceMembers} other WHERE other.space_id = ${schema.spaceMembers.spaceId} AND other.user_id = ${bId})`,
    ))
    .get();
  return row !== undefined;
}

/** The DM policy a row holds, `everyone` for a value this build does not know. */
export function dmPolicyOf(row: Pick<UserRow, 'dmPolicy'>): DmPolicy {
  return isDmPolicy(row.dmPolicy) ? row.dmPolicy : 'everyone';
}

/** The friend-request policy a row holds, `everyone` for a value this build does not know. */
export function friendRequestPolicyOf(row: Pick<UserRow, 'friendRequestPolicy'>): FriendRequestPolicy {
  return isFriendRequestPolicy(row.friendRequestPolicy) ? row.friendRequestPolicy : 'everyone';
}

/** Whether `userId` wrote any message in the DM conversation `dmChannelId`. */
function hasWrittenIn(db: Db, dmChannelId: string, userId: string): boolean {
  const row = db.select({ id: schema.dmMessages.id })
    .from(schema.dmMessages)
    .where(and(eq(schema.dmMessages.dmChannelId, dmChannelId), eq(schema.dmMessages.userId, userId)))
    .get();
  return row !== undefined;
}

/**
 * Why `sender` may not write to `recipient` in a 1-on-1, or null when they
 * may. `conversationId` is this instance's copy of their conversation, or
 * null when there is none yet.
 *
 * - `sender` blocked `recipient`: `user_blocked` (they can lift it).
 * - `recipient` blocked `sender`: `dm_not_allowed`.
 * - `recipient`'s DM policy does not admit `sender`: `dm_not_allowed`. The
 *   policy applies while the recipient has not written in the conversation:
 *   once they answered, it is a conversation they accepted, and a later
 *   change of policy does not cut it off.
 *
 * The two refusals the sender meets read the same, so a block is never told
 * apart from a policy.
 */
export function dmRefusal(db: Db, sender: UserRow, recipient: UserRow, conversationId: string | null): ErrorCode | null {
  const block = blockBetween(db, sender, recipient);
  if (block === 'first') return 'user_blocked';
  if (block === 'second') return 'dm_not_allowed';

  const policy = dmPolicyOf(recipient);
  if (policy === 'everyone') return null;
  if (conversationId && hasWrittenIn(db, conversationId, recipient.id)) return null;
  if (areFriends(db, sender.id, recipient.id)) return null;
  if (policy === 'friends_and_space_members' && shareASpace(db, sender.id, recipient.id)) return null;
  return 'dm_not_allowed';
}

/**
 * Why `sender` may not send `recipient` a friend request, or null when they
 * may: `user_blocked` when the sender blocked them, `friend_request_not_allowed`
 * when the recipient blocked the sender or their policy does not admit them.
 */
export function friendRequestRefusal(db: Db, sender: UserRow, recipient: UserRow): ErrorCode | null {
  const block = blockBetween(db, sender, recipient);
  if (block === 'first') return 'user_blocked';
  if (block === 'second') return 'friend_request_not_allowed';

  const policy = friendRequestPolicyOf(recipient);
  if (policy === 'nobody') return 'friend_request_not_allowed';
  if (policy === 'mutual_spaces' && !shareASpace(db, sender.id, recipient.id)) return 'friend_request_not_allowed';
  return null;
}

/**
 * The other member of a 1-on-1 conversation, seen from `userId`, or null when
 * `dmChannelId` is a group (an owner, or a group-shaped key) or has no other
 * member.
 */
export function oneOnOnePartner(db: Db, dmChannelId: string, userId: string): UserRow | null {
  const channel = db.select({ ownerId: schema.dmChannels.ownerId, federatedId: schema.dmChannels.federatedId })
    .from(schema.dmChannels)
    .where(eq(schema.dmChannels.id, dmChannelId))
    .get();
  if (!channel || !mayBeOneOnOneRow({ owner_id: channel.ownerId, federated_id: channel.federatedId })) return null;
  const partner = db.select({ user: schema.users })
    .from(schema.dmMembers)
    .innerJoin(schema.users, eq(schema.dmMembers.userId, schema.users.id))
    .where(and(eq(schema.dmMembers.dmChannelId, dmChannelId), sql`${schema.dmMembers.userId} != ${userId}`))
    .get();
  return partner?.user ?? null;
}

/**
 * This instance's copy of the 1-on-1 between `a` and `b`, by its key
 * (`oneOnOneKey`), or null when there is none yet. For the policy's "has the
 * recipient written" rule before a conversation is opened or relayed into.
 */
export function findOneOnOneId(db: Db, a: IdentityRow, b: IdentityRow): string | null {
  const row = db.select({ id: schema.dmChannels.id })
    .from(schema.dmChannels)
    .where(and(eq(schema.dmChannels.federatedId, oneOnOneKey(a, b)), isNull(schema.dmChannels.deletedAt)))
    .get();
  return row?.id ?? null;
}
