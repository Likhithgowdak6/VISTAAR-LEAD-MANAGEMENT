/**
 * The build step that gives /pricing (and /product) its own HTML head, run against the real
 * index.html: a crawler that does not run JavaScript must see /pricing as its own page.
 */
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

import PAGE_META from '../landing/pageMeta.json';

const out = mkdtempSync(join(tmpdir(), 'public-pages-'));
afterAll(() => rmSync(out, { recursive: true, force: true }));

describe('public-pages build step', () => {
  copyFileSync(join(process.cwd(), 'index.html'), join(out, 'index.html'));
  execFileSync(process.execPath, [join(process.cwd(), 'scripts', 'public-pages.mjs'), out]);
  const index = readFileSync(join(out, 'index.html'), 'utf8');

  it.each(['pricing.html', 'product.html'])('%s describes the full site and points at /pricing', (name) => {
    const html = readFileSync(join(out, name), 'utf8');
    expect(html).toContain(`<title>${PAGE_META.pricing.title}</title>`);
    expect(html).toMatch(/<link rel="canonical" href="https:\/\/[^"]+\/pricing" \/>/);
    expect(html).toMatch(/<meta property="og:url" content="https:\/\/[^"]+\/pricing" \/>/);
    expect(html).toContain(`content="${PAGE_META.pricing.description}"`);
    // The same app: only the head differs.
    expect(html.replace(/<head>[\s\S]*<\/head>/, '')).toBe(index.replace(/<head>[\s\S]*<\/head>/, ''));
  });

  it('leaves the homepage head describing the homepage', () => {
    expect(index).toContain(`<title>${PAGE_META.home.title}</title>`);
    expect(index).toMatch(/<link rel="canonical" href="https:\/\/[^"/]+\/" \/>/);
  });
});
