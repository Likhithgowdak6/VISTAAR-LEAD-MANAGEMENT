import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import { ApiError } from '../api/client';
import { setSessionHint } from './sessionHint';
import {
  login as loginRequest,
  registerWorkspace,
  type RegistrationParams,
  logout as logoutRequest,
  refresh as refreshRequest,
  getMe,
} from '../api/endpoints';

export interface AuthUser {
  id: string;
  name: string;
  role: string;
  mustChangePassword?: boolean;
  email?: string;
}

export interface AuthOrganization {
  id: string;
  name: string;
  slug?: string;
  onboardingRequired?: boolean;
}

export interface AuthState {
  token: string | null;
  user: AuthUser | null;
  organization: AuthOrganization | null;
  permissions: string[];
  /**
   * The features this person may use, decided by the server (plan, workspace overrides, their own
   * overrides). `null` when the server did not say - an older backend - which is treated as
   * "everything", the same as a workspace that has not been migrated onto a plan.
   */
  features: string[] | null;
}

export interface LoginCredentials {
  organizationSlug?: string;
  email: string;
  password: string;
}

export interface AuthContextValue extends AuthState {
  isAuthenticated: boolean;
  bootstrapping: boolean;
  login: (credentials: LoginCredentials) => Promise<void>;
  register: (credentials: RegistrationParams) => Promise<void>;
  logout: () => Promise<void>;
  authedRequest: <T>(makeRequest: (token: string | null) => Promise<T>) => Promise<T>;
  acceptSession: (payload: unknown) => void;
  applyOrganization: (organization: AuthOrganization) => void;
  applyUser: (nextUser: AuthUser | null | undefined) => void;
  /** Whether the server currently allows this feature for the signed-in person. */
  hasFeature: (key: string) => boolean;
  /** Re-reads features and permissions now, e.g. after the server answered FEATURE_LOCKED. */
  refreshAccess: () => Promise<void>;
}

interface AuthApiData {
  accessToken?: string | null;
  user?: AuthUser | null;
  organization?: AuthOrganization | null;
  permissions?: string[];
  features?: string[];
}

interface AuthApiPayload {
  data?: AuthApiData | null;
}

interface AuthProviderProps {
  children: ReactNode;
}

const AuthContext = createContext<AuthContextValue | null>(null);
const REFRESH_LOCK_NAME = 'wam-crm-refresh-session';

const EMPTY_AUTH: AuthState = {
  token: null,
  user: null,
  organization: null,
  permissions: [],
  features: null,
};

const readAuthPayload = (payload: unknown): AuthState => {
  const data = (payload as AuthApiPayload | null | undefined)?.data ?? {};

  return {
    token: data.accessToken ?? null,
    user: data.user ?? null,
    organization: data.organization ?? null,
    permissions: data.permissions ?? [],
    features: Array.isArray(data.features) ? data.features : null,
  };
};

/** How often a signed-in tab re-reads its access, so a lock reaches an idle screen within a minute. */
export const ACCESS_REFRESH_MS = 60_000;

const getErrorStatus = (error: unknown): number | undefined => {
  if (!(error instanceof ApiError)) {
    return undefined;
  }

  return (error as ApiError & { status?: number }).status;
};

const requestRefreshWithBrowserLock = (): Promise<unknown> => {
  if (typeof navigator === 'undefined' || !navigator.locks) {
    return refreshRequest();
  }

  return navigator.locks.request(REFRESH_LOCK_NAME, () => refreshRequest());
};

