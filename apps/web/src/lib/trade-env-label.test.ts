import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { t } from '@/i18n';
import { tradeEnvSuffix } from './trade-env-label';

describe('tradeEnvSuffix', () => {
  test('paper host: the paper label, for any account', () => {
    const paper = t('paper-confirm-suffix');
    expect(paper).not.toBe('');
    expect(tradeEnvSuffix(false, true)).toBe(paper);
    expect(tradeEnvSuffix(undefined, true)).toBe(paper);
    expect(tradeEnvSuffix(true, true)).toBe(paper);
  });

  test('live host, exchange demo account: the demo label as before', () => {
    expect(tradeEnvSuffix(true, false)).toBe(t('perp-demo'));
  });

  test('live host, live account: nothing', () => {
    expect(tradeEnvSuffix(false, false)).toBe('');
    expect(tradeEnvSuffix(undefined, false)).toBe('');
  });

  test.skipIf(PAPER_ONLY_BUILD)(
    'this process is the live host by default',
    () => {
      expect(tradeEnvSuffix(true)).toBe(t('perp-demo'));
      expect(tradeEnvSuffix(false)).toBe('');
    },
  );

  test('confirmation dialogs take the suffix from here only', () => {
    const root = path.resolve(import.meta.dir, '..');
    const offenders: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = path.join(dir, name);
        if (statSync(p).isDirectory()) {
          if (name !== 'i18n') walk(p);
          continue;
        }
        if (!/\.tsx?$/.test(name) || /\.test\.tsx?$/.test(name)) continue;
        if (p.endsWith(path.join('lib', 'trade-env-label.ts'))) continue;
        if (readFileSync(p, 'utf8').includes("t('perp-demo')"))
          offenders.push(path.relative(root, p));
      }
    };
    walk(root);
    expect(offenders).toEqual([]);
    for (const f of [
      'components/perp-order-panel.tsx',
      'components/perp-positions-panel.tsx',
    ]) {
      expect(readFileSync(path.join(root, f), 'utf8')).toContain(
        'tradeEnvSuffix(',
      );
    }
  });
});
