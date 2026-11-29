// js/analytics.js — Automatic Umami event tracking via event delegation.
// Fires for interactions that don't already carry a data-umami-event attribute
// (those are tracked by Umami directly). Keeps common events automatic:
//   outbound-link-click  — clicking an external link (target="_blank")
//   blog-post-open       — opening a post from the blog (post.html?p=...)
//   blog-back-to-index   — leaving a post back to the blog index
// Vanilla JS; included by pages that want automatic tracking.

window.addEventListener('DOMContentLoaded', function () {
  document.addEventListener('click', function (event) {
    const link = event.target.closest ? event.target.closest('a') : null;
    if (!link) return;
    if (link.hasAttribute('data-umami-event')) return; // already tracked

    const href = link.getAttribute('href') || '';

    if (link.target === '_blank' && /^https?:/i.test(link.href)) {
      track('outbound-link-click', { url: link.href });
    } else if (/post\.html\?p=/.test(href)) {
      const post = href.split('?p=')[1] || '';
      track('blog-post-open', { post: post });
    } else if (/blog/.test(window.location.pathname) && /^(\.\/)?index\.html/.test(href)) {
      track('blog-back-to-index', { url: window.location.pathname });
    }
  });
});

function track(name, data) {
  if (window.umami && typeof window.umami.track === 'function') {
    try {
      window.umami.track(name, data || {});
    } catch (err) {
      // Never let analytics break the site.
    }
  }
}
