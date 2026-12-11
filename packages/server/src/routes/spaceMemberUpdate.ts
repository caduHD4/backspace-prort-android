import type { MemberWithUser, UpdateMemberRequest } from '@backspace/shared';
import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, eq } from 'drizzle-orm';
import { MAX_MEMBER_NICKNAME_LENGTH, normalizeMemberNickname } from '@backspace/shared/src/constants.js';
import { canActOnMember, canManageRoleAt, roleBitsChangeRefusal, stringToPermissions, type HeldBitsRefusal } from '@backspace/shared/src/permissions.js';
import { getDb, schema } from '../db/index.js';
import { authenticate } from '../utils/auth.js';
import { sendError } from '../utils/httpErrors.js';
import { hasPermission, computePermissions, PermissionBits } from '../utils/permissions.js';
import { sanitizeUser } from '../utils/sanitize.js';
import { getHierarchyStanding } from '../utils/roleHierarchy.js';
import { memberRolesView } from '../utils/permissionDataView.js';
import { connectionManager } from '../ws/handler.js';
import { checkVoicePermissions } from '../ws/events.js';
import { auditUserLabel, recordAudit } from '../utils/auditLog.js';
import { memberTimeoutView, timeoutTargetRefusal, timeoutValueRefusal } from '../utils/memberTimeout.js';

/**
 * Held-bits rule for handing out a role (permissions.md, "Held-bits rule"):
 * giving a member a role gives them its bits, so the actor must hold every
 * one of them. Taking a role away is governed by the hierarchy alone.
 */
export function roleGrantRefusal(spaceId: string, actorId: string, rolePermissions: string | null): HeldBitsRefusal | null {
  return roleBitsChangeRefusal(computePermissions(actorId, spaceId), 0n, stringToPermissions(rolePermissions));
}

interface MemberUpdateContext {
  spaceId: string;
  actorId: string;
  targetId: string;
  ownerId: string;
  reply: FastifyReply;
}

function validateRoleUpdate(context: MemberUpdateContext, roleIds: unknown): roleIds is string[] {
  const { spaceId, actorId, targetId, ownerId, reply } = context;
  if (!hasPermission(actorId, spaceId, PermissionBits.MANAGE_ROLES)) {
    sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_ROLES' });
    return false;
  }
  if (targetId === actorId) {
    sendError(reply, 400, 'cannot_change_own_roles');
    return false;
  }
  if (targetId === ownerId) {
    sendError(reply, 403, 'space_owner_only');
    return false;
  }
  if (!Array.isArray(roleIds) || roleIds.some((id) => typeof id !== 'string') || new Set(roleIds).size !== roleIds.length) {
    sendError(reply, 400, 'role_ids_invalid');
    return false;
  }
  const db = getDb();
  const spaceRoles = db.select().from(schema.roles).where(eq(schema.roles.spaceId, spaceId)).all();
  const spaceRolePositions = new Map(spaceRoles.map(r => [r.id, r.position ?? 0]));
  for (const roleId of roleIds) {
    if (!spaceRolePositions.has(roleId)) {
      sendError(reply, 400, 'role_not_in_space', { roleId });
      return false;
    }
    if (roleId === spaceId) {
      sendError(reply, 400, 'everyone_role_not_assignable');
      return false;
    }
  }

  // Role hierarchy: the member must rank below the actor, and every role
  // this request adds or removes must sit below the actor's top role.
  const actorStanding = getHierarchyStanding(spaceId, actorId);
  if (!canActOnMember(actorStanding, getHierarchyStanding(spaceId, targetId))) {
    sendError(reply, 403, 'role_hierarchy');
    return false;
  }
  const currentRoleIds = new Set(
    db.select({ roleId: schema.memberRoles.roleId })
      .from(schema.memberRoles)
      .where(and(eq(schema.memberRoles.spaceId, spaceId), eq(schema.memberRoles.userId, targetId)))
      .all()
      .map(r => r.roleId),
  );
  const requestedRoleIds = new Set(roleIds);
  const changedRoleIds = [
    ...roleIds.filter(r => !currentRoleIds.has(r)),
    ...[...currentRoleIds].filter(r => !requestedRoleIds.has(r)),
  ];
  for (const roleId of changedRoleIds) {
    if (!canManageRoleAt(actorStanding, spaceRolePositions.get(roleId) ?? 0)) {
      sendError(reply, 403, 'role_hierarchy');
      return false;
    }
  }
  // Held-bits rule: a role this request adds must carry only bits the actor holds.
  for (const roleId of roleIds.filter(r => !currentRoleIds.has(r))) {
    const refusal = roleGrantRefusal(spaceId, actorId, spaceRoles.find(r => r.id === roleId)?.permissions ?? null);
    if (refusal) {
      sendError(reply, 403, refusal);
      return false;
    }
  }
  return true;
}

