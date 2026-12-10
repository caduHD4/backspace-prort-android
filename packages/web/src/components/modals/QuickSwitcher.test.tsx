import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DmChannel } from '@backspace/shared';
import { QuickSwitcher } from './QuickSwitcher';
import { useAppShortcuts } from '../../hooks/useAppShortcuts';
import { useUIStore } from '../../stores/uiStore';
import { useSpaceStore, type TaggedSpace } from '../../stores/spaceStore';
import { useChatStore } from '../../stores/chatStore';
import { useUnreadCountStore } from '../../stores/unreadCountStore';
import type { SpaceChannelIndex } from '../../stores/spaceChannels';

vi.mock('../../audio/AudioManager', () => ({ AudioManager: { getInstance: () => ({ setOutputDevice: vi.fn(), setVolume: vi.fn() }) } }));
vi.mock('../../hooks/useWebSocket', () => ({ wsSend: vi.fn() }));

function Harness() {
  useAppShortcuts();
  const location = useLocation();
  return (
    <>
      <QuickSwitcher />
      <div data-testid="path">{location.pathname}</div>
    </>
  );
}

const VIEW = '2';

function seed(): void {
  const index: SpaceChannelIndex = new Map([
    ['c-general', { spaceId: 's1', origin: '', type: 'text', name: 'general' }],
    ['c-random', { spaceId: 's1', origin: '', type: 'text', name: 'random' }],
    ['c-remote', { spaceId: 's2', origin: 'https://remote.example', type: 'text', name: 'announcements' }],
  ]);
  useSpaceStore.setState({
    spaces: [
      { id: 's1', name: 'Home Base', _instanceOrigin: '' },
      { id: 's2', name: 'Faraway', _instanceOrigin: 'https://remote.example' },
    ] as TaggedSpace[],
    spaceChannelIndex: index,
    channelPermissions: new Map([['c-general', VIEW], ['c-random', VIEW], ['c-remote', VIEW]]),
    dmChannels: [{ id: 'dm1', ownerId: null, members: [{ id: 'u2', username: 'bia', displayName: 'Bia' }], name: null }] as unknown as DmChannel[],
    channelOriginMap: new Map(),
  });
  useChatStore.setState({ unreadChannels: new Set(['c-random']), currentChannelId: null });
  useUnreadCountStore.getState().reset();
  useUIStore.setState({ activeModal: null, isMobile: false, lastChannelPerSpace: {} });
}

function renderApp() {
  return render(
    <MemoryRouter initialEntries={['/channels/s1/c-general']}>
      <Harness />
    </MemoryRouter>,
  );
}

function pressCtrlK(): void {
  act(() => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true }));
  });
}

describe('QuickSwitcher', () => {
  beforeEach(seed);

  it('opens on Ctrl+K and toggles closed on a second press', () => {
    renderApp();
    expect(screen.queryByRole('combobox')).toBeNull();
    pressCtrlK();
    expect(screen.getByRole('combobox')).toBeInTheDocument();
    pressCtrlK();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('does not open on the mobile layout', () => {
    useUIStore.setState({ isMobile: true });
    renderApp();
    pressCtrlK();
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('suggests unread conversations before anything is typed', () => {
    renderApp();
    pressCtrlK();
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('random');
    expect(options[1]).toHaveTextContent('Bia');
  });

  it('filters by channel and space name', () => {
    renderApp();
    pressCtrlK();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'annou' } });
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent('announcements');
    expect(options[0]).toHaveTextContent('Faraway');
    fireEvent.change(input, { target: { value: 'zzzzz' } });
    expect(screen.queryAllByRole('option')).toHaveLength(0);
    expect(screen.getByText('No matches found')).toBeInTheDocument();
  });

  it('opens the selected result with Enter, using the space and channel route', () => {
    renderApp();
    pressCtrlK();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'annou' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByTestId('path')).toHaveTextContent('/channels/s2/c-remote');
    expect(screen.queryByRole('combobox')).toBeNull();
  });

  it('moves the selection with the arrow keys', () => {
    renderApp();
    pressCtrlK();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: 'ra' } });
    const before = screen.getAllByRole('option');
    expect(before.length).toBeGreaterThan(1);
    expect(before[0]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowDown' });
    expect(screen.getAllByRole('option')[1]).toHaveAttribute('aria-selected', 'true');
    fireEvent.keyDown(input, { key: 'ArrowUp' });
    expect(screen.getAllByRole('option')[0]).toHaveAttribute('aria-selected', 'true');
  });

  it('restricts the list with a leading prefix', () => {
    renderApp();
    pressCtrlK();
    const input = screen.getByRole('combobox');
    fireEvent.change(input, { target: { value: '*' } });
    const options = screen.getAllByRole('option');
    expect(options).toHaveLength(2);
    expect(options[0]).toHaveTextContent('Home Base');
  });
});
