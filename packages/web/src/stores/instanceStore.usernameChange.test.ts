import { describe, it, expect, beforeEach, vi } from 'vitest';
import type { User } from '@backspace/shared';
import type { BackspaceApiClient } from '../api/client';

// ── Fixtures ────────────────────────────────────────────────────────────────
// Obvious fakes only. HOME_PASSWORD is the value that must never leave the
// user's home instance; ISSUED_SECRET is what the home instance hands out for
// the remote being connected to.
const HOME_PASSWORD = 'fake-home-password';
const ISSUED_SECRET = 'fake-issued-secret-for-orbit';

// ── Home-instance API (`api`) ───────────────────────────────────────────────
const verifyPassword = vi.fn(async () => ({ valid: true }));
const federationCredential = vi.fn(
  async (data: { origin: string; markProvisioned?: boolean }) => ({
    origin: data.origin,
    secret: ISSUED_SECRET,
    provisioned: false,
  }),
);
const ensurePeered = vi.fn(async () => ({ peeringStatus: 'active' }));

// ── Target-instance API (built by `createApiClient`) ────────────────────────
const remoteRegister = vi.fn();
const remoteLogin = vi.fn();
const remoteInfo = vi.fn(async () => ({ name: 'Orbit' }));

// Keep the real exports: HttpError is what the store inspects on a failed
// remote registration.
vi.mock('../api/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/client')>()),
  api: {
    users: {
      verifyPassword: () => verifyPassword(),
      federationCredential: (data: { origin: string; markProvisioned?: boolean }) =>
        federationCredential(data),
      update: vi.fn(async () => ({})),
      getFederationRegistry: vi.fn(async () => ({ registry: [], updatedAt: 0 })),
      putFederationRegistry: vi.fn(async () => ({ ok: true, updatedAt: 1 })),
      me: vi.fn(),
    },
    federation: { ensurePeered: () => ensurePeered() },
  },
  createApiClient: (origin: string) => ({
    auth: {
      register: (data: unknown) => remoteRegister(origin, data),
      login: (data: unknown) => remoteLogin(origin, data),
    },
    instance: { info: () => remoteInfo() },
    users: { reattach: vi.fn(), changePassword: vi.fn() },
    dm: { list: vi.fn(async () => []) },
  }),
}));

vi.mock('../hooks/useWebSocket', () => ({
  connectInstance: vi.fn(),
  disconnectInstance: vi.fn(),
  disconnectAllRemote: vi.fn(),
}));
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));

// Native (non-federated) primary user: the browsing instance IS the home.
const NATIVE_USER: Partial<User> = {
  id: 'user-1',
  username: 'erin',
  displayName: 'Erin',
  homeInstance: null,
  homeUserId: 'user-1',
  replicatedInstances: [],
};

// Mutable holder so a test can switch the session to a federated identity
// browsing somebody else's instance.
const session: { user: Partial<User> | null } = { user: NATIVE_USER };

vi.mock('./authStore', async () => {
  const state = { get user() { return session.user; }, token: 'tok' };
  return (await import('../test/authStoreMock')).authStoreMock(() => state);
});

import { useInstanceStore } from './instanceStore';
import type { ConnectedInstance } from './instanceStore';

const REMOTE = 'https://orbit.example';

function authResponse(overrides: Partial<User> = {}) {
  return {
    token: 'remote-token-1',
    user: {
      id: 'remote-1',
      username: 'erin@nova.example',
      homeInstance: 'nova.example',
      homeUserId: 'user-1',
      ...overrides,
    } as User,
  };
}

beforeEach(() => {
  verifyPassword.mockClear();
  federationCredential.mockClear();
  ensurePeered.mockClear();
  remoteRegister.mockReset();
  remoteLogin.mockReset();
  remoteInfo.mockClear();
  localStorage.clear();
  session.user = NATIVE_USER;
  useInstanceStore.setState({
    instances: [], registry: new Map(), registryUpdatedAt: 0,
    _autoConnectDone: false, _registrySyncReady: false, isLoading: false, error: null,
  });
  // jsdom's default location is http://localhost:3000 — make it the user's home.
  Object.defineProperty(window, 'location', {
    value: new URL('https://nova.example/'),
    writable: true,
  });
});