export const AuthProvider = ({ children }: AuthProviderProps) => {
  const [auth, setAuth] = useState<AuthState>(EMPTY_AUTH);
  const [bootstrapping, setBootstrapping] = useState(true);
  const tokenRef = useRef<string | null>(null);
  const refreshPromiseRef = useRef<Promise<AuthState> | null>(null);

  const applyAuth = useCallback((next: AuthState) => {
    tokenRef.current = next.token;
    setSessionHint(Boolean(next.token));
    setAuth(next);
  }, []);

  const clearAuth = useCallback(() => {
    tokenRef.current = null;
    setSessionHint(false);
    setAuth(EMPTY_AUTH);
  }, []);

  const refreshAuthState = useCallback((): Promise<AuthState> => {
    if (!refreshPromiseRef.current) {
      refreshPromiseRef.current = requestRefreshWithBrowserLock()
        .then((payload) => readAuthPayload(payload))
        .finally(() => {
          refreshPromiseRef.current = null;
        });
    }

    return refreshPromiseRef.current;
  }, []);

  const login = useCallback(
    async ({ organizationSlug, email, password }: LoginCredentials) => {
      const payload: unknown = await loginRequest({ organizationSlug, email, password });
      const nextAuth = readAuthPayload(payload);
      if (!nextAuth.token || !nextAuth.user) {
        throw new Error('Sign in failed: invalid credentials or session could not be established.');
      }
      applyAuth(nextAuth);
    },
    [applyAuth],
  );

  const register = useCallback(async (credentials: RegistrationParams) => {
    const nextAuth = readAuthPayload(await registerWorkspace(credentials));
    if (!nextAuth.token || !nextAuth.user) throw new Error('Workspace session could not be established.');
    applyAuth(nextAuth);
  }, [applyAuth]);

  const logout = useCallback(async () => {
    try {
      await logoutRequest();
    } catch {
      // Ignore network/logout errors; the session is cleared locally regardless.
    } finally {
      clearAuth();
    }
  }, [clearAuth]);

  // Try to restore a session from the refresh cookie on first load.
  useEffect(() => {
    let active = true;

    (async () => {
      try {
        const nextAuth = await refreshAuthState();
        if (active) {
          applyAuth(nextAuth);
        }
      } catch {
        if (active) {
          clearAuth();
        }
      } finally {
        if (active) {
          setBootstrapping(false);
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [applyAuth, clearAuth, refreshAuthState]);

  /**
   * Runs an authenticated request builder with the current token. On a 401 it refreshes
   * once and retries; if the refresh fails the session is cleared and the error rethrown.
   */
  /**
   * Re-reads features and permissions from `/auth/me` without rotating the session. Coalesced so a
   * burst of FEATURE_LOCKED answers triggers one read, not one per failed request.
   */
  const accessPromiseRef = useRef<Promise<void> | null>(null);
  const refreshAccess = useCallback((): Promise<void> => {
    if (!tokenRef.current) return Promise.resolve();
    if (!accessPromiseRef.current) {
      accessPromiseRef.current = getMe({ token: tokenRef.current })
        .then((payload) => {
          const data = (payload as AuthApiPayload | null)?.data;
          if (!data) return;
          setAuth((current) => ({
            ...current,
            user: data.user ?? current.user,
            permissions: data.permissions ?? current.permissions,
            features: Array.isArray(data.features) ? data.features : current.features,
          }));
        })
        .catch(() => undefined)
        .finally(() => {
          accessPromiseRef.current = null;
        });
    }
    return accessPromiseRef.current;
  }, []);

  const authedRequest = useCallback(
    async <T,>(makeRequest: (token: string | null) => Promise<T>): Promise<T> => {
      try {
        return await makeRequest(tokenRef.current);
      } catch (error: unknown) {
        // The server's answer is the truth: a lock applied while this tab was open shows up
        // here first, and the navigation catches up on the next render.
        if (error instanceof ApiError && error.code === 'FEATURE_LOCKED') {
          void refreshAccess();
        }
        if (getErrorStatus(error) !== 401) {
          throw error;
        }

        try {
          applyAuth(await refreshAuthState());
        } catch (refreshError: unknown) {
          clearAuth();
          throw refreshError;
        }

        return makeRequest(tokenRef.current);
      }
    },
    [applyAuth, clearAuth, refreshAuthState, refreshAccess],
  );

  // Keeps an open tab's access current: every minute, and the moment it comes back to the front.
  const signedIn = Boolean(auth.token);
  useEffect(() => {
    if (!signedIn) return undefined;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refreshAccess();
    };
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshAccess();
    }, ACCESS_REFRESH_MS);
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
  }, [signedIn, refreshAccess]);

  const features = auth.features;
  const hasFeature = useCallback((key: string) => features === null || features.includes(key), [features]);

  /**
   * Replaces the cached profile without a round trip — used after the user changes their own
   * password, so the refreshed `mustChangePassword: false` clears the forced-change gate.
   */
  const applyUser = useCallback((nextUser: AuthUser | null | undefined) => {
    setAuth((current) => ({ ...current, user: nextUser ?? current.user }));
  }, []);

  const applyOrganization = useCallback((organization: AuthOrganization) => {
    setAuth((current) => ({ ...current, organization }));
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      ...auth,
      isAuthenticated: Boolean(auth.token),
      bootstrapping,
      login,
      register,
      logout,
      authedRequest,
      applyUser,
      applyOrganization,
      hasFeature,
      refreshAccess,
      acceptSession: (payload) => applyAuth(readAuthPayload(payload)),
    }),
    [auth, bootstrapping, login, register, logout, authedRequest, applyUser, applyOrganization, applyAuth,
      hasFeature, refreshAccess],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider.');
  }

  return context;
};
