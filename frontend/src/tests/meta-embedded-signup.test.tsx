import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import ConnectMetaButton from '../components/accounts/ConnectMetaButton';
import ConnectCloudModal from '../components/accounts/ConnectCloudModal';
import type { WhatsAppAccount } from '../components/types';
import * as api from '../api/endpoints';
import { ApiError } from '../api/client';
import {
  readPendingSignup, readSignupReturn, savePendingSignup, clearPendingSignup,
} from '../lib/whatsapp-signup';

vi.mock('../api/endpoints');
const { authedRequest, native } = vi.hoisted(() => ({
  authedRequest: (fn: (token: string) => unknown) => fn('session-token'),
  native: { value: false },
}));
vi.mock('../auth/AuthContext', () => ({ useAuth: () => ({ authedRequest }) }));
vi.mock('../hooks/useMobileBackLayer', () => ({ useMobileBackLayer: vi.fn() }));
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => native.value, getPlatform: () => (native.value ? 'android' : 'web') } }));

const accountId = 'a'.repeat(24);
const attemptId = 'Abcdefghijklmnopqrstu_';
const first = { wabaId: '111111111', phoneNumberId: '222222222', displayPhoneNumber: '+91 98000 00001', verifiedName: 'Saffron Gardens' };
const second = { wabaId: '111111111', phoneNumberId: '333333333', displayPhoneNumber: '+91 98000 00002', verifiedName: 'Saffron Gardens' };
const assign = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  native.value = false;
  window.localStorage.clear();
  Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
  Object.defineProperty(window, 'location', { configurable: true, value: { ...window.location, assign, search: '', href: 'http://localhost/' } });
  vi.mocked(api.getEmbeddedSignupConfig).mockResolvedValue({ data: { available: true } });
  vi.mocked(api.startEmbeddedSignup).mockResolvedValue({ data: { attemptId, authorizeUrl: 'https://www.facebook.com/v27.0/dialog/oauth?state=x' } });
  vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'waiting' } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });

const startFresh = async (connected = vi.fn()) => {
  render(<ConnectMetaButton accountId={accountId} onConnected={connected} />);
  fireEvent.change(await screen.findByLabelText('WhatsApp two-step verification PIN'), { target: { value: '123456' } });
  fireEvent.click(screen.getByRole('button', { name: 'Connect with Meta' }));
  await waitFor(() => expect(assign).toHaveBeenCalled());
  return connected;
};

describe('starting Connect with Meta', () => {
  it('sends the PIN once in the body, remembers the attempt and opens Meta', async () => {
    await startFresh();
    expect(api.startEmbeddedSignup).toHaveBeenCalledWith({ token: 'session-token', accountId, pin: '123456', platform: 'web' });
    expect(assign).toHaveBeenCalledWith('https://www.facebook.com/v27.0/dialog/oauth?state=x');
    expect(readPendingSignup()).toEqual({ attemptId, accountId });
    expect(JSON.stringify(window.localStorage)).not.toContain('123456');
    expect(await screen.findByRole('button', { name: 'Cancel connection' })).toBeInTheDocument();
  });

  it('tells the server it is the Android app so Meta returns to a page that reopens the app', async () => {
    native.value = true;
    await startFresh();
    expect(api.startEmbeddedSignup).toHaveBeenCalledWith(expect.objectContaining({ platform: 'android' }));
  });

  it('needs six digits and is unavailable until platform setup is complete', async () => {
    render(<ConnectMetaButton accountId={accountId} onConnected={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('WhatsApp two-step verification PIN'), { target: { value: '12a45' } });
    expect(screen.getByRole('button', { name: 'Connect with Meta' })).toBeDisabled();
    cleanup();
    vi.mocked(api.getEmbeddedSignupConfig).mockResolvedValue({ data: { available: false } });
    render(<ConnectMetaButton accountId={accountId} onConnected={vi.fn()} />);
    expect(await screen.findByText(/awaiting platform setup/)).toBeInTheDocument();
    expect(screen.queryByLabelText('WhatsApp two-step verification PIN')).not.toBeInTheDocument();
  });

  it('shows the server error and stays on the form when start is refused', async () => {
    vi.mocked(api.startEmbeddedSignup).mockRejectedValue(new ApiError({ status: 503, code: 'META_SIGNUP_NOT_CONFIGURED', message: 'Connect with Meta is not enabled yet.' }));
    render(<ConnectMetaButton accountId={accountId} onConnected={vi.fn()} />);
    fireEvent.change(await screen.findByLabelText('WhatsApp two-step verification PIN'), { target: { value: '123456' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect with Meta' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connect with Meta is not enabled yet.');
    expect(assign).not.toHaveBeenCalled();
    expect(readPendingSignup()).toBeNull();
  });
});

describe('returning from Meta', () => {
  const resume = (connected = vi.fn()) => {
    render(<ConnectMetaButton accountId={accountId} resumeAttemptId={attemptId} onConnected={connected} />);
    return connected;
  };

  it('reports Connected only after the server confirms it, once', async () => {
    savePendingSignup({ attemptId, accountId });
    vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'connected', candidates: [first] } });
    const connected = resume();
    await waitFor(() => expect(connected).toHaveBeenCalledWith({ verifiedName: 'Saffron Gardens', displayPhoneNumber: '+91 98000 00001' }));
    expect(connected).toHaveBeenCalledTimes(1);
    expect(readPendingSignup()).toBeNull();
    expect(api.getEmbeddedSignupConfig).not.toHaveBeenCalled();
  });

  it('keeps checking while Meta is still open and re-checks when the app returns to the foreground', async () => {
    const connected = resume();
    await waitFor(() => expect(api.getEmbeddedSignupAttempt).toHaveBeenCalledTimes(1));
    vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'connected', candidates: [first] } });
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(api.getEmbeddedSignupAttempt).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
  });

  it('shows a cancellation from Meta and offers a fresh start', async () => {
    savePendingSignup({ attemptId, accountId });
    vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'cancelled', code: 'META_SIGNUP_CANCELLED', message: 'Meta sign-in was cancelled. You can try again.' } });
    resume();
    expect(await screen.findByRole('alert')).toHaveTextContent('Meta sign-in was cancelled.');
    expect(readPendingSignup()).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Start again' }));
    expect(await screen.findByLabelText('WhatsApp two-step verification PIN')).toHaveValue('');
  });

  it('treats an expired attempt as finished, not as a network error', async () => {
    vi.mocked(api.getEmbeddedSignupAttempt).mockRejectedValue(new ApiError({ status: 409, code: 'META_SIGNUP_SESSION_EXPIRED', message: 'expired' }));
    resume();
    expect(await screen.findByRole('alert')).toHaveTextContent('expired or was already used');
  });

  it('cancels from the app while Meta is still open', async () => {
    savePendingSignup({ attemptId, accountId });
    vi.mocked(api.cancelEmbeddedSignup).mockResolvedValue({ data: { status: 'cancelled', message: 'Connection cancelled.' } });
    resume();
    fireEvent.click(await screen.findByRole('button', { name: 'Cancel connection' }));
    await waitFor(() => expect(api.cancelEmbeddedSignup).toHaveBeenCalledWith({ token: 'session-token', accountId, attemptId }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Connection cancelled.');
    expect(readPendingSignup()).toBeNull();
  });
});

