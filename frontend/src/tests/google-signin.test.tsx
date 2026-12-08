import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import GoogleSignIn from '../components/GoogleSignIn';
import { apiFetch } from '../api/client';
const { acceptSession, initialize, renderButton } = vi.hoisted(() => ({ acceptSession: vi.fn(), initialize: vi.fn(), renderButton: vi.fn() }));
const { platform, nativeSignIn } = vi.hoisted(() => ({ platform: vi.fn(), nativeSignIn: vi.fn() }));
vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => platform() === 'android', getPlatform: platform },
  registerPlugin: () => ({ signIn: nativeSignIn }),
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ acceptSession }) }));
vi.mock('../api/client', () => ({ apiFetch: vi.fn() }));
beforeEach(() => {
  vi.clearAllMocks();
  platform.mockReturnValue('web');
  vi.stubGlobal('google', { accounts: { id: { initialize, renderButton } } });
});

it('passes the server nonce to the Android picker and exchanges its credential for a CRM session', async () => {
  platform.mockReturnValue('android');
  const session = { data: { accessToken: 'application-token' } };
  vi.mocked(apiFetch).mockResolvedValueOnce({ data: { nonce: 'android-nonce' } }).mockResolvedValueOnce(session);
  nativeSignIn.mockResolvedValueOnce({ credential: 'android-token' });
  render(<GoogleSignIn clientId="web-client" inviteCode="" />);

  expect(apiFetch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Continue with Google' }));
  await waitFor(() => expect(acceptSession).toHaveBeenCalledWith(session));
  expect(nativeSignIn).toHaveBeenCalledWith({ clientId: 'web-client', nonce: 'android-nonce' });
  expect(apiFetch).toHaveBeenLastCalledWith('/auth/google', expect.objectContaining({
    method: 'POST', body: { credential: 'android-token', organizationId: undefined, inviteCode: '' },
  }));
  expect(initialize).not.toHaveBeenCalled();
});

it('lets an Android user retry after closing the Google picker', async () => {
  platform.mockReturnValue('android');
  vi.mocked(apiFetch).mockResolvedValueOnce({ data: { nonce: 'android-nonce' } });
  nativeSignIn.mockRejectedValueOnce(Object.assign(new Error('Cancelled'), { code: 'GOOGLE_CANCELLED' }));
  render(<GoogleSignIn clientId="web-client" inviteCode="" />);
  const button = screen.getByRole('button', { name: 'Continue with Google' });
  fireEvent.click(button);
  expect(button).toBeDisabled();
  await waitFor(() => expect(button).toBeEnabled());
  expect(screen.queryByRole('alert')).toBeNull();
  expect(apiFetch).toHaveBeenCalledTimes(1);
});
afterEach(() => vi.unstubAllGlobals());
it('uses the server nonce and accepts the verified application session', async () => {
  const session = { data: { accessToken: 'application-token' } };
  vi.mocked(apiFetch).mockResolvedValueOnce({ data: { nonce: 'browser-nonce' } }).mockResolvedValueOnce(session);
  render(<GoogleSignIn clientId="web-client" inviteCode="" />);
  await waitFor(() => expect(initialize).toHaveBeenCalled());
  expect(initialize.mock.calls[0][0]).toMatchObject({ client_id: 'web-client', nonce: 'browser-nonce' });
  await act(async () => { initialize.mock.calls[0][0].callback({ credential: 'google-token' }); });
  await waitFor(() => expect(acceptSession).toHaveBeenCalledWith(session));
});
it('chooses a verified workspace without asking for a workspace address', async () => {
  vi.mocked(apiFetch).mockResolvedValueOnce({ data: { nonce: 'browser-nonce' } })
    .mockResolvedValueOnce({ data: { selectionRequired: true, workspaces: [{ id: 'org-one', name: 'Studio One' }] } })
    .mockResolvedValueOnce({ data: { accessToken: 'chosen-token' } });
  render(<GoogleSignIn clientId="web-client" inviteCode="" />);
  await waitFor(() => expect(initialize).toHaveBeenCalled());
  await act(async () => { initialize.mock.calls[0][0].callback({ credential: 'google-token' }); });
  fireEvent.click(await screen.findByRole('button', { name: 'Studio One' }));
  await waitFor(() => expect(acceptSession).toHaveBeenCalled());
  expect(apiFetch).toHaveBeenLastCalledWith('/auth/google', { method: 'POST', body: {
    credential: 'google-token', organizationId: 'org-one', inviteCode: '' } });
});
