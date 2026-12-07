import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import {
  dirSource,
  ENGINE_CONDITIONAL_DIR,
  sourceFiles,
} from './helpers/source-scan';

const NOTIFIERS =
  /\b(notifyInlineFill|settleOrdersWithFillNotify|notifyEngineOrderFill|notifyOrderFill)\(/;

const FILES = [
  '../apps/api/src/lib/perp-order.ts',
  '../apps/api/src/lib/option-order.ts',
  '../apps/api/src/lib/tpsl-amend.ts',
  ...sourceFiles(ENGINE_CONDITIONAL_DIR).map((f) => `../${f.rel}`),
  '../apps/engine/src/order-chasing/chaser.ts',
];

const RELAYED: Record<string, string> = {
  reconcile: 'reconciledFill / notifyEngineOrderFill in callers',
};

function segments(src: string): Array<{ name: string; body: string }> {
  const re =
    /^(?:(?:export )?async function (\w+)| {2}(?:private |protected |public )?(?:static )?async (\w+)\()/gm;
  const starts = [...src.matchAll(re)].map((m) => ({
    name: m[1] ?? m[2] ?? '?',
    at: m.index ?? 0,
  }));
  return starts.map((s, i) => ({
    name: s.name,
    body: src.slice(s.at, starts[i + 1]?.at ?? src.length),
  }));
}

function writesFilledQty(body: string): boolean {
  const re = /\.update\(orders\)[\s\S]*?\.where\(/g;
  return [...body.matchAll(re)].some((m) => /\bfilledQuantity:/.test(m[0]));
}

describe('wherever filled size is written, a fill notification must be sent (#428)', () => {
  for (const file of FILES) {
    test(file, () => {
      const src = readFileSync(new URL(file, import.meta.url), 'utf8');
      const all = segments(src);
      if (all.length === 0) {
        expect(/\basync\b/.test(src)).toBe(false);
        expect(src).not.toContain('.update(orders)');
        return;
      }
      expect(all.length).toBeGreaterThan(0);
      const offenders = all
        .filter((f) => writesFilledQty(f.body))
        .filter((f) => !NOTIFIERS.test(f.body))
        .filter((f) => !(f.name in RELAYED))
        .map((f) => f.name);
      expect(offenders).toEqual([]);
    });
  }

  test('the reconcile handoff still holds: close callers bring back fills, entry callers send separately', () => {
    const src = dirSource(ENGINE_CONDITIONAL_DIR);
    expect(src.match(/this\.closeFromReconciled\(/g)?.length).toBe(3);
    expect(src).toContain('...reconciledFill(reconciled)');
    expect(
      src.match(
        /notifyEngineOrderFill\([^)]*fillProgressOf\(reconciled\.found\)/g,
      )?.length,
    ).toBe(3);
  });

  test('the check itself recognizes functions and methods that write filled size directly (guards against false green)', () => {
    const sample = `async function a() {
  await db.update(orders).set({ filledQuantity: x }).where(y);
}
async function b() {
  await db.update(orders).set({ status: 'canceled' }).where(y);
}
class K {
  private async c() {
    await db.update(orders).set({ filledQuantity: x }).where(y);
  }
}
`;
    const hits = segments(sample)
      .filter((f) => writesFilledQty(f.body))
      .map((f) => f.name);
    expect(hits).toEqual(['a', 'c']);
  });
});
