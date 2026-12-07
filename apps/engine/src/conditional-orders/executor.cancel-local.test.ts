import { afterEach, describe, expect, test } from 'bun:test';
import { OrderGoneError } from '@hoko/exchange-adapters';
import { db } from '../lib/db';
import { stubMethod } from '../test-support/account-context';
import { ConditionalExecutor, type OrderRow } from './executor';

const account = { id: 'acct-1', exchange: 'okx' } as never;
const orderRow = {
  id: 'local-1',
  exchange: 'okx',
  marketType: 'option',
  symbol: 'BTC-USD-261225-200000-C',
  exchangeOrderId: 'ex-1',
  quantity: '1',
  filledQuantity: '1',
  avgFillPrice: null,
  status: 'open',
} as unknown as OrderRow;

const found = {
  orderId: 'ex-1',
  status: 'filled',
  filledQuantity: '1',
  avgFillPrice: '0.01',
};

const gone = () => new OrderGoneError('okx', 'okx order not found: ex-1');

let restore: (() => void)[] = [];
afterEach(() => {
  for (const fn of restore.reverse()) fn();
  restore = [];
});

function setup(opts: {
  cancel: () => Promise<unknown>;
  getOrder: () => Promise<unknown>;
  write?: 'ok' | 'fail';
  byClientId?: true;
}) {
  const ex = new ConditionalExecutor();
  const seen = { getOrder: 0, writes: [] as unknown[], closed: 0 };
  const seenIds: unknown[] = [];
  const client = {
    cancelOrder: (_ref: unknown, id: unknown) => {
      seenIds.push(id);
      return opts.cancel();
    },
    getOrder: (_ref: unknown, id: unknown) => {
      seenIds.push(id);
      seen.getOrder += 1;
      return opts.getOrder();
    },
    close: async () => {
      seen.closed += 1;
    },
  };
  restore.push(stubMethod(ex, 'cancelClientFor', () => client));
  restore.push(
    stubMethod(db, 'update', () => ({
      set: (v: unknown) => ({
        where: () => {
          seen.writes.push(v);
          return opts.write === 'fail'
            ? Promise.reject(new Error('db down'))
            : Promise.resolve();
        },
      }),
    })),
  );
  type Entry = (
    a: unknown,
    o: OrderRow,
    s: 'canceled' | 'expired',
  ) => Promise<string>;
  const e = ex as unknown as {
    cancelLocalOrderIn: Entry;
    cancelLocalOrderByClientIdIn: Entry;
  };
  const run = () =>
    opts.byClientId
      ? e.cancelLocalOrderByClientIdIn(
          account,
          { ...orderRow, exchangeOrderId: null, clientOrderId: 'cl-1' },
          'expired',
        )
      : e.cancelLocalOrderIn(account, orderRow, 'canceled');
  return { run, seen, seenIds };
}

describe('cancelLocalOrder: fill-qty verification after OrderGone (#520)', () => {
  test('OrderGone + read-back keeps failing → gone_unverified, the local row is not touched at all', async () => {
    const { run, seen } = setup({
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.reject(new Error('50004 timeout')),
    });
    expect(await run()).toBe('gone_unverified');
    expect(seen.getOrder).toBe(3);
    expect(seen.writes).toEqual([]);
    expect(seen.closed).toBe(1);
  });

  test('OrderGone + read-back succeeds → gone, written back with the real terminal state from the read-back', async () => {
    const { run, seen } = setup({
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.resolve(found),
    });
    expect(await run()).toBe('gone');
    expect(seen.writes).toEqual([
      expect.objectContaining({ status: 'filled', filledQuantity: '1' }),
    ]);
  });

  test('OrderGone + read-back succeeds but write-back fails → gone_unverified (downstream reads exactly that column)', async () => {
    const { run } = setup({
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.resolve(found),
      write: 'fail',
    });
    expect(await run()).toBe('gone_unverified');
  });

  test('OrderGone + read-back is also OrderGone (exchange has no record of the order) → gone: it can never be queried, not just missed this round', async () => {
    const { run, seen } = setup({
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.reject(gone()),
    });
    expect(await run()).toBe('gone');
    expect(seen.getOrder).toBe(1);
  });

  test('cancel succeeds + read-back succeeds but write-back fails → canceled_unverified (previously swallowed and reported canceled)', async () => {
    const { run } = setup({
      cancel: () => Promise.resolve(),
      getOrder: () => Promise.resolve({ ...found, status: 'canceled' }),
      write: 'fail',
    });
    expect(await run()).toBe('canceled_unverified');
  });

  test('control: cancel succeeds + read-back and write-back both succeed → canceled', async () => {
    const { run, seen } = setup({
      cancel: () => Promise.resolve(),
      getOrder: () => Promise.resolve({ ...found, status: 'canceled' }),
    });
    expect(await run()).toBe('canceled');
    expect(seen.writes).toEqual([
      expect.objectContaining({ status: 'canceled', filledQuantity: '1' }),
    ]);
  });

  test('control: the cancel itself fails (not OrderGone) → failed, no read-back', async () => {
    const { run, seen } = setup({
      cancel: () => Promise.reject(new Error('50004 timeout')),
      getOrder: () => Promise.resolve(found),
    });
    expect(await run()).toBe('failed');
    expect(seen.getOrder).toBe(0);
  });
});

