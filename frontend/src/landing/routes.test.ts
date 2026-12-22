import { describe, expect, it } from 'vitest';

import { publicPageFor } from './routes';

describe('where a public address belongs', () => {
  it.each([
    ['/', '', '/'], ['/', '#how-it-works', '/'], ['/', '#benefits', '/'],
    ['/', '#pricing', '/pricing'], ['/', '#builder', '/pricing'], ['/', '#request-access', '/pricing'], ['/', '#choose-plan', '/pricing'],
    ['/', '#demo', '/demo'], ['/', '#features', '/demo'], ['/', '#book-demo', '/demo'], ['/', '#contact', '/demo'], ['/', '#closer-look', '/demo'],
    ['/pricing', '', '/pricing'], ['/pricing', '#compare', '/pricing'], ['/pricing', '#request-access', '/pricing'], ['/pricing', '#contact', '/pricing'],
    ['/pricing', '#demo', '/demo'], ['/pricing', '#faq', '/demo'], ['/pricing', '#book-demo', '/demo'], ['/pricing', '#integrations', '/demo'],
    ['/demo', '', '/demo'], ['/demo', '#demo', '/demo'], ['/demo', '#contact', '/demo'], ['/demo', '#pricing', '/pricing'], ['/demo', '#roi', '/pricing'],
    ['/product', '', '/demo'], ['/product', '#demo', '/demo'], ['/product', '#faq', '/demo'], ['/product', '#pricing', '/pricing'],
  ])('%s%s opens %s', (path, hash, page) => {
    expect(publicPageFor(path, hash)).toBe(page);
  });

  it('leaves the CRM and other addresses alone', () => {
    expect(publicPageFor('/leads', '#pricing')).toBeNull();
    expect(publicPageFor('/login', '')).toBeNull();
    expect(publicPageFor('/admin', '')).toBeNull();
  });
});
