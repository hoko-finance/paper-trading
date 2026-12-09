import { create } from 'zustand';
import { t } from '../i18n';
import { resolvePrivyAppId } from './runtime-config';

export const AUTH_ENABLED = Boolean(resolvePrivyAppId());

export interface AuthState {
  enabled: boolean;
  ready: boolean;
  authenticated: boolean;
  label?: string;
  did?: string;
  login: () => void;
  logout: () => Promise<void>;
}

const PRIVY_PENDING: AuthState = {
  enabled: true,
  ready: false,
  authenticated: false,
  login: () => {},
  logout: async () => {},
};

const usePrivyAuthStore = create<{ state: AuthState }>()(() => ({
  state: PRIVY_PENDING,
}));

export function publishPrivyAuth(next: Omit<AuthState, 'enabled'>): void {
  const prev = usePrivyAuthStore.getState().state;
  if (
    prev.ready === next.ready &&
    prev.authenticated === next.authenticated &&
    prev.label === next.label &&
    prev.did === next.did &&
    prev.login === next.login &&
    prev.logout === next.logout
  ) {
    return;
  }
  usePrivyAuthStore.setState({ state: { enabled: true, ...next } });
}

function usePrivyAuth(): AuthState {
  return usePrivyAuthStore((s) => s.state);
}

const DEV_AUTH: AuthState = {
  enabled: false,
  ready: true,
  authenticated: true,
  label: t('auth-local-dev-user'),
  login: () => {},
  logout: async () => {},
};

function useDevAuth(): AuthState {
  return DEV_AUTH;
}

export const useAuth: () => AuthState = AUTH_ENABLED
  ? usePrivyAuth
  : useDevAuth;

const PRIVY_TOKEN_KEY = /^privy:(?:.+:)?(?:token|refresh_token|id-token|pat)$/;
const PRIVY_SESSION_COOKIE = /(?:^|;\s*)privy-(?:[^=]*-)?(?:session|token)=/;

export function mayHavePrivySession(
  search: string = window.location.search,
): boolean {
  try {
    if (/[?&]privy_oauth_/.test(search)) return true;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && PRIVY_TOKEN_KEY.test(key)) return true;
    }
    return PRIVY_SESSION_COOKIE.test(document.cookie);
  } catch {
    return true;
  }
}

interface SessionState {
  expired: boolean;
  markExpired: () => void;
  clearExpired: () => void;
}

export const useSessionStore = create<SessionState>()((set) => ({
  expired: false,
  markExpired: () => set({ expired: true }),
  clearExpired: () => set({ expired: false }),
}));

export function notifyUnauthorized(): void {
  useSessionStore.getState().markExpired();
}
