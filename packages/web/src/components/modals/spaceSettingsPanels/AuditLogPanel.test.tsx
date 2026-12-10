import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { User } from '@backspace/shared';
import type { SpaceAuditEntry, SpaceAuditLogResponse } from '@backspace/shared/src/auditLog';

// Reached transitively via spaceStore -> chatStore -> useWebSocket -> voiceStore.
vi.mock('../../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }),
  },
}));

import { MemoryRouter } from 'react-router-dom';
import { AuditLogPanel, AUDIT_LOG_PANEL_PAGE_SIZE } from './AuditLogPanel';
import { SpaceSettingsModal } from '../SpaceSettings';
import { useSpaceStore, type TaggedSpace } from '../../../stores/spaceStore';
import { useUIStore } from '../../../stores/uiStore';
import { api, type BackspaceApiClient, type SpaceAuditLogQuery } from '../../../api/client';
import { setApiForOriginResolver } from '../../../utils/crossStoreResolvers';
import { PermissionBits, permissionsToString } from '../../../utils/permissions';

const SPACE_ID = 'space-1';
const ORBIT = 'https://orbit.example';

const SPACE: TaggedSpace = {
  id: SPACE_ID, name: 'Space', icon: null, banner: null, avatarColor: null, ownerId: 'owner',
  inviteCode: null, visibility: 'public', directoryListed: false, description: null, createdAt: 1, _instanceOrigin: ORBIT,
};

function user(id: string, displayName: string): User {
  return {
    id, username: id, displayName, avatar: null, banner: null, accentColor: null, avatarColor: null, bio: null,
    status: 'online', customStatus: null, isAdmin: false, createdAt: 1, homeInstance: null, homeUserId: null,
    replicatedInstances: [],
  };
}

const ANA = user('ana-local', 'ana');

function entry(id: string, fields: Partial<SpaceAuditEntry>): SpaceAuditEntry {
  return {
    id, spaceId: SPACE_ID, actor: ANA, action: 'member_ban', targetType: 'user', targetId: 'bia',
    targetLabel: 'bia', details: null, createdAt: Date.now() - 60_000, ...fields,
  };
}

function remoteClient(pages: SpaceAuditLogResponse[]) {
  // The arguments are read back through the mock's calls.
  const auditLog = vi.fn<(spaceId: string, query?: SpaceAuditLogQuery) => Promise<SpaceAuditLogResponse>>(async () => {
    const next = pages.shift();
    if (!next) throw new Error('no more pages');
    return next;
  });
  return { client: { spaces: { auditLog } } as unknown as BackspaceApiClient, auditLog };
}

beforeEach(() => {
  useUIStore.setState({ activeModal: null, modalData: {}, isMobile: false });
  useSpaceStore.setState({
    spaces: [SPACE],
    currentSpaceId: SPACE_ID,
    spacePermissions: new Map([[SPACE_ID, permissionsToString(PermissionBits.VIEW_AUDIT_LOG)]]),
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  setApiForOriginResolver(() => api);
});

describe('AuditLogPanel', () => {
  it('asks the space\'s own instance and renders a sentence per entry', async () => {
    const remote = remoteClient([{
      entries: [
        entry('3', { action: 'channel_update', targetType: 'channel', targetLabel: 'general', details: { changes: ['name', 'slowmodeSeconds'] } }),
        entry('2', { details: { reason: 'spam' } }),
      ],
      hasMore: false,
    }]);
    const homeSpy = vi.spyOn(api.spaces, 'auditLog');
    setApiForOriginResolver((origin) => (origin === ORBIT ? remote.client : api));

    render(<AuditLogPanel spaceId={SPACE_ID} />);

    expect(await screen.findByText('ana changed #general')).toBeInTheDocument();
    expect(screen.getByText('Changed: name and slowmode')).toBeInTheDocument();
    expect(screen.getByText('ana banned bia')).toBeInTheDocument();
    expect(screen.getByText('Reason: spam')).toBeInTheDocument();
    expect(remote.auditLog).toHaveBeenCalledWith(SPACE_ID, { limit: AUDIT_LOG_PANEL_PAGE_SIZE });
    expect(homeSpy).not.toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('loads the next page from the oldest entry shown', async () => {
    const remote = remoteClient([
      { entries: [entry('9', { targetLabel: 'bia' })], hasMore: true },
      { entries: [entry('4', { action: 'member_kick', targetLabel: 'caio' })], hasMore: false },
    ]);
    setApiForOriginResolver(() => remote.client);
    const actor = userEvent.setup({ delay: null });

    render(<AuditLogPanel spaceId={SPACE_ID} />);
    await actor.click(await screen.findByRole('button', { name: 'Load more' }));

    expect(await screen.findByText('ana kicked caio')).toBeInTheDocument();
    expect(screen.getByText('ana banned bia')).toBeInTheDocument();
    expect(remote.auditLog).toHaveBeenLastCalledWith(SPACE_ID, { before: '9', limit: AUDIT_LOG_PANEL_PAGE_SIZE });
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
  });

  it('refetches with the action filter, and names a deleted actor', async () => {
    const remote = remoteClient([
      { entries: [], hasMore: false },
      { entries: [entry('5', { actor: null, action: 'role_delete', targetType: 'role', targetLabel: 'Helpers' })], hasMore: false },
    ]);
    setApiForOriginResolver(() => remote.client);
    const actor = userEvent.setup({ delay: null });

    render(<AuditLogPanel spaceId={SPACE_ID} />);
    expect(await screen.findByText('No actions recorded yet.')).toBeInTheDocument();
    await actor.selectOptions(screen.getByLabelText('Action'), 'role_delete');

    expect(await screen.findByText('A deleted user deleted the role Helpers')).toBeInTheDocument();
    expect(remote.auditLog).toHaveBeenLastCalledWith(SPACE_ID, { limit: AUDIT_LOG_PANEL_PAGE_SIZE, action: 'role_delete' });
  });
});

describe('Space Settings audit log tab', () => {
  async function openSettings(): Promise<void> {
    render(<MemoryRouter><SpaceSettingsModal /></MemoryRouter>);
    act(() => { useUIStore.getState().openModal('spaceSettings'); });
    await act(async () => {});
  }

  it('is shown to a member with VIEW_AUDIT_LOG', async () => {
    await openSettings();
    expect(screen.getByRole('button', { name: 'Audit Log' })).toBeInTheDocument();
  });

  it('is hidden without the permission', async () => {
    useSpaceStore.setState({ spacePermissions: new Map([[SPACE_ID, permissionsToString(PermissionBits.MANAGE_SPACE)]]) });
    await openSettings();
    expect(screen.queryByRole('button', { name: 'Audit Log' })).not.toBeInTheDocument();
  });
});