/**
 * Who may set whose nickname: anyone their own; another member's needs
 * MANAGE_SPACE, never reaches the owner, and follows the role hierarchy like
 * every other action on a member (permissions.md, "Role hierarchy").
 * Answers the stored form (null clears), or undefined after sending a refusal.
 */
function validateNicknameUpdate(context: MemberUpdateContext, nickname: unknown): string | null | undefined {
  const { spaceId, actorId, targetId, ownerId, reply } = context;
  if (actorId !== targetId) {
    if (!hasPermission(actorId, spaceId, PermissionBits.MANAGE_SPACE)) {
      sendError(reply, 403, 'missing_permission', { permission: 'MANAGE_SPACE' });
      return undefined;
    }
    if (targetId === ownerId) {
      sendError(reply, 403, 'space_owner_only');
      return undefined;
    }
    if (!canActOnMember(getHierarchyStanding(spaceId, actorId), getHierarchyStanding(spaceId, targetId))) {
      sendError(reply, 403, 'role_hierarchy');
      return undefined;
    }
  }
  const stored = normalizeMemberNickname(nickname);
  if (stored === undefined) {
    sendError(reply, 400, 'member_nickname_invalid', { max: MAX_MEMBER_NICKNAME_LENGTH });
    return undefined;
  }
  return stored;
}

/**
 * Who may time whom out, and until when (permissions.md, "Member timeouts"):
 * MODERATE_MEMBERS, never oneself, the owner or an ADMINISTRATOR holder, a
 * higher rank than the target, and an end after now and at most 28 days
 * ahead. Clearing (null) follows the same rules but takes no end. Answers the
 * stored value, or undefined after sending a refusal.
 */
function validateTimeoutUpdate(context: MemberUpdateContext, timedOutUntil: unknown, now: number): number | null | undefined {
  const { spaceId, actorId, targetId, ownerId, reply } = context;
  const targetRefusal = timeoutTargetRefusal(spaceId, actorId, targetId, ownerId);
  if (targetRefusal) {
    sendError(reply, targetRefusal.status, targetRefusal.code, targetRefusal.details);
    return undefined;
  }
  if (!canActOnMember(getHierarchyStanding(spaceId, actorId), getHierarchyStanding(spaceId, targetId))) {
    sendError(reply, 403, 'role_hierarchy');
    return undefined;
  }
  const valueRefusal = timeoutValueRefusal(timedOutUntil, now);
  if (valueRefusal) {
    sendError(reply, 400, valueRefusal.code, valueRefusal.details);
    return undefined;
  }
  return timedOutUntil as number | null;
}

/** What a valid PATCH writes: the role set, the nickname in its stored form and the timeout, each only when sent. */
interface MemberWrite {
  roleIds?: string[];
  nickname?: string | null;
  timedOutUntil?: number | null;
}

/**
 * Checks every field before anything is written, so a request that changes
 * roles and the nickname together never half succeeds. Answers the write, or
 * null after sending a refusal.
 */
function validateMemberPatch(context: MemberUpdateContext, patch: UpdateMemberRequest): MemberWrite | null {
  const { roleIds, nickname, timedOutUntil } = patch;
  if (roleIds === undefined && nickname === undefined && timedOutUntil === undefined) {
    sendError(context.reply, 400, 'validation_failed');
    return null;
  }
  const write: MemberWrite = {};
  if (roleIds !== undefined) {
    if (!validateRoleUpdate(context, roleIds)) return null;
    write.roleIds = roleIds;
  }
  if (nickname !== undefined) {
    const stored = validateNicknameUpdate(context, nickname);
    if (stored === undefined) return null;
    write.nickname = stored;
  }
  if (timedOutUntil !== undefined) {
    const stored = validateTimeoutUpdate(context, timedOutUntil, Date.now());
    if (stored === undefined) return null;
    write.timedOutUntil = stored;
  }
  return write;
}

