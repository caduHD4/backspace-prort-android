import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MessageWithUser, User } from '@backspace/shared';
import { useAuthStore } from '../../stores/authStore';
import { useBlockStore } from '../../stores/blockStore';
import { useSpaceStore } from '../../stores/spaceStore';
import { Message } from './Message';

vi.mock('../../hooks/useWebSocket', () => ({ wsSend: vi.fn() }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: {
    getInstance: vi.fn().mockReturnValue({
      setOutputDevice: vi.fn(),
      setVolume: vi.fn(),
    }),
  },
}));

function makeUser(id: string, extra: Partial<User> = {}): User {
  return {
    id, username: id, displayName: id, avatar: null, banner: null, accentColor: null, avatarColor: null,
    bio: null, status: 'online', customStatus: null, isAdmin: false, createdAt: 1,
    homeInstance: null, homeUserId: null, replicatedInstances: [],
    ...extra,
  };
}

const me = makeUser('me');
// A replicated row of dave, whose home is orbit.
const dave = makeUser('dave-stub', { username: 'dave@orbit.test', displayName: 'Dave', homeUserId: 'dave', homeInstance: 'orbit.test' });

function message(channel: { channelId: string } | { dmChannelId: string }, author: User): MessageWithUser {
  return {
    id: 'msg-1',
    channelId: 'channelId' in channel ? channel.channelId : '',
    dmChannelId: 'dmChannelId' in channel ? channel.dmChannelId : '',
    userId: author.id,
    content: 'secret words',
    editedAt: null,
    createdAt: 1,
    user: author,
    attachments: [],
    embeds: [],
    reactions: [],
  } as unknown as MessageWithUser;
}

function renderMessage(m: MessageWithUser) {
  return render(<Message message={m} isCompact={false} isFirstInGroup={true} previousMessageId={null} />);
}

beforeEach(() => {
  useAuthStore.setState({ user: me });
  useSpaceStore.setState({ channelOriginMap: new Map([['space-ch', ''], ['dm-1', '']]) });
  useBlockStore.getState().reset();
  useBlockStore.getState().applyAdded({ homeUserId: 'dave', homeInstance: 'orbit.test', createdAt: 1, user: null }, '');
});

afterEach(() => {
  useAuthStore.setState({ user: null });
  useSpaceStore.setState({ channelOriginMap: new Map() });
  useBlockStore.getState().reset();
});

describe('Message from a blocked author', () => {
  it('collapses a space message into a "Blocked message" row until Show', () => {
    renderMessage(message({ channelId: 'space-ch' }, dave));
    expect(screen.getByTestId('blocked-message-row')).toHaveTextContent('Blocked message');
    expect(screen.queryByText('secret words')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Show' }));
    expect(screen.getByText('secret words')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Hide' })).toHaveAttribute('aria-expanded', 'true');

    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.queryByText('secret words')).not.toBeInTheDocument();
  });

  it('shows messages from people who are not blocked', () => {
    renderMessage(message({ channelId: 'space-ch' }, makeUser('carol')));
    expect(screen.queryByTestId('blocked-message-row')).not.toBeInTheDocument();
    expect(screen.getByText('secret words')).toBeInTheDocument();
  });

  it('does not fold DM messages', () => {
    renderMessage(message({ dmChannelId: 'dm-1' }, dave));
    expect(screen.queryByTestId('blocked-message-row')).not.toBeInTheDocument();
    expect(screen.getByText('secret words')).toBeInTheDocument();
  });
});
