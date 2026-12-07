import { useEffect } from 'react';
import { LANG_TAG, useLang } from '@/i18n';
import { IS_PAPER_HOST } from '@/lib/paper-mode';
import { manifestFile } from '@/lib/pwa-manifest';

export function useApplyLang(): void {
  const lang = useLang();
  useEffect(() => {
    document.documentElement.lang = LANG_TAG[lang];
    const manifest = document.querySelector<HTMLLinkElement>(
      'link[rel="manifest"]',
    );
    const href = `/${manifestFile(lang, IS_PAPER_HOST)}`;
    if (manifest && manifest.getAttribute('href') !== href)
      manifest.setAttribute('href', href);
  }, [lang]);
}
