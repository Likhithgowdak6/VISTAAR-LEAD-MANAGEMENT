import '@testing-library/jest-dom/vitest';
import { configure } from '@testing-library/react';

// The CRM shell and the public site are lazy chunks; a cold test run can take over a second to load one.
configure({ asyncUtilTimeout: 5000 });

// The workspace writes its current screen into the address. jsdom keeps one address for a whole
// file, so without this a test would open on whatever screen the previous test left behind.
import { afterEach } from 'vitest';
afterEach(() => {
  // Optional calls: a few tests stub `window` itself with a bare object.
  window.history?.replaceState?.(null, '', '/');
});
