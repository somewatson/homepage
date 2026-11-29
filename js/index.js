window.addEventListener('load', function () {
  var isLongScroll = false;
  document.querySelectorAll('a[class="long-scroll"]').forEach((item) =>
    item.addEventListener('click', function (e) {
      e.preventDefault(); // Prevent the default smooth scroll behavior

      const targetElement = document.querySelector(this.getAttribute('href'));
      isLongScroll = true;
      window.scrollTo({
        top: targetElement.offsetTop, // Scroll to the element's position
        behavior: 'smooth',
      });
      setTimeout(() => {
        isLongScroll = false;
      }, 500);
    })
  );

  const observer = new IntersectionObserver(
    (entries, observer1) => {
      for (const entry of entries) {
        if (entry.isIntersecting) {
          if (!isLongScroll) {
            entry.target.scrollIntoView({ behavior: 'smooth', block: 'end', inline: 'nearest' });
          }

          resetToc();
          const elementId = entry.target.id;
          var item = document.getElementById('toc-' + elementId);
          item.classList.add('toc-active');
        }
      }
    },
    {
      rootMargin: '0px',
      threshold: 0.1,
    }
  );

  observer.observe(document.getElementById('herobox'));
  observer.observe(document.getElementById('puddobox'));
  observer.observe(document.getElementById('twoheartsbox'));
  observer.observe(document.getElementById('communitybox'));
  observer.observe(document.getElementById('lorebox'));

  // Don't fight the browser's Back/Forward scroll restoration (bfcache): while
  // the page is coming back, stop the auto-snap and let it land where it was,
  // instead of smooth-scrolling away from the spot the reader was looking at.
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) {
      isLongScroll = true; // suppress snap during restoration
      document.documentElement.style.scrollBehavior = 'auto'; // restore instantly
      setTimeout(() => {
        isLongScroll = false;
        document.documentElement.style.scrollBehavior = '';
      }, 300);
    }
  });

  // Only nudge to the top on the very first load of this session (the mobile
  // "don't snap while loading" guard). Reloads and back-nav restore your place.
  try {
    if (!sessionStorage.getItem('somewatson-top-scrolled')) {
      sessionStorage.setItem('somewatson-top-scrolled', '1');
      setTimeout(() => {
        window.scrollTo({
          top: 0,
          behavior: 'smooth',
        });
      }, 100);
    }
  } catch (err) {
    // sessionStorage can be unavailable (private modes); fall back to always
    // nudging to the top rather than breaking the layout.
    setTimeout(() => {
      window.scrollTo({
        top: 0,
        behavior: 'smooth',
      });
    }, 100);
  }
});

function resetToc() {
  const tocs = ['herobox', 'puddobox', 'twoheartsbox', 'communitybox', 'lorebox'];
  tocs.forEach((elementId) => {
    var item = document.getElementById('toc-' + elementId);
    item.classList.remove('toc-active');
  });
}
