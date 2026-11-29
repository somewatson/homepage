// js/chrome.js — Site-wide floating chrome behavior, shared by every page:
// the scroll-appearing "Up" button (bottom-right). The corner links
// (Live Status top-right, Home bottom-left, ToC top-left) are static markup
// kept in each page; only the Up button needs behavior. One copy, no
// per-page duplication.

window.addEventListener('scroll', function () {
  const div = document.getElementById('up-floating-link');
  if (!div) return;
  if (window.scrollY == 0) {
    div.classList.add('opacity-0', 'pointer-events-none');
    div.classList.remove('opacity-100', 'pointer-events-auto');
  } else if (window.scrollY > 500) {
    div.classList.remove('opacity-0', 'pointer-events-none');
    div.classList.add('opacity-100', 'pointer-events-auto');
  }
});
