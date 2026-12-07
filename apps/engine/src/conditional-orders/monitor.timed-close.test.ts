import { afterEach, describe, expect, test } from 'bun:test';
import { db } from '../lib/db';
import { stubMethod } from '../test-support/account-context';
import type { CancelLocalOutcome } from './executor';
import { ConditionalOrderMonitor } from './monitor';

const account = { id: 'acct-1', exchange: 'okx', status: 'active' } as never;

function ttlSweeperOf(m: ConditionalOrderMonitor): object {
  return (m as unknown as { ttlSweeper: object }).ttlSweeper;
}

let restore: (() => void)[] = [];
afterEach(() => {
  for (const fn of restore.reverse()) fn();
  restore = [];
});

function setup(
  cancel: CancelLocalOutcome,
  localFilled: string,
  exchangeOrderId: string | null = 'ex-1',
) {
  const seen = {
    cancel: 0,
    cancelByClientId: 0,
    executeClose: 0,
    retries: [] as { error: string; opts: unknown }[],
    settled: [] as unknown[],
  };
  const executor = {
    cancelLocalOrder: async () => {
      seen.cancel += 1;
      return cancel;
    },
    cancelLocalOrderByClientId: async () => {
      seen.cancelByClientId += 1;
      return cancel;
    },
    executeClose: async () => {
      seen.executeClose += 1;
      return { ok: true, placed: true, localOrderId: 'close-1' };
    },
  };
  const m = new ConditionalOrderMonitor({} as never, executor as never);
  restore.push(
    stubMethod(db.query.conditionalOrders, 'findFirst', async () => ({
      sourceOrderId: 'src-1',
    })),
    stubMethod(db.query.orders, 'findFirst', async () => ({
      id: 'src-1',
      exchangeOrderId,
      clientOrderId: 'cl-1',
      status: 'open',
      filledQuantity: localFilled,
    })),
    stubMethod(
      m,
      'failOrRetry',
      async (_t: never, _a: never, error: never, opts: never) => {
        seen.retries.push({ error, opts });
      },
    ),
    stubMethod(m, 'settle', async (_t: never, _a: never, outcome: never) => {
      seen.settled.push(outcome);
    }),
  );
  const t = {
    row: {
      id: 'tc-1',
      kind: 'timed_close',
      groupId: null,
      sourceOrderId: 'src-1',
      spec: { kind: 'timed_close' },
    },
    state: {},
  };
  const run = () =>
    (
      m as unknown as {
        executeTimedClose(t: unknown, a: unknown, n: number): Promise<void>;
      }
    ).executeTimedClose(t, account, 0);
  return { run, seen };
}

describe('timed close: fill qty unverified after canceling the source order → backoff retry, no close-out on the old value (#520)', () => {
  test.each([
    ['gone_unverified', 'source_gone_unverified'],
    ['canceled_unverified', 'source_fill_unverified'],
  ] as const)(
    '%s → %s retry in the same generation, no done, no close order',
    async (outcome, code) => {
      const { run, seen } = setup(outcome, '0');
      await run();
      expect(seen.cancel).toBe(1);
      expect(seen.retries).toEqual([
        {
          error: code,
          opts: { retriable: true, soft: false, keepGeneration: true },
        },
      ]);
      expect(seen.settled).toEqual([]);
      expect(seen.executeClose).toBe(0);
    },
  );

  test('failed → source_cancel_failed (the buy order may still be resting)', async () => {
    const { run, seen } = setup('failed', '0');
    await run();
    expect(seen.retries.map((r) => r.error)).toEqual(['source_cancel_failed']);
    expect(seen.executeClose).toBe(0);
  });

  test.each(['gone', 'canceled'] as const)(
    'control: %s with local fill qty 0 → nothing_filled close-out (only a verified 0 is a real 0)',
    async (outcome) => {
      const { run, seen } = setup(outcome, '0');
      await run();
      expect(seen.retries).toEqual([]);
      expect(seen.settled).toEqual([
        { ok: true, placed: false, reason: 'nothing_filled' },
      ]);
    },
  );

  test.each(['gone', 'canceled'] as const)(
    'control: %s with existing fills → places the close order for the real fill qty',
    async (outcome) => {
      const { run, seen } = setup(outcome, '1');
      await run();
      expect(seen.retries).toEqual([]);
      expect(seen.executeClose).toBe(1);
    },
  );
});

