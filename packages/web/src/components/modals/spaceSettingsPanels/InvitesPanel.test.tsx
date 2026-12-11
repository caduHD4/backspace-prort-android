import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { SpaceInvite, User } from '@backspace/shared';

// Reached transitively via spaceStore → chatStore → useWebSocket → voiceStore.
vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

const mockListInvites = vi.fn();
const mockRevokeInvite = vi.fn();
const mockRemoteListInvites = vi.fn();
vi.mock('../../../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../api/client')>()),
  api: {
    spaces: {
      listInvites: (...args: unknown[]) => mockListInvites(...args),
      revokeInvite: (...args: unknown[]) => mockRevokeInvite(...args),
    },
  },
}));

vi.mock('../../../utils/crossStoreResolvers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../utils/crossStoreResolvers')>();
  const { api } = await import('../../../api/client');
  return {
    ...actual,
    getApiForOrigin: (origin: string) => (origin
      ? { spaces: { listInvites: (...args: unknown[]) => mockRemoteListInvites(...args), revokeInvite: vi.fn() } }
      : api),
  };
});

import { InvitesPanel } from './InvitesPanel';
import { HttpError } from '../../../api/client';
import { useSpaceStore } from '../../../stores/spaceStore';

function makeUser(overrides: Partial<User> = {}): User {
  return {
    id: 'u-mira',
    username: 'mira',
    displayName: 'Mira',
    avatar: null,
    banner: null,
    accentColor: null,
    avatarColor: null,
    bio: null,
    status: 'online',
    customStatus: null,
    isAdmin: false,
    createdAt: 0,
    homeInstance: null,
    homeUserId: null,
    ...overrides,
  } as User;
}

function makeInvite(overrides: Partial<SpaceInvite> = {}): SpaceInvite {
  return {
    code: 'AbCdEf1234',
    spaceId: 'space-1',
    creator: makeUser(),
    createdAt: Date.now() - 60_000,
    expiresAt: null,
    maxUses: null,
    uses: 0,
    isDefault: false,
    ...overrides,
  };
}

function setSpace(origin = ''): void {
  useSpaceStore.setState({
    spaces: [{ id: 'space-1', name: 'Space', _instanceOrigin: origin }],
  } as never);
}

beforeEach(() => {
  mockListInvites.mockReset();
  mockRevokeInvite.mockReset();
  mockRemoteListInvites.mockReset();
  setSpace();
});

describe('InvitesPanel', () => {
  it('lists each link with its creator, uses, limit and expiry', async () => {
    mockListInvites.mockResolvedValue([
      makeInvite({ code: 'Limited001', uses: 3, maxUses: 10, expiresAt: Date.now() + 2 * 3_600_000 }),
      makeInvite({ code: 'Default001', isDefault: true, creator: null, uses: 7 }),
    ]);
    render(<InvitesPanel spaceId="space-1" />);

    const limited = await screen.findByTestId('invite-row-Limited001');
    expect(within(limited).getByText('Limited001')).toBeInTheDocument();
    expect(within(limited).getByText(/Created by Mira/)).toBeInTheDocument();
    expect(within(limited).getByText(/Uses: 3 \/ 10/)).toBeInTheDocument();
    expect(within(limited).getByText(/Expires in 2 hours/)).toBeInTheDocument();

    const fallback = screen.getByTestId('invite-row-Default001');
    expect(within(fallback).getByText('Default')).toBeInTheDocument();
    expect(within(fallback).getByText(/Created by unknown/)).toBeInTheDocument();
    expect(within(fallback).getByText(/Uses: 7 · Never expires/)).toBeInTheDocument();
    expect(screen.getByText('Active links (2)')).toBeInTheDocument();
    expect(mockListInvites).toHaveBeenCalledWith('space-1');
  });

  it('says so when the space has no active links', async () => {
    mockListInvites.mockResolvedValue([]);
    render(<InvitesPanel spaceId="space-1" />);
    expect(await screen.findByText('No active invite links')).toBeInTheDocument();
  });

  it('revokes a link and removes it from the list', async () => {
    const user = userEvent.setup();
    mockListInvites.mockResolvedValue([makeInvite({ code: 'Revoke0001' }), makeInvite({ code: 'Keep000001' })]);
    mockRevokeInvite.mockResolvedValue({ success: true });
    render(<InvitesPanel spaceId="space-1" />);

    const row = await screen.findByTestId('invite-row-Revoke0001');
    await user.click(within(row).getByRole('button', { name: 'Revoke' }));

    expect(mockRevokeInvite).toHaveBeenCalledWith('space-1', 'Revoke0001');
    await waitFor(() => expect(screen.queryByTestId('invite-row-Revoke0001')).not.toBeInTheDocument());
    expect(screen.getByTestId('invite-row-Keep000001')).toBeInTheDocument();
  });

  it('keeps the link and shows the error when the revoke is refused', async () => {
    const user = userEvent.setup();
    mockListInvites.mockResolvedValue([makeInvite({ code: 'Refused001' })]);
    mockRevokeInvite.mockRejectedValue(new HttpError(404, 'Invalid invite code', undefined, 'invite_not_found'));
    render(<InvitesPanel spaceId="space-1" />);

    const row = await screen.findByTestId('invite-row-Refused001');
    await user.click(within(row).getByRole('button', { name: 'Revoke' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('That invite code is not valid.');
    expect(screen.getByTestId('invite-row-Refused001')).toBeInTheDocument();
  });

  it('reads the links from the space\'s own instance', async () => {
    setSpace('https://orbit.example');
    mockRemoteListInvites.mockResolvedValue([makeInvite({ code: 'Remote0001' })]);
    render(<InvitesPanel spaceId="space-1" />);
    expect(await screen.findByTestId('invite-row-Remote0001')).toBeInTheDocument();
    expect(mockRemoteListInvites).toHaveBeenCalledWith('space-1');
    expect(mockListInvites).not.toHaveBeenCalled();
  });
});
