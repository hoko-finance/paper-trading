import { describe, expect, test } from 'bun:test';
import { runPool, withinAckGrace } from './option-activity';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('runPool', () => {
  test('every item is processed, each exactly once', async () => {
    const items = Array.from({ length: 25 }, (_, i) => i);
    const seen: number[] = [];
    await runPool(items, 6, async (i) => {
      seen.push(i);
    });
    expect(seen.sort((a, b) => a - b)).toEqual(items);
  });

  test('concurrency never exceeds the limit', async () => {
    let running = 0;
    let peak = 0;
    await runPool(
      Array.from({ length: 20 }, (_, i) => i),
      4,
      async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((r) => setTimeout(r, 1));
        running -= 1;
      },
    );
    expect(peak).toBe(4);
  });

  test('with fewer items than the concurrency limit, no extra workers idle', async () => {
    let peak = 0;
    let running = 0;
    await runPool([1, 2], 8, async () => {
      running += 1;
      peak = Math.max(peak, running);
      await new Promise((r) => setTimeout(r, 1));
      running -= 1;
    });
    expect(peak).toBe(2);
  });

  test('empty list returns immediately', async () => {
    let called = 0;
    await runPool([], 6, async () => {
      called += 1;
    });
    expect(called).toBe(0);
  });

  test('a slow item does not block the rest (worker pool, not slice batching)', async () => {
    const slow = deferred();
    const done: number[] = [];
    const pool = runPool([0, 1, 2, 3, 4], 2, async (i) => {
      if (i === 0) await slow.promise;
      done.push(i);
    });
    await new Promise((r) => setTimeout(r, 5));
    expect(done).toEqual([1, 2, 3, 4]);
    slow.resolve();
    await pool;
    expect(done.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4]);
  });

  test('a single item throwing aborts the whole pool: callers must swallow exceptions themselves', async () => {
    await expect(
      runPool([1, 2, 3], 1, async (i) => {
        if (i === 2) throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
  });
});

describe('withinAckGrace (settlement grace for ack_unknown rows, audit R3)', () => {
  const now = 1_700_000_000_000;
  const row = (ageMs: number, exchangeOrderId: string | null) => ({
    exchangeOrderId,
    createdAt: new Date(now - ageMs),
  });

  test('just placed, no exchange order id: not settled within the grace period', () => {
    expect(withinAckGrace(row(10_000, null), now)).toBe(true);
    expect(withinAckGrace(row(59_999, null), now)).toBe(true);
  });

  test('grace period over: settles via the terminal-state lookup as usual', () => {
    expect(withinAckGrace(row(60_000, null), now)).toBe(false);
    expect(withinAckGrace(row(300_000, null), now)).toBe(false);
  });

  test('grace does not apply to rows that already have an exchange order id (with the id in hand, OrderGone is an exchange fact)', () => {
    expect(withinAckGrace(row(1_000, 'ex-1'), now)).toBe(false);
  });
});

describe('force sync does not piggyback on the in-flight round (#369)', () => {
  test('force is checked first in the in-flight branch', async () => {
    const src = await Bun.file(
      new URL('./option-activity.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('export async function syncOptionActivity'),
      src.indexOf('async function doSync'),
    );
    expect(fn.length).toBeGreaterThan(200);
    expect(fn).toMatch(
      /if \(running\) \{[\s\S]{0,400}if \(!opts\?\.force\) return running;/,
    );
    expect(fn).toMatch(/return queueAfter\(/);
    expect(fn).not.toMatch(/if \(running\) return running;/);
    expect(fn).toContain(
      'if (inflight.get(account.id) === task) inflight.delete(account.id);',
    );
  });
});

describe('rounds whose reads predate a write-op patch do not write back to the mirror (#512, same basis as perp-activity)', () => {
  test('snapshot rebuild is gated by the positions watermark; reconcileOrders skips field write-back on early reads', async () => {
    const src = await Bun.file(
      new URL('./option-activity.ts', import.meta.url),
    ).text();
    const round = src.slice(
      src.indexOf('async function doSync'),
      src.indexOf('async function reconcileOrders'),
    );
    expect(round.length).toBeGreaterThan(200);
    expect(round).toContain(
      "patchedSince(\n      'positions',\n      account.id,\n      snapshotReadAt,\n    )",
    );
    expect(round).toMatch(
      /if \(!positionsDeferred\) \{\s*await tx\s*\.delete\(optionPositions\)/,
    );
    expect(round).toContain(
      'reconcileOrders(account, client, exchangeOpen, snapshotReadAt)',
    );
    const rec = src.slice(
      src.indexOf('async function reconcileOrders'),
      src.indexOf('async function repairFilledWithZeroQty'),
    );
    expect(rec.length).toBeGreaterThan(200);
    expect(rec).toContain("patchedSince('orders', account.id, readAt)");
    expect(rec).toMatch(/if \(match\) \{\s*if \(staleForFields\) continue;/);
  });
});

describe('ack_unknown protection rebuild: scanned per account per round, not inside the in-flight reconcile loop', () => {
  async function src(): Promise<string> {
    return Bun.file(new URL('./option-activity.ts', import.meta.url)).text();
  }

  test('reconcileOrders no longer calls the protection rebuild', async () => {
    const s = await src();
    const start = s.indexOf('async function reconcileOrders(');
    expect(start).toBeGreaterThan(0);
    const body = s.slice(start, s.indexOf('\n}\n', start));
    expect(body).not.toMatch(/AckUnknown/);
  });

  test('doSync runs one pass per account after reconciliation', async () => {
    const s = await src();
    const start = s.indexOf('async function doSync(');
    expect(start).toBeGreaterThan(0);
    const body = s.slice(start, s.indexOf('\n}\n', start));
    const reconcile = body.indexOf('await reconcileOrders(');
    const hook = body.indexOf('await runAckUnknownProtectionHook(account.id)');
    expect(reconcile).toBeGreaterThan(0);
    expect(hook).toBeGreaterThan(reconcile);
  });
});
