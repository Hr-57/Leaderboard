// Applies a manually-chosen theme override (if any) as early as possible to
// avoid a flash of the wrong theme. External file (not inline) so it passes
// a strict `script-src 'self'` CSP.
(function () {
  var stored = localStorage.getItem('arena-theme');
  if (stored === 'dark' || stored === 'light') {
    document.documentElement.setAttribute('data-theme', stored);
  }
})();
