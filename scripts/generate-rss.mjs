// scripts/generate-rss.mjs — Builds blog/rss.xml from the Markdown posts.
// Run after adding/editing a post:  node scripts/generate-rss.mjs
// No build pipeline — this is just a "regenerate when you publish" tool,
// same spirit as the rest of the site. Output replaces blog/rss.xml.

import { readdirSync, readFileSync, writeFileSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BLOG_DIR = join(ROOT, 'blog');
const OUT = join(BLOG_DIR, 'rss.xml');

const SITE = 'https://somewatson.com';
const FEED_TITLE = "Some Watson's Blog";
const FEED_URL = SITE + '/blog/';

function escapeXml(value) {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function unquote(value) {
  if (!value) return '';
  const stripped = value.trim();
  if (
    stripped.length >= 2 &&
    ((stripped.startsWith('"') && stripped.endsWith('"')) ||
      (stripped.startsWith("'") && stripped.endsWith("'")))
  ) {
    return stripped.slice(1, -1);
  }
  return stripped;
}

// Pull a short plain-text description out of the markdown body: first
// non-empty, non-heading paragraph, with inline markup stripped and trimmed.
function excerpt(body) {
  const lines = body
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0 && !l.startsWith('#') && !l.startsWith('---'));

  const raw = lines[0] || '';
  const plain = raw
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1') // [text](url) -> text
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1') // images -> alt text
    .replace(/[*_`>~]/g, '') // emphasis, code, blockquote markers
    .replace(/\s+/g, ' ')
    .trim();

  return plain.length > 300 ? plain.slice(0, 300).trimEnd() + '…' : plain;
}

// Parse the YAML-ish front matter and body from a post file.
function parsePost(filepath) {
  const text = readFileSync(filepath, 'utf8');
  const lines = text.split(/\r?\n/);
  const frontmatter = {};
  if (lines[0] && lines[0].trim() === '---') {
    const end = lines.findIndex((line, i) => i > 0 && line.trim() === '---');
    if (end > 0) {
      for (let i = 1; i < end; i++) {
        const m = lines[i].match(/^([A-Za-z_]+):\s*(.*)$/);
        if (m) frontmatter[m[1]] = m[2].trim();
      }
      return { frontmatter, body: lines.slice(end + 1).join('\n') };
    }
  }
  return { frontmatter, body: text };
}

function formatRfc822(date) {
  // date front matter is YYYY-MM-DD; force UTC so the day doesn't shift.
  return new Date(date + 'T00:00:00Z').toUTCString();
}

// Collect posts: blog/YYYY-MM-DD/<slug>.md, newest first.
const items = [];
for (const dir of readdirSync(BLOG_DIR)) {
  const dirPath = join(BLOG_DIR, dir);
  if (dir === 'index.html' || dir === 'post.html' || dir === 'rss.xml') continue;
  if (!statSync(dirPath).isDirectory()) continue;

  for (const file of readdirSync(dirPath)) {
    if (!file.endsWith('.md')) continue;
    const slug = file.replace(/\.md$/, '');
    const { frontmatter, body } = parsePost(join(dirPath, file));

    const title = unquote(frontmatter.title);
    const p = dir + '/' + slug;

    items.push({
      title,
      p,
      url: SITE + '/blog/post.html?p=' + encodeURIComponent(p),
      date: frontmatter.date,
      description: excerpt(body),
      tags: unquote(frontmatter.tags)
        .replace(/^\[/, '')
        .replace(/\]$/, '')
        .split(',')
        .map((t) => unquote(t))
        .filter((t) => t.length > 0),
    });
  }
}
items.sort((a, b) => (a.date < b.date ? 1 : -1));

const itemXml = items
  .map(
    (item) => `    <item>
      <title>${escapeXml(item.title)}</title>
      <link>${escapeXml(item.url)}</link>
      <guid isPermaLink="true">${escapeXml(item.url)}</guid>
      <pubDate>${formatRfc822(item.date)}</pubDate>
      <description>${escapeXml(item.description)}</description>
      ${item.tags.map((t) => `<category>${escapeXml(t)}</category>`).join('\n      ')}
    </item>`
  )
  .join('\n');

const rss = `<?xml version="1.0" encoding="UTF-8" ?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>${escapeXml(FEED_TITLE)}</title>
    <link>${escapeXml(FEED_URL)}</link>
    <description>Some Watson's blog: coding, self-hosting, and life.</description>
    <language>en-us</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${escapeXml(SITE + '/blog/rss.xml')}" rel="self" type="application/rss+xml" />
    ${itemXml}
  </channel>
</rss>
`;

writeFileSync(OUT, rss, 'utf8');
console.log(`Wrote ${OUT} with ${items.length} item(s).`);