describe('cancelLocalOrderByClientId: same basis as cancel by order id (#539)', () => {
  test('OrderGone + order query fails transiently → gone_unverified, **does not write expired**', async () => {
    const { run, seen, seenIds } = setup({
      byClientId: true,
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.reject(new Error('50004 timeout')),
    });
    expect(await run()).toBe('gone_unverified');
    expect(seen.writes).toEqual([]);
    expect(
      seenIds.every(
        (id) => (id as { clientOrderId?: string }).clientOrderId === 'cl-1',
      ),
    ).toBe(true);
  });

  test('OrderGone + order query is also OrderGone (exchange really has no such order) → closed out locally as expired, gone', async () => {
    const { run, seen } = setup({
      byClientId: true,
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.reject(gone()),
    });
    expect(await run()).toBe('gone');
    expect(seen.writes).toEqual([
      expect.objectContaining({ status: 'expired' }),
    ]);
  });

  test('OrderGone + query shows it filled → writes back the real fill and order id, gone', async () => {
    const { run, seen } = setup({
      byClientId: true,
      cancel: () => Promise.reject(gone()),
      getOrder: () => Promise.resolve(found),
    });
    expect(await run()).toBe('gone');
    expect(seen.writes).toEqual([
      expect.objectContaining({
        status: 'filled',
        filledQuantity: '1',
        exchangeOrderId: 'ex-1',
      }),
    ]);
  });

  test('cancel succeeds → reads back fill qty and backfills the order id (previously only status was written, fill qty stuck at 0)', async () => {
    const { run, seen } = setup({
      byClientId: true,
      cancel: () => Promise.resolve(),
      getOrder: () => Promise.resolve({ ...found, status: 'canceled' }),
    });
    expect(await run()).toBe('canceled');
    expect(seen.writes).toEqual([
      expect.objectContaining({
        status: 'expired',
        filledQuantity: '1',
        exchangeOrderId: 'ex-1',
      }),
    ]);
  });

  test('cancel succeeds + read-back fails → canceled_unverified, the row stays in flight', async () => {
    const { run, seen } = setup({
      byClientId: true,
      cancel: () => Promise.resolve(),
      getOrder: () => Promise.reject(new Error('50004 timeout')),
    });
    expect(await run()).toBe('canceled_unverified');
    expect(seen.writes).toEqual([]);
  });

  test('control: the cancel itself fails → failed', async () => {
    const { run } = setup({
      byClientId: true,
      cancel: () => Promise.reject(new Error('50004 timeout')),
      getOrder: () => Promise.resolve(found),
    });
    expect(await run()).toBe('failed');
  });
});

describe('cancel returns OrderGone but read-back shows the order still in flight (#547)', () => {
  test.each([
    ['open', '0'],
    ['partiallyFilled', '0.4'],
    ['pending', '0'],
  ] as const)(
    'by order id: read-back %s → gone_unverified (fills seen in the read-back are still written back)',
    async (status, filled) => {
      const { run, seen } = setup({
        cancel: () => Promise.reject(gone()),
        getOrder: () =>
          Promise.resolve({ ...found, status, filledQuantity: filled }),
      });
      expect(await run()).toBe('gone_unverified');
      expect(seen.writes).toEqual([
        expect.objectContaining({ status, filledQuantity: filled }),
      ]);
    },
  );

  test('by clientOrderId: read-back open → gone_unverified, and the order id is backfilled (next round cancels by order id)', async () => {
    const { run, seen } = setup({
      byClientId: true,
      cancel: () => Promise.reject(gone()),
      getOrder: () =>
        Promise.resolve({ ...found, status: 'open', filledQuantity: '0' }),
    });
    expect(await run()).toBe('gone_unverified');
    expect(seen.writes).toEqual([
      expect.objectContaining({ status: 'open', exchangeOrderId: 'ex-1' }),
    ]);
  });

  test.each(['filled', 'canceled', 'expired'] as const)(
    'control: read-back terminal state %s → gone',
    async (status) => {
      const { run } = setup({
        cancel: () => Promise.reject(gone()),
        getOrder: () => Promise.resolve({ ...found, status }),
      });
      expect(await run()).toBe('gone');
    },
  );
});
