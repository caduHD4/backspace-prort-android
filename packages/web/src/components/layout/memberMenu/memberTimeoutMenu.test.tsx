import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberWithUser, Role, User } from '@backspace/shared';
import { PermissionBits } from '../../../utils/permissions';

vi.mock('../../../audio/AudioManager', () => ({ AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) } }));
import { MemberSidebar } from '../MemberSidebar';
import { ContextMenuRenderer } from '../../ui/ContextMenuRenderer';
import { useAuthStore } from '../../../stores/authStore';
import * as spaces from '../../../stores/spaceStore';
import { useUIStore } from '../../../stores/uiStore';
import { useSocialStore } from '../../../stores/socialStore';
import { useContextMenuStore } from '../../../stores/contextMenuStore';
import { api } from '../../../api/client';

const MINUTE = 60 * 1000;
const role: Role = { id: 'mod', spaceId: 'space', name: 'Moderator', color: '#ff0000', position: 1, createdAt: 1 };
const user = (id: string): User => ({
  id, username: id, displayName: id, avatar: null, banner: null, accentColor: null,
  avatarColor: null, bio: null, status: 'online', customStatus: null, isAdmin: false, createdAt: 1, homeInstance: null, homeUserId: null, replicatedInstances: []
});
const member = (id: string, timedOutUntil: number | null = null): MemberWithUser => ({
  user: user(id), userId: id, spaceId: 'space', joinedAt: 1, nickname: null, timedOutUntil,
  roles: id === 'viewer' ? [{ ...role, id: 'senior', name: 'Senior', position: 2 }] : [],
});
const update = vi.fn();
const toast = vi.fn();

function seed(permissions: bigint, members: MemberWithUser[] = [member('owner'), member('viewer'), member('target')]): void {
  spaces.useSpaceStore.setState({
    currentSpaceId: 'space', loadingSpaceId: null, members,
    roles: [{ ...role, id: 'space', name: '@everyone' }, role], userViews: new Map(),
    spaces: [{ id: 'space', name: 'Space', ownerId: 'owner', _instanceOrigin: '' } as spaces.TaggedSpace],
    spacePermissions: new Map([['space', permissions.toString()]]),
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  update.mockReset(); toast.mockReset();
  vi.spyOn(spaces, 'getApiForOrigin').mockReturnValue({ ...api, spaces: { ...api.spaces, updateMember: update } });
  useAuthStore.setState({ user: user('viewer') });
  seed(PermissionBits.MODERATE_MEMBERS);
  useSocialStore.setState({ friends: [], requests: [] });
  useUIStore.setState({
    isMobile: false, memberListOpen: true, activeModal: null,
    userProfilePopout: { user: null, origin: '', anchor: null, member: null, placement: 'left' },
  });
  vi.spyOn(useUIStore.getState(), 'addToast').mockImplementation(toast);
  useContextMenuStore.getState().close();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const mount = () => render(<MemoryRouter><MemberSidebar /><ContextMenuRenderer /></MemoryRouter>);
const rightClick = (name = 'target') => fireEvent.contextMenu(screen.getByText(name), { clientX: 400, clientY: 100 });
const openTimeout = () => {
  const trigger = screen.getByRole('menuitem', { name: /Time out/ });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: 'ArrowRight' });
};

describe('member timeout menu', () => {
  it('offers every preset to a MODERATE_MEMBERS holder who outranks the member, and sends the chosen end', async () => {
    update.mockImplementation(async (_space: string, _user: string, body: { timedOutUntil: number }) => member('target', body.timedOutUntil));
    mount(); rightClick(); openTimeout();
    for (const label of ['60 seconds', '5 minutes', '10 minutes', '1 hour', '1 day', '1 week']) {
      expect(screen.getByRole('menuitem', { name: label })).toBeInTheDocument();
    }
    const before = Date.now();
    fireEvent.click(screen.getByRole('menuitem', { name: '10 minutes' }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    const [spaceId, userId, body] = update.mock.calls[0] as [string, string, { timedOutUntil: number }];
    expect([spaceId, userId]).toEqual(['space', 'target']);
    expect(body.timedOutUntil).toBeGreaterThanOrEqual(before + 10 * MINUTE);
    expect(body.timedOutUntil).toBeLessThanOrEqual(Date.now() + 10 * MINUTE);
    await waitFor(() => expect(screen.getByTestId('member-timeout-badge')).toBeInTheDocument());
  });

  it('offers Remove timeout instead while one is in effect, and clears it with null', async () => {
    seed(PermissionBits.MODERATE_MEMBERS, [member('owner'), member('viewer'), member('target', Date.now() + 5 * MINUTE)]);
    update.mockResolvedValue(member('target', null));
    mount(); rightClick();
    expect(screen.queryByRole('menuitem', { name: /Time out/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove timeout' }));
    await waitFor(() => expect(update).toHaveBeenCalledWith('space', 'target', { timedOutUntil: null }));
    await waitFor(() => expect(screen.queryByTestId('member-timeout-badge')).not.toBeInTheDocument());
  });

  it('is hidden without MODERATE_MEMBERS, for oneself, for the owner and for an equal-ranked member', () => {
    seed(PermissionBits.KICK_MEMBERS);
    mount(); rightClick();
    expect(screen.queryByRole('menuitem', { name: /Time out/ })).not.toBeInTheDocument();
    cleanup();

    seed(PermissionBits.MODERATE_MEMBERS, [member('owner'), member('viewer'), { ...member('target'), roles: [{ ...role, position: 2 }] }]);
    mount();
    for (const name of ['viewer', 'owner', 'target']) {
      rightClick(name);
      expect(screen.queryByRole('menuitem', { name: /Time out/ })).not.toBeInTheDocument();
    }
  });

  it('shows the server refusal and changes nothing', async () => {
    update.mockRejectedValue(new Error('refused'));
    mount(); rightClick(); openTimeout();
    fireEvent.click(screen.getByRole('menuitem', { name: '60 seconds' }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(screen.queryByTestId('member-timeout-badge')).not.toBeInTheDocument();
  });
});

describe('member timeout badge', () => {
  it('marks a timed-out member and goes away when the timeout runs out', () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    const now = Date.now();
    seed(PermissionBits.MODERATE_MEMBERS, [member('owner'), member('viewer'), member('target', now + MINUTE)]);
    mount();
    expect(screen.getByTestId('member-timeout-badge')).toHaveAttribute('aria-label', expect.stringContaining('Timed out until'));
    act(() => { vi.advanceTimersByTime(MINUTE + 10); });
    expect(screen.queryByTestId('member-timeout-badge')).not.toBeInTheDocument();
  });

  it('shows nothing for a timeout already over', () => {
    seed(PermissionBits.MODERATE_MEMBERS, [member('owner'), member('viewer'), member('target', Date.now() - 1)]);
    mount();
    expect(screen.queryByTestId('member-timeout-badge')).not.toBeInTheDocument();
  });
});
