/**
 * Decorative motion (the animated avatar frames) stops while the window is not
 * in front of the user: hidden, minimized, or simply not the focused window.
 *
 * Why it matters: an illustrated frame is an inline SVG whose parts animate,
 * and Chromium repaints such an SVG on the main thread every frame. The
 * desktop app turns off Chromium's background throttling and occlusion
 * tracking (main.ts, so calls and shares keep running behind a game), which
 * also means a covered window keeps painting at full rate. Measured on a call
 * grid with two framed people while streaming: about 2.2 cores with the frames
 * moving, about 1.1 with them still. A streamer playing a fullscreen game is
 * exactly the "covered but not minimized" case.
 *
 * The rule is one attribute on the root element, `data-decor-idle`. The classic
 * frames' stylesheet (`avatarFrames.css`) reads it to set
 * `animation-play-state: paused`; the illustrated frames' clock
 * (`components/ui/avatarFrameClock.ts`) watches it and stops its loop. Each
 * document installs its own (the main
 * window in main.tsx, the detached call window for its document), so each
 * follows its own focus.
 */
export const DECOR_IDLE_ATTRIBUTE = 'data-decor-idle';

/** Whether a document's decorative motion should be still. Pure, for tests. */
export function decorativeMotionIdle(state: { hidden: boolean; focused: boolean }): boolean {
  return state.hidden || !state.focused;
}

export function installDecorativeMotionPause(targetDocument: Document = document): () => void {
  const view = targetDocument.defaultView;
  const root = targetDocument.documentElement;
  const update = (): void => {
    const idle = decorativeMotionIdle({ hidden: targetDocument.hidden, focused: targetDocument.hasFocus() });
    if (idle) root.setAttribute(DECOR_IDLE_ATTRIBUTE, '');
    else root.removeAttribute(DECOR_IDLE_ATTRIBUTE);
  };
  update();
  targetDocument.addEventListener('visibilitychange', update);
  view?.addEventListener('focus', update);
  view?.addEventListener('blur', update);
  return () => {
    targetDocument.removeEventListener('visibilitychange', update);
    view?.removeEventListener('focus', update);
    view?.removeEventListener('blur', update);
    root.removeAttribute(DECOR_IDLE_ATTRIBUTE);
  };
}
