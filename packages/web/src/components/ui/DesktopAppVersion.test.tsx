import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';

let electron = false;
vi.mock('../../platform/platform', async (importActual) => {
  const actual = await importActual<typeof import('../../platform/platform')>();
  return { ...actual, isElectron: () => electron };
});

import { DesktopAppVersion } from './DesktopAppVersion';
import { useUpdateStore } from '../../stores/updateStore';

const initial = useUpdateStore.getState();
afterEach(() => { cleanup(); useUpdateStore.setState(initial); electron = false; });

describe('DesktopAppVersion', () => {
  it('shows the desktop app version in Electron', () => {
    electron = true;
    useUpdateStore.setState({ currentVersion: '1.4.0', initialize: () => () => {} });
    render(<DesktopAppVersion />);
    expect(screen.getByTestId('desktop-app-version')).toHaveTextContent('Desktop app v1.4.0');
  });

  it('renders nothing in a browser', () => {
    useUpdateStore.setState({ currentVersion: '1.4.0', initialize: () => () => {} });
    render(<DesktopAppVersion />);
    expect(screen.queryByTestId('desktop-app-version')).toBeNull();
  });

  it('renders nothing until the app has answered with its version', () => {
    electron = true;
    useUpdateStore.setState({ currentVersion: null, initialize: () => () => {} });
    render(<DesktopAppVersion />);
    expect(screen.queryByTestId('desktop-app-version')).toBeNull();
  });
});
