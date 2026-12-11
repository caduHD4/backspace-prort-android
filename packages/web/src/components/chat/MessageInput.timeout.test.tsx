import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberWithUser, User } from '@backspace/shared';
import { useAuthStore } from '../../stores/authStore';
import { useChatStore } from '../../stores/chatStore';
import { useComposerStore } from '../../stores/composerStore';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useUIStore } from '../../stores/uiStore';
import { PermissionBits } from '../../utils/permissions';
import { MessageInput } from './MessageInput';

vi.mock('../../hooks/useWebSocket', () => ({ wsSend: vi.fn() }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));

const MINUTE = 60 * 1000;
const me = {
  id: 'me', username: 'alice', displayName: 'Alice', avatar: null, banner: null, accentColor: null,
  avatarColor: null, bio: null, status: 'online', customStatus: null, isAdmin: false, createdAt: 1,
  homeInstance: null, homeUserId: null, replicatedInstances: [],
} as User;
const self = (timedOutUntil: number | null): MemberWithUser => ({
  spaceId: 'space-1', userId: 'me', nickname: null, joinedAt: 1, timedOutUntil, user: me, roles: [],
});
const loadSpaceDetail = vi.fn(async () => undefined);

/** The viewer as the store holds them while timed out: the server already took SEND_MESSAGES away. */
function seed(timedOutUntil: number | null, permissions: bigint = PermissionBits.VIEW_CHANNEL): void {
  useSpaceStore.setState({
    spaces: [{ id: 'space-1', name: 'Space', ownerId: 'owner', _instanceOrigin: '' } as TaggedSpace],
    channelToSpaceMap: new Map([['chan-1', 'space-1']]),
    channelPermissions: new Map([['chan-1', permissions.toString()]]),
    members: [self(timedOutUntil)],
    currentSpaceId: 'space-1',
    loadSpaceDetail,
  });
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
  loadSpaceDetail.mockClear();
  useAuthStore.setState({ user: me });
  useUIStore.setState({ isMobile: false });
  useComposerStore.setState({ states: new Map() });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  useChatStore.getState().clearAllMessages();
  useComposerStore.setState({ states: new Map() });
  useSpaceStore.setState({ channelToSpaceMap: new Map(), channelPermissions: new Map(), members: [], spaces: [], currentSpaceId: null });
  useAuthStore.setState({ user: null });
});

describe('MessageInput while timed out', () => {
  it('replaces the input with a notice that says until when', () => {
    seed(Date.now() + 10 * MINUTE);
    render(<MessageInput channelId="chan-1" channelName="general" />);
    expect(screen.getByTestId('composer-timed-out')).toHaveTextContent(/You are timed out until/);
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByText(/do not have permission/)).not.toBeInTheDocument();
  });

  it('refetches the space when the timeout ends and gives the input back once permissions return', () => {
    vi.useFakeTimers({ shouldAdvanceTime: false });
    seed(Date.now() + MINUTE);
    render(<MessageInput channelId="chan-1" channelName="general" />);
    expect(screen.getByTestId('composer-timed-out')).toBeInTheDocument();

    act(() => { vi.advanceTimersByTime(MINUTE + 10); });
    expect(screen.queryByTestId('composer-timed-out')).not.toBeInTheDocument();
    expect(loadSpaceDetail).toHaveBeenCalledWith('space-1', { quiet: true });

    // The refetch brings SEND_MESSAGES back.
    act(() => { seed(null, PermissionBits.VIEW_CHANNEL | PermissionBits.SEND_MESSAGES); });
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('shows the input to a member whose timeout is already over', () => {
    seed(Date.now() - 1, PermissionBits.VIEW_CHANNEL | PermissionBits.SEND_MESSAGES);
    render(<MessageInput channelId="chan-1" channelName="general" />);
    expect(screen.queryByTestId('composer-timed-out')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeInTheDocument();
  });

  it('ignores a timeout in a space other than the loaded one', () => {
    seed(Date.now() + 10 * MINUTE, PermissionBits.VIEW_CHANNEL | PermissionBits.SEND_MESSAGES);
    useSpaceStore.setState({ channelToSpaceMap: new Map([['chan-1', 'space-2']]) });
    render(<MessageInput channelId="chan-1" channelName="general" />);
    expect(screen.queryByTestId('composer-timed-out')).not.toBeInTheDocument();
  });
});
