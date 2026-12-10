import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { useAuthStore } from '../../stores/authStore';
import { AuthCard, AuthErrorBox, AuthNoticeBox, useFragmentToken } from './AuthCard';

type Phase = { kind: 'verifying' } | { kind: 'done'; email: string } | { kind: 'failed' };

/**
 * `/verify-email#token=...`: the page an address-confirmation email links to.
 * Works signed in or not, since the link is often opened in another browser;
 * the token is the only proof needed. A signed-in tab learns the new state
 * through the `user_updated` event the server sends.
 */
export function VerifyEmailPage() {
  const { t } = useTranslation(['auth', 'common']);
  const navigate = useNavigate();
  const signedIn = useAuthStore((s) => !!s.token);
  const token = useFragmentToken();
  const [phase, setPhase] = useState<Phase>({ kind: 'verifying' });
  // StrictMode runs effects twice in development, and the token is
  // single-use: a token already sent is never sent again.
  const sentTokens = useRef(new Set<string>());

  useEffect(() => {
    if (!token) {
      setPhase({ kind: 'failed' });
      return;
    }
    if (sentTokens.current.has(token)) return;
    sentTokens.current.add(token);
    setPhase({ kind: 'verifying' });
    api.auth.verifyEmail(token)
      .then((res) => setPhase({ kind: 'done', email: res.email }))
      .catch(() => setPhase({ kind: 'failed' }));
  }, [token]);

  const continueTo = signedIn ? '/channels/@me' : '/login';
  const continueButton = (
    <button
      data-icon-motion="press"
      type="button"
      onClick={() => navigate(continueTo, { replace: true })}
      className="ui-button ui-button-primary w-full py-3 md:py-2.5"
    >
      {signedIn ? t('auth:verify.continue') : t('common:actions.logIn')}
    </button>
  );

  if (phase.kind === 'verifying') {
    return (
      <AuthCard page="verify-email" title={t('auth:verify.title')}>
        <p className="text-center text-sm text-txt-tertiary" role="status">{t('auth:verify.verifying')}</p>
      </AuthCard>
    );
  }

  if (phase.kind === 'failed') {
    return (
      <AuthCard page="verify-email" title={t('auth:verify.failedTitle')}>
        <AuthErrorBox>{t('auth:verify.failedBody')}</AuthErrorBox>
        {continueButton}
      </AuthCard>
    );
  }

  return (
    <AuthCard page="verify-email" title={t('auth:verify.successTitle')}>
      <AuthNoticeBox>{t('auth:verify.successBody', { email: phase.email })}</AuthNoticeBox>
      {continueButton}
    </AuthCard>
  );
}
