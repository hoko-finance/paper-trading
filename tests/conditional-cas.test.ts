import { describe, expect, test } from 'bun:test';
import {
  ENGINE_CONDITIONAL_DIR,
  maskNonCode,
  sourceFiles,
} from './helpers/source-scan';

const FILES = [
  ...sourceFiles(ENGINE_CONDITIONAL_DIR).map((f) => f.rel),
  'apps/api/src/lib/conditional-orders.ts',
];

async function read(rel: string): Promise<string> {
  return Bun.file(new URL(`../${rel}`, import.meta.url)).text();
}

function updateBlocks(rawSrc: string, rel: string): string[] {
  const src = maskNonCode(rawSrc, { keepStrings: true });
  const out: string[] = [];
  const marker = '.update(conditionalOrders)';
  let i = src.indexOf(marker);
  while (i >= 0) {
    const where = src.indexOf('.where(', i);
    const next = src.indexOf(marker, i + marker.length);
    if (where < 0 || (next >= 0 && where > next)) {
      throw new Error(`${rel}: update at ${i} has no .where( of its own`);
    }
    let depth = 0;
    let j = where + '.where'.length;
    for (; j < src.length; j++) {
      if (src[j] === '(') depth++;
      else if (src[j] === ')' && --depth === 0) break;
    }
    if (depth !== 0) throw new Error(`${rel}: unbalanced .where( at ${where}`);
    out.push(src.slice(i, j + 1));
    i = next;
  }
  return out;
}

const isCas = (b: string) => /eq\(\s*conditionalOrders\.revision\s*,/.test(b);
const BUMP = /revision:\s*sql`\$\{conditionalOrders\.revision\}\s*\+\s*1`/;

describe('every write to conditional_orders must advance revision', () => {
  for (const f of FILES) {
    test(f, async () => {
      const blocks = updateBlocks(await read(f), f);
      for (const b of blocks) {
        if (isCas(b))
          expect(b).toMatch(/revision:\s*[\w.]+\.revision\s*\+\s*1/);
        else expect(b).toMatch(BUMP);
      }
    });
  }

  test('engine state transitions all go through casUpdate (new writes must not bypass it)', () => {
    const blocks = sourceFiles(ENGINE_CONDITIONAL_DIR).flatMap((f) =>
      updateBlocks(f.src, f.rel),
    );
    expect(blocks.some((b) => isCas(b) && b.includes('t.row.revision'))).toBe(
      true,
    );
    const raw = blocks.filter((b) => !isCas(b));
    expect(raw.length).toBeLessThanOrEqual(4);
    for (const b of raw) expect(b).toMatch(BUMP);
  });
});

describe('triggered_order_id must not enter any criterion', () => {
  for (const f of [
    ...FILES,
    'apps/api/src/lib/option-order.ts',
    'packages/tpsl-domain/src/child-orders.ts',
  ]) {
    test(f, async () => {
      const src = await read(f);
      expect(src.length).toBeGreaterThan(0);
      expect(src).not.toMatch(/eq\(\s*conditionalOrders\.triggeredOrderId/);
      expect(src).not.toMatch(/where[^\n]*triggered_order_id/i);
      expect(src).not.toMatch(/join[^\n]*triggered_order_id/i);
    });
  }
});
