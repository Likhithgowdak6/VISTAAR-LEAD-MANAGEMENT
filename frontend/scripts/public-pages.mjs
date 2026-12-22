/**
 * After `vite build`: gives /pricing and /demo their own HTML heads.
 *
 * The app is one index.html, so without this every address would be served with the homepage's
 * title, description, canonical link and share tags until JavaScript replaced them - which
 * crawlers and link previews (WhatsApp, Facebook, LinkedIn) that do not run JavaScript never see.
 *
 * Writes dist/pricing.html (canonical /pricing), dist/demo.html (canonical /demo), and
 * dist/product.html for the old /product address, which the app moves to /demo - so it carries the
 * demo head and points its canonical link there. The page text comes from src/landing/pageMeta.json,
 * the same file the pages use at runtime. Caddy serves them with `try_files {path} {path}.html /index.html`.
 *
 * Usage: node scripts/public-pages.mjs [outDir]   (default: dist)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(process.argv[2] ?? join(here, '..', 'dist'));
const pages = JSON.parse(readFileSync(join(here, '..', 'src', 'landing', 'pageMeta.json'), 'utf8'));
const html = readFileSync(join(outDir, 'index.html'), 'utf8');

const escape = (text) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const canonical = html.match(/<link rel="canonical" href="([^"]+)"/);
if (!canonical) throw new Error('index.html has no canonical link to take the site address from.');

/** Every tag must be found exactly once: a changed index.html fails the build instead of shipping a stale head. */
const replace = (source, pattern, value, label) => {
  const matches = source.match(new RegExp(pattern.source, 'g')) ?? [];
  if (matches.length !== 1) throw new Error(`index.html: expected one ${label}, found ${matches.length}.`);
  return source.replace(pattern, value);
};

/** index.html with one page's title, description, canonical link and share tags. */
function headFor(meta) {
  const url = new URL(meta.path, canonical[1]).href;
  let page = html;
  page = replace(page, /<title>[^<]*<\/title>/, `<title>${escape(meta.title)}</title>`, '<title>');
  page = replace(page, /<meta name="description" content="[^"]*" \/>/, `<meta name="description" content="${escape(meta.description)}" />`, 'description');
  page = replace(page, /<link rel="canonical" href="[^"]*" \/>/, `<link rel="canonical" href="${url}" />`, 'canonical link');
  page = replace(page, /<meta property="og:url" content="[^"]*" \/>/, `<meta property="og:url" content="${url}" />`, 'og:url');
  page = replace(page, /<meta property="og:title" content="[^"]*" \/>/, `<meta property="og:title" content="${escape(meta.title)}" />`, 'og:title');
  page = replace(page, /<meta property="og:description" content="[^"]*" \/>/, `<meta property="og:description" content="${escape(meta.description)}" />`, 'og:description');
  page = replace(page, /<meta name="twitter:title" content="[^"]*" \/>/, `<meta name="twitter:title" content="${escape(meta.title)}" />`, 'twitter:title');
  page = replace(page, /<meta name="twitter:description" content="[^"]*" \/>/, `<meta name="twitter:description" content="${escape(meta.description)}" />`, 'twitter:description');
  return { page, url };
}

const written = [];
for (const [name, meta] of [['pricing.html', pages.pricing], ['demo.html', pages.demo], ['product.html', pages.demo]]) {
  const { page, url } = headFor(meta);
  writeFileSync(join(outDir, name), page);
  written.push(`${name} -> ${url}`);
}
console.log(`public-pages: wrote ${written.join(', ')}`);
