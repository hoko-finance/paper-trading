export const LANGS = ['zh', 'en'] as const;

export type Lang = (typeof LANGS)[number];

export const LANG_LABEL: Record<Lang, string> = {
  zh: '中文',
  en: 'English',
};

export const LANG_TAG: Record<Lang, string> = {
  zh: 'zh-CN',
  en: 'en-US',
};

export function isLang(v: unknown): v is Lang {
  return LANGS.includes(v as Lang);
}

const STORAGE_KEY = 'hoko-lang';

export function readStoredLang(): Lang | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return isLang(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function writeStoredLang(lang: Lang): void {
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch {}
}

export function detectLang(): Lang {
  const candidates =
    typeof navigator === 'undefined'
      ? []
      : [...(navigator.languages ?? []), navigator.language];
  for (const raw of candidates) {
    if (!raw) continue;
    const tag = raw.toLowerCase();
    if (tag.startsWith('zh')) return 'zh';
    if (tag.startsWith('en')) return 'en';
  }
  return 'en';
}
