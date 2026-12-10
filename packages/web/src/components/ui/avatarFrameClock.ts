import { DECOR_IDLE_ATTRIBUTE } from '../../platform/decorativeMotion';

/**
 * The clock that moves the illustrated avatar frames (avatarFrameArt.tsx).
 *
 * Why it exists: every part of an illustrated frame is a CSS animation on an
 * SVG element, and those run on the main thread, at the display's refresh
 * rate, with `var()` resolved in every keyframe on every frame. Measured with
 * three phoenix frames (201 animations): about 93% of one core when CSS drove
 * them at 60 fps, about 37% when script set the same animations' time at
 * 60 fps, and about 19% at 30 fps. The frames are ambient decoration, so they
 * step at FRAME_ART_FPS instead.
 *
 * The contract with avatarFrameArt.css: every animated part is paused by the
 * stylesheet (`animation-play-state: paused`), so a part only moves when this
 * clock seeks it. The clock never calls play() or pause(), which would take
 * the animation away from CSS; a part the clock has not collected yet simply
 * holds still. Reduced motion removes the animations, so there is nothing to
 * drive.
 *
 * A frame moves only while all of these hold, and the loop stops entirely
 * when no frame moves (no requestAnimationFrame is pending):
 *   - its document is not idle (`data-decor-idle`, platform/decorativeMotion.ts);
 *   - it is on screen (IntersectionObserver);
 *   - for `motion="hover"`, its avatar or the row carrying `data-avatar-row`
 *     is under the pointer.
 *
 * One clock per document: the detached call window has its own document,
 * refresh callbacks and idle state.
 */

export const FRAME_ART_FPS = 30;
const FRAME_INTERVAL_MS = 1000 / FRAME_ART_FPS;
/** A longer gap (a stalled tab, a wake from idle) is not replayed as motion. */
const MAX_STEP_MS = 100;
/** How often a frame's animation list is collected again (React may replace parts). */
const COLLECT_EVERY_MS = 1000;

export type FrameMotion = 'always' | 'hover';

/** Whether one frame should move now. Pure, for tests. */
export function frameArtActive(state: { motion: FrameMotion; hovered: boolean; idle: boolean; visible: boolean }): boolean {
  if (state.idle || !state.visible) return false;
  return state.motion === 'always' || state.hovered;
}

/**
 * Advances the 30 fps accumulator by one display refresh. Returns how much
 * frame time to apply now (0 when this refresh is skipped) and the carry.
 * Pure, for tests.
 */
export function frameArtStep(carry: number, elapsedMs: number, intervalMs: number = FRAME_INTERVAL_MS): { advance: number; carry: number } {
  const total = carry + Math.max(0, Math.min(elapsedMs, MAX_STEP_MS));
  if (total < intervalMs) return { advance: 0, carry: total };
  const steps = Math.floor(total / intervalMs);
  const advance = steps * intervalMs;
  return { advance, carry: total - advance };
}

interface Entry {
  el: SVGSVGElement;
  motion: FrameMotion;
  visible: boolean;
  rowHovered: boolean;
  avatarHovered: boolean;
  /** This frame's own time: it only advances while the frame moves, so a hovered frame resumes where it stopped. */
  time: number;
  animations: Animation[];
  collectedAt: number;
  detach: () => void;
}

class FrameArtClock {
  private readonly entries = new Set<Entry>();
  /** The document's own window: the detached call window has separate constructors and refresh callbacks. */
  private readonly view: Window & typeof globalThis;
  private readonly root: HTMLElement;
  private readonly visibility: IntersectionObserver | null;
  private readonly idleWatch: MutationObserver | null;
  private readonly byElement = new Map<Element, Entry>();
  private raf = 0;
  private lastNow: number | null = null;
  private carry = 0;

  constructor(private readonly doc: Document, view: Window & typeof globalThis) {
    this.view = view;
    this.root = doc.documentElement;
    this.visibility = typeof view.IntersectionObserver === 'function'
      ? new view.IntersectionObserver((records: IntersectionObserverEntry[]) => {
        for (const record of records) {
          const entry = this.byElement.get(record.target);
          if (entry) entry.visible = record.isIntersecting;
        }
        this.wake();
      })
      : null;
    this.idleWatch = typeof view.MutationObserver === 'function'
      ? new view.MutationObserver(() => this.wake())
      : null;
    this.idleWatch?.observe(this.root, { attributes: true, attributeFilter: [DECOR_IDLE_ATTRIBUTE] });
  }

  get size(): number {
    return this.entries.size;
  }

