/**
 * The build step that gives /pricing and /demo (and the old /product) their own HTML heads, run
 * against the real index.html: a crawler that does not run JavaScript must see each as its own page.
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

  it.each([
    ['pricing.html', PAGE_META.pricing, '/pricing'],
    ['demo.html', PAGE_META.demo, '/demo'],
    // /product moves to /demo in the app, so its head is the demo's, pointing there.
    ['product.html', PAGE_META.demo, '/demo'],
  ])('%s has its own head and points at its canonical address', (name, meta, path) => {
    const html = readFileSync(join(out, name), 'utf8');
    expect(html).toContain(`<title>${meta.title}</title>`);
    expect(html).toContain(`<link rel="canonical" href="https://vistaarcrm.duckdns.org${path}" />`);
    expect(html).toContain(`<meta property="og:url" content="https://vistaarcrm.duckdns.org${path}" />`);
    expect(html).toContain(`<meta name="description" content="${meta.description}" />`);
    expect(html).toContain(`<meta property="og:title" content="${meta.title}" />`);
    // The same app: only the head differs.
    expect(html.replace(/<head>[\s\S]*<\/head>/, '')).toBe(index.replace(/<head>[\s\S]*<\/head>/, ''));
  });

  it('gives /pricing and /demo different heads', () => {
    expect(readFileSync(join(out, 'pricing.html'), 'utf8')).not.toBe(readFileSync(join(out, 'demo.html'), 'utf8'));
  });

  it('lists all three public pages in the sitemap', () => {
    const sitemap = readFileSync(join(process.cwd(), 'public', 'sitemap.xml'), 'utf8');
    for (const path of ['/', '/pricing', '/demo']) expect(sitemap).toContain(`<loc>https://vistaarcrm.duckdns.org${path}</loc>`);
  });

  it('leaves the homepage head describing the homepage', () => {
    expect(index).toContain(`<title>${PAGE_META.home.title}</title>`);
    expect(index).toMatch(/<link rel="canonical" href="https:\/\/[^"/]+\/" \/>/);
  });
});