function persistMemberUpdate(target: { spaceId: string; userId: string }, write: MemberWrite): void {
  const { spaceId: id, userId: uid } = target;
  const { roleIds, nickname, timedOutUntil } = write;
  const db = getDb();
  db.transaction((tx) => {
    if (roleIds !== undefined) {
      tx.delete(schema.memberRoles)
        .where(and(eq(schema.memberRoles.spaceId, id), eq(schema.memberRoles.userId, uid))).run();
      for (const roleId of roleIds) {
        tx.insert(schema.memberRoles).values({ spaceId: id, userId: uid, roleId }).run();
      }
    }
    if (nickname !== undefined) {
      tx.update(schema.spaceMembers).set({ nickname })
        .where(and(eq(schema.spaceMembers.spaceId, id), eq(schema.spaceMembers.userId, uid))).run();
    }
    if (timedOutUntil !== undefined) {
      tx.update(schema.spaceMembers).set({ timedOutUntil })
        .where(and(eq(schema.spaceMembers.spaceId, id), eq(schema.spaceMembers.userId, uid))).run();
    }
  });
}

export function updateSpaceMemberRoutes(app: FastifyInstance): void {
  app.patch<{ Params: { id: string; uid: string }; Body: UpdateMemberRequest }>('/api/spaces/:id/members/:uid', {
    preHandler: authenticate,
  }, async (request, reply) => {
    const { id, uid } = request.params;
    if (!request.body || typeof request.body !== 'object' || Array.isArray(request.body)) {
      return sendError(reply, 400, 'validation_failed');
    }
    const db = getDb();
    const server = db.select().from(schema.spaces).where(eq(schema.spaces.id, id)).get();
    if (!server) return sendError(reply, 404, 'space_not_found');

    // No membership check on the actor: the permission checks decide, as
    // before nicknames, so an instance admin keeps managing roles in a space
    // they have not joined. A nickname of one's own needs a member row (404).
    const context = { spaceId: id, actorId: request.userId, targetId: uid, ownerId: server.ownerId, reply };
    const write = validateMemberPatch(context, request.body);
    if (!write) return reply;
    const member = db.select().from(schema.spaceMembers)
      .where(and(eq(schema.spaceMembers.spaceId, id), eq(schema.spaceMembers.userId, uid))).get();
    if (!member) return sendError(reply, 404, 'member_not_found');

    const rolesBefore = new Set(
      db.select({ roleId: schema.memberRoles.roleId }).from(schema.memberRoles)
        .where(and(eq(schema.memberRoles.spaceId, id), eq(schema.memberRoles.userId, uid)))
        .all().map(r => r.roleId),
    );
    persistMemberUpdate({ spaceId: id, userId: uid }, write);
    recordMemberUpdateAudit(id, request.userId, uid, member.nickname, rolesBefore, write);

    if (write.roleIds !== undefined) {
      // Recompute the target's permissions in addition to refreshing everyone's member display.
      connectionManager.announceSpaceAccessChange(id, [uid]);
      checkVoicePermissions(id);
    } else if (write.timedOutUntil !== undefined) {
      // Only the target's own permissions change; everyone else learns of the
      // timeout from member_updated below.
      announceTimeoutAccessChange(id, uid);
    }

    const result = buildMemberView(id, uid);
    if (!result) return sendError(reply, 500, 'member_update_failed');
    connectionManager.sendToSpace(id, { type: 'member_updated', spaceId: id, member: result });
    return reply.code(200).send(result);
  });
}

/**
 * One entry per role handed out or taken away, one for a timeout started or
 * removed (not for one that runs out on its own), and one for a nickname someone
 * else changed. A member editing their own nickname is not a moderation action.
 */
