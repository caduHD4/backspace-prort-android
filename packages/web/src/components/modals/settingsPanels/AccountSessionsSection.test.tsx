import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { UserSession } from '@backspace/shared';

const sessions = vi.fn();
const revokeSession = vi.fn();
const revokeOtherSessions = vi.fn();
vi.mock('../../../api/client', async (importActual) => {
  const actual = await importActual<typeof import('../../../api/client')>();
  return {
    ...actual,
    api: {
      users: {
        sessions: () => sessions(),
        revokeSession: (id: string) => revokeSession(id),
        revokeOtherSessions: () => revokeOtherSessions(),
      },
    },
  };
});

import { AccountSessionsSection } from './AccountSessionsSection';

const NOW = Date.now();
function session(over: Partial<UserSession>): UserSession {
  return { id: 's', device: 'Firefox · Linux', client: 'web', createdAt: NOW - 3_600_000, lastSeenAt: NOW - 60_000, expiresAt: NOW + 86_400_000, current: false, ...over };
}

describe('AccountSessionsSection', () => {
  beforeEach(() => {
    sessions.mockReset();
    revokeSession.mockReset();
    revokeOtherSessions.mockReset();
  });
  afterEach(cleanup);

  it('lists the sessions, marks this device, and offers sign out on the others only', async () => {
    sessions.mockResolvedValue([
      session({ id: 'here', current: true }),
      session({ id: 'pc', device: 'Backspace Desktop · Windows', client: 'desktop' }),
      session({ id: 'phone', device: '', client: 'mobile' }),
    ]);
    render(<AccountSessionsSection />);
    const here = await screen.findByTestId('session-here');
    expect(within(here).getByText('This device')).toBeInTheDocument();
    expect(within(here).queryByRole('button', { name: 'Sign out' })).toBeNull();
    expect(within(screen.getByTestId('session-pc')).getByText('Backspace Desktop · Windows')).toBeInTheDocument();
    expect(within(screen.getByTestId('session-phone')).getByText('Unknown phone')).toBeInTheDocument();
    expect(within(screen.getByTestId('session-pc')).getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('signs out one session and drops it from the list', async () => {
    sessions.mockResolvedValue([session({ id: 'here', current: true }), session({ id: 'pc' })]);
    revokeSession.mockResolvedValue({ success: true });
    render(<AccountSessionsSection />);
    fireEvent.click(within(await screen.findByTestId('session-pc')).getByRole('button', { name: 'Sign out' }));
    await waitFor(() => expect(screen.queryByTestId('session-pc')).toBeNull());
    expect(revokeSession).toHaveBeenCalledWith('pc');
    expect(screen.getByTestId('session-here')).toBeInTheDocument();
  });

  it('signs out every other session at once', async () => {
    sessions.mockResolvedValue([session({ id: 'here', current: true }), session({ id: 'pc' }), session({ id: 'tab' })]);
    revokeOtherSessions.mockResolvedValue({ revoked: 2 });
    render(<AccountSessionsSection />);
    await screen.findByTestId('session-tab');
    fireEvent.click(screen.getByRole('button', { name: 'Sign out all other sessions' }));
    await waitFor(() => expect(screen.queryByTestId('session-tab')).toBeNull());
    expect(screen.queryByTestId('session-pc')).toBeNull();
    expect(screen.getByTestId('session-here')).toBeInTheDocument();
  });

  it('says so when the list cannot be loaded', async () => {
    sessions.mockRejectedValue(new Error('offline'));
    render(<AccountSessionsSection />);
    expect(await screen.findByText('Could not load your sessions.')).toBeInTheDocument();
  });
});
