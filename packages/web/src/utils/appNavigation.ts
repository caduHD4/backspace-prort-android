import { useEffect } from 'react';
import { useNavigate, type NavigateFunction } from 'react-router-dom';

/**
 * The router's navigate function, for code that runs outside a component's
 * render: context-menu items built by plain functions (`profileMenuItems`),
 * which are opened from components that do not otherwise depend on the
 * router. `App` mounts `AppNavigationBridge` inside the router once; until
 * then (and in tests without a router) navigating does nothing.
 */
let current: NavigateFunction | null = null;

export function appNavigate(path: string): void {
  current?.(path);
}

/** Registers the router's navigate function while mounted. */
export function AppNavigationBridge(): null {
  const navigate = useNavigate();
  useEffect(() => {
    current = navigate;
    return () => { if (current === navigate) current = null; };
  }, [navigate]);
  return null;
}
