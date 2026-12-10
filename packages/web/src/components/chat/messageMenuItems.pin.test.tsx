import { describe, expect, it, vi } from 'vitest';
import type { MessageWithUser } from '@backspace/shared';

// jsdom has no AudioWorkletNode; the menu's imports reach the voice stack.
vi.mock('../../audio/AudioManager', () => ({
  AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) },
}));
vi.mock('../../i18n', () => ({ default: { t: (key: string) => key } }));

const { buildMessageMenuItems } = await import('./messageMenuItems');

const message = { id: 'm-1', channelId: 'ch-1', content: 'hello', type: 'user', createdAt: 1 } as unknown as MessageWithUser;

function build(over: { canPin?: boolean; isPinned?: boolean; onTogglePin?: () => void }) {
  return buildMessageMenuItems({
    message,
    selectedText: '',
    previousMessageId: null,
    isAuthor: false,
    isDm: false,
    canAddReactions: false,
    canSendMessages: false,
    canManageMessages: over.canPin ?? false,
    onReply: () => {},
    onEdit: () => {},
    onDelete: () => {},
    onReaction: () => {},
    onOpenEmojiPicker: () => {},
    onMarkUnread: () => {},
    canBookmark: false,
    isBookmarked: false,
    onToggleBookmark: () => {},
    canPin: over.canPin,
    isPinned: over.isPinned,
    onTogglePin: over.onTogglePin,
  });
}

describe('message menu: pin', () => {
  it('offers to pin an unpinned message to a user who may pin', () => {
    const item = build({ canPin: true, isPinned: false, onTogglePin: () => {} }).find((i) => i.key === 'pin');
    expect(item).toMatchObject({ type: 'action', label: 'chat:pins.pin' });
  });

  it('offers to unpin a pinned message', () => {
    const item = build({ canPin: true, isPinned: true, onTogglePin: () => {} }).find((i) => i.key === 'pin');
    expect(item).toMatchObject({ type: 'action', label: 'chat:pins.unpinMessage' });
  });

  it('runs the toggle when chosen', () => {
    const onTogglePin = vi.fn();
    const item = build({ canPin: true, onTogglePin }).find((i) => i.key === 'pin');
    if (!item || item.type !== 'action') throw new Error('no pin item');
    item.onClick();
    expect(onTogglePin).toHaveBeenCalledTimes(1);
  });

  it('shows nothing to a user who may not pin, or where pins do not exist', () => {
    expect(build({ canPin: false, onTogglePin: () => {} }).some((i) => i.key === 'pin')).toBe(false);
    expect(build({}).some((i) => i.key === 'pin')).toBe(false);
  });
});
