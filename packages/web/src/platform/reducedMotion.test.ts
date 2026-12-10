import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyReducedMotion, prefersReducedMotion, resolveReducedMotion, watchReducedMotion } from './reducedMotion';
import { normalizeReducedMotion, useReducedMotionStore } from '../stores/reducedMotionStore';

function stubSystem(initial: boolean) {
  let matches = initial;
  const listeners = new Set<() => void>();
  const query = {
    get matches() { return matches; },
    addEventListener: (_: string, listener: () => void) => { listeners.add(listener); },
    removeEventListener: (_: string, listener: () => void) => { listeners.delete(listener); },
  };
  vi.stubGlobal('matchMedia', vi.fn(() => query));
  return { flip: () => { matches = !matches; listeners.forEach(listener => listener()); } };
}

describe('reduced motion resolver', () => {
  beforeEach(() => { useReducedMotionStore.setState({ setting: 'system' }); });
  afterEach(() => { vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-reduced-motion'); });

  it.each([
    ['system', false, false],
    ['system', true, true],
    ['always', false, true],
    ['always', true, true],
    ['never', false, false],
    ['never', true, false],
  ] as const)('setting %s with system preference %s resolves to %s', (setting, system, expected) => {
    expect(resolveReducedMotion(setting, system)).toBe(expected);
    stubSystem(system);
    useReducedMotionStore.setState({ setting });
    expect(prefersReducedMotion(window)).toBe(expected);
  });

  it('treats a missing matchMedia as no system preference', () => {
    vi.stubGlobal('matchMedia', undefined);
    expect(prefersReducedMotion(window)).toBe(false);
  });

  it('falls back to the default for stored garbage', () => {
    expect(normalizeReducedMotion('sometimes')).toBe('system');
    expect(normalizeReducedMotion(undefined)).toBe('system');
  });

  it('mirrors the resolved value onto the document root', () => {
    stubSystem(false);
    applyReducedMotion(document);
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('false');
    useReducedMotionStore.getState().setSetting('always');
    applyReducedMotion(document);
    expect(document.documentElement.getAttribute('data-reduced-motion')).toBe('true');
  });

  it('notifies when the setting or the system preference changes, until unsubscribed', () => {
    const system = stubSystem(false);
    const seen: boolean[] = [];
    const stop = watchReducedMotion(window, reduced => seen.push(reduced));
    useReducedMotionStore.getState().setSetting('always');
    system.flip();
    useReducedMotionStore.getState().setSetting('never');
    expect(seen).toEqual([true, true, false]);
    stop();
    useReducedMotionStore.getState().setSetting('system');
    expect(seen).toHaveLength(3);
  });
});
