import i18n from '../../../i18n';
import type { ContextMenuCheckbox, ContextMenuItem } from '../../../stores/contextMenuStore';
import { useSpaceStore, type TaggedSpace } from '../../../stores/spaceStore';
import { viewerCanEditMemberRoles, viewerCanManageRoleAt } from '../../../utils/roleHierarchy';
import { changeMemberRole, getCurrentMember, isRoleWritePending, subscribeMemberRoles, type MemberTarget } from './memberRoleActions';

/**
 * One checkbox per role the viewer may hand out in the target's space,
 * highest first. Mirrors the server's hierarchy gate (a role below the
 * viewer's top role); the server still authorizes every write.
 */
function roleCheckboxes(space: TaggedSpace, target: MemberTarget): ContextMenuCheckbox[] {
  const { members, roles } = useSpaceStore.getState();
  return roles
    .filter((role) => role.spaceId === space.id && role.id !== space.id && viewerCanManageRoleAt(space, members, role.position))
    .sort((a, b) => b.position - a.position)
    .map((role) => ({
      type: 'checkbox',
      key: role.id,
      label: role.name,
      subscribe: subscribeMemberRoles,
      getChecked: () => !!getCurrentMember(target)?.roles?.some((held) => held.id === role.id),
      getDisabled: () => isRoleWritePending(target) || !getCurrentMember(target),
      onChange: (checked) => { void changeMemberRole(target, role.id, checked); },
    }));
}

/**
 * The "Roles" submenu for a person in a space, for every menu that opens on a
 * person there: the member list, a message author, a voice channel row, a
 * call tile. Empty when it would offer nothing the viewer can do:
 *
 * - the space is not the one on screen (`members` and `roles` in the store
 *   are the current space's only, so another space's roster is unknown);
 * - the person is not a member of it;
 * - the viewer may not edit their roles (MANAGE_ROLES, a higher rank, not
 *   the owner, not themselves: `viewerCanEditMemberRoles`).
 *
 * `userId` is the person's id on the space's instance, the id its member rows
 * and its `PATCH /spaces/:id/members/:userId` route use.
 */
export function memberRolesMenuItems(spaceId: string, userId: string): ContextMenuItem[] {
  const { spaces, members, roles, spacePermissions, currentSpaceId } = useSpaceStore.getState();
  if (currentSpaceId !== spaceId) return [];
  const space = spaces.find((item) => item.id === spaceId);
  if (!space) return [];
  const member = members.find((item) => item.userId === userId);
  if (!member) return [];
  if (!viewerCanEditMemberRoles(space, members, roles, spacePermissions.get(space.id), member)) return [];
  const target: MemberTarget = { origin: space._instanceOrigin, spaceId: space.id, userId };
  const children = roleCheckboxes(space, target);
  if (children.length === 0) return [];
  return [{ type: 'submenu', key: 'roles', label: i18n.t('spaces:members.menu.roles'), children }];
}
