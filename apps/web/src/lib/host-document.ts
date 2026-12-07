import type { Lang } from '@/i18n';
import { PAPER_ICON } from '@/lib/product-brand';
import { manifestFile } from '@/lib/pwa-manifest';

export function applyPaperDocument(
  doc: Document,
  opts: { title: string; shortName: string; lang: Lang },
): void {
  doc.title = opts.title;
  const set = (selector: string, attr: string, value: string) => {
    for (const el of doc.querySelectorAll(selector))
      el.setAttribute(attr, value);
  };
  set('link[rel="icon"][type="image/svg+xml"]', 'href', PAPER_ICON.svg);
  set('link[rel="icon"][type="image/png"]', 'href', PAPER_ICON.favicon32);
  set('link[rel="apple-touch-icon"]', 'href', PAPER_ICON.appleTouch);
  set('meta[name="apple-mobile-web-app-title"]', 'content', opts.shortName);
  set('link[rel="manifest"]', 'href', `/${manifestFile(opts.lang, true)}`);
}
