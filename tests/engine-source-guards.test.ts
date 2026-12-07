import { describe, expect, test } from 'bun:test';
import {
  countIn,
  dirSource,
  ENGINE_CONDITIONAL_DIR,
  functionBody,
  maskNonCode,
} from './helpers/source-scan';

describe('close lock TTL (three places must use the same value)', () => {
  const ttlOf = (src: string) =>
    src.match(/const CLOSE_LOCK_TTL_MS = ([\d_]+);/)?.[1];

  test('engine executor / api option-order / api perp-order use the same value', async () => {
    const read = (rel: string) =>
      Bun.file(new URL(`../${rel}`, import.meta.url)).text();
    const executor = dirSource(ENGINE_CONDITIONAL_DIR);
    const [optionOrder, perpOrder] = await Promise.all([
      read('apps/api/src/lib/option-order.ts'),
      read('apps/api/src/lib/perp-order.ts'),
    ]);
    const ttl = ttlOf(executor);
    expect(Number(ttl?.replace(/_/g, ''))).toBeGreaterThanOrEqual(120_000);
    expect(ttlOf(optionOrder)).toBe(ttl);
    expect(ttlOf(perpOrder)).toBe(ttl);
  });

  test('the cancel-conflicting-orders loops on all three close paths are bounded with the same limit', async () => {
    const read = (rel: string) =>
      Bun.file(new URL(`../${rel}`, import.meta.url)).text();
    const executor = dirSource(ENGINE_CONDITIONAL_DIR);
    const [optionOrder, perpOrder] = await Promise.all([
      read('apps/api/src/lib/option-order.ts'),
      read('apps/api/src/lib/perp-order.ts'),
    ]);
    const capOf = (src: string) =>
      src.match(/const CONFLICT_CANCEL_MAX = (\d+);/)?.[1];
    const cap = capOf(executor);
    expect(Number(cap)).toBeGreaterThan(0);
    expect(capOf(optionOrder)).toBe(cap);
    expect(capOf(perpOrder)).toBe(cap);
    expect(executor).toContain('slice(0, CONFLICT_CANCEL_MAX)');
    expect(perpOrder).toContain('slice(0, CONFLICT_CANCEL_MAX)');
    expect(optionOrder).toContain('max: CONFLICT_CANCEL_MAX');
  });
});

describe('executor: reconciles the child order of this generation before querying positions and computing reservations (#530)', () => {
  const body = (name: string) => {
    const b = functionBody(ENGINE_CONDITIONAL_DIR, name);
    expect(b.length).toBeGreaterThan(0);
    return b;
  };

  const SKELETON_STEPS = [
    'db.query.conditionalOrders.findFirst(',
    'profile.resolveSides(',
    'this.closeClientFor(',
    'this.recoverAttempt(',
    'client.getPositions(',
    'profile.pickPosition(',
    'profile.clearConflicts(',
    'this.closeTarget(',
    'profile.reservedQty(',
    'profile.qtyGrid(',
    'alignCloseQty(',
    'lease.confirm(',
    'profile.priceAndPlace(',
  ];

  test('placeClose (the one close skeleton) runs its steps once each, in the #530 order', () => {
    const b = maskNonCode(body('placeClose'), { keepStrings: true });
    const at = SKELETON_STEPS.map((step) => ({
      step,
      count: countIn(b, step),
      idx: b.indexOf(step),
    }));
    for (const s of at) {
      expect({ step: s.step, count: s.count }).toEqual({
        step: s.step,
        count: 1,
      });
    }
    for (let i = 1; i < at.length; i++) {
      const prev = at[i - 1] as (typeof at)[number];
      const cur = at[i] as (typeof at)[number];
      expect({
        after: prev.step,
        step: cur.step,
        ordered: prev.idx < cur.idx,
      }).toEqual({ after: prev.step, step: cur.step, ordered: true });
    }
  });

  test('both markets go through the one skeleton under the close lock; no per-market close body is left', () => {
    const exec = maskNonCode(body('executeCloseIn'), { keepStrings: true });
    const outside = exec.indexOf('this.closeTarget(');
    const lock = exec.indexOf('withLock(');
    expect(outside).toBeGreaterThan(-1);
    expect(lock).toBeGreaterThan(outside);
    expect(exec).toContain('closeLockKey(account.id, row.symbol)');
    expect(countIn(exec, 'this.placeClose(')).toBe(1);
    expect(exec.indexOf('this.placeClose(')).toBeGreaterThan(lock);
    expect(exec).toContain('marketProfileOf(row)');
    expect(() =>
      functionBody(ENGINE_CONDITIONAL_DIR, 'placeClosePerp'),
    ).toThrow(/expected exactly one definition of placeClosePerp/);
  });

  test('clearing / reservation primitives are reached only through the profile hooks (never ahead of recoverAttempt)', () => {
    const all = dirSource(ENGINE_CONDITIONAL_DIR, { stripComments: true });
    const from = all.indexOf('private readonly closeOps: CloseOps = {');
    expect(from).toBeGreaterThan(-1);
    const opsBlock = all.slice(from, all.indexOf('\n  };', from) + 5);
    const hook = (name: string) =>
      maskNonCode(body(name), { keepStrings: true });
    const owners: Record<string, string[]> = {
      '.cancelSellConflicts(': ['optionClearConflicts'],
      '.cancelSiblingCloseOrders(': ['perpClearConflicts'],
      '.scanForeignSellReserved(': ['optionReservedQty'],
      '.reservedCloseQty(': ['optionReservedQty', 'perpReservedQty'],
    };
    for (const [call, hooks] of Object.entries(owners)) {
      const perHook = hooks.map((h) => countIn(hook(h), call));
      expect({ call, perHook }).toEqual({ call, perHook: hooks.map(() => 1) });
      expect({ call, binding: countIn(opsBlock, call) }).toEqual({
        call,
        binding: 1,
      });
      expect({ call, total: countIn(all, call) }).toEqual({
        call,
        total: hooks.length + 1,
      });
    }
    for (const h of [
      'optionClearConflicts',
      'perpClearConflicts',
      'optionReservedQty',
      'perpReservedQty',
    ]) {
      expect(hook(h)).not.toContain('recoverAttempt(');
      expect(hook(h)).not.toContain('getPositions(');
    }
  });

  test('recoverAttempt is the only lookup of the child order of this generation by clientOrderId (close side)', () => {
    for (const name of ['placeSell', 'placePerpCloseOrder']) {
      expect(body(name)).not.toContain('this.reconcile(client, ref, existing)');
    }
  });
});
