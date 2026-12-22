import { Capacitor } from '@capacitor/core';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import App from '../App';
import * as endpointsApi from '../api/endpoints';
import { ApiError } from '../api/client';
import { landingStore } from '../landing/store';
import { resetMobileBackStack } from '../lib/mobile-back-stack';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;

vi.mock('../api/endpoints');

// The signed-in CRM is a lazy chunk; load it once up front so the first render is not a cold load.
// The public pages are lazy chunks too, and a /demo hash link waits for the demo chunk.
beforeAll(async () => {
  await import('../pages/AppShell');
  await Promise.all([
    import('../landing/HomePage'), import('../landing/LandingPage'), import('../landing/PricingPage'),
    import('../landing/sections/Demo'),
  ]);
}, 60_000);

const SLOW = 20_000;

const visit = (path: string) => window.history.replaceState(null, '', path);
const signedOut = () => endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));
const signedIn = () => {
  endpoints.refresh.mockResolvedValue({ data: {
    accessToken: 'access-token-1', user: { id: 'u1', name: 'Asha Menon' }, organization: { id: 'o1', name: 'Acme' },
    permissions: ['conversations.read_all'],
  } });
  endpoints.listConversations.mockResolvedValue({ data: [] });
};
const demoPage = () => screen.findByRole('heading', { level: 1, name: /Every lead/ }, { timeout: 8000 });
const pricingPage = () => screen.findByRole('heading', { level: 1, name: /Basic CRM/ }, { timeout: 8000 });
const address = () => window.location.pathname + window.location.search + window.location.hash;

beforeEach(() => {
  endpoints.getSignupOptions.mockResolvedValue({ data: { enabled: false, inviteRequired: false } });
});

afterEach(() => {
  vi.clearAllMocks();
  visit('/');
});

