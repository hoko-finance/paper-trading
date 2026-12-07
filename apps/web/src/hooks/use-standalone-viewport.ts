import { useEffect } from 'react';

function isIosStandalone(): boolean {
  const standalone =
    window.matchMedia?.('(display-mode: standalone)').matches === true ||
    (navigator as Navigator & { standalone?: boolean }).standalone === true;
  const ua = navigator.userAgent;
  const ios =
    /iP(hone|ad|od)/.test(ua) ||
    (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  return standalone && ios;
}

export function useStandaloneViewportFix(): void {
  useEffect(() => {
    if (!isIosStandalone()) return;
    let restore = 0;
    let unscroll = 0;
    let unstretched: string | null = null;
    const unstretch = () => {
      if (unstretched === null) return;
      window.scrollTo(0, 0);
      document.documentElement.style.minHeight = unstretched;
      unstretched = null;
    };
    const nudge = () => {
      const meta = document.querySelector<HTMLMetaElement>(
        'meta[name="viewport"]',
      );
      if (meta?.content.includes('maximum-scale=1.0,')) {
        const base = meta.content;
        meta.content = base.replace(
          'maximum-scale=1.0,',
          'maximum-scale=1.01,',
        );
        cancelAnimationFrame(restore);
        restore = requestAnimationFrame(() => {
          meta.content = base;
        });
      }
      const el = document.documentElement;
      unstretched ??= el.style.minHeight;
      el.style.minHeight = `${window.innerHeight + 240}px`;
      window.scrollTo(0, 1);
      cancelAnimationFrame(unscroll);
      unscroll = requestAnimationFrame(unstretch);
    };
    let pending = 0;
    const nudgeNextFrame = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(nudge);
    };
    nudgeNextFrame();
    const timers = [setTimeout(nudge, 300), setTimeout(nudge, 1200)];
    window.addEventListener('resize', nudgeNextFrame);
    window.addEventListener('pageshow', nudge);
    return () => {
      cancelAnimationFrame(restore);
      cancelAnimationFrame(unscroll);
      cancelAnimationFrame(pending);
      unstretch();
      for (const t of timers) clearTimeout(t);
      window.removeEventListener('resize', nudgeNextFrame);
      window.removeEventListener('pageshow', nudge);
    };
  }, []);
}
