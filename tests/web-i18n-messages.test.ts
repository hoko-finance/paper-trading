import { expect, test } from 'bun:test';
import { apiKey } from '../apps/web/src/i18n/messages/api-key';
import { auth } from '../apps/web/src/i18n/messages/auth';
import { confirm } from '../apps/web/src/i18n/messages/confirm';
import { EDITION_MESSAGE_MODULES } from '../apps/web/src/i18n/messages/edition';
import { exchange } from '../apps/web/src/i18n/messages/exchange';
import { messages } from '../apps/web/src/i18n/messages/index';
import { marketData } from '../apps/web/src/i18n/messages/market-data';
import { markets } from '../apps/web/src/i18n/messages/markets';
import { misc } from '../apps/web/src/i18n/messages/misc';
import { notify } from '../apps/web/src/i18n/messages/notify';
import { oauth } from '../apps/web/src/i18n/messages/oauth';
import { option } from '../apps/web/src/i18n/messages/option';
import { order } from '../apps/web/src/i18n/messages/order';
import { paper } from '../apps/web/src/i18n/messages/paper';
import { perp } from '../apps/web/src/i18n/messages/perp';
import { positions } from '../apps/web/src/i18n/messages/positions';
import { priceAlert } from '../apps/web/src/i18n/messages/price-alert';
import { shell } from '../apps/web/src/i18n/messages/shell';
import { signupOffer } from '../apps/web/src/i18n/messages/signup-offer';
import { tpsl } from '../apps/web/src/i18n/messages/tpsl';
import { tradeNote } from '../apps/web/src/i18n/messages/trade-note';
import { tradePlaybook } from '../apps/web/src/i18n/messages/trade-playbook';
import type { Messages } from '../apps/web/src/i18n/messages/types';

const MODULES: Record<string, Messages> = {
  'api-key': apiKey,
  auth,
  confirm,
  exchange,
  'market-data': marketData,
  markets,
  misc,
  notify,
  oauth,
  option,
  order,
  paper,
  perp,
  positions,
  'price-alert': priceAlert,
  shell,
  'signup-offer': signupOffer,
  tpsl,
  'trade-note': tradeNote,
  'trade-playbook': tradePlaybook,
  ...Object.fromEntries(
    Object.entries(EDITION_MESSAGE_MODULES).map(([path, mod]) => [
      path.replace(/^.*\//, '').replace(/\.ts$/, ''),
      mod,
    ]),
  ),
};

const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+)+$/;

test('every slug is kebab-case and starts with its file name', () => {
  const bad: string[] = [];
  for (const [file, mod] of Object.entries(MODULES)) {
    for (const key of Object.keys(mod)) {
      if (!SLUG.test(key) || !key.startsWith(`${file}-`))
        bad.push(`${file}.ts  ${key}`);
    }
  }
  expect(bad).toEqual([]);
});

test('nothing lost after merging: no domain has its entries silently overwritten by a later one', () => {
  const total = Object.values(MODULES).reduce(
    (n, mod) => n + Object.keys(mod).length,
    0,
  );
  expect(Object.keys(messages).length).toBe(total);
});

test('no translation of any entry is an empty string', () => {
  const empty: string[] = [];
  for (const [key, entry] of Object.entries(messages as Messages)) {
    for (const [lang, text] of Object.entries(entry))
      if (text.trim() === '') empty.push(`${key}.${lang}`);
  }
  expect(empty).toEqual([]);
});

const placeholders = (s: string) =>
  new Set([...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]));

test('placeholders in translations all exist on the Chinese side (a misspelled placeholder name would be printed verbatim)', () => {
  const bad: string[] = [];
  for (const [key, entry] of Object.entries(messages as Messages)) {
    const zh = placeholders(entry.zh);
    for (const [lang, text] of Object.entries(entry)) {
      if (lang === 'zh') continue;
      for (const name of placeholders(text))
        if (!zh.has(name)) bad.push(`${key}.${lang}: {${name}}`);
    }
  }
  expect(bad).toEqual([]);
});

async function loadI18n(lang: 'zh' | 'en') {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: { getItem: () => lang, setItem: () => {} },
  });
  const spec = `../apps/web/src/i18n/index.ts?slug-${lang}`;
  return (await import(spec)) as typeof import('../apps/web/src/i18n');
}

const zh = await loadI18n('zh');
const en = await loadI18n('en');

test('the two instances each have a fixed language (otherwise the assertions below never test the Chinese side)', () => {
  expect(zh.currentLang()).toBe('zh');
  expect(en.currentLang()).toBe('en');
});

test('t() takes the column for the current language, and pipes in the text render as is', () => {
  const entries = Object.entries(messages as Messages);
  const piped = entries.filter(([, e]) => e.zh.includes('|'));
  expect(piped.length).toBeGreaterThanOrEqual(4);
  for (const [key, entry] of entries) {
    expect(zh.t(key as never)).toBe(entry.zh);
    expect(en.t(key as never)).toBe(entry.en);
  }
});
