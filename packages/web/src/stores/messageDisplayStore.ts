import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export const MESSAGE_DENSITIES = ['cozy', 'compact'] as const;
export type MessageDensity = (typeof MESSAGE_DENSITIES)[number];
export const DEFAULT_MESSAGE_DENSITY: MessageDensity = 'cozy';

export const CHAT_FONT_SIZE_MIN = 12;
export const CHAT_FONT_SIZE_MAX = 20;
/** The size message text had before this setting existed. */
export const DEFAULT_CHAT_FONT_SIZE = 15;

export function normalizeMessageDensity(value: unknown): MessageDensity {
  return MESSAGE_DENSITIES.find(density => density === value) ?? DEFAULT_MESSAGE_DENSITY;
}

export function normalizeChatFontSize(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_CHAT_FONT_SIZE;
  return Math.min(CHAT_FONT_SIZE_MAX, Math.max(CHAT_FONT_SIZE_MIN, Math.round(value)));
}

interface MessageDisplayState {
  density: MessageDensity;
  setDensity: (density: MessageDensity) => void;
  /** Message text size in px; the whole-UI scale is a separate setting. */
  chatFontSize: number;
  setChatFontSize: (size: number) => void;
}

export const useMessageDisplayStore = create<MessageDisplayState>()(persist(
  set => ({
    density: DEFAULT_MESSAGE_DENSITY,
    setDensity: density => set({ density: normalizeMessageDensity(density) }),
    chatFontSize: DEFAULT_CHAT_FONT_SIZE,
    setChatFontSize: size => set({ chatFontSize: normalizeChatFontSize(size) }),
  }),
  {
    name: 'backspace-message-display',
    partialize: state => ({ density: state.density, chatFontSize: state.chatFontSize }),
    merge: (stored, current) => ({
      ...current,
      density: normalizeMessageDensity((stored as Partial<MessageDisplayState> | undefined)?.density),
      chatFontSize: normalizeChatFontSize((stored as Partial<MessageDisplayState> | undefined)?.chatFontSize),
    }),
  },
));
