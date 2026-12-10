import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../hooks/useWebSocket', () => ({
  wsSend: vi.fn(),
  wsSendAll: vi.fn(),
}));

vi.mock('../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

const ackSpace = vi.fn();
const ackAllDms = vi.fn();
const originsAsked: string[] = [];
vi.mock('../utils/crossStoreResolvers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../utils/crossStoreResolvers')>()),
  getApiForOrigin: (origin: string) => {
    originsAsked.push(origin);
    return { readStates: { ackSpace, ackAllDms } };
  },
}));

import { useChatStore } from '../stores/chatStore';
import { useSpaceStore } from '../stores/spaceStore';
import { useUIStore } from '../stores/uiStore';
import { markAllDmsAsRead, markSpaceAsRead, unreadChannelIdsOfSpace } from './markAsRead';

const REMOTE = 'https://remote.example';

function seedStores(): void {
  useSpaceStore.setState({
    channelToSpaceMap: new Map([['home-1', 'sp-home'], ['remote-1', 'sp-remote'], ['remote-2', 'sp-remote'], ['clash', 'sp-home']]),
    channelOriginMap: new Map([['home-1', ''], ['remote-1', REMOTE], ['remote-2', REMOTE], ['clash', REMOTE]]),
    dmChannels: [],
  });
  useChatStore.setState({
    readStates: new Map([['remote-1', '5']]),
    unreadChannels: new Set(['home-1', 'remote-1', 'remote-2', 'clash']),
  });
  useUIStore.setState({ toasts: [] });
}

beforeEach(() => {
  ackSpace.mockReset();
  ackAllDms.mockReset();
  originsAsked.length = 0;
  seedStores();
});

describe('markSpaceAsRead', () => {
  it('lists only the unread channels of the space on its own origin', () => {
    expect(unreadChannelIdsOfSpace('sp-remote', REMOTE).sort()).toEqual(['remote-1', 'remote-2']);
    expect(unreadChannelIdsOfSpace('sp-home', '')).toEqual(['home-1']);
    expect(unreadChannelIdsOfSpace('sp-home', REMOTE)).toEqual(['clash']);
  });

  it('asks the space origin, clears the dots at once and applies the acked pointers', async () => {
    let release: (value: { acked: Array<{ channelId: string; messageId: string }> }) => void = () => {};
    ackSpace.mockReturnValue(new Promise((resolve) => { release = resolve; }));

    const pending = markSpaceAsRead('sp-remote', REMOTE);
    expect(originsAsked).toEqual([REMOTE]);
    expect(ackSpace).toHaveBeenCalledWith('sp-remote');
    // Optimistic: the dots are gone before the server answers; other spaces keep theirs.
    expect([...useChatStore.getState().unreadChannels].sort()).toEqual(['clash', 'home-1']);

    release({ acked: [{ channelId: 'remote-1', messageId: '9' }, { channelId: 'remote-2', messageId: '7' }] });
    await pending;
    const { readStates } = useChatStore.getState();
    expect(readStates.get('remote-1')).toBe('9');
    expect(readStates.get('remote-2')).toBe('7');
  });

  it('does not call the server when nothing is unread', async () => {
    await markSpaceAsRead('sp-other', REMOTE);
    expect(ackSpace).not.toHaveBeenCalled();
    expect(originsAsked).toEqual([]);
  });

  it('puts the dots back and warns when the request fails', async () => {
    ackSpace.mockRejectedValue(new Error('network'));
    await markSpaceAsRead('sp-remote', REMOTE);
    expect(useChatStore.getState().unreadChannels.has('remote-1')).toBe(true);
    expect(useChatStore.getState().unreadChannels.has('remote-2')).toBe(true);
    expect(useUIStore.getState().toasts.at(-1)?.type).toBe('warning');
  });
});

describe('markAllDmsAsRead', () => {
  it('sends one request per origin that serves unread DMs', async () => {
    useSpaceStore.setState({
      dmChannels: [{ id: 'dm-home' }, { id: 'dm-remote' }, { id: 'dm-read' }] as never,
      channelOriginMap: new Map([['dm-home', ''], ['dm-remote', REMOTE], ['dm-read', '']]),
    });
    useChatStore.setState({ unreadChannels: new Set(['dm-home', 'dm-remote']) });
    ackAllDms.mockResolvedValue({ acked: [] });

    await markAllDmsAsRead();

    expect(ackAllDms).toHaveBeenCalledTimes(2);
    expect([...originsAsked].sort()).toEqual(['', REMOTE]);
    expect(useChatStore.getState().unreadChannels.size).toBe(0);
  });
});
