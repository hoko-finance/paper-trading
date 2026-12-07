import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const FILES = [
  '../apps/api/src/lib/option-activity.ts',
  '../apps/api/src/lib/perp-activity.ts',
  '../apps/api/src/lib/perp-positions-stream.ts',
  '../apps/api/src/routes/exchange-accounts.ts',
] as const;

const CALL = /\b(syncOptionActivity|syncPerpActivity|syncPerpPositions)\(/g;

const ALLOWED = [/^\s*userId,\s*'okx'/, /^\s*userId,\s*exchange,\s*opts\s*\)/];

function argsAt(src: string, openParen: number): string {
  let depth = 1;
  for (let i = openParen + 1; i < src.length; i++) {
    const ch = src[i];
    if (ch === '(') depth++;
    else if (ch === ')') {
      depth--;
      if (depth === 0) return src.slice(openParen + 1, i + 1);
    }
  }
  return src.slice(openParen + 1);
}

describe('sync triggers carry the account id (#829)', () => {
  for (const file of FILES) {
    test(file, () => {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      const offenders: string[] = [];
      let calls = 0;
      for (const m of src.matchAll(CALL)) {
        const at = m.index ?? 0;
        if (/function\s+$/.test(src.slice(Math.max(0, at - 20), at))) continue;
        calls++;
        const args = argsAt(src, at + m[0].length - 1);
        if (/\baccountId\b/.test(args)) continue;
        if (ALLOWED.some((re) => re.test(args))) continue;
        const line = src.slice(0, at).split('\n').length;
        offenders.push(`${file}:${line} ${m[1]}(${args.trim().slice(0, 80)}`);
      }
      expect(calls).toBeGreaterThan(0);
      expect(offenders).toEqual([]);
    });
  }
});

describe('follow-up calls deriving the idempotency key pass through the accountId of the request', () => {
  test('perp protection set native legs → placePerpPlanOrder', () => {
    const src = readFileSync(
      new URL('../apps/api/src/lib/perp-protection-set.ts', import.meta.url),
      'utf8',
    );
    const at = src.indexOf('await placePerpPlanOrder(');
    expect(at).toBeGreaterThan(0);
    const args = argsAt(src, at + 'await placePerpPlanOrder'.length);
    expect(args).toMatch(/\baccountId: req\.accountId\b/);
    expect(args).toMatch(/\bidempotencyKey\b/);
  });
});
