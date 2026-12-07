import { LANG_TAG, type Lang } from '../i18n/lang';
import { messages } from '../i18n/messages';

export function localizedManifest(lang: Lang, paper = false) {
  const shortcuts = [
    { name: messages['shell-options'][lang], url: '/options' },
    { name: messages['shell-nav-perps'][lang], url: '/perps' },
    {
      name: messages['shell-shortcut-notifications'][lang],
      url: '/notifications',
    },
  ];
  return {
    description: paper
      ? messages['paper-app-description'][lang]
      : messages['shell-app-description'][lang],
    lang: LANG_TAG[lang],
    shortcuts: paper
      ? shortcuts.filter((s) => s.url !== '/options')
      : shortcuts,
  };
}

export function manifestIcons(prefix: '' | 'paper-' = '') {
  return [
    {
      src: `/${prefix}pwa-192.png`,
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: `/${prefix}pwa-512.png`,
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any',
    },
    {
      src: `/${prefix}pwa-maskable-512.png`,
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ];
}

export const PAPER_SHORT_NAME = 'Hoko Terminal';

export function paperManifest(lang: Lang) {
  return {
    name: messages['paper-brand-name'][lang],
    short_name: PAPER_SHORT_NAME,
    icons: manifestIcons('paper-'),
    ...localizedManifest(lang, true),
  };
}

export const DEFAULT_MANIFEST_LANG: Lang = 'en';

export const MANIFEST_FILE: Record<Lang, string> = {
  en: 'manifest.webmanifest',
  zh: 'manifest.zh.webmanifest',
};

export const PAPER_MANIFEST_FILE: Record<Lang, string> = {
  en: 'manifest-paper.webmanifest',
  zh: 'manifest-paper.zh.webmanifest',
};

export function manifestFile(lang: Lang, paper: boolean): string {
  return (paper ? PAPER_MANIFEST_FILE : MANIFEST_FILE)[lang];
}