describe('timed close: source order in flight without an exchange order id → cancel by clientOrderId (#539)', () => {
  test('no order id no longer skips the cancel: uses cancelLocalOrderByClientId, proceeds only when the cancel succeeds and fills are verified', async () => {
    const { run, seen } = setup('canceled', '1', null);
    await run();
    expect(seen.cancelByClientId).toBe(1);
    expect(seen.cancel).toBe(0);
    expect(seen.executeClose).toBe(1);
  });

  test('control: with an order id, still cancels by order id', async () => {
    const { run, seen } = setup('canceled', '1');
    await run();
    expect(seen.cancel).toBe(1);
    expect(seen.cancelByClientId).toBe(0);
  });

  test.each([
    ['gone_unverified', 'source_gone_unverified'],
    ['canceled_unverified', 'source_fill_unverified'],
  ] as const)(
    'no order id + %s → %s retry, no close-out on the old value 0',
    async (outcome, code) => {
      const { run, seen } = setup(outcome, '0', null);
      await run();
      expect(seen.retries.map((r) => r.error)).toEqual([code]);
      expect(seen.settled).toEqual([]);
    },
  );

  test('no order id + failed → source_cancel_failed (the buy order may still be resting; must not proceed)', async () => {
    const { run, seen } = setup('failed', '0', null);
    await run();
    expect(seen.retries.map((r) => r.error)).toEqual(['source_cancel_failed']);
    expect(seen.settled).toEqual([]);
  });
});

describe('ttlExpireOrphan handling of the five states (#539)', () => {
  function orphan(outcome: CancelLocalOutcome) {
    const seen = { rearm: 0, notify: 0, stuck: 0 };
    const executor = {
      cancelLocalOrderByClientId: async () => outcome,
    };
    const m = ttlSweeperOf(
      new ConditionalOrderMonitor({} as never, executor as never),
    );
    const mm = m as unknown as {
      ttlOrphanAttempts: Map<string, number>;
      ttlExpireOrphan(row: unknown, a: unknown): Promise<void>;
    };
    mm.ttlOrphanAttempts.set('o-1', 123);
    restore.push(
      stubMethod(m, 'rearmAfterLegExpired', async () => {
        seen.rearm += 1;
      }),
      stubMethod(m, 'notifyTtlExpired', async () => {
        seen.notify += 1;
      }),
      stubMethod(m, 'warnTtlStuck', () => {
        seen.stuck += 1;
      }),
    );
    const row = {
      id: 'o-1',
      clientOrderId: 'cl-1',
      symbol: 'BTC-USD-261225-200000-C',
      ttlMinutes: 30,
    };
    return {
      run: () => mm.ttlExpireOrphan(row, account),
      seen,
      attempts: () => mm.ttlOrphanAttempts.get('o-1'),
    };
  }

  test.each([
    ['canceled', 1, true],
    ['canceled_unverified', 1, false],
    ['gone', 0, true],
    ['gone_unverified', 0, false],
  ] as const)(
    '%s: revives legs %i times; clears throttle=%p',
    async (outcome, rearm, cleared) => {
      const o = orphan(outcome);
      await o.run();
      expect(o.seen.rearm).toBe(rearm);
      expect(o.attempts()).toBe(cleared ? undefined : 123);
      expect(o.seen.stuck).toBe(0);
    },
  );

  test('failed: alerts, does not revive, keeps the throttle', async () => {
    const o = orphan('failed');
    await o.run();
    expect(o.seen.stuck).toBe(1);
    expect(o.seen.rearm).toBe(0);
    expect(o.seen.notify).toBe(0);
    expect(o.attempts()).toBe(123);
  });
});

