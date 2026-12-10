import { useMessageDisplayStore } from '../stores/messageDisplayStore';

function applyMessageDisplay(density: string, chatFontSize: number, doc: Document): void {
  doc.documentElement.dataset.messageDensity = density;
  doc.documentElement.style.setProperty('--chat-font-size', `${chatFontSize}px`);
}

/** Apply before React mounts, so the persisted density and text size are there on first paint. */
export function initializeMessageDisplay(doc: Document = document): () => void {
  const initial = useMessageDisplayStore.getState();
  applyMessageDisplay(initial.density, initial.chatFontSize, doc);
  return useMessageDisplayStore.subscribe(state => applyMessageDisplay(state.density, state.chatFontSize, doc));
}
