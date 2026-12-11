import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { User, UserBlock } from '@backspace/shared';
import i18n from '../../../i18n';
import { useAuthStore } from '../../../stores/authStore';
import { useSocialStore } from '../../../stores/socialStore';
import { blockKeyOf, blockTargetFor, isBlockedRow, useBlockStore } from '../../../stores/blockStore';
import { blockMenuItems, friendshipMenuItems } from './memberSocialActions';

vi.mock('../../../audio/AudioManager', () => ({ AudioManager: { getInstance: vi.fn().mockReturnValue({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) } }));

const user = (id: string, extra: Partial<User> = {}): User => ({
  id, username: id, displayName: id, avatar: null, banner: null, accentColor: null,
  avatarColor: null, bio: null, status: 'online', customStatus: null, isAdmin: false, replicatedInstances: [], createdAt: 1, homeInstance: null, homeUserId: null,
  ...extra,
});
const t = i18n.getFixedT('en', ['spaces', 'social', 'common'] as const);
const host = window.location.host;

function blocked(homeUserId: string, homeInstance: string): UserBlock {
  return { homeUserId, homeInstance, createdAt: 1, user: null };
}

beforeEach(() => {
  useAuthStore.setState({ user: user('viewer') });
  useSocialStore.setState({ friends: [], requests: [] });
  useBlockStore.getState().reset();
});

describe('block menu items', () => {
  it('offers Block, which opens the confirmation instead of blocking at once', () => {
    const target = user('target');
    const block = vi.spyOn(useBlockStore.getState(), 'block');
    const menu = blockMenuItems(target, '', t);
    expect(menu.map((item) => [item.key, item.label, item.danger])).toEqual([['block', 'Block', true]]);
    menu[0]!.onClick();
    expect(useBlockStore.getState().pending).toEqual({ user: target, origin: '' });
    expect(block).not.toHaveBeenCalled();
  });

  it('offers Unblock for a blocked person and hides Add Friend', () => {
    const target = user('target');
    useBlockStore.getState().applyAdded(blocked('target', host), '');
    const unblock = vi.spyOn(useBlockStore.getState(), 'unblock').mockResolvedValue(undefined);
    const menu = blockMenuItems(target, '', t);
    expect(menu.map((item) => item.key)).toEqual(['unblock']);
    menu[0]!.onClick();
    expect(unblock).toHaveBeenCalledWith(target, '');
    expect(friendshipMenuItems(target, '', t)).toEqual([]);
  });

  it('offers nothing for oneself or a deleted account', () => {
    expect(blockMenuItems(user('viewer'), '', t)).toEqual([]);
    expect(blockMenuItems(user('gone', { isDeleted: true }), '', t)).toEqual([]);
  });

  it('matches every instance row of a blocked person by their identity', () => {
    useBlockStore.getState().applyAdded(blocked('dave', 'orbit.test'), '');
    const keys = useBlockStore.getState().keys;
    // The replicated row this instance holds, and dave's own row on orbit.
    expect(isBlockedRow(keys, user('stub-1', { homeUserId: 'dave', homeInstance: 'orbit.test' }), '')).toBe(true);
    expect(isBlockedRow(keys, user('dave'), 'https://orbit.test')).toBe(true);
    // Another person with the same id on another instance.
    expect(isBlockedRow(keys, user('dave'), 'https://nova.test')).toBe(false);
    expect(keys.has(blockKeyOf({ homeUserId: 'dave', homeInstance: 'https://orbit.test:8443' }))).toBe(true);
  });

  it('names the person to the home by row id when the home issued a native row, else by identity', () => {
    expect(blockTargetFor(user('bob'), '', '')).toEqual({ userId: 'bob' });
    expect(blockTargetFor(user('stub', { homeUserId: 'dave', homeInstance: 'orbit.test' }), '', '')).toEqual({ homeUserId: 'dave', homeInstance: 'orbit.test' });
    expect(blockTargetFor(user('dave'), 'https://orbit.test', '')).toEqual({ homeUserId: 'dave', homeInstance: 'orbit.test' });
    expect(blockTargetFor(user('legacy', { homeInstance: 'orbit.test' }), '', '')).toBeNull();
  });

  it('applies a removal from another tab and ignores one it does not hold', () => {
    useBlockStore.getState().applyAdded(blocked('dave', 'orbit.test'), '');
    const before = useBlockStore.getState().blocks;
    useBlockStore.getState().applyRemoved('someone', 'orbit.test');
    expect(useBlockStore.getState().blocks).toBe(before);
    useBlockStore.getState().applyRemoved('dave', 'orbit.test');
    expect(useBlockStore.getState().blocks).toEqual([]);
  });
});
