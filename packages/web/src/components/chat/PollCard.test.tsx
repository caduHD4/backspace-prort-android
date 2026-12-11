import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { MessageWithUser, Poll } from '@backspace/shared';

// jsdom has no AudioWorkletNode; the chat store's imports reach the voice stack.
vi.mock('../../hooks/useWebSocket', () => ({ wsSend: vi.fn(() => true), wsSendAll: vi.fn() }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));

const vote = vi.fn();
const close = vi.fn();
vi.mock('../../stores/spaceStore', async (importActual) => {
  const actual = await importActual<typeof import('../../stores/spaceStore')>();
  return {
    ...actual,
    getChannelOrigin: () => '',
    getApiForOrigin: () => ({ polls: { vote: (id: string, ids: string[]) => vote(id, ids), close: (id: string) => close(id) } }),
  };
});

import { PollCard } from './PollCard';
import { useChatStore } from '../../stores/chatStore';

const NOW = Date.now();

function poll(over: Partial<Poll> = {}): Poll {
  return {
    id: 'p1',
    question: 'Pizza or tacos?',
    options: [
      { id: 'a', text: 'Pizza', votes: 3 },
      { id: 'b', text: 'Tacos', votes: 1 },
    ],
    allowMultiple: false,
    expiresAt: NOW + 3_600_000,
    closedAt: null,
    voterCount: 4,
    myOptionIds: [],
    ...over,
  };
}

function seedMessage(p: Poll): void {
  const message = {
    id: 'm1', channelId: 'c1', userId: 'u', replyToId: null, content: p.question, editedAt: null, createdAt: NOW,
    user: { id: 'u', username: 'u' }, attachments: [], embeds: [], reactions: [], poll: p,
  } as unknown as MessageWithUser;
  useChatStore.setState({ messages: new Map([['c1', [message]]]) });
}

function storedPoll(): Poll | null | undefined {
  return useChatStore.getState().messages.get('c1')?.[0]?.poll;
}

describe('PollCard', () => {
  beforeEach(() => { vote.mockReset(); close.mockReset(); });
  afterEach(cleanup);

  it('hides the results until the reader votes, then shows them', async () => {
    const p = poll();
    seedMessage(p);
    const { rerender } = render(<PollCard poll={p} messageId="m1" channelId="c1" canVote canClose={false} />);
    expect(screen.getByText('Pizza or tacos?')).toBeInTheDocument();
    expect(screen.getByText('Choose one')).toBeInTheDocument();
    expect(screen.queryByText(/3 votes/)).toBeNull();
    expect(screen.getByText('4 people voted')).toBeInTheDocument();

    const voted = poll({ options: [{ id: 'a', text: 'Pizza', votes: 3 }, { id: 'b', text: 'Tacos', votes: 2 }], voterCount: 5, myOptionIds: ['b'] });
    vote.mockResolvedValue(voted);
    fireEvent.click(screen.getByRole('radio', { name: /Tacos/ }));
    await waitFor(() => expect(storedPoll()?.myOptionIds).toEqual(['b']));
    expect(vote).toHaveBeenCalledWith('p1', ['b']);

    rerender(<PollCard poll={storedPoll()!} messageId="m1" channelId="c1" canVote canClose={false} />);
    expect(screen.getByRole('radio', { name: /Tacos/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText(/2 votes · 40%/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove vote' })).toBeInTheDocument();
  });

  it('toggles options on a multiple-choice poll', async () => {
    const p = poll({ allowMultiple: true, myOptionIds: ['a'] });
    seedMessage(p);
    vote.mockResolvedValue({ ...p, myOptionIds: ['a', 'b'] });
    render(<PollCard poll={p} messageId="m1" channelId="c1" canVote canClose={false} />);
    expect(screen.getByText('Choose one or more')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('checkbox', { name: /Tacos/ }));
    await waitFor(() => expect(vote).toHaveBeenCalledWith('p1', ['a', 'b']));
  });

  it('shows results and no voting on an ended poll, and offers no end button', () => {
    const p = poll({ closedAt: NOW - 1 });
    render(<PollCard poll={p} messageId="m1" channelId="c1" canVote canClose />);
    expect(screen.getByText('Ended early')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: /Pizza/ })).toBeDisabled();
    expect(screen.getByText(/3 votes · 75%/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'End poll' })).toBeNull();
  });

  it('treats a poll whose time ran out as ended', () => {
    render(<PollCard poll={poll({ expiresAt: NOW - 1000 })} messageId="m1" channelId="c1" canVote canClose />);
    expect(screen.getByText('Poll ended')).toBeInTheDocument();
  });

  it('lets someone allowed end it', async () => {
    const p = poll();
    seedMessage(p);
    close.mockResolvedValue({ ...p, closedAt: NOW });
    render(<PollCard poll={p} messageId="m1" channelId="c1" canVote canClose />);
    fireEvent.click(screen.getByRole('button', { name: 'End poll' }));
    await waitFor(() => expect(storedPoll()?.closedAt).toBe(NOW));
  });

  it('shows results to a reader who may not vote', () => {
    render(<PollCard poll={poll()} messageId="m1" channelId="c1" canVote={false} canClose={false} />);
    expect(screen.getByRole('radio', { name: /Pizza/ })).toBeDisabled();
    expect(screen.getByText(/3 votes/)).toBeInTheDocument();
  });
});

describe('chatStore poll updates', () => {
  it('keeps the reader\'s own choices when a broadcast carries none', () => {
    seedMessage(poll({ myOptionIds: ['a'] }));
    const broadcast: Poll = { ...poll({ voterCount: 9 }), myOptionIds: undefined };
    useChatStore.getState().setMessagePoll('c1', 'm1', broadcast);
    expect(storedPoll()).toMatchObject({ voterCount: 9, myOptionIds: ['a'] });
    useChatStore.getState().setMessagePoll('c1', 'm1', broadcast, ['b']);
    expect(storedPoll()?.myOptionIds).toEqual(['b']);
  });

  it('keeps them across a message_updated broadcast', () => {
    seedMessage(poll({ myOptionIds: ['a'] }));
    const current = useChatStore.getState().messages.get('c1')![0];
    const broadcast: Poll = { ...poll(), myOptionIds: undefined };
    useChatStore.getState().updateMessage({ ...current, poll: broadcast });
    expect(storedPoll()?.myOptionIds).toEqual(['a']);
  });
});
