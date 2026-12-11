import { cropAnimatedBanner, isBannerCrop } from '../utils/cropAnimatedBanner.js';
import { MAX_OWNER_TITLE_LENGTH, normalizeOwnerTitle } from '@backspace/shared/src/constants.js';
import { updateSpaceMemberRoutes, roleGrantRefusal } from './spaceMemberUpdate.js';
import path from 'path';
import type { FastifyInstance } from 'fastify';
import { eq, and, inArray } from 'drizzle-orm';
import { getDb, getRawDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { markDirectoryDirty } from '../directory/state.js';
import { generateSnowflake } from '../utils/snowflake.js';
import { isMember, isSpaceOwner, isBanned, hasPermission, computePermissions, PermissionBits } from '../utils/permissions.js';
import { DEFAULT_EVERYONE_PERMISSIONS, ALL_PERMISSIONS, permissionsToString, stringToPermissions, parsePermissionString, roleBitsChangeRefusal, idsHiddenFromEveryone, rolePermissionsVersion, type HeldBitsRefusal } from '@backspace/shared/src/permissions.js';
import { connectionManager } from '../ws/handler.js';
import { deleteAttachmentFiles, deleteUploadFile, deleteAttachmentByFilename } from '../utils/fileCleanup.js';
import { resizeProfileImage } from '../utils/thumbnail.js';
import { config } from '../config.js';
import type {
  CreateSpaceRequest,
  UpdateSpaceRequest,
  JoinSpaceRequest,
  CreateSpaceInviteRequest,
  Space,
  Channel,
  ChannelCategory,
  MemberWithUser,
  SpaceWithChannelsAndMembers,
  Role,
} from '@backspace/shared';
import { AVATAR_COLORS } from '@backspace/shared';
import { sanitizeUser } from '../utils/sanitize.js';
import { memberTimeoutView } from '../utils/memberTimeout.js';
import { checkVoicePermissions } from '../ws/events.js';
import { getLocalInvitePreview } from '../utils/spaceInviteSnapshot.js';
import {
  consumeSpaceInviteUse,
  ensureDefaultSpaceInvite,
  findSpaceInvite,
  insertSpaceInvite,
  listActiveSpaceInvites,
  revokeSpaceInvite,
  spaceInviteUnusable,
  sweepFinishedSpaceInvites,
  toSpaceInvite,
} from '../utils/spaceInvites.js';
import {
  SPACE_INVITE_EXPIRY_OPTIONS_SECONDS,
  SPACE_INVITE_MAX_USES_OPTIONS,
  isSpaceInviteExpirySeconds,
  isSpaceInviteMaxUses,
} from '@backspace/shared/src/constants.js';
import { sendError } from '../utils/httpErrors';
import type { ErrorCode, ErrorDetails } from '@backspace/shared/src/errors';
import { canActOnMemberInSpace, canManageRoleInSpace, getHierarchyStanding } from '../utils/roleHierarchy.js';
import { canActOnMember, canManageRoleAt } from '@backspace/shared/src/permissions.js';
import { moveRoleToPosition, normalizeRolePositions, positionNextTo } from '../db/rolePositions.js';
import { rowToChannel } from '../utils/channelProjection.js';
import { memberRolesView, roleView, rolesForViewer, viewerReadsPermissionData } from '../utils/permissionDataView.js';
import { recordAudit, auditUserLabelById, changedFields } from '../utils/auditLog.js';

/** The space columns a `space_update` entry reports when they change. */
const SPACE_AUDIT_FIELDS = ['name', 'icon', 'banner', 'avatarColor', 'visibility', 'description', 'directoryListed', 'ownerTitle'] as const;

/** The role columns a `role_update` entry reports when they change. */
const ROLE_AUDIT_FIELDS = ['name', 'color', 'permissions'] as const;

function rowToSpace(row: typeof schema.spaces.$inferSelect): Space {
  return {
    id: row.id,
    name: row.name,
    icon: row.icon,
    banner: row.banner ?? null,
    avatarColor: (row.avatarColor as Space['avatarColor']) ?? null,
    ownerId: row.ownerId,
    ownerTitle: row.ownerTitle,
    inviteCode: row.inviteCode,
    visibility: (row.visibility ?? 'private') as Space['visibility'],
    directoryListed: row.directoryListed === 1,
    description: row.description ?? null,
    createdAt: row.createdAt,
  };
}

/**
 * The space columns the directory document serves (spec section 4). A change
 * to any of them on a listed space owes a ping.
 */
const DIRECTORY_SPACE_FIELDS = ['name', 'description', 'icon', 'banner', 'avatarColor', 'visibility'] as const;

/** Records a role being given to or taken from a member. */
function recordRoleGrantAudit(
  actorId: string,
  spaceId: string,
  memberId: string,
  roleId: string,
  action: 'member_role_add' | 'member_role_remove',
): void {
  const role = getDb().select({ name: schema.roles.name }).from(schema.roles)
    .where(eq(schema.roles.id, roleId)).get();
  recordAudit(getDb(), {
    spaceId, actorId, action,
    targetType: 'user', targetId: memberId, targetLabel: auditUserLabelById(memberId),
    details: { roleId, roleName: role?.name },
  });
}

/**
 * After a change to the space's roles, to a member's roles or to its owner
 * (the owner holds every permission): every connected member is told with
 * `space_access_changed` (docs/systems/websocket.md) and refetches the
 * space's detail, which carries their permissions, the channels they can
 * see, the roles and the member list. `affectedUserIds` are the
 * members whose own permissions may have changed; each is also sent the voice
 * state they can see now (`announceSpaceAccessChange`). Voice permissions are
 * re-checked here too, since a role can carry SPEAK or STREAM.
 */
function announceAccessChange(spaceId: string, affectedUserIds: readonly string[]): void {
  connectionManager.announceSpaceAccessChange(spaceId, affectedUserIds);
  checkVoicePermissions(spaceId);
}

/** The members whose permissions a change to `roleId` reaches: its holders, or everyone for @everyone. */
function membersHoldingRole(spaceId: string, roleId: string): string[] {
  const db = getDb();
  if (roleId === spaceId) {
    return db.select({ userId: schema.spaceMembers.userId }).from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.spaceId, spaceId)).all().map((m) => m.userId);
  }
  return db.select({ userId: schema.memberRoles.userId }).from(schema.memberRoles)
    .where(and(eq(schema.memberRoles.spaceId, spaceId), eq(schema.memberRoles.roleId, roleId)))
    .all().map((m) => m.userId);
}

type RoleChangeRefusal = {
  status: 400 | 403 | 404;
  code: 'missing_permission' | 'cannot_change_own_roles' | 'space_owner_only' | 'member_not_found' | 'role_not_in_space' | 'everyone_role_not_assignable' | 'role_hierarchy' | HeldBitsRefusal;
  details?: Record<string, string>;
};

/**
 * The checks shared by the two single-role routes (add one role to a member,
 * take one away). They match what PATCH /members/:uid enforces for a whole
 * role set: MANAGE_ROLES, not one's own roles, not the owner's, a member of
 * this space, a role of this space other than @everyone, a member ranked
 * below the actor, a role below the actor's top role and, when adding, a
 * role whose bits the actor holds.
 */
function checkSingleRoleChange(
  spaceId: string,
  actorId: string,
  targetId: string,
  roleId: string,
  change: 'add' | 'remove',
): RoleChangeRefusal | null {
  const db = getDb();
  if (!hasPermission(actorId, spaceId, PermissionBits.MANAGE_ROLES)) {
    return { status: 403, code: 'missing_permission', details: { permission: 'MANAGE_ROLES' } };
  }
  if (targetId === actorId) return { status: 400, code: 'cannot_change_own_roles' };
  if (isSpaceOwner(spaceId, targetId)) return { status: 403, code: 'space_owner_only' };
  if (!isMember(spaceId, targetId)) return { status: 404, code: 'member_not_found' };
  const role = typeof roleId === 'string'
    ? db.select().from(schema.roles).where(and(eq(schema.roles.id, roleId), eq(schema.roles.spaceId, spaceId))).get()
    : undefined;
  if (!role) return { status: 400, code: 'role_not_in_space', details: { roleId: String(roleId) } };
  if (role.id === spaceId) return { status: 400, code: 'everyone_role_not_assignable' };
  const actor = getHierarchyStanding(spaceId, actorId);
  if (!canActOnMember(actor, getHierarchyStanding(spaceId, targetId)) || !canManageRoleAt(actor, role.position ?? 0)) {
    return { status: 403, code: 'role_hierarchy' };
  }
  if (change === 'add') {
    const refusal = roleGrantRefusal(spaceId, actorId, role.permissions);
    if (refusal) return { status: 403, code: refusal };
  }
  return null;
}

