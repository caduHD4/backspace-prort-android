import { describe, it, expect } from 'vitest';
import { matchAppShortcut, mayFireOnTarget } from './appShortcuts';

const ev = (key: string, mods: Partial<{ ctrlKey: boolean; metaKey: boolean; altKey: boolean; shiftKey: boolean }> = {}) =>
  ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

describe('matchAppShortcut', () => {
  it('uses Ctrl off macOS and Cmd on macOS', () => {
    expect(matchAppShortcut(ev('k', { ctrlKey: true }), false)).toBe('quickSwitcher');
    expect(matchAppShortcut(ev('K', { ctrlKey: true }), false)).toBe('quickSwitcher');
    expect(matchAppShortcut(ev('k', { metaKey: true }), false)).toBeNull();
    expect(matchAppShortcut(ev('k', { metaKey: true }), true)).toBe('quickSwitcher');
    expect(matchAppShortcut(ev('k', { ctrlKey: true }), true)).toBeNull();
  });
  it('matches help with or without Shift', () => {
    expect(matchAppShortcut(ev('/', { ctrlKey: true }), false)).toBe('shortcutsHelp');
    expect(matchAppShortcut(ev('/', { ctrlKey: true, shiftKey: true }), false)).toBe('shortcutsHelp');
  });
  it('matches channel and unread navigation', () => {
    expect(matchAppShortcut(ev('ArrowUp', { altKey: true }), false)).toBe('channelPrevious');
    expect(matchAppShortcut(ev('ArrowDown', { altKey: true }), false)).toBe('channelNext');
    expect(matchAppShortcut(ev('ArrowUp', { altKey: true, shiftKey: true }), false)).toBe('unreadPrevious');
    expect(matchAppShortcut(ev('ArrowDown', { altKey: true, shiftKey: true }), false)).toBe('unreadNext');
    expect(matchAppShortcut(ev('ArrowDown', { altKey: true, ctrlKey: true }), false)).toBeNull();
    expect(matchAppShortcut(ev('ArrowDown'), false)).toBeNull();
  });
});

describe('mayFireOnTarget', () => {
  it('allows modifier shortcuts anywhere', () => {
    const input = document.createElement('input');
    expect(mayFireOnTarget('quickSwitcher', input)).toBe(true);
    expect(mayFireOnTarget('shortcutsHelp', input)).toBe(true);
  });
  it('blocks navigation in editable elements except an empty composer', () => {
    const input = document.createElement('input');
    const composer = document.createElement('textarea');
    composer.setAttribute('data-composer', 'message');
    const other = document.createElement('textarea');
    expect(mayFireOnTarget('channelNext', document.body)).toBe(true);
    expect(mayFireOnTarget('channelNext', input)).toBe(false);
    expect(mayFireOnTarget('channelNext', other)).toBe(false);
    expect(mayFireOnTarget('channelNext', composer)).toBe(true);
    composer.value = 'hi';
    expect(mayFireOnTarget('channelNext', composer)).toBe(false);
  });
});