describe('choosing among several granted numbers', () => {
  it('lists only the numbers Meta granted and connects the chosen one', async () => {
    vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'choose', candidates: [first, second] } });
    vi.mocked(api.completeEmbeddedSignup).mockResolvedValue({ data: { status: 'connected', candidates: [second] } });
    const connected = vi.fn();
    render(<ConnectMetaButton accountId={accountId} resumeAttemptId={attemptId} onConnected={connected} />);
    const radios = await screen.findAllByRole('radio');
    expect(radios).toHaveLength(2);
    expect(screen.getByRole('button', { name: 'Connect this number' })).toBeDisabled();
    fireEvent.click(radios[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'Connect this number' }));
    await waitFor(() => expect(api.completeEmbeddedSignup).toHaveBeenCalledWith({ token: 'session-token', accountId, attemptId,
      phoneNumberId: second.phoneNumberId, wabaId: second.wabaId }));
    await waitFor(() => expect(connected).toHaveBeenCalledWith({ verifiedName: 'Saffron Gardens', displayPhoneNumber: '+91 98000 00002' }));
  });

  it('offers a retry when the webhook subscription failed, without going back to Meta', async () => {
    vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'choose', candidates: [first],
      code: 'WHATSAPP_CLOUD_SUBSCRIPTION_FAILED', message: 'Meta did not confirm the webhook subscription.' } });
    vi.mocked(api.completeEmbeddedSignup).mockResolvedValue({ data: { status: 'connected', candidates: [first] } });
    const connected = vi.fn();
    render(<ConnectMetaButton accountId={accountId} resumeAttemptId={attemptId} onConnected={connected} />);
    expect(await screen.findByRole('alert')).toHaveTextContent('webhook subscription');
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    await waitFor(() => expect(connected).toHaveBeenCalledTimes(1));
    expect(assign).not.toHaveBeenCalled();
  });
});

describe('the connect dialog', () => {
  it('shows which number connected', async () => {
    vi.mocked(api.getEmbeddedSignupAttempt).mockResolvedValue({ data: { status: 'connected', candidates: [first] } });
    const onConnected = vi.fn();
    render(<ConnectCloudModal account={{ id: accountId, name: 'Official number' } as WhatsAppAccount}
      resumeAttemptId={attemptId} onClose={vi.fn()} onConnected={onConnected} />);
    expect(await screen.findByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('+91 98000 00001')).toBeInTheDocument();
    expect(onConnected).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });
});

describe('return-trip helpers', () => {
  it('read the web return and reject anything malformed as expired', () => {
    expect(readSignupReturn(`?whatsappSignup=${attemptId}&whatsappAccount=${accountId}`)).toEqual({ attemptId, accountId });
    expect(readSignupReturn('?whatsappSignup=expired')).toBe('expired');
    expect(readSignupReturn(`?whatsappSignup=${attemptId}&whatsappAccount=../x`)).toBe('expired');
    expect(readSignupReturn('?conversation=1')).toBeNull();
  });

  it('forget a remembered attempt after the server would have', () => {
    savePendingSignup({ attemptId, accountId }, 1_000);
    expect(readPendingSignup(1_000 + 14 * 60_000)).toEqual({ attemptId, accountId });
    expect(readPendingSignup(1_000 + 16 * 60_000)).toBeNull();
    clearPendingSignup();
    expect(readPendingSignup(1_000)).toBeNull();
  });
});
