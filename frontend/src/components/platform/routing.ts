/**
 * Route parsing and the router context. See router.tsx for the provider and links.
 */
import { createContext, useContext } from 'react';

export type Section = 'overview' | 'workspaces' | 'workspace' | 'users' | 'user' | 'plans' | 'renewals' | 'enquiries' | 'audit'
  | 'ai' | 'ai-workspace' | 'ai-pricing' | 'ai-calculator';

export interface PlatformRoute {
  section: Section;
  id?: string;
  params: URLSearchParams;
  hash: string;
}

export const parseRoute = (location: Pick<Location, 'pathname' | 'search' | 'hash'>): PlatformRoute => {
  const parts = location.pathname.replace(/^\/(?:admin|platform)(?:\/|$)/, '').split('/').filter(Boolean);
  const params = new URLSearchParams(location.search);
  const hash = location.hash.replace(/^#/, '');
  const [head, id] = parts;
  if (head === 'ai') {
    if (id === 'workspaces' && parts[2]) return { section: 'ai-workspace', id: parts[2], params, hash };
    if (id === 'pricing') return { section: 'ai-pricing', params, hash };
    if (id === 'calculator') return { section: 'ai-calculator', params, hash };
    return { section: 'ai', params, hash };
  }
  if (head === 'workspaces' && id) return { section: 'workspace', id, params, hash };
  if (head === 'users' && id) return { section: 'user', id, params, hash };
  if (head === 'workspaces' || head === 'users' || head === 'plans' || head === 'renewals' || head === 'enquiries' || head === 'audit') {
    return { section: head, params, hash };
  }
  return { section: 'overview', params, hash };
};

interface RouterValue {
  route: PlatformRoute;
  navigate: (to: string, options?: { replace?: boolean }) => void;
  /** Rewrites query parameters of the current page; empty values are removed. */
  setParams: (updates: Record<string, string | null | undefined>, options?: { replace?: boolean }) => void;
}

export const RouterContext = createContext<RouterValue | null>(null);

export const useRouter = (): RouterValue => {
  const value = useContext(RouterContext);
  if (!value) throw new Error('useRouter must be used inside PlatformRouter.');
  return value;
};
