import {
  detectLang,
  LANG_TAG,
  type Lang,
  readStoredLang,
  writeStoredLang,
} from './lang';
import { messages } from './messages';

export { LANG_LABEL, LANG_TAG, LANGS, type Lang } from './lang';

export type MessageKey = keyof typeof messages;

export type TParams = Record<string, string | number | undefined>;

const PLACEHOLDER = /\{(\w+)\}/g;

function interpolate(text: string, params?: TParams): string {
  if (!params) return text;
  return text.replace(PLACEHOLDER, (whole, name: string) =>
    name in params ? String(params[name]) : whole,
  );
}

const current: Lang = readStoredLang() ?? detectLang();

export function currentLang(): Lang {
  return current;
}

export function t(key: MessageKey, params?: TParams): string {
  return interpolate(messages[key][currentLang()], params);
}

export function useLang(): Lang {
  return current;
}

export function setLang(lang: Lang): void {
  if (lang === current) return;
  writeStoredLang(lang);
  window.location.reload();
}

export function joinSep(): string {
  return currentLang() === 'zh' ? '、' : ', ';
}

export function joinList(items: readonly string[]): string {
  return items.join(joinSep());
}

export function localeTag(): string {
  return LANG_TAG[currentLang()];
}
