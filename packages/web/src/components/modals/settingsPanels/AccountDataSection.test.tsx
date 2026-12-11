import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

const exportData = vi.fn();
vi.mock('../../../api/client', async (importActual) => {
  const actual = await importActual<typeof import('../../../api/client')>();
  return { ...actual, api: { users: { exportData: () => exportData() } } };
});

import { AccountDataSection } from './AccountDataSection';
import { useUIStore } from '../../../stores/uiStore';

describe('AccountDataSection', () => {
  const createObjectURL = vi.fn(() => 'blob:export');
  const revokeObjectURL = vi.fn();
  let clicked: HTMLAnchorElement | null = null;

  beforeEach(() => {
    exportData.mockReset();
    clicked = null;
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {
      clicked = document.body.querySelector('a[download]');
    });
    useUIStore.setState({ toasts: [] });
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('downloads the export under the file name the server gave', async () => {
    exportData.mockResolvedValue({ blob: new Blob(['{}']), fileName: 'backspace-export-chat.example.com-2026-12-11.json' });
    render(<AccountDataSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    await waitFor(() => expect(clicked).not.toBeNull());
    expect(clicked?.download).toBe('backspace-export-chat.example.com-2026-12-11.json');
    expect(clicked?.href).toBe('blob:export');
    await waitFor(() => expect(revokeObjectURL).toHaveBeenCalledWith('blob:export'));
    expect(screen.getByRole('button', { name: 'Download my data' })).not.toBeDisabled();
  });

  it('shows the server\'s reason when the export is refused', async () => {
    exportData.mockRejectedValue(new Error('Too many requests'));
    render(<AccountDataSection />);
    fireEvent.click(screen.getByRole('button', { name: 'Download my data' }));
    await waitFor(() => expect(useUIStore.getState().toasts.length).toBe(1));
    expect(clicked).toBeNull();
  });
});
