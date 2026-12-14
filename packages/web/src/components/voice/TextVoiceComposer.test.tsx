import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';

const mock = vi.hoisted(() => ({
  voice: {} as Record<string, unknown>,
  setEnabled: vi.fn(),
  setKeepMic: vi.fn(),
  cancel: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../stores/voiceStore', () => {
  const useVoiceStore = (selector: (state: unknown) => unknown) => selector(mock.voice);
  useVoiceStore.getState = () => mock.voice;
  return { useVoiceStore };
});
vi.mock('../../platform/textVoice', () => ({ supportsLocalTextVoice: () => true, getLocalTextVoiceProvider: () => ({}) }));
vi.mock('../../utils/textVoice', () => ({ canUseTextVoice: () => false, speakText: vi.fn(), stopTextVoice: vi.fn() }));
vi.mock('../../utils/dictation', () => ({ cancelDictation: mock.cancel, stopDictationAndVoice: vi.fn() }));
vi.mock('./DictationControls', () => ({ DictationMicButton: () => null, canRecordDictation: () => true, useDictationModels: () => true }));
vi.mock('../../i18n/formatters', () => ({ useFormatters: () => ({ formatNumber: String, formatPercent: String }) }));
import { TextVoiceComposer } from './TextVoice';

beforeEach(() => {
  vi.clearAllMocks();
  mock.voice = {
    textVoiceEnabled: true, textVoiceKeepMic: false, textVoice: 'pf_dora', textVoiceSpeed: 1, textVoiceDraft: '',
    textVoiceBusy: false, textVoiceMonitor: true, textVoiceDevice: 'cpu',
    setTextVoiceEnabled: mock.setEnabled, setTextVoiceKeepMic: mock.setKeepMic,
  };
});

it('turns the mode off from the button at the top', () => {
  render(<TextVoiceComposer />);
  fireEvent.click(screen.getByRole('button', { name: 'textVoice.turnOff' }));
  expect(mock.setEnabled).toHaveBeenCalledWith(false);
});

it('offers keeping the microphone on', () => {
  render(<TextVoiceComposer />);
  fireEvent.click(screen.getByRole('switch', { name: 'textVoice.keepMic' }));
  expect(mock.setKeepMic).toHaveBeenCalledWith(true);
  expect(mock.cancel).toHaveBeenCalled();
});
