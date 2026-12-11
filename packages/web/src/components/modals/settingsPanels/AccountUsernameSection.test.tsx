import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { User } from '@backspace/shared';

const changeUsername = vi.fn();
vi.mock('../../../api/client', async (importActual) => {
  const actual = await importActual<typeof import('../../../api/client')>();
  return { ...actual, api: { users: { changeUsername: (data: unknown) => changeUsername(data) } } };
});
const setUser = vi.fn();
vi.mock('../../../stores/authStore', () => ({
  useAuthStore: (selector: (s: { setUser: typeof setUser }) => unknown) => selector({ setUser }),
}));

import { HttpError } from '../../../api/client';
import { AccountUsernameSection, nextUsernameChangeAt } from './AccountUsernameSection';

const DAY = 24 * 60 * 60 * 1000;
const ANA = { id: 'ana', username: 'ana', homeInstance: null, usernameChangedAt: null } as unknown as User;

describe('AccountUsernameSection', () => {
  beforeEach(() => { changeUsername.mockReset(); setUser.mockReset(); });
  afterEach(cleanup);

  it('changes the username with the password and updates the account', async () => {
    changeUsername.mockResolvedValue({ ...ANA, username: 'ana_clara', usernameChangedAt: Date.now() });
    render(<AccountUsernameSection user={ANA} />);
    expect(screen.getByText('@ana')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('New username'), { target: { value: ' Ana_Clara ' } });
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(setUser).toHaveBeenCalledWith(expect.objectContaining({ username: 'ana_clara' })));
    expect(changeUsername).toHaveBeenCalledWith({ username: 'ana_clara', currentPassword: 'pw' });
  });

  it('checks the name and the password before asking the server', () => {
    render(<AccountUsernameSection user={ANA} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('New username'), { target: { value: 'ana-x' } });
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(changeUsername).not.toHaveBeenCalled();
  });

  it('shows the server refusal, with the date of the cooldown formatted', async () => {
    changeUsername.mockRejectedValue(new HttpError(429, 'too soon', undefined, 'username_change_too_soon', { availableAt: Date.UTC(2027, 0, 15, 12) }));
    render(<AccountUsernameSection user={ANA} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('New username'), { target: { value: 'ana_new' } });
    fireEvent.change(screen.getByLabelText('Current Password'), { target: { value: 'pw' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/2027/);
    expect(alert.textContent).not.toMatch(/\d{13}/);
  });

  it('waits out the cooldown and offers nothing to a federated account', () => {
    const recent = { ...ANA, usernameChangedAt: Date.now() - DAY } as User;
    const { unmount } = render(<AccountUsernameSection user={recent} />);
    expect(screen.getByRole('button', { name: 'Change' })).toBeDisabled();
    expect(screen.getByText(/You can change it again on/)).toBeInTheDocument();
    unmount();
    render(<AccountUsernameSection user={{ ...ANA, username: 'ana@orbit.test', homeInstance: 'orbit.test' } as User} />);
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull();
  });

  it('computes the next allowed change', () => {
    const now = 1_000 * DAY;
    expect(nextUsernameChangeAt({ usernameChangedAt: null }, now)).toBeNull();
    expect(nextUsernameChangeAt({ usernameChangedAt: now - 10 * DAY }, now)).toBe(now + 20 * DAY);
    expect(nextUsernameChangeAt({ usernameChangedAt: now - 31 * DAY }, now)).toBeNull();
  });
});
