import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** `system` follows the OS `prefers-reduced-motion`; the other two override it. */
export const REDUCED_MOTION_SETTINGS = ['system', 'always', 'never'] as const;
export type ReducedMotionSetting = (typeof REDUCED_MOTION_SETTINGS)[number];

export const DEFAULT_REDUCED_MOTION: ReducedMotionSetting = 'system';

export function normalizeReducedMotion(value: unknown): ReducedMotionSetting {
  return REDUCED_MOTION_SETTINGS.find(setting => setting === value) ?? DEFAULT_REDUCED_MOTION;
}

interface ReducedMotionState {
  setting: ReducedMotionSetting;
  setSetting: (setting: ReducedMotionSetting) => void;
}

export const useReducedMotionStore = create<ReducedMotionState>()(persist(
  set => ({
    setting: DEFAULT_REDUCED_MOTION,
    setSetting: setting => set({ setting: normalizeReducedMotion(setting) }),
  }),
  {
    name: 'backspace-reduced-motion',
    partialize: state => ({ setting: state.setting }),
    merge: (stored, current) => ({
      ...current,
      setting: normalizeReducedMotion((stored as Partial<ReducedMotionState> | undefined)?.setting),
    }),
  },
));
