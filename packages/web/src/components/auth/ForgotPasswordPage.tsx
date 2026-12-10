import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api, RateLimitError } from '../../api/client';
import { describeError } from '../../i18n/errors';
import { AuthCard, AuthErrorBox, AuthNoticeBox } from './AuthCard';

type Availability = 'loading' | 'available' | 'unavailable';

/**
 * `/forgot-password`: asks for a username or email and has the server mail a
 * reset link. The server answers the same whether or not an account matched,
 * so this page always ends on the same "check your inbox" state and never
 * reveals whether the name or address is registered.
 */
export function ForgotPasswordPage() {
  const { t, i18n } = useTranslation(['auth', 'common']);
  const [identifier, setIdentifier] = useState('');
  const [availability, setAvailability] = useState<Availability>('loading');
  const [submitting, setSubmitting] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const [retryAfter, setRetryAfter] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.instance.info()
      .then((info) => { if (!cancelled) setAvailability(info.passwordRecoveryAvailable ? 'available' : 'unavailable'); })
      // If the info call fails, let the form try: the server answers 503 with
      // its own explanation when recovery really is unavailable.
      .catch(() => { if (!cancelled) setAvailability('available'); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (retryAfter <= 0) return;
    const timer = setInterval(() => setRetryAfter((s) => (s <= 1 ? 0 : s - 1)), 1000);
    return () => clearInterval(timer);
  }, [retryAfter]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    const value = identifier.trim();
    if (!value) {
      setError(t('auth:forgot.identifierRequired'));
      return;
    }
    setSubmitting(true);
    try {
      await api.auth.forgotPassword({ identifier: value, language: i18n.resolvedLanguage ?? i18n.language });
      setSent(true);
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

  return (
    <AuthCard page="forgot-password" title={t('auth:forgot.title')} subtitle={sent ? undefined : t('auth:forgot.subtitle')}>
      {availability === 'unavailable' ? (
        <>
          <AuthErrorBox>{t('auth:forgot.unavailable')}</AuthErrorBox>
          <Link to="/login" className="ui-button ui-button-secondary w-full py-3 md:py-2.5 text-center block">
            {t('auth:forgot.backToLogin')}
          </Link>
        </>
      ) : sent ? (
        <>
          <AuthNoticeBox>
            <p className="font-medium text-txt-primary">{t('auth:forgot.sentTitle')}</p>
            <p className="mt-1">{t('auth:forgot.sentBody')}</p>
          </AuthNoticeBox>
          <Link to="/login" className="ui-button ui-button-primary w-full py-3 md:py-2.5 text-center block">
            {t('auth:forgot.backToLogin')}
          </Link>
        </>
      ) : (
        <form onSubmit={handleSubmit} noValidate>
          {retryAfter > 0 && (
            <div className="mb-4 p-3 bg-accent-amber/10 border border-accent-amber/30 rounded text-sm">
              <p className="font-medium text-accent-amber">{t('auth:register.rateLimited.title')}</p>
              <p className="text-txt-secondary mt-0.5">{t('auth:register.rateLimited.retryIn', { seconds: retryAfter })}</p>
            </div>
          )}
          {error && <AuthErrorBox>{error}</AuthErrorBox>}

          <div className="mb-5">
            <label htmlFor="forgot-identifier" className="block text-xs font-bold text-txt-secondary uppercase mb-2">
              {t('auth:forgot.identifierLabel')} <span className="text-txt-danger">*</span>
            </label>
            <input
              id="forgot-identifier"
              type="text"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              className="input-standard w-full py-2.5 text-base md:text-sm"
              autoFocus
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
            />
          </div>

          <button
            data-icon-motion="press"
            type="submit"
            disabled={submitting || retryAfter > 0 || availability === 'loading'}
            className="ui-button ui-button-primary w-full py-3 md:py-2.5 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {submitting ? t('auth:forgot.submitting') : t('auth:forgot.submit')}
          </button>

          <p className="mt-3 text-sm text-txt-tertiary">
            <Link to="/login" className="text-accent-primary hover:underline">{t('auth:forgot.backToLogin')}</Link>
          </p>
        </form>
      )}
    </AuthCard>
  );
}
