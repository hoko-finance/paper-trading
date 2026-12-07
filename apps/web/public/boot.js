
globalThis.__zod_globalConfig = Object.assign(
  globalThis.__zod_globalConfig || {},
  { jitless: true },
);

(() => {
  const ua = navigator.userAgent;
  const ios =
    /iP(hone|ad|od)/.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  if (!ios) return;
  if (navigator.standalone === true) {
    document.documentElement.setAttribute('data-ios-standalone', '');
  }
  const meta = document.querySelector('meta[name="viewport"]');
  if (meta) {
    meta.content =
      'width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no, viewport-fit=cover';
  }
})();
