import { expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { apiKey } from '../apps/web/src/i18n/messages/api-key';
import { auth } from '../apps/web/src/i18n/messages/auth';
import { EDITION_MESSAGE_MODULES } from '../apps/web/src/i18n/messages/edition';
import { exchange } from '../apps/web/src/i18n/messages/exchange';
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
import type { Messages } from '../apps/web/src/i18n/messages/types';

const MODULES: Record<string, Messages> = {
  'i18n/messages/api-key.ts': apiKey,
  'i18n/messages/auth.ts': auth,
  'i18n/messages/exchange.ts': exchange,
  'i18n/messages/markets.ts': markets,
  'i18n/messages/misc.ts': misc,
  'i18n/messages/notify.ts': notify,
  'i18n/messages/oauth.ts': oauth,
  'i18n/messages/option.ts': option,
  'i18n/messages/order.ts': order,
  'i18n/messages/paper.ts': paper,
  'i18n/messages/perp.ts': perp,
  'i18n/messages/positions.ts': positions,
  'i18n/messages/price-alert.ts': priceAlert,
  'i18n/messages/shell.ts': shell,
  'i18n/messages/signup-offer.ts': signupOffer,
  'i18n/messages/tpsl.ts': tpsl,
  'i18n/messages/trade-note.ts': tradeNote,
  ...EDITION_MESSAGE_MODULES,
};

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const WEB_SRC = 'apps/web/src';
const MESSAGES_DIRS = [
  ...new Set(
    Object.keys(MODULES).map(
      (file) => `${WEB_SRC}/${file.replace(/\/[^/]+$/, '')}`,
    ),
  ),
];

function candidates(key: string): string[] {
  return [`'${key}'`, `"${key}"`, `\`${key}\``];
}

function collectSources(
  dir: string,
  out: { path: string; text: string }[],
): void {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (name === 'node_modules' || name === 'dist' || name === 'build')
      continue;
    const posix = p.replaceAll('\\', '/');
    if (MESSAGES_DIRS.some((d) => posix.includes(d))) continue;
    if (statSync(p).isDirectory()) collectSources(p, out);
    else if (name.endsWith('.test.ts') || name.endsWith('.test.tsx')) continue;
    else if (name.endsWith('.ts') || name.endsWith('.tsx'))
      out.push({ path: p, text: readFileSync(p, 'utf8') });
    else if (name.endsWith('.js')) {
      const text = readFileSync(p, 'utf8');
      if (text.startsWith(GENERATED_JS_HEADER)) out.push({ path: p, text });
    }
  }
}

const GENERATED_JS_HEADER = '/*! Hoko — compiled output;';

const KEEP_MARK = /^\s*\*?\s*i18n-keep\b/;

function keptKeys(file: string): Set<string> {
  const text = readFileSync(join(ROOT, WEB_SRC, file), 'utf8');
  const kept = new Set<string>();
  let inKept = false;
  for (const line of text.split('\n')) {
    if (KEEP_MARK.test(line)) inKept = true;
    else if (/^ {2}\/\/ —— /.test(line)) inKept = false;
    const m = /^ {2}'([a-z0-9-]+)':/.exec(line);
    if (m?.[1] !== undefined && inKept) kept.add(m[1]);
  }
  return kept;
}

const sources: { path: string; text: string }[] = [];
for (const base of ['apps', 'packages'])
  collectSources(join(ROOT, base), sources);
const blob = sources.map((s) => s.text).join('\n');

test.skipIf(PAPER_ONLY_BUILD)(
  'the dictionary has no unreferenced keys (intentionally kept ones are marked with i18n-keep)',
  () => {
    const orphans: string[] = [];
    for (const [file, mod] of Object.entries(MODULES)) {
      const kept = keptKeys(file);
      for (const key of Object.keys(mod)) {
        if (kept.has(key)) continue;
        if (candidates(key).some((c) => blob.includes(c))) continue;
        orphans.push(`${file}  ${key}`);
      }
    }
    expect(orphans).toEqual([]);
  },
  30_000,
);

test('the scan excludes the messages directory itself (otherwise every key would prove its own reference)', () => {
  expect(sources.length).toBeGreaterThan(200);
  for (const dir of MESSAGES_DIRS)
    expect(sources.filter((s) => s.path.includes(dir))).toEqual([]);
});