interface InviteJoinRefusal {
  status: number;
  code: ErrorCode;
  details?: ErrorDetails;
}

/**
 * Why a valid invite code does not admit this user, or null when it does.
 * Shared by both join-by-code routes. Read against the space's visibility at
 * the time of the call, so a link follows the space when its visibility
 * changes.
 *
 * Banned and already-member answer as every join path does. A request space
 * never admits anyone by code: entry is `POST /api/spaces/:id/request-join`
 * and a manager's approval. A user with a request waiting is told so
 * (`409 join_request_pending`, the answer the request route gives); anyone
 * else gets `403 join_request_required` with the space's id, which is all a
 * client needs to send the request. Private and public spaces admit by code.
 */
function inviteJoinRefusal(space: typeof schema.spaces.$inferSelect, userId: string): InviteJoinRefusal | null {
  if (isBanned(space.id, userId)) {
    return { status: 403, code: 'user_banned' };
  }
  if (isMember(space.id, userId)) {
    return { status: 409, code: 'already_member' };
  }
  if (space.visibility === 'request') {
    const pending = getDb().select({ id: schema.joinRequests.id }).from(schema.joinRequests)
      .where(and(
        eq(schema.joinRequests.spaceId, space.id),
        eq(schema.joinRequests.userId, userId),
        eq(schema.joinRequests.status, 'pending'),
      ))
      .get();
    if (pending) {
      return { status: 409, code: 'join_request_pending' };
    }
    return { status: 403, code: 'join_request_required', details: { spaceId: space.id } };
  }
  return null;
}

/**
 * Why this user may not create invite links for the space, or null when
 * they may: the space exists and they hold CREATE_INVITE. Owners and
 * instance admins always pass, so anyone refused is a non-member (told to
 * join first) or a member without the permission.
 */
function inviteCreateRefusal(spaceId: string, userId: string): InviteJoinRefusal | null {
  const space = getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, spaceId)).get();
  if (!space) {
    return { status: 404, code: 'space_not_found' };
  }
  if (!hasPermission(userId, spaceId, PermissionBits.CREATE_INVITE)) {
    if (!isMember(spaceId, userId)) {
      return { status: 403, code: 'not_space_member' };
    }
    return { status: 403, code: 'missing_permission', details: { permission: 'CREATE_INVITE' } };
  }
  return null;
}

type InviteRedemption =
  | { ok: true; space: typeof schema.spaces.$inferSelect }
  | ({ ok: false } & InviteJoinRefusal);

/**
 * Join the space an invite code belongs to. The one path every join by code
 * takes, for a local account and for a federated user's replicated account
 * on this instance alike (a remote user's client sends the join to the
 * space's instance, docs/systems/client-federation.md).
 *
 * Order: the code must exist (and belong to `expectedSpaceId` when the
 * route names a space), then be usable (not revoked, expired or used up),
 * then `inviteJoinRefusal` (banned, already a member, request space) runs,
 * so a refused user never spends a use. Only then is the use counted, by a
 * conditional UPDATE in the same transaction as the membership row: two
 * joins racing for the last use of a link cannot both get it, and the loser
 * is told why the code stopped working.
 *
 * `notFoundStatus` keeps each route's historical status for an unknown code
 * (400 on `/:id/join`, 404 on `/join`). Expired and used-up codes answer 410.
 */
function redeemSpaceInvite(
  code: string,
  userId: string,
  notFoundStatus: 400 | 404,
  expectedSpaceId?: string,
): InviteRedemption {
  const db = getDb();
  const now = Date.now();
  const notFound: InviteRedemption = { ok: false, status: notFoundStatus, code: 'invite_not_found' };

  const invite = findSpaceInvite(code);
  if (!invite || (expectedSpaceId !== undefined && invite.spaceId !== expectedSpaceId)) {
    return notFound;
  }
  const unusable = spaceInviteUnusable(invite, now);
  if (unusable === 'invite_not_found') return notFound;
  if (unusable) return { ok: false, status: 410, code: unusable };

  const space = db.select().from(schema.spaces).where(eq(schema.spaces.id, invite.spaceId)).get();
  if (!space) return notFound;

  const refusal = inviteJoinRefusal(space, userId);
  if (refusal) return { ok: false, ...refusal };

  const admitted = db.transaction((tx) => {
    if (!consumeSpaceInviteUse(code, now, tx)) return false;
    tx.insert(schema.spaceMembers).values({ spaceId: space.id, userId, joinedAt: now }).run();
    return true;
  });
  if (!admitted) {
    const after = findSpaceInvite(code);
    const why = after ? spaceInviteUnusable(after, now) ?? 'invite_max_uses' : 'invite_not_found';
    return why === 'invite_not_found' ? notFound : { ok: false, status: 410, code: why };
  }

  announceInviteJoin(space.id, userId, now);
  return { ok: true, space };
}

/**
 * After a member is admitted by an invite code: the user's WebSocket
 * subscription to the space, and `member_joined` to the space.
 */
function announceInviteJoin(spaceId: string, userId: string, joinedAt: number): void {
  const db = getDb();

  // Register the user in connectionManager so they receive WS broadcasts for this space
  connectionManager.addUserSpace(userId, spaceId);

  // Broadcast member_joined to existing space members
  const joiningUser = db.select().from(schema.users).where(eq(schema.users.id, userId)).get();
  if (joiningUser) {
    const memberPayload: MemberWithUser = {
      spaceId,
      userId,
      nickname: null,
      joinedAt,
      user: sanitizeUser(joiningUser),
      roles: [],
    };
    connectionManager.sendToSpace(spaceId, {
      type: 'member_joined',
      spaceId,
      member: memberPayload,
    });
  }
}

