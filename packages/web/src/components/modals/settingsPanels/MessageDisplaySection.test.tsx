import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { AppearancePanel } from './AppearancePanel';
import { initializeMessageDisplay } from '../../../platform/messageDisplay';
import { useMessageDisplayStore } from '../../../stores/messageDisplayStore';
import { useReducedMotionStore } from '../../../stores/reducedMotionStore';

function radioWithText(pattern: RegExp): HTMLElement {
  const match = screen.getAllByRole('radio').find(radio => pattern.test(radio.textContent ?? ''));
  if (!match) throw new Error(`no radio matching ${pattern}`);
  return match;
}

describe('Appearance: message display and reduced motion', () => {
  let stop: () => void;
  beforeEach(() => {
    localStorage.clear();
    useMessageDisplayStore.setState({ density: 'cozy', chatFontSize: 15 });
    useReducedMotionStore.setState({ setting: 'system' });
    stop = initializeMessageDisplay();
  });
  afterEach(() => {
    stop();
    cleanup();
    document.documentElement.removeAttribute('data-message-density');
    document.documentElement.style.removeProperty('--chat-font-size');
  });

  it('sets the density attribute on the root when compact is chosen', () => {
    render(<AppearancePanel />);
    expect(document.documentElement.dataset.messageDensity).toBe('cozy');
    const compact = radioWithText(/compact/i);
    fireEvent.click(compact);
    expect(document.documentElement.dataset.messageDensity).toBe('compact');
    expect(compact.getAttribute('aria-checked')).toBe('true');
  });

  it('writes the chat font size variable from the slider', () => {
    render(<AppearancePanel />);
    expect(document.documentElement.style.getPropertyValue('--chat-font-size')).toBe('15px');
    const slider = document.getElementById('chat-font-size');
    if (!slider) throw new Error('slider missing');
    fireEvent.change(slider, { target: { value: '19' } });
    expect(document.documentElement.style.getPropertyValue('--chat-font-size')).toBe('19px');
  });

  it('stores the reduced motion choice', () => {
    render(<AppearancePanel />);
    fireEvent.click(radioWithText(/always reduce/i));
    expect(useReducedMotionStore.getState().setting).toBe('always');
  });
});