function recordMemberUpdateAudit(
  spaceId: string,
  actorId: string,
  targetId: string,
  nicknameBefore: string | null,
  rolesBefore: ReadonlySet<string>,
  write: MemberWrite,
): void {
  const db = getDb();
  const target = db.select({ username: schema.users.username, displayName: schema.users.displayName })
    .from(schema.users).where(eq(schema.users.id, targetId)).get();
  const targetLabel = auditUserLabel(target);
  if (write.roleIds !== undefined) {
    const after = new Set(write.roleIds);
    const roleNames = new Map(
      db.select({ id: schema.roles.id, name: schema.roles.name }).from(schema.roles)
        .where(eq(schema.roles.spaceId, spaceId)).all().map(r => [r.id, r.name] as const),
    );
    const changes: { roleId: string; action: 'member_role_add' | 'member_role_remove' }[] = [
      ...write.roleIds.filter(r => !rolesBefore.has(r)).map(roleId => ({ roleId, action: 'member_role_add' as const })),
      ...[...rolesBefore].filter(r => !after.has(r)).map(roleId => ({ roleId, action: 'member_role_remove' as const })),
    ];
    for (const { roleId, action } of changes) {
      recordAudit(getDb(), {
        spaceId, actorId, action,
        targetType: 'user', targetId, targetLabel,
        details: { roleId, roleName: roleNames.get(roleId) },
      });
    }
  }
  if (write.timedOutUntil !== undefined) {
    recordAudit(getDb(), {
      spaceId, actorId, action: 'member_timeout',
      targetType: 'user', targetId, targetLabel,
      details: { timedOutUntil: write.timedOutUntil },
    });
  }
  if (write.nickname !== undefined && actorId !== targetId && write.nickname !== nicknameBefore) {
    recordAudit(getDb(), {
      spaceId, actorId, action: 'member_update',
      targetType: 'user', targetId, targetLabel,
      details: { changes: ['nickname'] },
    });
  }
}

/**
 * After a member's timeout starts, ends early or runs out: the member alone
 * is sent `space_access_changed` (their permissions there changed) and the
 * voice state they may see, and voice permission-mutes are re-evaluated so a
 * timed-out speaker is muted at once and unmuted when it ends.
 */
function announceTimeoutAccessChange(spaceId: string, userId: string): void {
  connectionManager.announceUserAccessChange(userId, [spaceId]);
  checkVoicePermissions(spaceId);
}

/**
 * Everything clients hear when a timeout ran out on its own: the same as a
 * moderator's clear (`space_access_changed` to the member, voice re-check,
 * `member_updated` to the space). Given to `startMemberTimeoutExpiry`.
 */
export function announceMemberTimeoutExpired(spaceId: string, userId: string): void {
  announceTimeoutAccessChange(spaceId, userId);
  const member = buildMemberView(spaceId, userId);
  if (member) connectionManager.sendToSpace(spaceId, { type: 'member_updated', spaceId, member });
}

/** One member as `member_updated` and the PATCH answer carry it, or null when the row or user is gone. */
function buildMemberView(id: string, uid: string): MemberWithUser | null {
  const db = getDb();
  const updatedMember = db.select()
    .from(schema.spaceMembers)
    .where(and(
      eq(schema.spaceMembers.spaceId, id),
      eq(schema.spaceMembers.userId, uid),
    ))
    .get();
  if (!updatedMember) return null;

  const user = db.select().from(schema.users).where(eq(schema.users.id, uid)).get();
  if (!user) return null;

  const updatedRoleIds = db.select()
    .from(schema.memberRoles)
    .where(and(
      eq(schema.memberRoles.spaceId, id),
      eq(schema.memberRoles.userId, uid),
    ))
    .all()
    .map(r => r.roleId);
  const allRoles = db.select()
    .from(schema.roles)
    .where(eq(schema.roles.spaceId, id))
    .orderBy(schema.roles.position)
    .all();

  return {
    spaceId: updatedMember.spaceId,
    userId: updatedMember.userId,
    nickname: updatedMember.nickname,
    joinedAt: updatedMember.joinedAt,
    timedOutUntil: memberTimeoutView(updatedMember.timedOutUntil),
    user: sanitizeUser(user),
    roles: memberRolesView(allRoles, new Set(updatedRoleIds)),
  };
}
