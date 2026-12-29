import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const consume = vi.hoisted(() => vi.fn<() => Promise<{ taskId?: string; conversationId?: string }>>(async () => ({})));
const native = vi.hoisted(() => ({ value: false }));
const listeners = vi.hoisted(() => new Map<string, (payload: unknown) => void>());

vi.mock('@capacitor/core', () => ({
  Capacitor: { isNativePlatform: () => native.value, getPlatform: () => 'android' },
  registerPlugin: () => ({ consume }),
}));
vi.mock('@capacitor/push-notifications', () => ({
  PushNotifications: {
    checkPermissions: vi.fn(async () => ({ receive: 'granted' })),
    requestPermissions: vi.fn(async () => ({ receive: 'granted' })),
    register: vi.fn(async () => undefined),
    addListener: vi.fn(async (event: string, handler: (payload: unknown) => void) => {
      listeners.set(event, handler);
      return { remove: vi.fn() };
    }),
  },
}));
vi.mock('../api/endpoints', () => ({ registerPushDevice: vi.fn(async () => ({})), removePushDevice: vi.fn(async () => ({})) }));

import { registerPushDevice } from '../api/endpoints';
import { usePushRegistration } from '../hooks/usePushRegistration';

const authedRequest = <T,>(make: (token: string | null) => Promise<T>) => make('session');

describe('usePushRegistration', () => {
  beforeEach(() => {
    listeners.clear();
    window.localStorage.clear();
    vi.mocked(registerPushDevice).mockClear();
  });

  it('is unsupported in a browser from the first render, and register leaves it so', async () => {
    native.value = false;
    const { result } = renderHook(() => usePushRegistration({ authedRequest }));
    expect(result.current.status).toBe('unsupported');
    await act(() => result.current.register());
    expect(result.current.status).toBe('unsupported');
  });

  it('opens a cold-start notification only when the signed-in shell is ready', async () => {
    native.value = true;
    consume.mockResolvedValueOnce({ taskId: 'call-task', conversationId: 'lead-chat' });
    const onOpenReminder = vi.fn();
    const { rerender } = renderHook(({ enabled }) =>
      usePushRegistration({ authedRequest, enabled, onOpenReminder }),
      { initialProps: { enabled: false } },
    );
    expect(onOpenReminder).not.toHaveBeenCalled();
    rerender({ enabled: true });
    await vi.waitFor(() => expect(onOpenReminder).toHaveBeenCalledExactlyOnceWith({
      taskId: 'call-task', conversationId: 'lead-chat',
    }));
  });

  it('sends a new token once, and treats a token already sent as registered without a request', async () => {
    native.value = true;
    const { result, unmount } = renderHook(() => usePushRegistration({ authedRequest }));
    expect(result.current.status).toBe('idle');
    await vi.waitFor(() => expect(listeners.has('registration')).toBe(true));

    await act(async () => listeners.get('registration')?.({ value: 'fcm-token-1' }));
    await vi.waitFor(() => expect(result.current.status).toBe('registered'));
    expect(registerPushDevice).toHaveBeenCalledTimes(1);
    unmount();

    const again = renderHook(() => usePushRegistration({ authedRequest }));
    await vi.waitFor(() => expect(listeners.has('registration')).toBe(true));
    await act(async () => listeners.get('registration')?.({ value: 'fcm-token-1' }));
    expect(again.result.current.status).toBe('registered');
    expect(registerPushDevice).toHaveBeenCalledTimes(1);

    await act(() => again.result.current.unregister());
    expect(again.result.current.status).toBe('idle');
  });
});