export async function spaceRoutes(app: FastifyInstance): Promise<void> {
  // POST /api/spaces - Create a new server
  app.post<{ Body: CreateSpaceRequest }>('/api/spaces', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { name, icon, banner, avatarColor, visibility, description } = request.body;

    if (!name || typeof name !== 'string') {
      return sendError(reply, 400, 'space_name_required');
    }

    const trimmedName = name.trim();
    if (trimmedName.length < 1 || trimmedName.length > 100) {
      return sendError(reply, 400, 'space_name_length', { min: 1, max: 100 });
    }

    // Validate visibility
    const validVisibilities = ['public', 'request', 'private'];
    const safeVisibility = visibility && validVisibilities.includes(visibility) ? visibility : 'private';

    // Validate description
    const safeDescription = description ? description.trim().slice(0, 200) || null : null;

    // Validate avatarColor — assign random if not provided
    const safeAvatarColor = avatarColor && (AVATAR_COLORS as readonly string[]).includes(avatarColor)
      ? avatarColor
      : AVATAR_COLORS[Math.floor(Math.random() * AVATAR_COLORS.length)];

    const db = getDb();
    const spaceId = generateSnowflake();
    const textCategoryId = generateSnowflake();
    const voiceCategoryId = generateSnowflake();
    const channelId = generateSnowflake();
    const voiceChannelId = generateSnowflake();
    const now = Date.now();

    // Create server, owner membership, default categories + channels, and @everyone role atomically
    db.transaction((tx) => {
      tx.insert(schema.spaces).values({
        id: spaceId,
        name: trimmedName,
        icon: icon ?? null,
        banner: banner ?? null,
        avatarColor: safeAvatarColor,
        ownerId: request.userId,
        inviteCode: null,
        visibility: safeVisibility,
        description: safeDescription,
        createdAt: now,
      }).run();

      tx.insert(schema.spaceMembers).values({
        spaceId,
        userId: request.userId,
        joinedAt: now,
      }).run();

      // Default categories
      tx.insert(schema.channelCategories).values({
        id: textCategoryId,
        spaceId,
        name: 'text-channels',
        position: 0,
        createdAt: now,
      }).run();

      tx.insert(schema.channelCategories).values({
        id: voiceCategoryId,
        spaceId,
        name: 'voice-channels',
        position: 1,
        createdAt: now,
      }).run();

      // Default text channel in text-channels category
      tx.insert(schema.channels).values({
        id: channelId,
        spaceId,
        name: 'general',
        type: 'text',
        position: 0,
        categoryId: textCategoryId,
        createdAt: now,
      }).run();

      // Default voice channel in voice-channels category
      tx.insert(schema.channels).values({
        id: voiceChannelId,
        spaceId,
        name: 'voice',
        type: 'voice',
        position: 0,
        categoryId: voiceCategoryId,
        createdAt: now,
      }).run();

      // Auto-create @everyone role (id = spaceId)
      tx.insert(schema.roles).values({
        id: spaceId,
        spaceId,
        name: '@everyone',
        color: '#b9bbbe',
        position: 0,
        permissions: permissionsToString(DEFAULT_EVERYONE_PERMISSIONS),
        createdAt: now,
      }).run();

      // The space's default invite link, which `spaces.invite_code` names.
      ensureDefaultSpaceInvite(spaceId, request.userId, now, tx);
    });

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, spaceId)).get();
    if (!server) {
      return sendError(reply, 500, 'space_create_failed');
    }

    // Register the creator in connectionManager so they receive WS broadcasts for this space
    connectionManager.addUserSpace(request.userId, spaceId);

    // Clean up attachment records for icon/banner — reference is now in spaces table
    if (icon && typeof icon === 'string' && icon.includes('/api/uploads/')) {
      deleteAttachmentByFilename(icon);
    }
    if (banner && typeof banner === 'string' && banner.includes('/api/uploads/')) {
      deleteAttachmentByFilename(banner);
    }

    // Resize profile images to optimal dimensions
    if (icon && typeof icon === 'string' && !icon.startsWith('http')) {
      const filePath = path.join(config.uploadDir, path.basename(icon));
      await resizeProfileImage(filePath, 'icon');
    }
    if (banner && typeof banner === 'string' && !banner.startsWith('http')) {
      const filePath = path.join(config.uploadDir, path.basename(banner));
      await resizeProfileImage(filePath, 'banner');
    }

    return reply.code(201).send(rowToSpace(server));
  });

  // GET /api/spaces - List user's servers
  app.get('/api/spaces', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const db = getDb();

    const memberships = db.select()
      .from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.userId, request.userId))
      .all();

    if (memberships.length === 0) {
      return reply.code(200).send([]);
    }

    const spaceIds = memberships.map(m => m.spaceId);
    const servers = db.select()
      .from(schema.spaces)
      .where(inArray(schema.spaces.id, spaceIds))
      .all();

    return reply.code(200).send(servers.map(rowToSpace));
  });

  // GET /api/spaces/:id - Get server detail with channels and members
  app.get<{ Params: { id: string } }>('/api/spaces/:id', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const db = getDb();

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) {
      return sendError(reply, 404, 'space_not_found');
    }

    if (!isMember(id, request.userId)) {
      return sendError(reply, 403, 'not_space_member');
    }

    const channels = db.select()
      .from(schema.channels)
      .where(eq(schema.channels.spaceId, id))
      .all();

    const roles = db.select()
      .from(schema.roles)
      .where(eq(schema.roles.spaceId, id))
      .orderBy(schema.roles.position)
      .all();

    const memberRows = db.select()
      .from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.spaceId, id))
      .all();

    const memberUserIds = memberRows.map(m => m.userId);
    const users = memberUserIds.length > 0
      ? db.select().from(schema.users).where(inArray(schema.users.id, memberUserIds)).all()
      : [];

    const userMap = new Map(users.map(u => [u.id, u]));

    const memberRoleRows = db.select()
      .from(schema.memberRoles)
      .where(eq(schema.memberRoles.spaceId, id))
      .all();

    const members: MemberWithUser[] = memberRows
      .map((m): MemberWithUser | null => {
        const user = userMap.get(m.userId);
        if (!user) return null;

        const assignedRoleIds = new Set(memberRoleRows
          .filter(mr => mr.userId === m.userId)
          .map(mr => mr.roleId));

        return {
          spaceId: m.spaceId,
          userId: m.userId,
          nickname: m.nickname,
          joinedAt: m.joinedAt,
          timedOutUntil: memberTimeoutView(m.timedOutUntil),
          user: sanitizeUser(user),
          roles: memberRolesView(roles, assignedRoleIds),
        };
      })
      .filter((m): m is MemberWithUser => m !== null);

    // Fetch categories for this space
    const categoryRows = db.select()
      .from(schema.channelCategories)
      .where(eq(schema.channelCategories.spaceId, id))
      .all();

    // Batch-fetch the @everyone category overrides to determine isPrivate
    // (`isHiddenFromEveryone`, read per category).
    const catEveryoneOverrides = db.select().from(schema.categoryOverrides)
      .where(and(
        eq(schema.categoryOverrides.targetType, 'role'),
        eq(schema.categoryOverrides.targetId, id),
      ))
      .all();
    const privateCategoryIds = idsHiddenFromEveryone(catEveryoneOverrides, (o) => o.categoryId, () => id);

    const categories: ChannelCategory[] = categoryRows.map(c => ({
      id: c.id,
      spaceId: c.spaceId,
      name: c.name,
      position: c.position ?? 0,
      isPrivate: privateCategoryIds.has(c.id),
      createdAt: c.createdAt,
    }));

    // Compute space-level permissions for the requesting user
    const spacePerms = computePermissions(request.userId, id);

    // Batch-fetch the @everyone channel overrides (role = spaceId) to determine
    // isPrivate (`isHiddenFromEveryone`, read per channel).
    const everyoneOverrides = db.select().from(schema.channelOverrides)
      .where(and(
        eq(schema.channelOverrides.targetType, 'role'),
        eq(schema.channelOverrides.targetId, id),
      ))
      .all();
    const privateChannelIds = idsHiddenFromEveryone(everyoneOverrides, (o) => o.channelId, () => id);

    // Filter channels by VIEW_CHANNEL permission and attach per-channel myPermissions
    const visibleChannels: (Channel & { isPrivate: boolean; myPermissions: string })[] = [];
    for (const ch of channels) {
      const perms = computePermissions(request.userId, id, ch.id);
      if ((perms & PermissionBits.VIEW_CHANNEL) !== 0n) {
        visibleChannels.push({
          ...rowToChannel(ch),
          isPrivate: privateChannelIds.has(ch.id),
          myPermissions: permissionsToString(perms),
        });
      }
    }

    const result: SpaceWithChannelsAndMembers = {
      ...rowToSpace(server),
      channels: visibleChannels,
      categories,
      members,
      roles: rolesForViewer(roles, spacePerms),
      myPermissions: permissionsToString(spacePerms),
    };

    return reply.code(200).send(result);
  });

  // PATCH /api/spaces/:id - Update server (owner only)
  app.patch<{ Params: { id: string }; Body: UpdateSpaceRequest }>('/api/spaces/:id', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const { name, icon, banner, bannerCrop, avatarColor, visibility, description, directoryListed, ownerTitle } = request.body;
    const db = getDb();

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) {
      return sendError(reply, 404, 'space_not_found');
    }

    // The title belongs to the owner, not to anyone granted MANAGE_SPACE.
    if (ownerTitle !== undefined && server.ownerId !== request.userId) {
      return sendError(reply, 403, 'space_owner_only');
    }

    if (!hasPermission(request.userId, id, PermissionBits.MANAGE_SPACE)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_SPACE' });
    }

    const updates: Partial<typeof schema.spaces.$inferInsert> = {};

    if (ownerTitle !== undefined) {
      const normalized = normalizeOwnerTitle(ownerTitle);
      if (normalized === undefined) {
        return sendError(reply, 400, 'space_owner_title_invalid', { max: MAX_OWNER_TITLE_LENGTH });
      }
      updates.ownerTitle = normalized;
    }

    if (name !== undefined) {
      const trimmedName = name.trim();
      if (trimmedName.length < 1 || trimmedName.length > 100) {
        return sendError(reply, 400, 'space_name_length', { min: 1, max: 100 });
      }
      updates.name = trimmedName;
    }

    // Track old files for cleanup after update
    const oldIcon = server.icon;
    const oldBanner = server.banner;

    if (icon !== undefined) {
      updates.icon = icon || null;
    }

    if (banner !== undefined) {
      updates.banner = banner || null;
    }

    if (avatarColor !== undefined) {
      if (avatarColor === '') {
        updates.avatarColor = null;
      } else if ((AVATAR_COLORS as readonly string[]).includes(avatarColor)) {
        updates.avatarColor = avatarColor;
      } else {
        return sendError(reply, 400, 'avatar_color_invalid');
      }
    }

    if (visibility !== undefined) {
      const validVisibilities = ['public', 'request', 'private'];
      if (!validVisibilities.includes(visibility)) {
        return sendError(reply, 400, 'space_visibility_invalid');
      }
      updates.visibility = visibility;
    }

    if (description !== undefined) {
      const trimmed = description.trim().slice(0, 200);
      updates.description = trimmed || null;
    }

    // Directory listing follows the same MANAGE_SPACE rule as visibility. A
    // private space is never listed: asking for it is refused, and a listed
    // space going private is unlisted in the same write (spec section 4).
    const resultingVisibility = updates.visibility ?? server.visibility ?? 'private';
    if (directoryListed !== undefined) {
      if (typeof directoryListed !== 'boolean') {
        return sendError(reply, 400, 'field_not_boolean', { field: 'directoryListed' });
      }
      if (directoryListed && resultingVisibility === 'private') {
        return sendError(reply, 400, 'directory_private_space');
      }
      updates.directoryListed = directoryListed ? 1 : 0;
    }
    if (resultingVisibility === 'private' && server.directoryListed === 1) {
      updates.directoryListed = 0;
    }

    if (Object.keys(updates).length === 0) {
      return sendError(reply, 400, 'no_fields_to_update');
    }

    if (bannerCrop !== undefined) {
      if (!isBannerCrop(bannerCrop) || typeof banner !== 'string') return sendError(reply, 400, 'validation_failed');
      const filename = banner.replace(/^\/api\/uploads\//, '');
      if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.gif$/i.test(filename)) return sendError(reply, 400, 'validation_failed');
      const uploaded = db.select().from(schema.attachments).where(and(eq(schema.attachments.filename, filename), eq(schema.attachments.uploaderId, request.userId))).get();
      if (!uploaded || uploaded.messageId || uploaded.dmMessageId) return sendError(reply, 403, 'forbidden');
      const croppedFilename = `${generateSnowflake()}.gif`;
      try {
        await cropAnimatedBanner(path.join(config.uploadDir, filename), path.join(config.uploadDir, croppedFilename), bannerCrop);
      } catch {
        return sendError(reply, 400, 'validation_failed');
      }
      updates.banner = croppedFilename;
    }

    db.update(schema.spaces).set(updates).where(eq(schema.spaces.id, id)).run();

    const spaceChanges = changedFields(server, updates, SPACE_AUDIT_FIELDS);
    if (spaceChanges.length > 0) {
      recordAudit(getDb(), {
        spaceId: id, actorId: request.userId, action: 'space_update',
        targetType: 'space', targetId: id, targetLabel: updates.name ?? server.name,
        details: { changes: spaceChanges },
      });
    }

    const listedAfter = (updates.directoryListed ?? server.directoryListed) === 1;
    const listingChanged = updates.directoryListed !== undefined && updates.directoryListed !== server.directoryListed;
    const servedFieldChanged = DIRECTORY_SPACE_FIELDS.some(
      (field) => updates[field] !== undefined && updates[field] !== server[field],
    );
    if (listingChanged || (listedAfter && servedFieldChanged)) {
      markDirectoryDirty(getRawDb());
    }

    // Clean up old icon/banner files that were replaced
    if (icon !== undefined && oldIcon && oldIcon !== (icon || null) && !oldIcon.startsWith('http')) {
      deleteUploadFile(oldIcon);
      deleteAttachmentByFilename(oldIcon);
    }
    if (banner !== undefined && oldBanner && oldBanner !== (banner || null) && !oldBanner.startsWith('http')) {
      deleteUploadFile(oldBanner);
      deleteAttachmentByFilename(oldBanner);
    }
    // Clean up attachment records for newly-set profile images — the reference
    // now lives in the spaces table, so the attachment record is unnecessary
    if (icon && typeof icon === 'string' && icon.includes('/api/uploads/')) {
      deleteAttachmentByFilename(icon);
    }
    if (banner && typeof banner === 'string' && banner.includes('/api/uploads/')) {
      deleteAttachmentByFilename(banner);
    }

    // Resize profile images to optimal dimensions
    if (icon && typeof icon === 'string' && !icon.startsWith('http')) {
      const filePath = path.join(config.uploadDir, path.basename(icon));
      await resizeProfileImage(filePath, 'icon');
    }
    if (banner && bannerCrop === undefined && typeof banner === 'string' && !banner.startsWith('http')) {
      const filePath = path.join(config.uploadDir, path.basename(banner));
      await resizeProfileImage(filePath, 'banner');
    }

    const updated = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!updated) {
      return sendError(reply, 500, 'space_update_failed');
    }

    const spaceData = rowToSpace(updated);

    // Broadcast space_updated to all space members
    connectionManager.sendToSpace(id, {
      type: 'space_updated',
      space: spaceData,
    });

    return reply.code(200).send(spaceData);
  });

  // DELETE /api/spaces/:id - Delete server (owner only)
  app.delete<{ Params: { id: string } }>('/api/spaces/:id', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const db = getDb();

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) {
      return sendError(reply, 404, 'space_not_found');
    }

    if (!isSpaceOwner(id, request.userId)) {
      return sendError(reply, 403, 'space_owner_only');
    }

    // Collect all attachment files before cascade-deleting DB records
    const channelIds = db.select({ id: schema.channels.id })
      .from(schema.channels).where(eq(schema.channels.spaceId, id)).all().map(c => c.id);

    let attachmentRows: { filename: string }[] = [];
    if (channelIds.length > 0) {
      const messageIds = db.select({ id: schema.messages.id })
        .from(schema.messages).where(inArray(schema.messages.channelId, channelIds)).all().map(m => m.id);
      if (messageIds.length > 0) {
        attachmentRows = db.select({ filename: schema.attachments.filename })
          .from(schema.attachments).where(inArray(schema.attachments.messageId, messageIds)).all();
      }
    }

    // Capture space icon/banner before deletion
    const spaceIcon = server.icon;
    const spaceBanner = server.banner;

    // Delete all channels (messages cascade), members, folder refs, read states, then space atomically
    db.transaction((tx) => {
      // Clean up read_states for all channels in this space (no FK cascade — channelId is plain text)
      if (channelIds.length > 0) {
        tx.delete(schema.readStates).where(inArray(schema.readStates.channelId, channelIds)).run();
      }
      tx.delete(schema.channels).where(eq(schema.channels.spaceId, id)).run();
      tx.delete(schema.spaceMembers).where(eq(schema.spaceMembers.spaceId, id)).run();
      tx.delete(schema.spaceFolderMembers).where(eq(schema.spaceFolderMembers.spaceId, id)).run();
      tx.delete(schema.spaces).where(eq(schema.spaces.id, id)).run();
    });

    // A listed space just left the served document.
    if (server.directoryListed === 1) {
      markDirectoryDirty(getRawDb());
    }

    // Clean up all attachment files from disk
    deleteAttachmentFiles(attachmentRows);

    // Clean up space icon/banner files
    if (spaceIcon && !spaceIcon.startsWith('http')) deleteUploadFile(spaceIcon);
    if (spaceBanner && !spaceBanner.startsWith('http')) deleteUploadFile(spaceBanner);

    return reply.code(200).send({ success: true });
  });

  // POST /api/spaces/:id/invite — the space's default link (never expires,
  // no use limit), created when it has none that works. Kept for clients
  // older than invite limits; current clients create links with
  // POST /api/spaces/:id/invites.
  app.post<{ Params: { id: string } }>('/api/spaces/:id/invite', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const refusal = inviteCreateRefusal(id, request.userId);
    if (refusal) {
      return sendError(reply, refusal.status, refusal.code, refusal.details);
    }

    // Every space hands out its link, a request space included: the link
    // never admits anyone to a request space (see inviteJoinRefusal), it leads
    // to the join request flow.
    const previousCode = getDb().select({ inviteCode: schema.spaces.inviteCode }).from(schema.spaces)
      .where(eq(schema.spaces.id, id)).get()?.inviteCode ?? null;
    const inviteCode = ensureDefaultSpaceInvite(id, request.userId, Date.now());
    if (inviteCode !== previousCode) {
      recordAudit(getDb(), {
        spaceId: id, actorId: request.userId, action: 'invite_create',
        targetType: 'invite', targetId: inviteCode, targetLabel: inviteCode,
      });
    }
    return reply.code(200).send({ inviteCode });
  });

  // POST /api/spaces/:id/invites — Create an invite link with an expiry and a
  // use limit (CREATE_INVITE)
  app.post<{ Params: { id: string }; Body: CreateSpaceInviteRequest | null }>('/api/spaces/:id/invites', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const refusal = inviteCreateRefusal(id, request.userId);
    if (refusal) {
      return sendError(reply, refusal.status, refusal.code, refusal.details);
    }

    const body: CreateSpaceInviteRequest = request.body ?? {};
    const expiresIn = body.expiresIn ?? null;
    if (expiresIn !== null && !isSpaceInviteExpirySeconds(expiresIn)) {
      return sendError(reply, 400, 'invite_expires_in_invalid', { options: SPACE_INVITE_EXPIRY_OPTIONS_SECONDS.join(', ') });
    }
    const maxUses = body.maxUses ?? null;
    if (maxUses !== null && !isSpaceInviteMaxUses(maxUses)) {
      return sendError(reply, 400, 'invite_max_uses_invalid', { options: SPACE_INVITE_MAX_USES_OPTIONS.join(', ') });
    }

    const db = getDb();
    const now = Date.now();
    const row = db.transaction((tx) => {
      sweepFinishedSpaceInvites(id, now, tx);
      return insertSpaceInvite({
        spaceId: id,
        creatorId: request.userId,
        now,
        expiresAt: expiresIn === null ? null : now + expiresIn * 1000,
        maxUses,
      }, tx);
    });
    recordAudit(db, {
      spaceId: id, actorId: request.userId, action: 'invite_create',
      targetType: 'invite', targetId: row.code, targetLabel: row.code,
    });
    const creator = db.select().from(schema.users).where(eq(schema.users.id, request.userId)).get() ?? null;
    const space = db.select({ inviteCode: schema.spaces.inviteCode }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    return reply.code(201).send(toSpaceInvite(row, creator, space?.inviteCode ?? null));
  });

  // GET /api/spaces/:id/invites — The space's usable links. MANAGE_SPACE
  // sees every link; a member with CREATE_INVITE sees the links they created.
  app.get<{ Params: { id: string } }>('/api/spaces/:id/invites', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const db = getDb();
    const space = db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!space) {
      return sendError(reply, 404, 'space_not_found');
    }
    const now = Date.now();
    if (hasPermission(request.userId, id, PermissionBits.MANAGE_SPACE)) {
      return reply.code(200).send(listActiveSpaceInvites(id, now));
    }
    if (!isMember(id, request.userId)) {
      return sendError(reply, 403, 'not_space_member');
    }
    if (!hasPermission(request.userId, id, PermissionBits.CREATE_INVITE)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'CREATE_INVITE' });
    }
    return reply.code(200).send(listActiveSpaceInvites(id, now, request.userId));
  });

  // DELETE /api/spaces/:id/invites/:code — Revoke a link (MANAGE_SPACE, or
  // the member who created it)
  app.delete<{ Params: { id: string; code: string } }>('/api/spaces/:id/invites/:code', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, code } = request.params;
    const db = getDb();
    const space = db.select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!space) {
      return sendError(reply, 404, 'space_not_found');
    }
    const canManage = hasPermission(request.userId, id, PermissionBits.MANAGE_SPACE);
    if (!canManage && !isMember(id, request.userId)) {
      return sendError(reply, 403, 'not_space_member');
    }
    const invite = findSpaceInvite(code);
    if (!invite || invite.spaceId !== id) {
      return sendError(reply, 404, 'invite_not_found');
    }
    if (!canManage && invite.creatorId !== request.userId) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_SPACE' });
    }
    revokeSpaceInvite(invite, Date.now());
    recordAudit(db, {
      spaceId: id, actorId: request.userId, action: 'invite_revoke',
      targetType: 'invite', targetId: invite.code, targetLabel: invite.code,
    });
    return reply.code(200).send({ success: true });
  });

  // POST /api/spaces/:id/join - Join a space by invite code
  app.post<{ Params: { id: string }; Body: JoinSpaceRequest }>('/api/spaces/:id/join', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const inviteCode = request.body?.inviteCode;

    if (!inviteCode || typeof inviteCode !== 'string') {
      return sendError(reply, 400, 'invite_code_required');
    }

    const space = getDb().select({ id: schema.spaces.id }).from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!space) {
      return sendError(reply, 404, 'space_not_found');
    }

    const outcome = redeemSpaceInvite(inviteCode, request.userId, 400, id);
    if (!outcome.ok) {
      return sendError(reply, outcome.status, outcome.code, outcome.details);
    }
    return reply.code(200).send(rowToSpace(outcome.space));
  });

  // POST /api/spaces/join - Join a space by invite code (no space ID needed)
  app.post<{ Body: JoinSpaceRequest }>('/api/spaces/join', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const inviteCode = request.body?.inviteCode;

    if (!inviteCode || typeof inviteCode !== 'string') {
      return sendError(reply, 400, 'invite_code_required');
    }

    const outcome = redeemSpaceInvite(inviteCode, request.userId, 404);
    if (!outcome.ok) {
      return sendError(reply, outcome.status, outcome.code, outcome.details);
    }
    return reply.code(200).send(rowToSpace(outcome.space));
  });

  // GET /api/spaces/:id/members - List server members
  app.get<{ Params: { id: string } }>('/api/spaces/:id/members', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const db = getDb();

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) {
      return sendError(reply, 404, 'space_not_found');
    }

    if (!isMember(id, request.userId)) {
      return sendError(reply, 403, 'not_space_member');
    }

    const memberRows = db.select()
      .from(schema.spaceMembers)
      .where(eq(schema.spaceMembers.spaceId, id))
      .all();

    const memberUserIds = memberRows.map(m => m.userId);
    const users = memberUserIds.length > 0
      ? db.select().from(schema.users).where(inArray(schema.users.id, memberUserIds)).all()
      : [];

    const userMap = new Map(users.map(u => [u.id, u]));

    const roles = db.select()
      .from(schema.roles)
      .where(eq(schema.roles.spaceId, id))
      .orderBy(schema.roles.position)
      .all();

    const memberRoleRows = db.select()
      .from(schema.memberRoles)
      .where(eq(schema.memberRoles.spaceId, id))
      .all();

    const members: MemberWithUser[] = memberRows
      .map((m): MemberWithUser | null => {
        const user = userMap.get(m.userId);
        if (!user) return null;

        const assignedRoleIds = new Set(memberRoleRows
          .filter(mr => mr.userId === m.userId)
          .map(mr => mr.roleId));

        return {
          spaceId: m.spaceId,
          userId: m.userId,
          nickname: m.nickname,
          joinedAt: m.joinedAt,
          timedOutUntil: memberTimeoutView(m.timedOutUntil),
          user: sanitizeUser(user),
          roles: memberRolesView(roles, assignedRoleIds),
        };
      })
      .filter((m): m is MemberWithUser => m !== null);

    return reply.code(200).send(members);
  });

  updateSpaceMemberRoutes(app);

  // DELETE /api/spaces/:id/members/:uid - Kick member (owner) or leave (self)
  app.delete<{ Params: { id: string; uid: string } }>('/api/spaces/:id/members/:uid', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, uid } = request.params;
    const db = getDb();

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) {
      return sendError(reply, 404, 'space_not_found');
    }

    const isSelf = uid === request.userId;
    const isOwnerUser = isSpaceOwner(id, request.userId);
    const canKick = hasPermission(request.userId, id, PermissionBits.KICK_MEMBERS);

    if (!isSelf && !canKick) {
      return sendError(reply, 403, 'missing_permission', { permission: 'KICK_MEMBERS' });
    }

    // Owner cannot leave their own server - they must delete it
    if (isSelf && isOwnerUser) {
      return sendError(reply, 400, 'space_owner_cannot_leave');
    }

    const member = db.select()
      .from(schema.spaceMembers)
      .where(and(
        eq(schema.spaceMembers.spaceId, id),
        eq(schema.spaceMembers.userId, uid),
      ))
      .get();

    if (!member) {
      return sendError(reply, 404, 'member_not_found');
    }

    // Cannot kick the owner
    if (isSpaceOwner(id, uid)) {
      return sendError(reply, 400, 'cannot_target_owner');
    }

    // Kicking someone else needs a higher top role than theirs
    if (!isSelf && !canActOnMemberInSpace(id, request.userId, uid)) {
      return sendError(reply, 403, 'role_hierarchy');
    }

    db.delete(schema.spaceMembers)
      .where(and(
        eq(schema.spaceMembers.spaceId, id),
        eq(schema.spaceMembers.userId, uid),
      ))
      .run();

    // A removal by someone else is a kick; leaving on one's own is not logged.
    if (!isSelf) {
      recordAudit(getDb(), {
        spaceId: id, actorId: request.userId, action: 'member_kick',
        targetType: 'user', targetId: uid, targetLabel: auditUserLabelById(uid),
      });
    }

    // Clean up any voice restrictions for the removed member
    db.delete(schema.voiceRestrictions).where(
      and(
        eq(schema.voiceRestrictions.spaceId, id),
        eq(schema.voiceRestrictions.userId, uid),
      )
    ).run();

    // Clean up read_states for the departing user in this space's channels
    const spaceChannelIds = db.select({ id: schema.channels.id })
      .from(schema.channels).where(eq(schema.channels.spaceId, id)).all().map(c => c.id);
    if (spaceChannelIds.length > 0) {
      db.delete(schema.readStates).where(and(
        eq(schema.readStates.userId, uid),
        inArray(schema.readStates.channelId, spaceChannelIds),
      )).run();
    }

    // Broadcast member_left event
    connectionManager.sendToSpace(id, {
      type: 'member_left',
      spaceId: id,
      userId: uid,
    });

    return reply.code(200).send({ success: true });
  });

  // Role Management
  
  // POST /api/spaces/:id/roles - Create a new role
  app.post<{ Params: { id: string }; Body: { name: string; color?: string; permissions?: string } }>('/api/spaces/:id/roles', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const { name, color, permissions } = request.body;
    const db = getDb();

    if (!hasPermission(request.userId, id, PermissionBits.MANAGE_ROLES)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_ROLES' });
    }

    // A new role can only carry bits its creator holds (held-bits rule,
    // permissions.md). Without this a MANAGE_ROLES holder could create an
    // ADMINISTRATOR role below their own and give it to anyone they outrank.
    const actorPerms = computePermissions(request.userId, id);
    let permStr: string;
    if (permissions !== undefined && permissions !== null) {
      const requested = parsePermissionString(permissions);
      if (requested === null) {
        return sendError(reply, 400, 'permissions_invalid');
      }
      const refusal = roleBitsChangeRefusal(actorPerms, 0n, requested);
      if (refusal) {
        return sendError(reply, 403, refusal);
      }
      permStr = permissionsToString(requested);
    } else {
      // Default to the @everyone baseline so new roles start functional,
      // limited to the bits the creator holds.
      permStr = permissionsToString(DEFAULT_EVERYONE_PERMISSIONS & actorPerms);
    }

    // Trim and validate name
    const roleName = (name || 'new role').trim() || 'new role';

    // Check for case-insensitive duplicate name within the space
    const rawDb = getRawDb();
    const duplicate = rawDb.prepare(
      'SELECT id FROM roles WHERE space_id = ? AND name COLLATE NOCASE = ?'
    ).get(id, roleName);
    if (duplicate) {
      return sendError(reply, 409, 'role_name_taken');
    }

    // A new role starts at the bottom, just above @everyone, so the actor
    // must be able to manage a role there.
    if (!canManageRoleInSpace(id, request.userId, 1)) {
      return sendError(reply, 403, 'role_hierarchy');
    }

    const roleId = generateSnowflake();
    db.insert(schema.roles).values({
      id: roleId,
      spaceId: id,
      name: roleName,
      color: color || '#b9bbbe',
      // Position 0 ties with nothing but @everyone's slot; the normalisation
      // below places the newest role last, at 1, and moves the others up.
      position: 0,
      permissions: permStr,
      createdAt: Date.now(),
    }).run();
    normalizeRolePositions(rawDb, id);

    const role = db.select().from(schema.roles).where(eq(schema.roles.id, roleId)).get();
    if (!role) {
      return sendError(reply, 500, 'internal_error');
    }

    recordAudit(getDb(), {
      spaceId: id, actorId: request.userId, action: 'role_create',
      targetType: 'role', targetId: roleId, targetLabel: role.name,
    });

    // A new role has no holders yet, so nobody's own access changed.
    announceAccessChange(id, []);

    return reply.code(201).send(roleView(role, viewerReadsPermissionData(computePermissions(request.userId, id))));
  });

  // PATCH /api/spaces/:id/roles/:roleId - Update a role
  app.patch<{ Params: { id: string; roleId: string }; Body: { name?: string; color?: string; position?: number; above?: unknown; below?: unknown; permissions?: string; permissionsVersion?: unknown } }>('/api/spaces/:id/roles/:roleId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, roleId } = request.params;
    const { name, color, permissions, above, below, permissionsVersion } = request.body;
    let position = request.body.position;
    const db = getDb();

    if (!hasPermission(request.userId, id, PermissionBits.MANAGE_ROLES)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_ROLES' });
    }

    const role = db.select().from(schema.roles)
      .where(and(eq(schema.roles.id, roleId), eq(schema.roles.spaceId, id)))
      .get();
    if (!role) {
      return sendError(reply, 404, 'role_not_in_space', { roleId });
    }

    // Only roles below the actor's top role can be edited or moved, and only
    // to a position that is still below it.
    const actorStanding = getHierarchyStanding(id, request.userId);
    if (!canManageRoleAt(actorStanding, role.position ?? 0)) {
      return sendError(reply, 403, 'role_hierarchy');
    }
    // A move by anchor (`above` or `below` another role) lands the role next
    // to that role in the order as it is now, so it does what the mover's list
    // showed even when that list is out of date; the request's `position`,
    // which clients send too for servers that do not read the anchor, is
    // ignored then (permissions.md, "Setting the order").
    if (above !== undefined || below !== undefined) {
      const side = above !== undefined ? 'above' : 'below';
      const anchorId = above ?? below;
      if (roleId === id || (above !== undefined && below !== undefined) || typeof anchorId !== 'string') {
        return sendError(reply, 400, 'validation_failed');
      }
      const anchor = db.select({ id: schema.roles.id }).from(schema.roles)
        .where(and(eq(schema.roles.id, anchorId), eq(schema.roles.spaceId, id)))
        .get();
      if (!anchor) {
        return sendError(reply, 400, 'role_not_in_space', { roleId: anchorId });
      }
      const placed = positionNextTo(getRawDb(), id, roleId, anchorId, side);
      if (placed === null) {
        return sendError(reply, 400, 'validation_failed');
      }
      position = placed;
    }
    if (position !== undefined) {
      // @everyone is always at 0, and positions count from 1.
      if (roleId === id || !Number.isInteger(position) || position < 1) {
        return sendError(reply, 400, 'validation_failed');
      }
      if (!canManageRoleAt(actorStanding, position)) {
        return sendError(reply, 403, 'role_hierarchy');
      }
    }

    const updates: Partial<typeof schema.roles.$inferInsert> = {};
    if (name !== undefined) {
      const trimmed = name.trim();
      if (!trimmed) {
        return sendError(reply, 400, 'role_name_required');
      }
      // Check for case-insensitive duplicate name within the space
      const rawDb = getRawDb();
      const duplicate = rawDb.prepare(
        'SELECT id FROM roles WHERE space_id = ? AND name COLLATE NOCASE = ? AND id != ?'
      ).get(id, trimmed, roleId);
      if (duplicate) {
        return sendError(reply, 409, 'role_name_taken');
      }
      updates.name = trimmed;
    }
    if (color !== undefined) updates.color = color;

    if (permissions !== undefined) {
      const requested = parsePermissionString(permissions);
      if (requested === null) {
        return sendError(reply, 400, 'permissions_invalid');
      }
      // Concurrent edits (permissions.md): a value saved from an outdated copy
      // of the role is refused. Without `permissionsVersion` (a client from
      // before the check) the write is not compared, as before.
      if (permissionsVersion !== undefined) {
        if (typeof permissionsVersion !== 'string' || permissionsVersion.length === 0) {
          return sendError(reply, 400, 'validation_failed');
        }
        if (rolePermissionsVersion(role.permissions) !== permissionsVersion) {
          return sendError(reply, 409, 'role_permissions_conflict');
        }
      }
      // Held-bits rule: only bits the actor holds may be switched, on or off.
      const refusal = roleBitsChangeRefusal(
        computePermissions(request.userId, id),
        stringToPermissions(role.permissions),
        requested,
      );
      if (refusal) {
        return sendError(reply, 403, refusal);
      }
      updates.permissions = permissionsToString(requested);
    }

    if (Object.keys(updates).length === 0 && position === undefined) {
      return sendError(reply, 400, 'no_fields_to_update');
    }

    if (Object.keys(updates).length > 0) {
      db.update(schema.roles).set(updates).where(and(eq(schema.roles.id, roleId), eq(schema.roles.spaceId, id))).run();
    }
    // A move renumbers the other roles too, so positions stay distinct.
    if (position !== undefined) {
      moveRoleToPosition(getRawDb(), id, roleId, position);
    }
    const updated = db.select().from(schema.roles).where(eq(schema.roles.id, roleId)).get();
    if (!updated) {
      return sendError(reply, 404, 'role_not_in_space', { roleId });
    }

    const roleChanges = changedFields(role, updates, ROLE_AUDIT_FIELDS);
    if (roleChanges.length > 0) {
      recordAudit(getDb(), {
        spaceId: id, actorId: request.userId, action: 'role_update',
        targetType: 'role', targetId: roleId, targetLabel: updated.name,
        details: { changes: roleChanges },
      });
    }
    if (position !== undefined && position !== (role.position ?? 0)) {
      recordAudit(getDb(), {
        spaceId: id, actorId: request.userId, action: 'role_reorder',
        targetType: 'role', targetId: roleId, targetLabel: updated.name,
      });
    }

    announceAccessChange(id, membersHoldingRole(id, roleId));

    // The actor may have just switched off their own MANAGE_ROLES (a role
    // below their top role can carry it), so the answer is shaped for what
    // they hold now.
    return reply.code(200).send(roleView(updated, viewerReadsPermissionData(computePermissions(request.userId, id))));
  });

  // DELETE /api/spaces/:id/roles/:roleId - Delete a role
  app.delete<{ Params: { id: string; roleId: string } }>('/api/spaces/:id/roles/:roleId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, roleId } = request.params;
    const db = getDb();

    if (!hasPermission(request.userId, id, PermissionBits.MANAGE_ROLES)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_ROLES' });
    }

    // Cannot delete @everyone role
    if (roleId === id) {
      return sendError(reply, 400, 'everyone_role_not_deletable');
    }

    // The overrides below are keyed by role id alone, so the role has to be
    // proven to belong to this space before its id is used to delete them.
    const role = db.select().from(schema.roles)
      .where(and(eq(schema.roles.id, roleId), eq(schema.roles.spaceId, id)))
      .get();
    if (!role) {
      return sendError(reply, 404, 'role_not_in_space', { roleId });
    }

    if (!canManageRoleInSpace(id, request.userId, role.position ?? 0)) {
      return sendError(reply, 403, 'role_hierarchy');
    }

    // Held-bits rule: deleting a role switches every bit of it off, the same
    // change as a PATCH to no bits, so each bit must be held. Who holds the
    // role (members ranked above the actor included) does not matter: the
    // hierarchy decides who may change a role, not who the change reaches.
    const deleteRefusal = roleBitsChangeRefusal(computePermissions(request.userId, id), stringToPermissions(role.permissions), 0n);
    if (deleteRefusal) {
      return sendError(reply, 403, deleteRefusal);
    }

    // Its holders, read before the delete takes their member_roles rows with it.
    const holders = membersHoldingRole(id, roleId);

    // Overrides name their target without a foreign key, so they would
    // outlive the role: invisible in the editor and impossible to remove.
    db.transaction((tx) => {
      tx.delete(schema.channelOverrides).where(
        and(eq(schema.channelOverrides.targetType, 'role'), eq(schema.channelOverrides.targetId, roleId))
      ).run();
      tx.delete(schema.categoryOverrides).where(
        and(eq(schema.categoryOverrides.targetType, 'role'), eq(schema.categoryOverrides.targetId, roleId))
      ).run();
      tx.delete(schema.roles).where(and(eq(schema.roles.id, roleId), eq(schema.roles.spaceId, id))).run();
    });
    normalizeRolePositions(getRawDb(), id);

    recordAudit(getDb(), {
      spaceId: id, actorId: request.userId, action: 'role_delete',
      targetType: 'role', targetId: roleId, targetLabel: role.name,
    });

    announceAccessChange(id, holders);

    return reply.code(200).send({ success: true });
  });

  // POST /api/spaces/:id/members/:uid/roles - Add role to member
  app.post<{ Params: { id: string; uid: string }; Body: { roleId: string } }>('/api/spaces/:id/members/:uid/roles', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, uid } = request.params;
    const { roleId } = request.body;
    const db = getDb();

    const refusal = checkSingleRoleChange(id, request.userId, uid, roleId, 'add');
    if (refusal) return sendError(reply, refusal.status, refusal.code, refusal.details);

    const granted = db.insert(schema.memberRoles).values({
      spaceId: id,
      userId: uid,
      roleId,
    }).onConflictDoNothing().run();

    if (granted.changes > 0) {
      recordRoleGrantAudit(request.userId, id, uid, roleId, 'member_role_add');
    }

    announceAccessChange(id, [uid]);

    return reply.code(200).send({ success: true });
  });

  // DELETE /api/spaces/:id/members/:uid/roles/:roleId - Remove role from member
  app.delete<{ Params: { id: string; uid: string; roleId: string } }>('/api/spaces/:id/members/:uid/roles/:roleId', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, uid, roleId } = request.params;
    const db = getDb();

    const refusal = checkSingleRoleChange(id, request.userId, uid, roleId, 'remove');
    if (refusal) return sendError(reply, refusal.status, refusal.code, refusal.details);

    const revoked = db.delete(schema.memberRoles).where(and(
      eq(schema.memberRoles.spaceId, id),
      eq(schema.memberRoles.userId, uid),
      eq(schema.memberRoles.roleId, roleId)
    )).run();

    if (revoked.changes > 0) {
      recordRoleGrantAudit(request.userId, id, uid, roleId, 'member_role_remove');
    }

    announceAccessChange(id, [uid]);

    return reply.code(200).send({ success: true });
  });

  // PATCH /api/spaces/:id/transfer-ownership — Transfer space ownership
  app.patch<{ Params: { id: string }; Body: { newOwnerId: string } }>('/api/spaces/:id/transfer-ownership', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const { newOwnerId } = request.body;
    const db = getDb();

    if (!newOwnerId || typeof newOwnerId !== 'string') {
      return sendError(reply, 400, 'new_owner_required');
    }

    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) {
      return sendError(reply, 404, 'space_not_found');
    }

    if (!isSpaceOwner(id, request.userId)) {
      return sendError(reply, 403, 'space_owner_only');
    }

    if (newOwnerId === request.userId) {
      return sendError(reply, 400, 'already_owner');
    }

    // Verify new owner is a member
    if (!isMember(id, newOwnerId)) {
      return sendError(reply, 400, 'new_owner_not_member');
    }

    // Do not transfer the previous owner's personal title to the new owner.
    db.update(schema.spaces).set({ ownerId: newOwnerId, ownerTitle: null }).where(eq(schema.spaces.id, id)).run();

    const updated = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!updated) {
      return sendError(reply, 500, 'ownership_transfer_failed');
    }

    recordAudit(getDb(), {
      spaceId: id, actorId: request.userId, action: 'space_ownership_transfer',
      targetType: 'user', targetId: newOwnerId, targetLabel: auditUserLabelById(newOwnerId),
    });

    const spaceData = rowToSpace(updated);

    // Broadcast space_updated so all clients see the new owner
    connectionManager.sendToSpace(id, {
      type: 'space_updated',
      space: spaceData,
    });

    // The owner holds every permission, so the former owner's and the new
    // owner's own permissions both changed: their clients refetch the detail,
    // which carries role bits only for what each holds now.
    announceAccessChange(id, [request.userId, newOwnerId]);

    return reply.code(200).send(spaceData);
  });

  // GET /api/spaces/invite/:code/preview — Public invite preview (no auth)
  app.get<{ Params: { code: string } }>('/api/spaces/invite/:code/preview', async (request, reply) => {
    const { code } = request.params;
    const result = getLocalInvitePreview(code);
    if (!result.ok) {
      return sendError(reply, result.code === 'invite_not_found' ? 404 : 410, result.code);
    }
    return reply.code(200).send(result.preview);
  });

  // ─── Ban Management ───────────────────────────────────────────────────────

  // GET /api/spaces/:id/bans - List bans
  app.get<{ Params: { id: string } }>('/api/spaces/:id/bans', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const db = getDb();

    if (!hasPermission(request.userId, id, PermissionBits.BAN_MEMBERS)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'BAN_MEMBERS' });
    }

    const banRows = db.select().from(schema.bans)
      .where(eq(schema.bans.spaceId, id))
      .all();

    if (banRows.length === 0) return reply.code(200).send([]);

    const userIds = [...new Set(banRows.map(b => b.userId))];
    const bannedByIds = [...new Set(banRows.map(b => b.bannedBy))];
    const allUserIds = [...new Set([...userIds, ...bannedByIds].filter((id): id is string => id !== null))];
    const users = allUserIds.length > 0
      ? db.select().from(schema.users).where(inArray(schema.users.id, allUserIds)).all()
      : [];
    const userMap = new Map(users.map(u => [u.id, u]));

    const bans = banRows.map(b => {
      const user = userMap.get(b.userId);
      const moderator = b.bannedBy ? userMap.get(b.bannedBy) : undefined;
      return {
        spaceId: b.spaceId,
        userId: b.userId,
        reason: b.reason,
        bannedBy: b.bannedBy,
        createdAt: b.createdAt,
        user: user ? sanitizeUser(user) : null,
        moderator: moderator ? sanitizeUser(moderator) : null,
      };
    });

    return reply.code(200).send(bans);
  });

  // POST /api/spaces/:id/bans - Ban a member
  app.post<{ Params: { id: string }; Body: { userId: string; reason?: string } }>('/api/spaces/:id/bans', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id } = request.params;
    const { userId: targetId, reason } = request.body;
    const db = getDb();

    if (!targetId || typeof targetId !== 'string') {
      return sendError(reply, 400, 'user_id_required');
    }

    if (!hasPermission(request.userId, id, PermissionBits.BAN_MEMBERS)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'BAN_MEMBERS' });
    }

    // Cannot ban the space owner
    if (isSpaceOwner(id, targetId)) {
      return sendError(reply, 400, 'cannot_target_owner');
    }

    // Cannot ban yourself
    if (targetId === request.userId) {
      return sendError(reply, 400, 'cannot_target_self');
    }

    // Banning needs a higher top role than the target's
    if (!canActOnMemberInSpace(id, request.userId, targetId)) {
      return sendError(reply, 403, 'role_hierarchy');
    }

    // Check if already banned
    if (isBanned(id, targetId)) {
      return sendError(reply, 409, 'already_banned');
    }

    const now = Date.now();

    // Fetch channel IDs before the transaction for read_states cleanup
    const banChannelIds = db.select({ id: schema.channels.id })
      .from(schema.channels).where(eq(schema.channels.spaceId, id)).all().map(c => c.id);

    db.transaction((tx) => {
      // Insert ban record
      tx.insert(schema.bans).values({
        spaceId: id,
        userId: targetId,
        reason: reason?.trim() || null,
        bannedBy: request.userId,
        createdAt: now,
      }).run();

      // Remove member from space
      tx.delete(schema.spaceMembers).where(and(
        eq(schema.spaceMembers.spaceId, id),
        eq(schema.spaceMembers.userId, targetId),
      )).run();

      // Remove member's role assignments
      tx.delete(schema.memberRoles).where(and(
        eq(schema.memberRoles.spaceId, id),
        eq(schema.memberRoles.userId, targetId),
      )).run();

      // Clean up read_states for the banned user in this space's channels
      if (banChannelIds.length > 0) {
        tx.delete(schema.readStates).where(and(
          eq(schema.readStates.userId, targetId),
          inArray(schema.readStates.channelId, banChannelIds),
        )).run();
      }

      // Clean up any voice restrictions for the banned member
      tx.delete(schema.voiceRestrictions).where(and(
        eq(schema.voiceRestrictions.spaceId, id),
        eq(schema.voiceRestrictions.userId, targetId),
      )).run();
    });

    recordAudit(getDb(), {
      spaceId: id, actorId: request.userId, action: 'member_ban',
      targetType: 'user', targetId, targetLabel: auditUserLabelById(targetId),
      details: reason?.trim() ? { reason: reason.trim() } : null,
    });

    // Broadcast member_left event so other clients update their member list
    connectionManager.sendToSpace(id, {
      type: 'member_left',
      spaceId: id,
      userId: targetId,
    });

    // Notify the banned user
    connectionManager.sendToUser(targetId, {
      type: 'member_banned',
      spaceId: id,
      reason: reason?.trim() || null,
    });

    return reply.code(200).send({ success: true });
  });

  // DELETE /api/spaces/:id/bans/:uid - Unban a user
  app.delete<{ Params: { id: string; uid: string } }>('/api/spaces/:id/bans/:uid', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, uid } = request.params;
    const db = getDb();

    if (!hasPermission(request.userId, id, PermissionBits.BAN_MEMBERS)) {
      return sendError(reply, 403, 'missing_permission', { permission: 'BAN_MEMBERS' });
    }

    const result = db.delete(schema.bans).where(and(
      eq(schema.bans.spaceId, id),
      eq(schema.bans.userId, uid),
    )).run();

    if (result.changes === 0) {
      return sendError(reply, 404, 'ban_not_found');
    }

    recordAudit(getDb(), {
      spaceId: id, actorId: request.userId, action: 'member_unban',
      targetType: 'user', targetId: uid, targetLabel: auditUserLabelById(uid),
    });

    return reply.code(200).send({ success: true });
  });
}
