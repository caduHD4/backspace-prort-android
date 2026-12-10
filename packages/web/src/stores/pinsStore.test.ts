import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageWithUser, User } from '@backspace/shared';

// jsdom has no AudioWorkletNode; the stores' imports reach the voice stack.
vi.mock('../audio/AudioManager', () => ({
  AudioManager: { getInstance: () => ({ setOutputDevice: vi.fn(), setVolume: vi.fn(), playSound: vi.fn(() => Promise.resolve(null)) }) },
}));

const list = vi.fn();
const pin = vi.fn();
const unpin = vi.fn();

vi.mock('./spaceStore', async (importActual) => {
  const actual = await importActual<typeof import('./spaceStore')>();
  return {
    ...actual,
    getChannelOrigin: () => '',
    getApiForOrigin: () => ({ pins: { list, pin, unpin } }),
  };
});

const { usePinsStore } = await import('./pinsStore');
const { useChatStore } = await import('./chatStore');
const { useUIStore } = await import('./uiStore');

const author = { id: 'u1', username: 'ana', displayName: null, avatar: null, createdAt: 0, isAdmin: false, replicatedInstances: [] } as unknown as User;

function msg(id: string, pinnedAt: number | null, channelId = 'ch'): MessageWithUser {
  return {
    id, channelId, userId: 'u1', user: author, content: id, type: 'user', createdAt: 1, editedAt: null,
    replyToId: null, replyTo: null, attachments: [], embeds: [], reactions: [], pinnedAt,
  } as MessageWithUser;
}

beforeEach(() => {
  list.mockReset(); pin.mockReset(); unpin.mockReset();
  usePinsStore.setState({ byChannel: new Map() });
  useChatStore.setState({ messages: new Map(), detachedChannels: new Map() });
});

describe('pinsStore', () => {
  it('reads the list lazily, newest pin first', async () => {
    list.mockResolvedValue([msg('a', 10), msg('b', 30), msg('c', 20)]);
    await usePinsStore.getState().load('ch');
    const entry = usePinsStore.getState().byChannel.get('ch');
    expect(entry?.status).toBe('ready');
    expect(entry?.messages.map((m) => m.id)).toEqual(['b', 'c', 'a']);
  });

  it('keeps an error state a retry can leave', async () => {
    list.mockRejectedValueOnce(new Error('down'));
    await usePinsStore.getState().load('ch');
    expect(usePinsStore.getState().byChannel.get('ch')?.status).toBe('error');
    list.mockResolvedValueOnce([msg('a', 1)]);
    await usePinsStore.getState().load('ch');
    expect(usePinsStore.getState().byChannel.get('ch')?.messages).toHaveLength(1);
  });

  it('adds a pin to the top and removes an unpin, and marks the held message', async () => {
    list.mockResolvedValue([msg('a', 10)]);
    await usePinsStore.getState().load('ch');
    useChatStore.setState({ messages: new Map([['ch', [msg('a', 10), msg('b', null)]]]) });

    usePinsStore.getState().applyUpdate('', { channelId: 'ch', messageId: 'b', pinned: true, pinnedAt: 50, message: msg('b', 50) });
    expect(usePinsStore.getState().byChannel.get('ch')?.messages.map((m) => m.id)).toEqual(['b', 'a']);
    expect(useChatStore.getState().messages.get('ch')?.find((m) => m.id === 'b')?.pinnedAt).toBe(50);

    usePinsStore.getState().applyUpdate('', { channelId: 'ch', messageId: 'a', pinned: false, pinnedAt: null });
    expect(usePinsStore.getState().byChannel.get('ch')?.messages.map((m) => m.id)).toEqual(['b']);
    expect(useChatStore.getState().messages.get('ch')?.find((m) => m.id === 'a')?.pinnedAt).toBeNull();
  });

  it('ignores a channel whose list was never read', () => {
    usePinsStore.getState().applyUpdate('', { channelId: 'ch', messageId: 'b', pinned: true, pinnedAt: 5, message: msg('b', 5) });
    expect(usePinsStore.getState().byChannel.has('ch')).toBe(false);
  });

  it('reads again when a change arrives during a read', async () => {
    let finishFirst: (value: MessageWithUser[]) => void = () => {};
    list.mockImplementationOnce(() => new Promise<MessageWithUser[]>((resolve) => { finishFirst = resolve; }));
    list.mockResolvedValueOnce([msg('a', 10), msg('b', 50)]);
    const first = usePinsStore.getState().load('ch');
    usePinsStore.getState().applyUpdate('', { channelId: 'ch', messageId: 'b', pinned: true, pinnedAt: 50, message: msg('b', 50) });
    finishFirst([msg('a', 10)]);
    await first;
    expect(list).toHaveBeenCalledTimes(2);
    expect(usePinsStore.getState().byChannel.get('ch')?.messages.map((m) => m.id)).toEqual(['b', 'a']);
  });

  it('drops a deleted message and follows an edit', async () => {
    list.mockResolvedValue([msg('a', 10), msg('b', 20)]);
    await usePinsStore.getState().load('ch');
    usePinsStore.getState().onMessageUpdated({ ...msg('a', null), content: 'edited' });
    const edited = usePinsStore.getState().byChannel.get('ch')?.messages.find((m) => m.id === 'a');
    expect(edited?.content).toBe('edited');
    expect(edited?.pinnedAt).toBe(10);
    usePinsStore.getState().onMessageDeleted('ch', 'b');
    expect(usePinsStore.getState().byChannel.get('ch')?.messages.map((m) => m.id)).toEqual(['a']);
  });

  it('forgets lists read from an instance that reconnected', async () => {
    list.mockResolvedValue([msg('a', 10)]);
    await usePinsStore.getState().load('ch');
    usePinsStore.getState().invalidateOrigin('');
    expect(usePinsStore.getState().byChannel.size).toBe(0);
  });

  it('pins through the channel origin and marks the message', async () => {
    useChatStore.setState({ messages: new Map([['ch', [msg('b', null)]]]) });
    pin.mockResolvedValue({ pinned: true, pinnedBy: 'u1', pinnedAt: 77 });
    await usePinsStore.getState().setPinned('ch', 'b', true);
    expect(pin).toHaveBeenCalledWith('ch', 'b');
    expect(useChatStore.getState().messages.get('ch')?.[0]?.pinnedAt).toBe(77);
  });

  it('shows a toast when the server refuses', async () => {
    const addToast = vi.spyOn(useUIStore.getState(), 'addToast');
    unpin.mockRejectedValue(new Error('nope'));
    await usePinsStore.getState().setPinned('ch', 'b', false);
    expect(addToast).toHaveBeenCalledWith(expect.stringContaining('nope'), 'warning');
  });
});
