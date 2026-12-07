import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'activity-unified',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '统一活动流水的真库集成测试',
});

const USER = '00000000-0000-4000-8000-0000000000c1';
const ACC_LIVE = '00000000-0000-4000-8000-0000000000c2';
const ACC_GONE = '00000000-0000-4000-8000-0000000000c3';

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const T_SAME = '2026-08-01T10:00:00.000Z';
const T_OLD = '2026-07-01T10:00:00.000Z';
const T_NEW = '2026-08-02T10:00:00.000Z';
const T_OLD_US = '2026-07-01T10:00:00.000500Z';
const T_RECENT = new Date(Date.now() - 60_000).toISOString();
const T_STALE = new Date(Date.now() - 3 * 24 * 3600_000).toISOString();

type Activity = typeof import('../apps/api/src/lib/activity');
let lib: Activity;
type Summary = typeof import('../apps/api/src/lib/position-summary');
let summary: Summary;

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(sql`delete from hoko.fills where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.perp_positions where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.option_positions where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.conditional_orders where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.perp_plan_orders where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

async function seed(): Promise<void> {
  if (!db) return;
  await db.execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:activity-unified',
      termsVersion: '2026-08-10',
    }),
  );
  for (const [acc, exch, status] of [
    [ACC_LIVE, 'okx', 'active'],
    [ACC_GONE, 'bitget', 'unbound'],
  ] as const) {
    await db.execute(sql`
      insert into hoko.exchange_accounts
        (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
         kms_key_id, perps_synced_at, options_synced_at)
      values (${acc}, ${USER}, ${exch}, ${status}, 'x', 'x', 'test',
              now(), now())
    `);
  }

  const order = async (
    n: number,
    acc: string,
    market: 'perp' | 'option',
    symbol: string,
    status: string,
    createdAt: string,
    over: {
      exchangeOrderId?: string | null;
      marginMode?: 'cross' | 'isolated';
      leverage?: number;
    } = {},
  ) => {
    const exId = over.exchangeOrderId === null ? null : `ex-${n}`;
    await db?.execute(sql`
      insert into hoko.orders
        (id, user_id, exchange_account_id, exchange, market_type, symbol,
         exchange_order_id, client_order_id, side, type, quantity,
         filled_quantity, status, margin_mode, leverage, created_at, updated_at)
      values (${id(n)}, ${USER}, ${acc},
              ${acc === ACC_LIVE ? 'okx' : 'bitget'}, ${market}, ${symbol},
              ${exId}, ${`cli-act-${n}`}, 'buy', 'limit', '1', '0',
              ${sql.raw(`'${status}'::hoko.order_status`)},
              ${over.marginMode ?? null}, ${over.leverage ?? null},
              ${createdAt}::timestamptz, ${createdAt}::timestamptz)
    `);
  };

  await order(101, ACC_LIVE, 'perp', 'BTC-USDT-PERP', 'open', T_SAME, {
    marginMode: 'isolated',
    leverage: 5,
  });
  await order(102, ACC_LIVE, 'perp', 'ETH-USDT-PERP', 'open', T_SAME);
  await order(103, ACC_LIVE, 'option', 'BTC-27MAR26-70000-C', 'open', T_NEW);
  await order(104, ACC_GONE, 'perp', 'SOL-USDT-PERP', 'open', T_NEW);
  await order(107, ACC_LIVE, 'option', 'ETH-27MAR26-3000-C', 'open', T_OLD, {
    exchangeOrderId: null,
  });
  await order(105, ACC_LIVE, 'perp', 'BTC-USDT-PERP', 'filled', T_OLD);
  await order(106, ACC_GONE, 'option', 'ETH-27MAR26-4000-P', 'canceled', T_OLD);

  const fill = async (
    n: number,
    market: 'perp' | 'option',
    symbol: string,
    source: 'hoko' | 'external',
    ts: string,
    orderId: string | null,
  ) => {
    await db?.execute(sql`
      insert into hoko.fills
        (id, order_id, user_id, exchange_account_id, exchange, market_type,
         symbol, side, exchange_fill_id, price, quantity, fee, fee_currency,
         liquidity, source, ts)
      values (${id(n)}, ${orderId}, ${USER}, ${ACC_LIVE}, 'okx', ${market},
              ${symbol}, 'buy', ${`f-${n}`}, '100', '1', '0.1', 'USDT',
              'taker', ${source}, ${ts}::timestamptz)
    `);
  };
  await fill(201, 'perp', 'BTC-USDT-PERP', 'hoko', T_SAME, id(105));
  await fill(202, 'option', 'BTC-27MAR26-70000-C', 'hoko', T_SAME, id(103));
  await fill(203, 'perp', 'SOL-USDT-PERP', 'external', T_NEW, null);

  await db.execute(sql`
    insert into hoko.conditional_orders
      (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
       status, client_order_id, source_order_id, spec, created_at)
    values (${id(301)}, ${USER}, ${ACC_LIVE}, 'okx', 'option',
            'ETH-27MAR26-4000-P', 'tp', 'active', 'cond-act-1', ${id(106)},
            ${JSON.stringify({
              kind: 'tp',
              ratioPct: '100',
              trigger: { price: '1200', source: 'premium' },
            })}::jsonb, ${T_NEW}::timestamptz)
  `);
  await db.execute(sql`
    insert into hoko.conditional_orders
      (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
       status, client_order_id, spec, created_at)
    values (${id(302)}, ${USER}, ${ACC_LIVE}, 'okx', 'perp',
            'BTC-USDT-PERP', 'entry', 'active', 'cond-act-2',
            ${JSON.stringify({
              kind: 'entry',
              order: { quantity: '0.5' },
              trigger: { price: '90000', source: 'last' },
            })}::jsonb, ${T_NEW}::timestamptz)
  `);

  await db.execute(sql`
    insert into hoko.conditional_orders
      (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
       status, client_order_id, source_order_id, spec, created_at)
    values (${id(303)}, ${USER}, ${ACC_LIVE}, 'okx', 'option',
            'BTC-27MAR26-70000-C', 'sl', 'active', 'cond-act-3', ${id(103)},
            ${JSON.stringify({
              kind: 'sl',
              ratioPct: '100',
              trigger: { price: '800', source: 'premium' },
            })}::jsonb, ${T_NEW}::timestamptz)
  `);

  const terminated = async (
    n: number,
    kind: 'entry' | 'tp',
    status: 'failed' | 'expired' | 'canceled',
    createdAt: string,
    updatedAt: string,
    error: string | null = null,
  ) => {
    const spec =
      kind === 'entry'
        ? {
            kind: 'entry',
            order: { quantity: '1' },
            trigger: { price: '0.05', source: 'premium' },
          }
        : { kind: 'tp', ratioPct: '100', trigger: { price: '0.2' } };
    await db?.execute(sql`
      insert into hoko.conditional_orders
        (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
         status, client_order_id, spec, error, created_at, updated_at)
      values (${id(n)}, ${USER}, ${ACC_LIVE}, 'okx', 'option',
              'BTC-27MAR26-70000-C', ${sql.raw(`'${kind}'::hoko.conditional_kind`)},
              ${sql.raw(`'${status}'::hoko.conditional_status`)},
              ${`cond-term-${n}`},
              ${JSON.stringify(spec)}::jsonb, ${error},
              ${createdAt}::timestamptz, ${updatedAt}::timestamptz)
    `);
  };
  await terminated(
    304,
    'entry',
    'failed',
    T_NEW,
    T_RECENT,
    'contract_not_found',
  );
  await terminated(305, 'entry', 'expired', T_OLD_US, T_STALE);
  await terminated(306, 'tp', 'canceled', T_OLD, T_STALE);
  await terminated(307, 'entry', 'canceled', T_OLD, T_STALE);

  const position = (symbol: string, side: string) => ({
    ref: { exchange: 'okx', marketType: 'perp', symbol },
    side,
    quantity: '1',
    entryPrice: '100',
    markPrice: '100',
    unrealizedPnl: '0',
    unrealizedPnlUsd: '0',
    notionalUsd: '100',
    ts: 1,
  });
  const perpPos = async (n: number, symbol: string, tpsl: unknown[] | null) => {
    await db?.execute(sql`
      insert into hoko.perp_positions
        (id, user_id, exchange_account_id, exchange, symbol, side, margin_mode,
         data, tpsl, synced_at)
      values (${id(n)}, ${USER}, ${ACC_LIVE}, 'okx', ${symbol}, 'long', 'cross',
              ${JSON.stringify(position(symbol, 'long'))}::jsonb,
              ${tpsl === null ? null : JSON.stringify(tpsl)}::jsonb, now())`);
  };
  await perpPos(511, 'BTC-USDT-PERP', [
    {
      leg: 'stopLoss',
      orderId: 'algo-1',
      triggerPrice: '80000',
      source: 'last',
      execution: 'market',
    },
  ]);
  await perpPos(512, 'ETH-USDT-PERP', []);
  await perpPos(513, 'SOL-USDT-PERP', null);
  await db.execute(sql`
    insert into hoko.option_positions
      (id, user_id, exchange_account_id, exchange, symbol, side, data, synced_at)
    values (${id(514)}, ${USER}, ${ACC_LIVE}, 'okx', 'BTC-27MAR26-70000-C',
            'long', ${JSON.stringify({
              ...position('BTC-27MAR26-70000-C', 'long'),
              ref: {
                exchange: 'okx',
                marketType: 'option',
                symbol: 'BTC-27MAR26-70000-C',
              },
            })}::jsonb, now())`);

  await db.execute(sql`
    insert into hoko.perp_plan_orders
      (id, user_id, exchange_account_id, exchange, symbol, plan_order_id,
       simulated, data, exchange_created_at)
    values (${id(401)}, ${USER}, ${ACC_LIVE}, 'okx', 'BTC-USDT-PERP',
            'plan-1', false,
            ${JSON.stringify({
              planOrderId: 'plan-1',
              exchange: 'okx',
              symbol: 'BTC-USDT-PERP',
              quantity: '0.2',
              triggerPrice: '95000',
              triggerSource: 'last',
              execution: 'market',
            })}::jsonb, ${T_NEW}::timestamptz)
  `);
}

if (DB_UP) {
  beforeAll(async () => {
    await cleanup();
    await seed();
    lib = await import('../apps/api/src/lib/activity');
    summary = await import('../apps/api/src/lib/position-summary');
  });
  afterAll(cleanup);
}

describe.if(DB_UP)('unified activity feed: open orders', () => {
  test('default category = perp ∪ option, and only rows from active accounts', async () => {
    const r = await lib.listActivityOpenOrders(USER, {});
    const symbols = r.orders.map((o) => o.ref.symbol).sort();
    expect(symbols).toEqual([
      'BTC-27MAR26-70000-C',
      'BTC-USDT-PERP',
      'ETH-27MAR26-3000-C',
      'ETH-USDT-PERP',
    ]);
    expect(symbols).not.toContain('SOL-USDT-PERP');
  });

  test('filtering by category is just a predicate, not a separate code path', async () => {
    const perp = await lib.listActivityOpenOrders(USER, {
      marketType: 'perp',
    });
    const option = await lib.listActivityOpenOrders(USER, {
      marketType: 'option',
    });
    expect(perp.orders.every((o) => o.ref.marketType === 'perp')).toBe(true);
    expect(option.orders.map((o) => o.ref.symbol).sort()).toEqual([
      'BTC-27MAR26-70000-C',
      'ETH-27MAR26-3000-C',
    ]);
  });

  test('marginMode/leverage frozen at order time appear in the contract as is; absent means default', async () => {
    const r = await lib.listActivityOpenOrders(USER, { marketType: 'perp' });
    const withSnapshot = r.orders.find((o) => o.ref.symbol === 'BTC-USDT-PERP');
    expect(withSnapshot?.marginMode).toBe('isolated');
    expect(withSnapshot?.leverage).toBe(5);
    const legacy = r.orders.find((o) => o.ref.symbol === 'ETH-USDT-PERP');
    expect(legacy?.marginMode).toBeUndefined();
    expect(legacy?.leverage).toBeUndefined();
  });

  test('paging over two rows in the same millisecond has no duplicates or gaps (cursor tie-break on primary key)', async () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 6; page++) {
      const r = await lib.listActivityOpenOrders(USER, {
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...r.orders.map((o) => o.localOrderId));
      if (!r.nextCursor) break;
      cursor = r.nextCursor;
    }
    expect(seen).toHaveLength(4);
    expect(new Set(seen).size).toBe(4);
  });

  test('open orders without an exchange id yet are still returned, flagged by hasExchangeId', async () => {
    const r = await lib.listActivityOpenOrders(USER, {});
    const inflight = r.orders.find(
      (o) => o.ref.symbol === 'ETH-27MAR26-3000-C',
    );
    expect(inflight?.hasExchangeId).toBe(false);
    expect(inflight?.orderId).toBe('');
  });
});

describe.if(DB_UP)('unified activity feed: history', () => {
  test('history spans all accounts — history must remain visible after unbinding', async () => {
    const r = await lib.listActivityOrderHistory(USER, {});
    const symbols = r.orders.map((o) => o.ref.symbol).sort();
    expect(symbols).toEqual(['BTC-USDT-PERP', 'ETH-27MAR26-4000-P']);
  });

  test('option order history comes for free with this consolidation (there was no such endpoint before)', async () => {
    const r = await lib.listActivityOrderHistory(USER, {
      marketType: 'option',
    });
    expect(r.orders.map((o) => o.ref.symbol)).toEqual(['ETH-27MAR26-4000-P']);
    expect(r.orders[0]?.status).toBe('canceled');
  });

  test('open option rows carry a summary of managed legs; history rows do not', async () => {
    const open = await lib.listActivityOpenOrders(USER, {
      marketType: 'option',
    });
    const live = open.orders.find(
      (o) => o.ref.symbol === 'BTC-27MAR26-70000-C',
    );
    expect(live?.tpsl?.legs?.length).toBe(1);

    const hist = await lib.listActivityOrderHistory(USER, {
      marketType: 'option',
    });
    expect(hist.orders.length).toBeGreaterThan(0);
    expect(hist.orders.every((o) => o.tpsl === undefined)).toBe(true);
  });

  test('fills default to source=hoko only: private orders from other clients must not leak into the panel basis', async () => {
    const r = await lib.listActivityFills(USER, {});
    expect(r.attribution).toBe('hoko');
    expect(r.fills.map((f) => f.source)).toEqual(['hoko', 'hoko']);
    expect(r.fills.every((f) => f.localOrderId !== undefined)).toBe(true);
  });

  test('only attribution=all includes fills from other clients, with source labeled truthfully', async () => {
    const r = await lib.listActivityFills(USER, {
      attribution: 'all',
    });
    expect(r.attribution).toBe('all');
    expect(r.fills).toHaveLength(3);
    const external = r.fills.find((f) => f.source === 'external');
    expect(external?.ref.symbol).toBe('SOL-USDT-PERP');
    expect(external?.localOrderId).toBeUndefined();
  });

  test('fills are filtered by category too', async () => {
    const r = await lib.listActivityFills(USER, {
      marketType: 'option',
    });
    expect(r.fills.map((f) => f.ref.symbol)).toEqual(['BTC-27MAR26-70000-C']);
  });
});

describe.if(DB_UP)('unified activity feed: conditional orders', () => {
  test('the two arrays each keep their native shape, not flattened', async () => {
    const r = await lib.listActivityTriggerOrders(USER, {});
    expect(r.exchangeSide.map((o) => o.planOrderId)).toEqual(['plan-1']);
    expect(r.platformSide.map((o) => o.marketType).sort()).toEqual([
      'option',
      'option',
      'perp',
    ]);
    expect(r.truncated).toBeUndefined();
  });

  test('filtering by category: options keep only the platform-side one; the exchange-side block is skipped entirely', async () => {
    const r = await lib.listActivityTriggerOrders(USER, {
      marketType: 'option',
    });
    expect(r.exchangeSide).toEqual([]);
    expect(r.platformSide.map((o) => o.symbol).sort()).toEqual([
      'BTC-27MAR26-70000-C',
      'ETH-27MAR26-4000-P',
    ]);
  });
});

describe.if(DB_UP)(
  'unified activity feed: terminated conditional orders',
  () => {
    test('not given unless asked: default order history has no conditional order rows', async () => {
      const r = await lib.listActivityOrderHistory(USER, {
        marketType: 'option',
      });
      expect(r.conditionals).toBeUndefined();
    });

    test('archive basis: all failed/expired, canceled only for plan orders', async () => {
      const r = await lib.listActivityOrderHistory(USER, {
        marketType: 'option',
        includeConditionals: true,
      });
      const ids = (r.conditionals ?? []).map((c) => c.id).sort();
      expect(ids).toEqual([id(304), id(305), id(307)].sort());
      expect(ids).not.toContain(id(306));
      expect(r.conditionals?.find((c) => c.id === id(304))?.error).toBe(
        'contract_not_found',
      );
    });

    test('executed legs are not in history (the order they placed is already in order history)', async () => {
      const r = await lib.listActivityOrderHistory(USER, {
        includeConditionals: true,
      });
      expect((r.conditionals ?? []).every((c) => c.status !== 'done')).toBe(
        true,
      );
    });

    test('merged paging over two tables has no duplicates or gaps (including same-millisecond + microsecond-tail rows)', async () => {
      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 12; page++) {
        const r = await lib.listActivityOrderHistory(USER, {
          limit: 1,
          includeConditionals: true,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(
          ...r.orders.map((o) => o.localOrderId),
          ...(r.conditionals ?? []).map((c) => c.id),
        );
        if (!r.nextCursor) break;
        cursor = r.nextCursor;
      }
      expect(new Set(seen).size).toBe(5);
      expect(seen).toHaveLength(5);
    });

    test('date range on order history: both tables, microsecond tail kept, paging stays inside', async () => {
      const t = Date.parse(T_OLD);
      const r = await lib.listActivityOrderHistory(USER, {
        includeConditionals: true,
        fromTs: t,
        toTs: t + 1,
      });
      expect(r.orders.map((o) => o.localOrderId).sort()).toEqual(
        [id(105), id(106)].sort(),
      );
      expect((r.conditionals ?? []).map((c) => c.id).sort()).toEqual(
        [id(305), id(307)].sort(),
      );

      const none = await lib.listActivityOrderHistory(USER, {
        includeConditionals: true,
        toTs: t,
      });
      expect(none.orders).toHaveLength(0);
      expect(none.conditionals ?? []).toHaveLength(0);

      const newer = await lib.listActivityOrderHistory(USER, {
        includeConditionals: true,
        fromTs: t + 1,
      });
      expect(newer.orders).toHaveLength(0);
      expect((newer.conditionals ?? []).map((c) => c.id)).toEqual([id(304)]);

      const seen: string[] = [];
      let cursor: string | undefined;
      for (let page = 0; page < 12; page++) {
        const p = await lib.listActivityOrderHistory(USER, {
          limit: 1,
          includeConditionals: true,
          fromTs: t,
          toTs: t + 1,
          ...(cursor ? { cursor } : {}),
        });
        seen.push(
          ...p.orders.map((o) => o.localOrderId),
          ...(p.conditionals ?? []).map((c) => c.id),
        );
        if (!p.nextCursor) break;
        cursor = p.nextCursor;
      }
      expect(seen.sort()).toEqual([id(105), id(106), id(305), id(307)].sort());
    });

    test('date range on fills: by fill time, end exclusive', async () => {
      const tNew = Date.parse(T_NEW);
      const older = await lib.listActivityFills(USER, {
        attribution: 'all',
        toTs: tNew,
      });
      expect(older.fills.map((f) => f.fillId).sort()).toEqual([
        'f-201',
        'f-202',
      ]);
      const newer = await lib.listActivityFills(USER, {
        attribution: 'all',
        fromTs: tNew,
      });
      expect(newer.fills.map((f) => f.fillId)).toEqual(['f-203']);
    });

    test('the panel section keeps only the last 24h, and only when explicitly requested', async () => {
      const off = await lib.listActivityTriggerOrders(USER, {
        marketType: 'option',
      });
      expect(off.terminatedSide).toBeUndefined();

      const on = await lib.listActivityTriggerOrders(USER, {
        marketType: 'option',
        includeTerminated: true,
      });
      expect(on.terminatedSide?.map((c) => c.id)).toEqual([id(304)]);
      expect(on.platformSide.every((c) => c.status === 'active')).toBe(true);
    });
  },
);

describe.if(DB_UP)(
  '/positions/summary: three states of position protection legs',
  () => {
    test('present / truly none / not read: each of the three states passes through to the row as is', async () => {
      const r = await summary.getPositionsSummary(USER, {});
      const bySymbol = new Map(
        r.positions.map((p) => [p.position.ref.symbol, p]),
      );

      expect(bySymbol.get('BTC-USDT-PERP')?.perpTpsl).toHaveLength(1);
      expect(bySymbol.get('ETH-USDT-PERP')?.perpTpsl).toEqual([]);
      expect(bySymbol.get('SOL-USDT-PERP')?.perpTpsl).toBeUndefined();
    });

    test('option rows are always the default — coverage is a different algorithm; default does not mean "no protection"', async () => {
      const r = await summary.getPositionsSummary(USER, {});
      const opt = r.positions.find(
        (p) => p.position.ref.marketType === 'option',
      );
      expect(opt).toBeDefined();
      expect(opt?.perpTpsl).toBeUndefined();
    });
  },
);
