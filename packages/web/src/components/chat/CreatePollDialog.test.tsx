import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
// jsdom has no AudioWorkletNode; the chat store's imports reach the voice stack.
vi.mock('../../hooks/useWebSocket', () => ({ wsSend: vi.fn(() => true), wsSendAll: vi.fn() }));
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));

import { CreatePollDialog, pollFormProblem } from './CreatePollDialog';
import { useChatStore } from '../../stores/chatStore';

afterEach(cleanup);

describe('pollFormProblem', () => {
  it('needs a question and two distinct filled options', () => {
    expect(pollFormProblem('', ['a', 'b'])).toBe('question');
    expect(pollFormProblem('q', ['a', ' '])).toBe('options');
    expect(pollFormProblem('q', ['Yes', 'yes'])).toBe('duplicate');
    expect(pollFormProblem('q', ['a', '', 'b'])).toBeNull();
  });
});

describe('CreatePollDialog', () => {
  it('sends the trimmed poll without empty options and closes', async () => {
    const sendPoll = vi.fn().mockResolvedValue(undefined);
    useChatStore.setState({ sendPoll });
    const onClose = vi.fn();
    render(<CreatePollDialog channelId="c1" onClose={onClose} />);

    const send = screen.getByRole('button', { name: 'Send poll' });
    expect(send).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: '  Lunch?  ' } });
    fireEvent.change(screen.getByLabelText('Option 1'), { target: { value: 'Pizza' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add option' }));
    fireEvent.change(screen.getByLabelText('Option 3'), { target: { value: ' Tacos ' } });
    fireEvent.click(screen.getByRole('switch', { name: 'Allow several answers' }));
    fireEvent.change(screen.getByLabelText('Open for'), { target: { value: '72' } });
    fireEvent.click(send);

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(sendPoll).toHaveBeenCalledWith('c1', { question: 'Lunch?', options: ['Pizza', 'Tacos'], allowMultiple: true, durationHours: 72 });
  });

  it('shows the server\'s refusal and stays open', async () => {
    useChatStore.setState({ sendPoll: vi.fn().mockRejectedValue(new Error('nope')) });
    const onClose = vi.fn();
    render(<CreatePollDialog channelId="c1" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText('Question'), { target: { value: 'Q' } });
    fireEvent.change(screen.getByLabelText('Option 1'), { target: { value: 'a' } });
    fireEvent.change(screen.getByLabelText('Option 2'), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send poll' }));
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });
});
