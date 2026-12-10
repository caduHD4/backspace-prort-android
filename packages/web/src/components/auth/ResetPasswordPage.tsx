import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { PASSWORD_MIN_LENGTH } from '@backspace/shared/src/constants';
import { api, RateLimitError } from '../../api/client';
import { describeError } from '../../i18n/errors';
import { useAuthStore } from '../../stores/authStore';
import { AuthCard, AuthErrorBox, AuthNoticeBox, clearFragment, readFragmentToken } from './AuthCard';

type Phase = 'checking' | 'invalid' | 'form' | 'done';

/**
 * `/reset-password#token=...`: the page a reset email links to. The token is
 * read from the fragment once and dropped from the address bar. It is checked
 * before the form is shown, so an expired link says so up front.
 *
 * Not behind `AuthRedirect`: someone still signed in on this browser must be
 * able to use the link too. A successful reset revokes every session of the
 * account (docs/systems/auth.md §5c), so this one is signed out here as well.
 */
export function ResetPasswordPage() {
  const { t } = useTranslation(['auth', 'common']);
  const navigate = useNavigate();
  const [token] = useState<string | null>(() => readFragmentToken());
  const [phase, setPhase] = useState<Phase>(token ? 'checking' : 'invalid');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [retryAfter, setRetryAfter] = useState(0);

  useEffect(() => {
    clearFragment();
  }, []);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api.auth.checkResetToken(token)
      .then((res) => { if (!cancelled) setPhase(res.valid ? 'form' : 'invalid'); })
      // A failed check is not proof the link is bad: show the form and let
      // the reset itself give the authoritative answer.
      .catch(() => { if (!cancelled) setPhase('form'); });
    return () => { cancelled = true; };
  }, [token]);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = setInterval(() => setRetryAfter((s) => (s <= 1 ? 0 : s - 1)), 1000);
    return () => clearInterval(timer);
  }, [retryAfter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!token) return;
    setError('');
    if (password.length < PASSWORD_MIN_LENGTH) {
      setError(t('auth:validation.passwordMinLength', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    if (password !== confirm) {
      setError(t('auth:validation.passwordMismatch'));
      return;
    }
    setSubmitting(true);
    try {
      await api.auth.resetPassword({ token, newPassword: password });
      if (useAuthStore.getState().token) {
        useAuthStore.getState().logout();
      }
      setPassword('');
      setConfirm('');
      setPhase('done');
    } catch (err) {
      if (err instanceof RateLimitError) {
        setRetryAfter(err.retryAfter);
      } else {
        setError(describeError(err));
      }
    } finally {
      setSubmitting(false);
    }
  };

  if (phase === 'checking') {
    return (
      <AuthCard page="reset-password" title={t('auth:reset.title')}>
        <p className="text-center text-sm text-txt-tertiary" role="status">{t('auth:reset.checking')}</p>
      </AuthCard>
    );
  }

  if (phase === 'invalid') {
    return (
      <AuthCard page="reset-password" title={t('auth:reset.invalidTitle')}>
        <AuthErrorBox>{t('auth:reset.invalidBody')}</AuthErrorBox>
        <Link to="/forgot-password" className="ui-button ui-button-primary w-full py-3 md:py-2.5 text-center block">
          {t('auth:reset.requestNew')}
        </Link>
      </AuthCard>
    );
  }

  if (phase === 'done') {
    return (
      <AuthCard page="reset-password" title={t('auth:reset.doneTitle')}>
        <AuthNoticeBox>{t('auth:reset.doneBody')}</AuthNoticeBox>
        <button
          data-icon-motion="press"
          type="button"
          onClick={() => navigate('/login', { replace: true })}
          className="ui-button ui-button-primary w-full py-3 md:py-2.5"
        >
          {t('auth:reset.goToLogin')}
        </button>
      </AuthCard>
    );
  }

  return (
    <AuthCard page="reset-password" title={t('auth:reset.title')} subtitle={t('auth:reset.subtitle')}>
      <form onSubmit={handleSubmit} noValidate>
        {retryAfter > 0 && (
          <div className="mb-4 p-3 bg-accent-amber/10 border border-accent-amber/30 rounded text-sm">
            <p className="font-medium text-accent-amber">{t('auth:register.rateLimited.title')}</p>
            <p className="text-txt-secondary mt-0.5">{t('auth:register.rateLimited.retryIn', { seconds: retryAfter })}</p>
          </div>
        )}
        {error && <AuthErrorBox>{error}</AuthErrorBox>}

        <div className="mb-5">
          <label htmlFor="reset-password" className="block text-xs font-bold text-txt-secondary uppercase mb-2">
            {t('auth:reset.newPassword')} <span className="text-txt-danger">*</span>
          </label>
          <input
            id="reset-password"
            type="password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            className="input-standard w-full py-2.5 text-base md:text-sm"
            autoFocus
            autoComplete="new-password"
            minLength={PASSWORD_MIN_LENGTH}
          />
        </div>

        <div className="mb-5">
          <label htmlFor="reset-password-confirm" className="block text-xs font-bold text-txt-secondary uppercase mb-2">
            {t('auth:fields.confirmPassword')} <span className="text-txt-danger">*</span>
          </label>
          <input
            id="reset-password-confirm"
            type="password"
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            className="input-standard w-full py-2.5 text-base md:text-sm"
            autoComplete="new-password"
          />
        </div>

        <button
          data-icon-motion="press"
          type="submit"
          disabled={submitting || retryAfter > 0}
          className="ui-button ui-button-primary w-full py-3 md:py-2.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
        >
          {submitting ? t('auth:reset.submitting') : t('auth:reset.submit')}
        </button>
      </form>
    </AuthCard>
  );
}
