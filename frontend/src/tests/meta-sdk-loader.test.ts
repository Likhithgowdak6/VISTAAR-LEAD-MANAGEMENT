import { expect, it, vi } from 'vitest';
import { loadFacebookSdk, type FacebookSdk } from '../lib/meta-embedded-signup';

it('keeps login unavailable after the bootstrap loads until Meta signals SDK readiness', async () => {
  const bootstrap = { init: vi.fn(), login: vi.fn(), __buffer: {} };
  const sdk = { init: vi.fn(), login: vi.fn() };
  const meta = window as Window & { FB?: FacebookSdk; fbAsyncInit?: () => void };
  const originalSdk = meta.FB;
  const originalCallback = meta.fbAsyncInit;
  let script: HTMLScriptElement | null = null;

  try {
    delete meta.FB;
    const ready = vi.fn();
    const pending = loadFacebookSdk();
    void pending.then(ready);
    script = document.querySelector('script[src="https://connect.facebook.net/en_US/sdk.js"]');
    expect(script).not.toBeNull();

    meta.FB = bootstrap;
    script?.dispatchEvent(new Event('load'));
    expect(loadFacebookSdk()).toBe(pending);
    await Promise.resolve();
    expect(ready).not.toHaveBeenCalled();

    meta.FB = sdk;
    meta.fbAsyncInit?.();
    await expect(pending).resolves.toBe(sdk);
    expect(ready).toHaveBeenCalledExactlyOnceWith(sdk);
    expect(bootstrap.login).not.toHaveBeenCalled();
  } finally {
    script?.remove();
    meta.FB = originalSdk;
    meta.fbAsyncInit = originalCallback;
  }
});
