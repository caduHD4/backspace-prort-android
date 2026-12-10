import { describe, it, expect } from 'vitest';
import type { Channel, ChannelCategory } from '@backspace/shared';
import { nextChannelId, nextUnreadId, visibleTextChannelOrder } from './channelNavigation';

const ch = (id: string, position: number, categoryId: string | null, type: 'text' | 'voice' = 'text'): Channel => ({
  id, spaceId: 's', name: id, type, topic: null, position, categoryId, createdAt: 0,
});
const cat = (id: string, position: number): ChannelCategory => ({ id, spaceId: 's', name: id, position, createdAt: 0 } as ChannelCategory);
const VIEW = '2';

describe('nextChannelId', () => {
  const order = ['a', 'b', 'c'];
  it('moves and wraps', () => {
    expect(nextChannelId(order, 'a', 1)).toBe('b');
    expect(nextChannelId(order, 'c', 1)).toBe('a');
    expect(nextChannelId(order, 'a', -1)).toBe('c');
  });
  it('starts at an end when the current item is not listed', () => {
    expect(nextChannelId(order, 'x', 1)).toBe('a');
    expect(nextChannelId(order, null, -1)).toBe('c');
  });
  it('returns null for empty or single lists', () => {
    expect(nextChannelId([], 'a', 1)).toBeNull();
    expect(nextChannelId(['a'], 'a', 1)).toBeNull();
  });
});

describe('nextUnreadId', () => {
  const order = ['a', 'b', 'c', 'd'];
  it('finds the nearest unread in each direction with wrap', () => {
    const unread = new Set(['a', 'c']);
    expect(nextUnreadId(order, 'b', 1, unread)).toBe('c');
    expect(nextUnreadId(order, 'b', -1, unread)).toBe('a');
    expect(nextUnreadId(order, 'c', 1, unread)).toBe('a');
  });
  it('never returns the current item and handles none unread', () => {
    expect(nextUnreadId(order, 'a', 1, new Set(['a']))).toBeNull();
    expect(nextUnreadId(order, 'a', 1, new Set())).toBeNull();
  });
  it('works when nothing is open', () => {
    expect(nextUnreadId(order, null, 1, new Set(['b', 'd']))).toBe('b');
    expect(nextUnreadId(order, null, -1, new Set(['b', 'd']))).toBe('d');
  });
});

describe('visibleTextChannelOrder', () => {
  const channels = [ch('u2', 2, null), ch('u1', 1, null), ch('c1a', 1, 'k1'), ch('c1v', 2, 'k1', 'voice'), ch('c2a', 1, 'k2'), ch('hidden', 3, null)];
  const categories = [cat('k2', 2), cat('k1', 1)];
  const perms = new Map(channels.filter((c) => c.id !== 'hidden').map((c) => [c.id, VIEW]));
  it('lists uncategorized first, then categories, skipping voice and unviewable', () => {
    expect(visibleTextChannelOrder(channels, categories, new Set(), perms)).toEqual(['u1', 'u2', 'c1a', 'c2a']);
  });
  it('skips collapsed categories', () => {
    expect(visibleTextChannelOrder(channels, categories, new Set(['k1']), perms)).toEqual(['u1', 'u2', 'c2a']);
  });
});
