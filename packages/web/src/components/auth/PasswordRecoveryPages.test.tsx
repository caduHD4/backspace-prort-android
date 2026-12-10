import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { setLanguage } from '../../i18n';
import { ForgotPasswordPage } from './ForgotPasswordPage';
import { ResetPasswordPage } from './ResetPasswordPage';
import { VerifyEmailPage } from './VerifyEmailPage';
import { LoginPage } from './LoginPage';

const authState = {
  token: null as string | null,
  login: vi.fn(),
  logout: vi.fn(),
  isLoading: false,
};

vi.mock('../../stores/authStore', () => {
  const useAuthStore = (selector: (state: typeof authState) => unknown) => selector(authState);
  useAuthStore.getState = () => authState;
  return { useAuthStore };
});

const api = vi.hoisted(() => ({
  instance: { info: vi.fn() },
  auth: {
    forgotPassword: vi.fn(),
    checkResetToken: vi.fn(),
    resetPassword: vi.fn(),
    verifyEmail: vi.fn(),
  },
}));

vi.mock('../../api/client', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../api/client')>();
  return { ...original, api };
});

function renderAt(path: string, hash = '') {
  window.history.replaceState(null, '', path + hash);
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route path="/forgot-password" element={<ForgotPasswordPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        <Route path="/verify-email" element={<VerifyEmailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

const baseInfo = {
  name: 'Nova', version: '1.0.0', registrationOpen: true, federatedRegistrationOpen: true,
  instanceId: 'i', sourceCodeUrl: 'https://example.test', commit: null,
  directoryConfigured: false, directoryAvailable: false, directoryEnabled: false, supportCardEnabled: true,
};

beforeEach(async () => {
  vi.clearAllMocks();
  authState.token = null;
  await setLanguage('en');
});

describe('login page', () => {
  it('links to recovery only when the instance can send mail', async () => {
    api.instance.info.mockResolvedValueOnce({ ...baseInfo, passwordRecoveryAvailable: false });
    const { unmount } = renderAt('/login');
    await waitFor(() => expect(api.instance.info).toHaveBeenCalled());
    expect(screen.queryByRole('link', { name: 'Forgot your password?' })).toBeNull();
    unmount();

    api.instance.info.mockResolvedValueOnce({ ...baseInfo, passwordRecoveryAvailable: true });
    renderAt('/login');
    expect(await screen.findByRole('link', { name: 'Forgot your password?' })).toHaveAttribute('href', '/forgot-password');
  });
});

describe('forgot password page', () => {
  it('sends the identifier with the UI language and ends on the same notice', async () => {
    api.instance.info.mockResolvedValue({ ...baseInfo, passwordRecoveryAvailable: true });
    api.auth.forgotPassword.mockResolvedValue({ ok: true });
    const user = userEvent.setup();
    renderAt('/forgot-password');

    await user.type(screen.getByLabelText(/Username or email/), '  ana@example.com ');
    await user.click(await screen.findByRole('button', { name: 'Send reset link' }));

    expect(api.auth.forgotPassword).toHaveBeenCalledWith({ identifier: 'ana@example.com', language: 'en' });
    expect(await screen.findByText('Check your inbox')).toBeInTheDocument();
  });

  it('says recovery is unavailable instead of showing the form', async () => {
    api.instance.info.mockResolvedValue({ ...baseInfo, passwordRecoveryAvailable: false });
    renderAt('/forgot-password');
    expect(await screen.findByText(/cannot send password reset emails/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Send reset link' })).toBeNull();
  });
});

describe('reset password page', () => {
  it('reads the token from the fragment, drops it from the address bar and resets', async () => {
    api.auth.checkResetToken.mockResolvedValue({ valid: true });
    api.auth.resetPassword.mockResolvedValue({ ok: true });
    authState.token = 'still-signed-in';
    const user = userEvent.setup();
    renderAt('/reset-password', '#token=abcdefghijklmnopqrstuvwxyz012345');

    await screen.findByLabelText(/New password/);
    expect(api.auth.checkResetToken).toHaveBeenCalledWith('abcdefghijklmnopqrstuvwxyz012345');
    expect(window.location.hash).toBe('');

    await user.type(screen.getByLabelText(/New password/), 'brand-new-pass');
    await user.type(screen.getByLabelText(/Confirm Password/), 'different-pass');
    await user.click(screen.getByRole('button', { name: 'Set new password' }));
    expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
    expect(api.auth.resetPassword).not.toHaveBeenCalled();

    await user.clear(screen.getByLabelText(/Confirm Password/));
    await user.type(screen.getByLabelText(/Confirm Password/), 'brand-new-pass');
    await user.click(screen.getByRole('button', { name: 'Set new password' }));

    expect(api.auth.resetPassword).toHaveBeenCalledWith({ token: 'abcdefghijklmnopqrstuvwxyz012345', newPassword: 'brand-new-pass' });
    expect(await screen.findByText('Password changed')).toBeInTheDocument();
    // Every session of the account was revoked, this one included.
    expect(authState.logout).toHaveBeenCalled();
  });

  it('follows a second link opened in the same tab, which only changes the fragment', async () => {
    api.auth.checkResetToken.mockImplementation(async (token: string) => ({ valid: token === 'second-token-abcdefghijklmnop' }));
    renderAt('/reset-password', '#token=first-token-abcdefghijklmnopq');
    expect(await screen.findByText('Link expired')).toBeInTheDocument();

    window.history.replaceState(null, '', '/reset-password#token=second-token-abcdefghijklmnop');
    window.dispatchEvent(new HashChangeEvent('hashchange'));

    expect(await screen.findByLabelText(/New password/)).toBeInTheDocument();
    expect(window.location.hash).toBe('');
  });

  it('shows the expired state for a dead link and without a token', async () => {
    api.auth.checkResetToken.mockResolvedValue({ valid: false });
    const { unmount } = renderAt('/reset-password', '#token=abcdefghijklmnopqrstuvwxyz012345');
    expect(await screen.findByText('Link expired')).toBeInTheDocument();
    unmount();

    renderAt('/reset-password');
    expect(await screen.findByRole('link', { name: 'Request a new link' })).toHaveAttribute('href', '/forgot-password');
  });
});

describe('verify email page', () => {
  it('confirms the address once', async () => {
    api.auth.verifyEmail.mockResolvedValue({ email: 'ana@example.com' });
    renderAt('/verify-email', '#token=abcdefghijklmnopqrstuvwxyz012345');
    expect(await screen.findByText(/ana@example\.com is confirmed/)).toBeInTheDocument();
    expect(api.auth.verifyEmail).toHaveBeenCalledTimes(1);
    expect(window.location.hash).toBe('');
  });

  it('reports a failed link', async () => {
    api.auth.verifyEmail.mockRejectedValue(new Error('nope'));
    renderAt('/verify-email', '#token=abcdefghijklmnopqrstuvwxyz012345');
    expect(await screen.findByText('Could not confirm')).toBeInTheDocument();
  });
});
