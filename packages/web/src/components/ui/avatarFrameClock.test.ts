import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DECOR_IDLE_ATTRIBUTE } from '../../platform/decorativeMotion';
import { FRAME_ART_FPS, frameArtActive, frameArtCount, frameArtStep, registerFrameArt } from './avatarFrameClock';

const INTERVAL = 1000 / FRAME_ART_FPS;

describe('frameArtActive', () => {
  const base = { motion: 'always' as const, hovered: false, idle: false, visible: true };

  it('moves an always-frame on screen in a window in front', () => {
    expect(frameArtActive(base)).toBe(true);
  });

  it('holds still when the window is idle or the frame is off screen', () => {
    expect(frameArtActive({ ...base, idle: true })).toBe(false);
    expect(frameArtActive({ ...base, visible: false })).toBe(false);
  });

  it('moves a hover-frame only while hovered, and never when idle', () => {
    expect(frameArtActive({ ...base, motion: 'hover' })).toBe(false);
    expect(frameArtActive({ ...base, motion: 'hover', hovered: true })).toBe(true);
    expect(frameArtActive({ ...base, motion: 'hover', hovered: true, idle: true })).toBe(false);
  });
});

describe('frameArtStep', () => {
  it('skips refreshes until a 30 fps interval has passed, keeping the remainder', () => {
    const first = frameArtStep(0, 1000 / 60);
    expect(first.advance).toBe(0);
    const second = frameArtStep(first.carry, 1000 / 60);
    expect(second.advance).toBeCloseTo(INTERVAL);
    expect(second.carry).toBeCloseTo(0);
  });

  it('applies whole intervals only, on a 144 Hz display too', () => {
    let carry = 0;
    let applied = 0;
    for (let i = 0; i < 144; i += 1) {
      const step = frameArtStep(carry, 1000 / 144);
      carry = step.carry;
      applied += step.advance;
    }
    expect(applied / INTERVAL).toBeCloseTo(Math.floor(1000 / INTERVAL), 0);
  });

  it('does not replay a long stall as motion', () => {
    expect(frameArtStep(0, 5000).advance).toBeLessThanOrEqual(100);
    expect(frameArtStep(0, -20)).toEqual({ advance: 0, carry: 0 });
  });
});

describe('registerFrameArt', () => {
  let callbacks: Map<number, FrameRequestCallback>;
  let nextId: number;
  let animation: { currentTime: number | null; playState: string };

  const runFrame = (now: number): void => {
    const pending = [...callbacks.entries()];
    callbacks.clear();
    for (const [, callback] of pending) callback(now);
  };

  const makeSvg = (host: Element = document.body): SVGSVGElement => {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    host.appendChild(svg);
    (svg as unknown as { getAnimations: () => unknown[] }).getAnimations = () => [animation];
    return svg;
  };

  beforeEach(() => {
    callbacks = new Map();
    nextId = 1;
    animation = { currentTime: 0, playState: 'paused' };
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((callback) => {
      const id = nextId++;
      callbacks.set(id, callback);
      return id;
    });
    vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => { callbacks.delete(id); });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.removeAttribute(DECOR_IDLE_ATTRIBUTE);
    document.body.innerHTML = '';
  });

  it('seeks the parts at 30 fps while the frame moves', () => {
    const release = registerFrameArt(makeSvg(), 'always');
    expect(callbacks.size).toBe(1);
    runFrame(0);
    runFrame(1000 / 60);
    expect(animation.currentTime).toBe(0);
    runFrame(2000 / 60);
    expect(animation.currentTime).toBeCloseTo(INTERVAL);
    release();
    expect(callbacks.size).toBe(0);
    expect(frameArtCount(document)).toBe(0);
  });

  it('schedules nothing for a hover-frame until its row is hovered, and stops when left', () => {
    const row = document.createElement('div');
    row.setAttribute('data-avatar-row', '');
    document.body.appendChild(row);
    const release = registerFrameArt(makeSvg(row), 'hover');
    expect(callbacks.size).toBe(0);

    row.dispatchEvent(new Event('pointerenter'));
    expect(callbacks.size).toBe(1);
    runFrame(0);
    runFrame(INTERVAL);
    expect(animation.currentTime).toBeCloseTo(INTERVAL);

    row.dispatchEvent(new Event('pointerleave'));
    runFrame(2 * INTERVAL);
    expect(callbacks.size).toBe(0);
    expect(animation.currentTime).toBeCloseTo(INTERVAL);
    release();
  });

  it('stops the loop while the window is idle and resumes from the same time', async () => {
    const release = registerFrameArt(makeSvg(), 'always');
    runFrame(0);
    runFrame(INTERVAL);
    expect(animation.currentTime).toBeCloseTo(INTERVAL);

    document.documentElement.setAttribute(DECOR_IDLE_ATTRIBUTE, '');
    runFrame(2 * INTERVAL);
    expect(callbacks.size).toBe(0);

    document.documentElement.removeAttribute(DECOR_IDLE_ATTRIBUTE);
    await Promise.resolve();
    expect(callbacks.size).toBe(1);
    runFrame(10_000);
    runFrame(10_000 + INTERVAL);
    expect(animation.currentTime).toBeCloseTo(2 * INTERVAL);
    release();
  });
});
