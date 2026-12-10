import { beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_CHAT_FONT_SIZE,
  normalizeChatFontSize,
  normalizeMessageDensity,
  useMessageDisplayStore,
} from './messageDisplayStore';

describe('messageDisplayStore', () => {
  beforeEach(() => {
    localStorage.clear();
    useMessageDisplayStore.setState({ density: 'cozy', chatFontSize: DEFAULT_CHAT_FONT_SIZE });
  });

  it('defaults to the current look', () => {
    expect(useMessageDisplayStore.getState().density).toBe('cozy');
    expect(useMessageDisplayStore.getState().chatFontSize).toBe(15);
  });

  it('normalises density and clamps font size to 12-20', () => {
    expect(normalizeMessageDensity('compact')).toBe('compact');
    expect(normalizeMessageDensity('huge')).toBe('cozy');
    expect(normalizeChatFontSize(8)).toBe(12);
    expect(normalizeChatFontSize(40)).toBe(20);
    expect(normalizeChatFontSize(16.4)).toBe(16);
    expect(normalizeChatFontSize('16')).toBe(15);
    expect(normalizeChatFontSize(Number.NaN)).toBe(15);
  });

  it('persists both values to localStorage', () => {
    useMessageDisplayStore.getState().setDensity('compact');
    useMessageDisplayStore.getState().setChatFontSize(18);
    const stored = JSON.parse(localStorage.getItem('backspace-message-display') ?? '{}') as { state: { density: string; chatFontSize: number } };
    expect(stored.state).toEqual({ density: 'compact', chatFontSize: 18 });
  });

  it('rehydrates stored values and repairs invalid ones', async () => {
    localStorage.setItem('backspace-message-display', JSON.stringify({ state: { density: 'compact', chatFontSize: 99 }, version: 0 }));
    await useMessageDisplayStore.persist.rehydrate();
    expect(useMessageDisplayStore.getState().density).toBe('compact');
    expect(useMessageDisplayStore.getState().chatFontSize).toBe(20);
  });
});
