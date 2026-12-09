import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberWithUser, Role, User } from '@backspace/shared';
import { PermissionBits } from '../../../utils/permissions';

vi.mock('../../../audio/AudioManager', () => ({ AudioManager: { getInstance: vi.fn() } }));
import { useAuthStore } from '../../../stores/authStore';
import { useSpaceStore, type TaggedSpace } from '../../../stores/spaceStore';
import { memberRolesMenuItems } from './memberRolesMenu';

const role: Role = { id: 'mod', spaceId: 'space', name: 'Moderator', color: '#ff0000', position: 1, createdAt: 1 };
const user = (id: string): User => ({
  id, username: id, displayName: id, avatar: null, banner: null, accentColor: null,
  avatarColor: null, bio: null, status: 'online', customStatus: null, isAdmin: false, createdAt: 1, homeInstance: null, homeUserId: null, replicatedInstances: [],
});
const member = (id: string): MemberWithUser => ({
  user: user(id), userId: id, spaceId: 'space', joinedAt: 1, nickname: null,
  roles: id === 'viewer' ? [{ ...role, id: 'senior', name: 'Senior', position: 2 }] : [],
});

beforeEach(() => {
  useAuthStore.setState({ user: user('viewer') });
  useSpaceStore.setState({
    currentSpaceId: 'space',
    members: [member('owner'), member('viewer'), member('target')],
    roles: [{ ...role, id: 'space', name: '@everyone' }, role],
    spaces: [{ id: 'space', name: 'Space', ownerId: 'owner', _instanceOrigin: '' } as TaggedSpace],
    spacePermissions: new Map([['space', PermissionBits.MANAGE_ROLES.toString()]]),
  });
});

describe('memberRolesMenuItems', () => {
  it('offers the roles below the viewer for a member they outrank', () => {
    const items = memberRolesMenuItems('space', 'target');
    expect(items).toHaveLength(1);
    const submenu = items[0];
    if (submenu?.type !== 'submenu') throw new Error('Expected a submenu');
    expect(submenu.children.map((item) => item.key)).toEqual(['mod']);
  });

  it('offers nothing without MANAGE_ROLES, for the owner, for themselves or for a non-member', () => {
    expect(memberRolesMenuItems('space', 'owner')).toEqual([]);
    expect(memberRolesMenuItems('space', 'viewer')).toEqual([]);
    expect(memberRolesMenuItems('space', 'stranger')).toEqual([]);
    useSpaceStore.setState({ spacePermissions: new Map([['space', '0']]) });
    expect(memberRolesMenuItems('space', 'target')).toEqual([]);
  });

  it('offers nothing for a space other than the one on screen, whose roster is not loaded', () => {
    useSpaceStore.setState({ currentSpaceId: 'elsewhere' });
    expect(memberRolesMenuItems('space', 'target')).toEqual([]);
  });
});
