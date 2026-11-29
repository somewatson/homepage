// blog-post.js — Renders blog/YYYY-MM-DD/<slug>.md into the post template.
// No build step: marked-it is loaded from a CDN, and the markdown is fetched
// and rendered in the browser, same as Tailwind.
// Written with the rest of the site: vanilla JS, no frameworks.

// Location: load posts with ?p=YYYY-MM-DD/<slug> (e.g. post.html?p=2026-11-28/deepseek-v4-flash-on-4x-amd-mi300a-with-vllm)

function parseFrontMatter(markdown) {
  // YAML-ish front matter: a --- block at the top of the file.
  const lines = markdown.split(/\r?\n/);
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
  return { frontmatter, body: markdown };
}

function unquote(value) {
  if (!value) return value;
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

function unwrapTags(value) {
  // tags: [vllm, rocm, mi300a, deepseek, self-hosting]
  if (!value) return [];
  return value
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .split(',')
    .map((tag) => unquote(tag))
    .filter((tag) => tag.length > 0);
}

function formatDate(iso) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-').map(Number);
  if (!y || !m || !d) return iso;
  return new Date(y, m - 1, d).toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  });
}

function setMeta(name, content) {
  const el = document.querySelector('meta[name="' + name + '"], meta[property="' + name + '"]');
  if (el) el.setAttribute('content', content);
}

function loadPost() {
  const body = document.getElementById('post-body');
  if (!body) return;

  const params = new URLSearchParams(window.location.search);
  const p = params.get('p');
  if (!p) {
    body.innerHTML = '<p>No post specified. <a href="./index.html">Back to the blog</a>.</p>';
    return;
  }

  // Build the markdown URL relative to this page: blog/<p>.md
  const url = p + '.md';

  fetch(url)
    .then((response) => {
      if (!response.ok) throw new Error('Post not found: ' + response.status);
      return response.text();
    })
    .then((markdown) => {
      const { frontmatter, body: mdBody } = parseFrontMatter(markdown);
      const title = unquote(frontmatter.title);
      const date = formatDate(unquote(frontmatter.date));
      const author = unquote(frontmatter.author);
      const tags = unwrapTags(frontmatter.tags);

      // The header above already renders the title, so drop a leading
      // markdown h1 (a single #) from the body — the title shouldn't appear
      // twice on the page.
      let content = mdBody.replace(/^\s+/, '');
      if (/^#\s/.test(content)) {
        content = content.replace(/^#[^\n]*\n?/, '').replace(/^\s+/, '');
      }

      // Header
      document.title = (title ? title + ' — ' : '') + "Some Watson's Blog";
      const titleEl = document.getElementById('post-title');
      if (title) titleEl.textContent = title;

      // Breadcrumb (bottom-left corner): Home › Blog › this post. The crumb is
      // width-capped with an ellipsis; the full title rides in the tooltip.
      const crumb = document.getElementById('breadcrumb-current');
      if (crumb && title) {
        crumb.textContent = ' \u203a ' + title;
        crumb.title = title;
      }

      const dateEl = document.getElementById('post-date');
      const authorEl = document.getElementById('post-author');
      if (date) dateEl.textContent = date;
      if (author) authorEl.textContent = (date ? ' · ' : '') + 'by ' + author;

      const tagsEl = document.getElementById('post-tags');
      if (tags.length > 0) {
        tags.forEach((tag) => {
          const li = document.createElement('li');
          li.className = 'rounded-full bg-gray-100 px-2.5 py-0.5 text-xs text-gray-500';
          li.textContent = tag;
          tagsEl.appendChild(li);
        });
        tagsEl.classList.remove('hidden');
        tagsEl.classList.add('flex');
      }

      // Content
      const md = window.markdownit({
        html: false,
        linkify: true,
        breaks: true,
      });
      body.innerHTML = md.render(content);
      buildPostToc(body);

      // Open external links in a new tab, like the rest of the site.
      body.querySelectorAll('a').forEach((a) => {
        if (a.hostname && a.hostname !== window.location.hostname) {
          a.target = '_blank';
        }
      });

      // Sharing previews (Discord, X, etc.) — make them specific to this post
      // instead of the generic "Watson's Blog" template defaults.
      const description = body.textContent.trim().slice(0, 200);
      setMeta('description', description);
      setMeta('og:title', title);
      setMeta('og:description', description);
      setMeta('twitter:title', title);
      setMeta('twitter:description', description);
      if (window.location.href) {
        setMeta('og:url', window.location.href);
        setMeta('twitter:url', window.location.href);
      }
    })
    .catch((err) => {
      body.innerHTML =
        '<p>That post could not be found.</p><p><a href="./index.html">Back to the blog</a>.</p>';
      console.error('blog-post.js:', err);
    });
}

function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

// Turn the post's h2 headings into numbered "n/m" floating-ToC links with a
// scroll-spy left arrow, mirroring the homepage's 1/5..5/5 nav. Anchors
// smooth-scroll thanks to css/index.css (html { scroll-behavior: smooth }).
function buildPostToc(postBody) {
  const tocBox = document.getElementById('floating-post-toc');
  const tocList = document.getElementById('post-toc-list');
  if (!tocBox || !tocList) return;

  // h1 is the post title, already in the header — the ToC covers h2 only.
  const headings = postBody.querySelectorAll('h2');
  const total = headings.length;
  if (total === 0) return;

  const used = {};
  headings.forEach((heading, index) => {
    const number = index + 1;
    const text = heading.textContent.trim();
    let slug = slugify(text) || 'section-' + number;
    if (used[slug]) slug = slug + '-' + number;
    used[slug] = true;
    heading.id = slug;
    heading.style.scrollMarginTop = '3rem'; // keep headings clear of the ToC

    const p = document.createElement('p');
    const a = document.createElement('a');
    a.href = '#' + slug;
    a.textContent = number + '/' + total + (number === total ? ' tl;dr' : '');
    a.title = text;
    a.className =
      'text-gray-950 underline decoration-lime-600 underline-offset-3 hover:decoration-2 text-xs sm:text-sm';
    a.setAttribute('data-umami-event', 'post-toc-' + number);
    p.appendChild(a);

    // The left arrow points at whichever section you're reading, exactly like
    // the homepage's toc-active marker (CSS: .toc / .toc-active in index.css).
    const arrow = document.createElement('span');
    arrow.id = 'toc-' + slug;
    arrow.className = 'toc';
    arrow.textContent = ' \u2190';
    p.appendChild(arrow);

    tocList.appendChild(p);
  });

  tocBox.classList.remove('hidden');
  setupPostTocSpy();
}

// Highlight the ToC entry for the section currently in view (scroll-spy).
function setupPostTocSpy() {
  const headings = document.querySelectorAll('#post-body h2[id]');
  if (headings.length === 0) return;

  const arrows = {};
  headings.forEach((h) => {
    arrows[h.id] = document.getElementById('toc-' + h.id);
  });

  const GUIDE = 120; // a section counts as "current" once it's this far past the top

  function update() {
    let current = headings[0];
    headings.forEach((h) => {
      const top = h.getBoundingClientRect().top + window.scrollY;
      if (top <= window.scrollY + GUIDE) current = h;
    });
    // At the very bottom, the last section (m/m) takes the arrow.
    if (window.innerHeight + window.scrollY >= document.body.offsetHeight - 4) {
      current = headings[headings.length - 1];
    }
    headings.forEach((h) => {
      arrows[h.id].classList.toggle('toc-active', h === current);
    });
  }

  window.addEventListener('scroll', update, { passive: true });
  update();
}

window.addEventListener('DOMContentLoaded', loadPost);