// After a username change on the home (auth.md, "Username change") the
// account is `erin_b` here, while orbit still knows it as `erin@nova.example`
// until it renames its row from the home's profile relay.
const RENAMED: Partial<User> = { ...NATIVE_USER, username: 'erin_b' };

describe('a remote instance after a home username change', () => {
  it('signs in with the name the remote knew before registering the new one', async () => {
    session.user = RENAMED;
    useInstanceStore.setState({
      registry: new Map([[REMOTE, {
        origin: REMOTE, label: 'Orbit', username: 'erin@nova.example', remoteUserId: 'remote-1',
        status: 'disconnected', addedAt: 1, lastConnectedAt: 1, disconnectedAt: 2, errorMessage: null,
      }]]),
    });
    remoteLogin.mockResolvedValue(authResponse());

    await useInstanceStore.getState().connectToRemote(REMOTE, HOME_PASSWORD);

    expect(remoteLogin).toHaveBeenCalledWith(REMOTE, { username: 'erin@nova.example', password: ISSUED_SECRET });
    expect(remoteRegister).not.toHaveBeenCalled();
    const live = useInstanceStore.getState().instances.find((i) => i.origin === REMOTE);
    expect(live?.username).toBe('erin@nova.example');
  });

  it('registers under the new name only when the old one does not sign in', async () => {
    session.user = RENAMED;
    useInstanceStore.setState({
      registry: new Map([[REMOTE, {
        origin: REMOTE, label: 'Orbit', username: 'erin@nova.example', remoteUserId: 'remote-1',
        status: 'disconnected', addedAt: 1, lastConnectedAt: 1, disconnectedAt: 2, errorMessage: null,
      }]]),
    });
    remoteLogin.mockRejectedValue(new Error('invalid credentials'));
    remoteRegister.mockResolvedValue(authResponse({ username: 'erin_b@nova.example' }));

    await useInstanceStore.getState().connectToRemote(REMOTE, HOME_PASSWORD);

    expect(remoteRegister).toHaveBeenCalledWith(REMOTE, expect.objectContaining({ username: 'erin_b@nova.example' }));
  });

  it('takes the new name from the remote\'s own report of the account\'s row', () => {
    const live: ConnectedInstance = {
      origin: REMOTE, label: 'Orbit', token: 't', username: 'erin@nova.example', status: 'connected',
      user: authResponse().user, api: {} as BackspaceApiClient,
    };
    useInstanceStore.setState({
      instances: [live],
      registry: new Map([[REMOTE, {
        origin: REMOTE, label: 'Orbit', username: 'erin@nova.example', remoteUserId: 'remote-1',
        status: 'connected', addedAt: 1, lastConnectedAt: 1, disconnectedAt: null, errorMessage: null,
      }]]),
    });

    useInstanceStore.getState().applyOwnRemoteRow(REMOTE, { ...live.user, username: 'erin_b@nova.example' });

    const state = useInstanceStore.getState();
    expect(state.instances[0]?.username).toBe('erin_b@nova.example');
    expect(state.registry.get(REMOTE)?.username).toBe('erin_b@nova.example');
    expect(localStorage.getItem('backspace_instances_user-1')).toContain('erin_b@nova.example');
  });

  it('ignores a row that is not the account\'s own there', () => {
    const live: ConnectedInstance = {
      origin: REMOTE, label: 'Orbit', token: 't', username: 'erin@nova.example', status: 'connected',
      user: authResponse().user, api: {} as BackspaceApiClient,
    };
    useInstanceStore.setState({ instances: [live] });
    useInstanceStore.getState().applyOwnRemoteRow(REMOTE, { ...live.user, id: 'someone-else', username: 'x@nova.example' });
    expect(useInstanceStore.getState().instances[0]?.username).toBe('erin@nova.example');
  });
});
