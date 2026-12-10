import React, { useEffect, useState } from 'react';

interface AuthCardProps {
  /** Value of `data-auth-page`, which the auth-page tests and styles key on. */
  page: string;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
}

/**
 * The centred card the pre-login pages share (forgot password, reset
 * password, confirm email). It follows the responsive contract in
 * docs/systems/auth.md §7: the outer element is its own scroll container
 * because `#root` is `overflow-hidden`, and the card centres vertically when
 * it fits and scrolls from the top when it does not (iOS with the keyboard up).
 */
export function AuthCard({ page, title, subtitle, children }: AuthCardProps) {
  return (
    <div data-auth-page={page} className="h-full overflow-y-auto flex flex-col items-center bg-surface-base relative px-4">
      <div className="absolute inset-0 bg-[radial-gradient(ellipse_at_top,rgb(var(--accent-primary)/0.06)_0%,transparent_50%)]" />
      <div data-auth-card className="my-auto flex-shrink-0 w-full max-w-[480px] bg-surface-elevated rounded-md p-6 md:p-8 shadow-elevation-high relative z-10">
        <div className="text-center mb-6">
          <h1 className="text-2xl font-bold text-txt-primary">{title}</h1>
          {subtitle && <p className="text-txt-tertiary mt-1">{subtitle}</p>}
        </div>
        {children}
      </div>
    </div>
  );
}

export function AuthErrorBox({ children }: { children: React.ReactNode }) {
  return (
    <div role="alert" className="mb-4 p-3 bg-accent-rose/10 border border-accent-rose/30 rounded text-txt-danger text-sm">
      {children}
    </div>
  );
}

export function AuthNoticeBox({ children }: { children: React.ReactNode }) {
  return (
    <div role="status" className="mb-4 p-3 bg-accent-mint/10 border border-accent-mint/30 rounded text-sm text-txt-secondary">
      {children}
    </div>
  );
}

/**
 * Reads `token` from the URL fragment (`#token=...`), where the emailed links
 * put it so it never reaches a server log or a Referer header. Pure, so it is
 * safe in a `useState` initializer, which StrictMode calls twice.
 */
export function readFragmentToken(): string | null {
  const hash = window.location.hash.startsWith('#') ? window.location.hash.slice(1) : window.location.hash;
  const token = new URLSearchParams(hash).get('token');
  return token && token.length > 0 ? token : null;
}

/** Drops the fragment from the address bar and the history entry, so the token is not left behind in the tab. */
export function clearFragment(): void {
  if (window.location.hash) {
    window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
  }
}

/**
 * The token of the emailed link this page was opened with, kept in state
 * after the fragment is cleared. Opening a second link in the same tab only
 * changes the fragment, which neither reloads the page nor remounts the
 * route, so the hook also follows `hashchange` and switches to the new token.
 */
export function useFragmentToken(): string | null {
  const [token, setToken] = useState<string | null>(() => readFragmentToken());
  useEffect(() => {
    clearFragment();
    const onHashChange = () => {
      const next = readFragmentToken();
      if (next) {
        setToken(next);
        clearFragment();
      }
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);
  return token;
}