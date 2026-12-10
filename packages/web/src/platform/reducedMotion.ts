import { useSyncExternalStore } from 'react';
import { useReducedMotionStore, type ReducedMotionSetting } from '../stores/reducedMotionStore';

/**
 * The one answer to "should this window hold still?". Everything that used to
 * ask `matchMedia('(prefers-reduced-motion: reduce)')` goes through here, so the
 * user's setting (Settings > Appearance) and the OS preference are combined in
 * one place. CSS reads the resolved result from `:root[data-reduced-motion="true"]`
 * (see `applyReducedMotion`); see docs/systems/interface-motion.md.
 */
export const REDUCED_MOTION_ATTRIBUTE = 'data-reduced-motion';
const SYSTEM_QUERY = '(prefers-reduced-motion: reduce)';

/** Pure: the setting wins unless it is `system`. */
export function resolveReducedMotion(setting: ReducedMotionSetting, systemPrefers: boolean): boolean {
  if (setting === 'always') return true;
  if (setting === 'never') return false;
  return systemPrefers;
}

function defaultView(): Window | null {
  return typeof window === 'undefined' ? null : window;
}

function systemQuery(view: Window | null | undefined): MediaQueryList | null {
  return view?.matchMedia?.(SYSTEM_QUERY) ?? null;
}

export function systemPrefersReducedMotion(view: Window | null | undefined = defaultView()): boolean {
  return systemQuery(view)?.matches ?? false;
}

/** `view` is the window that owns the animated element (a detached call window has its own). */
export function prefersReducedMotion(view: Window | null | undefined = defaultView()): boolean {
  return resolveReducedMotion(useReducedMotionStore.getState().setting, systemPrefersReducedMotion(view));
}

/** Calls `onChange` with the new resolved value when the setting or the OS preference changes. */
export function watchReducedMotion(
  view: Window | null | undefined,
  onChange: (reduced: boolean) => void,
): () => void {
  const query = systemQuery(view);
  const notify = () => onChange(prefersReducedMotion(view));
  query?.addEventListener('change', notify);
  const unsubscribe = useReducedMotionStore.subscribe((state, previous) => {
    if (state.setting !== previous.setting) notify();
  });
  return () => {
    query?.removeEventListener('change', notify);
    unsubscribe();
  };
}

/** React binding of `prefersReducedMotion` for the main window. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    onChange => watchReducedMotion(window, onChange),
    () => prefersReducedMotion(window),
    () => false,
  );
}

/** Mirror the resolved value onto a document root so CSS has one selector to use. */
export function applyReducedMotion(doc: Document = document): void {
  doc.documentElement.setAttribute(REDUCED_MOTION_ATTRIBUTE, String(prefersReducedMotion(doc.defaultView)));
}

/** Apply before React mounts, and keep the attribute current. */
export function initializeReducedMotion(doc: Document = document): () => void {
  applyReducedMotion(doc);
  return watchReducedMotion(doc.defaultView, () => applyReducedMotion(doc));
}