  add(el: SVGSVGElement, motion: FrameMotion): () => void {
    const row = el.closest('[data-avatar-row]');
    const avatar = el.closest('[data-avatar]');
    const entry: Entry = {
      el,
      motion,
      // Assume on screen until the observer says otherwise; without an observer it stays so.
      visible: true,
      rowHovered: row?.matches(':hover') ?? false,
      avatarHovered: avatar?.matches(':hover') ?? false,
      time: 0,
      animations: [],
      collectedAt: -Infinity,
      detach: () => undefined,
    };
    const listeners: Array<() => void> = [];
    if (motion === 'hover') {
      const watch = (host: Element | null, set: (hovered: boolean) => void): void => {
        if (!host) return;
        const enter = (): void => { set(true); this.wake(); };
        const leave = (): void => { set(false); this.wake(); };
        host.addEventListener('pointerenter', enter);
        host.addEventListener('pointerleave', leave);
        listeners.push(() => {
          host.removeEventListener('pointerenter', enter);
          host.removeEventListener('pointerleave', leave);
        });
      };
      watch(row, (hovered) => { entry.rowHovered = hovered; });
      watch(avatar, (hovered) => { entry.avatarHovered = hovered; });
    }
    entry.detach = () => listeners.forEach((remove) => remove());
    this.entries.add(entry);
    this.byElement.set(el, entry);
    this.visibility?.observe(el);
    // Show the frame's still pose for time 0 right away, moving or not.
    this.collect(entry, this.view.performance.now());
    this.seek(entry);
    this.wake();
    return () => {
      entry.detach();
      this.visibility?.unobserve(el);
      this.byElement.delete(el);
      this.entries.delete(entry);
      if (this.entries.size === 0) this.dispose();
    };
  }

  private idle(): boolean {
    return this.root.hasAttribute(DECOR_IDLE_ATTRIBUTE);
  }

  private active(entry: Entry, idle: boolean): boolean {
    return frameArtActive({ motion: entry.motion, hovered: entry.rowHovered || entry.avatarHovered, idle, visible: entry.visible });
  }

  private anyActive(): boolean {
    const idle = this.idle();
    for (const entry of this.entries) if (this.active(entry, idle)) return true;
    return false;
  }

  private wake(): void {
    if (this.raf !== 0 || !this.anyActive()) return;
    this.lastNow = null;
    this.carry = 0;
    this.raf = this.view.requestAnimationFrame(this.tick);
  }

  private readonly tick = (now: number): void => {
    this.raf = 0;
    const idle = this.idle();
    const elapsed = this.lastNow === null ? 0 : now - this.lastNow;
    this.lastNow = now;
    const { advance, carry } = frameArtStep(this.carry, elapsed);
    this.carry = carry;
    let moving = false;
    for (const entry of this.entries) {
      if (!this.active(entry, idle)) continue;
      moving = true;
      if (advance === 0) continue;
      entry.time += advance;
      if (now - entry.collectedAt >= COLLECT_EVERY_MS) this.collect(entry, now);
      this.seek(entry);
    }
    if (moving) this.raf = this.view.requestAnimationFrame(this.tick);
  };

  private collect(entry: Entry, now: number): void {
    entry.collectedAt = now;
    entry.animations = typeof entry.el.getAnimations === 'function' ? entry.el.getAnimations({ subtree: true }) : [];
  }

  private seek(entry: Entry): void {
    for (const animation of entry.animations) {
      if (animation.playState === 'idle') continue;
      animation.currentTime = entry.time;
    }
  }

  private dispose(): void {
    if (this.raf !== 0) this.view.cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.visibility?.disconnect();
    this.idleWatch?.disconnect();
    clocks.delete(this.doc);
  }
}

const clocks = new Map<Document, FrameArtClock>();

/**
 * Hands one illustrated frame to its document's clock. Returns the function
 * that takes it back. A document without animation frames (tests) gets none.
 */
export function registerFrameArt(el: SVGSVGElement, motion: FrameMotion): () => void {
  const doc = el.ownerDocument;
  const view = doc.defaultView as (Window & typeof globalThis) | null;
  if (!view || typeof view.requestAnimationFrame !== 'function') return () => undefined;
  let clock = clocks.get(doc);
  if (!clock) {
    clock = new FrameArtClock(doc, view);
    clocks.set(doc, clock);
  }
  return clock.add(el, motion);
}

/** Frames registered in a document, for tests. */
export function frameArtCount(doc: Document): number {
  return clocks.get(doc)?.size ?? 0;
}
