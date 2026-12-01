import { fireEvent, render, screen, waitFor } from '@testing-library/react';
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

const authPayload = {
  data: {
    accessToken: 'access-token-1',
    user: { id: 'u1', name: 'Asha Menon' },
    organization: { id: 'o1', name: 'Acme' },
    permissions: ['conversations.read_all'],
  },
};

beforeEach(() => {
  // Signed-out web visitors at "/" see the public site; sign-in lives at /login.
  window.history.replaceState(null, '', '/login');
  endpoints.listConversations.mockResolvedValue({ data: [] });
});

afterEach(() => {
  window.history.replaceState(null, '', '/');
});

afterEach(() => {
  vi.clearAllMocks();
});

describe('login flow', () => {
  it('shows the login screen when there is no session, then signs in', async () => {
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));
    endpoints.login.mockResolvedValue(authPayload);

    render(<App />);

    const heading = await screen.findByRole('heading', { name: 'Sign in' });
    expect(heading).toBeInTheDocument();

    expect(screen.queryByLabelText('Organization')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@acme.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-123' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    await waitFor(() =>
      expect(endpoints.login).toHaveBeenCalledWith(expect.objectContaining({
        email: 'asha@acme.com',
        password: 'secret-123',
      })),
    );

    expect(endpoints.login.mock.lastCall[0].organizationSlug).toBeUndefined();

    // LANDS ON LEADS, not the inbox. That is the point of the change, so the sign-in test is
    // where it gets asserted - a default landing screen nobody checks is one that can quietly
    // revert.
    expect(await screen.findByRole('heading', { name: 'Leads' })).toBeInTheDocument();
    expect(screen.getByText('Asha Menon')).toBeInTheDocument();
  });

  it('shows an error and stays on the login screen when credentials are rejected', async () => {
    endpoints.refresh.mockRejectedValue(new ApiError({ status: 401, code: 'NO_SESSION' } as any));
    endpoints.login.mockRejectedValue(
      new ApiError({
        status: 401,
        code: 'INVALID_CREDENTIALS',
        message: 'Invalid credentials.',
      } as any),
    );

    render(<App />);

    await screen.findByRole('heading', { name: 'Sign in' });
    expect(screen.queryByLabelText('Organization')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'asha@acme.com' } });
    fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'wrong' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials.');
    expect(screen.getByRole('heading', { name: 'Sign in' })).toBeInTheDocument();
  });
});