describe('ttlExpireRow / ttlScan throttling of _unverified (#541)', () => {
  const row = {
    id: 'o-9',
    userId: 'u',
    exchangeAccountId: 'acct-1',
    exchangeOrderId: 'ex-9',
    clientOrderId: 'cl-9',
    symbol: 'BTC-USD-261225-200000-C',
    ttlMinutes: 30,
  };

  function scanSetup(outcomes: CancelLocalOutcome[]) {
    const seen = { cancel: 0, errors: [] as string[] };
    const executor = {
      cancelLocalOrder: async () => {
        const o = outcomes[Math.min(seen.cancel, outcomes.length - 1)];
        seen.cancel += 1;
        return o;
      },
    };
    const m = ttlSweeperOf(
      new ConditionalOrderMonitor({} as never, executor as never),
    );
    let findManyCall = 0;
    const origError = console.error;
    console.error = (...a: unknown[]) => {
      seen.errors.push(String(a[0]));
    };
    restore.push(
      () => {
        console.error = origError;
      },
      stubMethod(db.query.orders, 'findMany', async () =>
        findManyCall++ % 2 === 0 ? [row] : [],
      ),
      stubMethod(db.query.exchangeAccounts, 'findMany', async () => [
        { id: 'acct-1', status: 'active', exchange: 'okx', userId: 'u' },
      ]),
      stubMethod(m, 'notifyTtlExpired', async () => {}),
      stubMethod(m, 'rearmAfterLegExpired', async () => {}),
    );
    const mm = m as unknown as {
      ttlScan(): Promise<void>;
      ttlUnverifiedAttempts: Map<string, number>;
    };
    return { m: mm, seen };
  }

  test('after gone_unverified the next scan skips the row within the throttle window, no more exchange calls', async () => {
    const { m, seen } = scanSetup(['gone_unverified']);
    await m.ttlScan();
    await m.ttlScan();
    expect(seen.cancel).toBe(1);
    expect(m.ttlUnverifiedAttempts.has('o-9')).toBe(true);
  });

  test('retries after the throttle window; ALERT only on the second consecutive unverified, and only once', async () => {
    const { m, seen } = scanSetup(['gone_unverified']);
    await m.ttlScan();
    const alerts = () =>
      seen.errors.filter((e) => e.includes('fill unverified')).length;
    expect(alerts()).toBe(0);
    m.ttlUnverifiedAttempts.set('o-9', Date.now() - 61_000);
    await m.ttlScan();
    expect(seen.cancel).toBe(2);
    expect(alerts()).toBe(1);
    m.ttlUnverifiedAttempts.set('o-9', Date.now() - 61_000);
    await m.ttlScan();
    expect(alerts()).toBe(1);
  });

  test('closing out (gone) clears the throttle memory', async () => {
    const { m, seen } = scanSetup(['gone_unverified', 'gone']);
    await m.ttlScan();
    m.ttlUnverifiedAttempts.set('o-9', Date.now() - 61_000);
    await m.ttlScan();
    expect(seen.cancel).toBe(2);
    expect(m.ttlUnverifiedAttempts.has('o-9')).toBe(false);
  });
});