describe('App', () => {
  describe('mobile workspace navigation', () => {
    beforeEach(() => {
      vi.stubGlobal('matchMedia', (query: string) => ({
        matches: query === '(max-width: 1023.98px)',
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }));
      visit('/leads');
      signedIn();
    });

    afterEach(() => {
      resetMobileBackStack();
      vi.unstubAllGlobals();
    });

    it.each(['Inbox', 'Analytics'])('stays on Leads after leaving %s', async (section) => {
      render(<App />);
      const tabs = within(await screen.findByRole('navigation', { name: 'Primary' }));
      fireEvent.click(tabs.getByRole('button', { name: section }));
      await waitFor(() => expect(window.history.state?.__vistaarBackDepth).toBe(1));

      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      fireEvent.click(tabs.getByRole('button', { name: 'Leads' }));
      await act(async () => { await popped; });

      expect(window.location.pathname).toBe('/leads');
      expect(tabs.getByRole('button', { name: 'Leads' })).toHaveAttribute('aria-current', 'true');
    });

    it('opens a section from More and returns to Leads with Back', async () => {
      render(<App />);
      const tabs = within(await screen.findByRole('navigation', { name: 'Primary' }));
      fireEvent.click(tabs.getByRole('button', { name: 'Inbox' }));
      fireEvent.click(tabs.getByRole('button', { name: 'More' }));
      const menu = within(screen.getByRole('dialog', { name: 'Sections' }));
      await waitFor(() => expect(window.history.state?.__vistaarBackDepth).toBe(2));

      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
      fireEvent.click(menu.getByRole('button', { name: 'Analytics' }));
      await act(async () => { await popped; });

      expect(screen.queryByRole('dialog', { name: 'Sections' })).not.toBeInTheDocument();
      expect(window.location.pathname).toBe('/analytics');
      expect(tabs.getByRole('button', { name: 'Analytics' })).toHaveAttribute('aria-current', 'true');

      await act(async () => {
        const back = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));
        window.history.back();
        await back;
      });
      expect(window.location.pathname).toBe('/leads');
      expect(tabs.getByRole('button', { name: 'Leads' })).toHaveAttribute('aria-current', 'true');
    });
  });

  it('renders the sign-in screen at /login when no session can be restored', async () => {
    visit('/login');
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows the short homepage at "/" to a signed-out visitor', async () => {
    visit('/');
    signedOut();

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: /Manage leads and follow-ups/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/');
  });

  it('keeps the homepage link /#how-it-works on the homepage', async () => {
    visit('/#how-it-works');
    signedOut();
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: /Manage leads and follow-ups/ })).toBeInTheDocument();
    expect(address()).toBe('/#how-it-works');
  });

  it('serves the pricing page at /pricing to a signed-out visitor', async () => {
    visit('/pricing');
    signedOut();
    render(<App />);
    expect(await pricingPage()).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: /Every lead/ })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe('/pricing');
    await waitFor(() => expect(document.title).toBe('Pricing · Aiware Os'));
  }, SLOW);

  it('serves the product tour at /demo to a signed-out visitor', async () => {
    visit('/demo');
    signedOut();
    render(<App />);
    expect(await demoPage()).toBeInTheDocument();
    expect(window.location.pathname).toBe('/demo');
    await waitFor(() => expect(document.title).toBe('Product tour and interactive demo · Aiware Os'));
  }, SLOW);

  it.each([
    ['/pricing', pricingPage, 'Pricing · Aiware Os'],
    ['/demo', demoPage, 'Product tour and interactive demo · Aiware Os'],
  ] as const)('serves %s to a signed-in user too', async (path, page, title) => {
    visit(path);
    signedIn();
    render(<App />);
    expect(await page()).toBeInTheDocument();
    // Only meaningful once the session is restored: a signed-in user must not be swapped to the CRM.
    await waitFor(() => expect(endpoints.refresh).toHaveBeenCalled());
    await waitFor(() => expect(document.title).toBe(title));
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(screen.getByRole('heading', { level: 1 })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Inbox' })).not.toBeInTheDocument();
    expect(window.location.pathname).toBe(path);
  }, SLOW);

  it.each([
    ['/product?ref=newsletter#faq', '/demo?ref=newsletter#faq', demoPage],
    ['/product#demo', '/demo#demo', demoPage],
    ['/product', '/demo', demoPage],
    ['/product?utm=x#pricing', '/pricing?utm=x#pricing', pricingPage],
    ['/pricing#demo', '/demo#demo', demoPage],
    ['/pricing?ref=mail#features', '/demo?ref=mail#features', demoPage],
    ['/demo#builder', '/pricing#builder', pricingPage],
  ] as const)('moves %s to %s', async (from, to, page) => {
    visit(from);
    signedOut();
    render(<App />);
    expect(await page()).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe(to));
  }, SLOW);

  it.each([
    ['pricing', '/pricing', pricingPage],
    ['choose-plan', '/pricing', pricingPage],
    ['demo', '/demo', demoPage],
    ['contact', '/demo', demoPage],
    ['faq', '/demo', demoPage],
    ['closer-look', '/demo', demoPage],
  ] as const)('opens an old /#%s link on %s', async (section, path, page) => {
    visit(`/#${section}`);
    signedOut();
    render(<App />);
    expect(await page()).toBeInTheDocument();
    // Once the visitor is known to be signed out, the address follows.
    await waitFor(() => expect(address()).toBe(`${path}#${section}`));
  }, SLOW);

  it.each([
    ['request-access', '/pricing', 'registration', pricingPage],
    ['book-demo', '/demo', 'demo', demoPage],
  ] as const)('opens the enquiry form for /#%s on %s in the right mode', async (section, path, kind, page) => {
    landingStore.prefillContact({ kind: 'general', plan: 'undecided', attachPlan: false });
    visit(`/#${section}`);
    signedOut();
    render(<App />);
    expect(await page()).toBeInTheDocument();
    await waitFor(() => expect(window.location.pathname).toBe(path));
    await waitFor(() => expect(landingStore.get().contact.kind).toBe(kind), { timeout: 8000 });
  }, SLOW);

  it('keeps a signed-in user without the session hint on the CRM for a moved "/#section" link', async () => {
    window.localStorage.removeItem('vistaar:signed-in');
    visit('/#pricing');
    signedIn();
    render(<App />);
    // Slow in jsdom under a full parallel run: the whole full site renders while the session is
    // restored, then the CRM's chunk loads in its place.
    expect(await screen.findByRole('button', { name: 'Inbox' }, { timeout: 20_000 })).toBeInTheDocument();
    // Never moved to the public pricing page; the CRM then writes its own landing screen.
    await waitFor(() => expect(window.location.pathname).toBe('/leads'));
  }, 40_000);

  it('still opens the CRM for a signed-in user at "/"', async () => {
    visit('/');
    signedIn();
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Inbox' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: /Manage leads/ })).not.toBeInTheDocument();
  });

  it('opens CRM sign-in at the Android app root', async () => {
    const native = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true);
    try {
      visit('/');
      endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));
      render(<App />);
      expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
    } finally {
      native.mockRestore();
    }
  });

  it('offers an enquiry when a visitor opens the registration URL while signup is closed', async () => {
    visit('/login?mode=register');
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));
    render(<App />);
    expect(await screen.findByRole('link', { name: 'Request access' })).toHaveAttribute('href', '/pricing#request-access');
  });

  it('keeps app links with a query string on the sign-in screen', async () => {
    visit('/?conversation=c1');
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
