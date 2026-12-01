import { Capacitor } from '@capacitor/core';
import { render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import App from '../App';
import * as endpointsApi from '../api/endpoints';
import { ApiError } from '../api/client';

// Tests may use `any` for Vitest mocks of untyped endpoint modules.
const endpoints = endpointsApi as any;

vi.mock('../api/endpoints');

// The signed-in CRM is a lazy chunk; load it once up front so the first render is not a cold load.
beforeAll(async () => {
  await import('../pages/AppShell');
}, 30_000);

const visit = (path: string) => window.history.replaceState(null, '', path);

beforeEach(() => {
  endpoints.getSignupOptions.mockResolvedValue({ data: { enabled: false, inviteRequired: false } });
});

afterEach(() => {
  vi.clearAllMocks();
  visit('/');
});

describe('App', () => {
  it('renders the sign-in screen at /login when no session can be restored', async () => {
    visit('/login');
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });

  it('shows the public site at "/" to a signed-out visitor', async () => {
    visit('/');
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: /Every lead/ })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Sign in' })).not.toBeInTheDocument();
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
    expect(await screen.findByRole('link', { name: 'Request access' })).toHaveAttribute('href', '/#request-access');
  });

  it('keeps app links with a query string on the sign-in screen', async () => {
    visit('/?conversation=c1');
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