describe('ttlScan alert dedupe and memory-table reconciliation (#547)', () => {
  const orphanRow = {
    id: 'orph-1',
    userId: 'u',
    exchangeAccountId: 'acct-1',
    exchangeOrderId: null,
    clientOrderId: 'cl-orph',
    symbol: 'BTC-USD-261225-200000-C',
    ttlMinutes: 30,
  };
  const withIdRow = { ...orphanRow, id: 'with-1', exchangeOrderId: 'ex-1' };

  function scan(opts: {
    withId: () => unknown[];
    orphans: () => unknown[];
    outcome: CancelLocalOutcome;
  }) {
    const seen = { cancel: 0, errors: [] as string[] };
    const executor = {
      cancelLocalOrder: async () => {
        seen.cancel += 1;
        return opts.outcome;
      },
      cancelLocalOrderByClientId: async () => {
        seen.cancel += 1;
        return opts.outcome;
      },
    };
    const m = ttlSweeperOf(
      new ConditionalOrderMonitor({} as never, executor as never),
    );
    let call = 0;
    const origError = console.error;
    console.error = (...a: unknown[]) => {
      seen.errors.push(String(a[0]));
    };
    restore.push(
      () => {
        console.error = origError;
      },
      stubMethod(db.query.orders, 'findMany', async () =>
        call++ % 2 === 0 ? opts.withId() : opts.orphans(),
      ),
      stubMethod(db.query.exchangeAccounts, 'findMany', async () => [
        { id: 'acct-1', status: 'active', exchange: 'okx', userId: 'u' },
      ]),
      stubMethod(m, 'notifyTtlExpired', async () => {}),
      stubMethod(m, 'rearmAfterLegExpired', async () => {}),
    );
    const mm = m as unknown as {
      ttlScan(): Promise<void>;
      ttlOrphanAttempts: Map<string, number>;
      ttlUnverifiedAttempts: Map<string, number>;
      ttlStuckAlerted: Set<string>;
    };
    const count = (needle: string) =>
      seen.errors.filter((e) => e.includes(needle)).length;
    const nextRound = async () => {
      for (const id of mm.ttlOrphanAttempts.keys()) {
        mm.ttlOrphanAttempts.set(id, Date.now() - 61_000);
      }
      for (const id of mm.ttlUnverifiedAttempts.keys()) {
        mm.ttlUnverifiedAttempts.set(id, Date.now() - 61_000);
      }
      await mm.ttlScan();
    };
    return { m: mm, seen, count, nextRound };
  }

  test.each([
    ['gone_unverified', 'fill unverified'],
    ['canceled_unverified', 'fill unverified'],
    ['failed', 'not settled'],
  ] as const)(
    'row without order id staying %s for ten rounds: "no order id" alerts once, "still stuck" also alerts once',
    async (outcome, stuckNeedle) => {
      const s = scan({
        withId: () => [],
        orphans: () => [orphanRow],
        outcome,
      });
      await s.m.ttlScan();
      for (let i = 1; i < 10; i++) await s.nextRound();
      expect(s.seen.cancel).toBe(10);
      expect(s.count('without exchange order id')).toBe(1);
      expect(s.count(stuckNeedle)).toBe(1);
    },
  );

  test('_unverified row without order id: no "still stuck" on the first round, only on the second consecutive one (same basis as the order-id path)', async () => {
    const s = scan({
      withId: () => [],
      orphans: () => [orphanRow],
      outcome: 'gone_unverified',
    });
    await s.m.ttlScan();
    expect(s.count('fill unverified')).toBe(0);
    await s.nextRound();
    expect(s.count('fill unverified')).toBe(1);
  });

  test('row leaves the scan set (closed out by api sync) → all three memory tables cleared', async () => {
    let present = true;
    const s = scan({
      withId: () => (present ? [withIdRow] : []),
      orphans: () => (present ? [orphanRow] : []),
      outcome: 'gone_unverified',
    });
    await s.m.ttlScan();
    await s.nextRound();
    expect([...s.m.ttlUnverifiedAttempts.keys()].sort()).toEqual([
      'orph-1',
      'with-1',
    ]);
    expect([...s.m.ttlOrphanAttempts.keys()]).toEqual(['orph-1']);
    expect([...s.m.ttlStuckAlerted].sort()).toEqual(['orph-1', 'with-1']);
    present = false;
    await s.m.ttlScan();
    expect(s.m.ttlUnverifiedAttempts.size).toBe(0);
    expect(s.m.ttlOrphanAttempts.size).toBe(0);
    expect(s.m.ttlStuckAlerted.size).toBe(0);
  });

  test('rows skipped within the throttle window are still in the scan set → memory kept, no repeated alert next round', async () => {
    const s = scan({
      withId: () => [withIdRow],
      orphans: () => [orphanRow],
      outcome: 'gone_unverified',
    });
    await s.m.ttlScan();
    await s.nextRound();
    const alerts = s.count('fill unverified');
    for (let i = 0; i < 3; i++) await s.m.ttlScan();
    expect(s.seen.cancel).toBe(4);
    expect(s.m.ttlUnverifiedAttempts.size).toBe(2);
    expect(s.m.ttlStuckAlerted.size).toBe(2);
    await s.nextRound();
    expect(s.count('fill unverified')).toBe(alerts);
  });

  test('any batch hits the scan cap → nothing cleared this round (rows not selected may still be in flight)', async () => {
    const full = Array.from({ length: 200 }, (_, i) => ({
      ...orphanRow,
      id: `orph-full-${i}`,
    }));
    let page: unknown[] = [orphanRow];
    const s = scan({
      withId: () => [],
      orphans: () => page,
      outcome: 'gone_unverified',
    });
    await s.m.ttlScan();
    expect(s.m.ttlOrphanAttempts.has('orph-1')).toBe(true);
    for (const r of full) s.m.ttlOrphanAttempts.set(r.id, Date.now());
    page = full;
    await s.m.ttlScan();
    expect(s.m.ttlOrphanAttempts.has('orph-1')).toBe(true);
    page = full.slice(0, 199);
    await s.m.ttlScan();
    expect(s.m.ttlOrphanAttempts.has('orph-1')).toBe(false);
  });
});
