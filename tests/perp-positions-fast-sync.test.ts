import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-positions-fast-sync',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '仓位快速通道的真库回归',
});

const USER = '00000000-0000-4000-8000-0000000000e1';
const ACC = '00000000-0000-4000-8000-0000000000e2';
const FULL_SYNCED_AT = '2026-01-01T00:00:00Z';

type PerpActivity = typeof import('../apps/api/src/lib/perp-activity');
let lib: PerpActivity;

function position(symbol: string, markPrice: string, quantity = '1') {
  return {
    ref: { exchange: 'bitget' as const, marketType: 'perp' as const, symbol },
    side: 'long' as const,
    quantity,
    entryPrice: '100',
    markPrice,
    unrealizedPnl: '0',
    marginMode: 'cross' as const,
    leverage: 3,
    ts: 1,
  };
}

const STOP_LEG = [
  { leg: 'stopLoss', triggerPrice: '90', algoOrderId: 'algo-1' },
];

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.perp_positions where user_id = ${USER}`,
  );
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
      privyDid: 'test:perp-positions-fast-sync',
      termsVersion: '2026-08-10',
    }),
  );
  await db.execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id, perps_synced_at, options_synced_at)
    values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test',
            ${FULL_SYNCED_AT}::timestamptz, now())
  `);
  for (const [symbol, tpsl] of [
    ['BTC-USDT-PERP', JSON.stringify(STOP_LEG)],
    ['ETH-USDT-PERP', '[]'],
  ] as const) {
    await db.execute(sql`
      insert into hoko.perp_positions
        (user_id, exchange_account_id, exchange, symbol, side, margin_mode,
         data, tpsl, synced_at)
      values (${USER}, ${ACC}, 'bitget', ${symbol}, 'long', 'cross',
              ${JSON.stringify(position(symbol, '100'))}::jsonb,
              ${tpsl}::jsonb, ${FULL_SYNCED_AT}::timestamptz)
    `);
  }
}

interface Row {
  id: string;
  symbol: string;
  mark: string;
  tpsl: unknown;
  triggered_tpsl: unknown;
  synced_at: string;
}

async function rows(): Promise<Row[]> {
  if (!db) return [];
  const r = await db.execute(sql`
    select id, symbol, data->>'markPrice' as mark, tpsl, triggered_tpsl,
           synced_at
      from hoko.perp_positions
     where exchange_account_id = ${ACC}
     order by symbol
  `);
  return r as unknown as Row[];
}

async function account(): Promise<{
  perps_synced_at: string;
  perps_positions_synced_at: string | null;
}> {
  const r = (await db?.execute(sql`
    select perps_synced_at, perps_positions_synced_at
      from hoko.exchange_accounts where id = ${ACC}
  `)) as unknown as {
    perps_synced_at: string;
    perps_positions_synced_at: string | null;
  }[];
  return r[0] as (typeof r)[0];
}

describe.skipIf(!DB_UP)(
  'position fast path: reads only positions, writes only snapshots, leaves tpsl alone',
  () => {
    beforeAll(async () => {
      await cleanup();
      await seed();
      lib = await import('../apps/api/src/lib/perp-activity');
    });
    afterAll(cleanup);

    test('upsert keeps row id and tpsl, deletes vanished rows, new rows have NULL tpsl', async () => {
      const before = await rows();
      const btcId = before.find((r) => r.symbol === 'BTC-USDT-PERP')?.id;
      expect(btcId).toBeDefined();
      const accountRow = (await db?.query.exchangeAccounts.findFirst({
        where: (t, { eq }) => eq(t.id, ACC),
      })) as NonNullable<
        Awaited<
          ReturnType<
            NonNullable<typeof db>['query']['exchangeAccounts']['findFirst']
          >
        >
      >;

      let calls = 0;
      const client = {
        getPositions: async () => {
          calls += 1;
          return [
            position('BTC-USDT-PERP', '123', '2'),
            position('SOL-USDT-PERP', '50'),
          ];
        },
        close: async () => {},
      };
      const out = await lib.runPositionsFastLane(
        accountRow,
        client as unknown as Parameters<typeof lib.runPositionsFastLane>[1],
      );
      expect(out.error).toBeUndefined();
      expect(calls).toBe(1);

      const after = await rows();
      expect(after.map((r) => r.symbol)).toEqual([
        'BTC-USDT-PERP',
        'SOL-USDT-PERP',
      ]);
      const btc = after[0] as Row;
      expect(btc.id).toBe(btcId as string);
      expect(btc.mark).toBe('123');
      expect(btc.tpsl).toEqual(STOP_LEG);
      expect((after[1] as Row).tpsl).toBeNull();
    });

    test('advances only perps_positions_synced_at; the full reconcile timestamp is untouched', async () => {
      const a = await account();
      expect(new Date(a.perps_synced_at).toISOString()).toBe(
        new Date(FULL_SYNCED_AT).toISOString(),
      );
      expect(a.perps_positions_synced_at).not.toBeNull();
      expect(
        Date.now() - new Date(a.perps_positions_synced_at as string).getTime(),
      ).toBeLessThan(60_000);
    });

    test('full sync writes: a Map writes legs, undefined writes NULL for the whole batch, an empty list clears', async () => {
      if (!db) return;
      const acc = { id: ACC, userId: USER, exchange: 'bitget' as const };
      const now = new Date();
      await db.transaction(async (tx) => {
        await lib.writePositionSnapshot(
          tx,
          acc,
          [position('BTC-USDT-PERP', '130'), position('SOL-USDT-PERP', '51')],
          now,
          { tpsl: new Map([['BTC-USDT-PERP|long', []]]) },
        );
      });
      let r = await rows();
      expect((r[0] as Row).tpsl).toEqual([]);
      expect((r[1] as Row).tpsl).toBeNull();

      await db.transaction(async (tx) => {
        await lib.writePositionSnapshot(
          tx,
          acc,
          [position('BTC-USDT-PERP', '131')],
          now,
          { tpsl: undefined },
        );
      });
      r = await rows();
      expect(r.map((x) => x.symbol)).toEqual(['BTC-USDT-PERP']);
      expect((r[0] as Row).tpsl).toBeNull();

      await db.transaction(async (tx) => {
        await lib.writePositionSnapshot(tx, acc, [], now, { tpsl: 'keep' });
      });
      expect(await rows()).toEqual([]);
    });

    test('triggered awaiting fill: only reduce-only orders the exchange tagged as a leg of another, attributed to the position on the opposite side of the close', () => {
      const base = {
        ref: {
          exchange: 'bitget' as const,
          marketType: 'perp' as const,
          symbol: 'WLD-USDT-PERP',
        },
        clientOrderId: '1486846402047528960',
        side: 'sell' as const,
        type: 'limit' as const,
        price: '0.4114',
        quantity: '7455',
        filledQuantity: '0',
        status: 'open' as const,
        reduceOnly: true,
        createdTs: 1_790_217_727_252,
        updatedTs: 1_790_217_727_252,
      };
      const out = lib.triggeredTpslByPosition(
        [
          { ...base, orderId: 'tp-child', kind: 'trigger', triggerLeg: 'tp' },
          { ...base, orderId: 'manual' },
          { ...base, orderId: 'plan', kind: 'trigger' },
          {
            ...base,
            orderId: 'open-short',
            kind: 'trigger',
            triggerLeg: 'tp',
            reduceOnly: false,
          },
          { ...base, orderId: 'claimed', kind: 'trigger', triggerLeg: 'sl' },
          {
            ...base,
            orderId: 'short-sl',
            side: 'buy',
            kind: 'trigger',
            triggerLeg: 'sl',
            price: '0.43',
          },
        ],
        new Set(['claimed']),
      );
      expect([...out.keys()].sort()).toEqual([
        'WLD-USDT-PERP|long',
        'WLD-USDT-PERP|short',
      ]);
      expect(out.get('WLD-USDT-PERP|long')).toEqual([
        {
          leg: 'takeProfit',
          orderId: 'tp-child',
          price: '0.4114',
          quantity: '7455',
          filledQuantity: '0',
          createdTs: 1_790_217_727_252,
        },
      ]);
      expect(out.get('WLD-USDT-PERP|short')?.map((o) => o.leg)).toEqual([
        'stopLoss',
      ]);
    });

    test('triggered-awaiting-fill writes: a full round writes map values / [] for absent positions; the fast path leaves it alone', async () => {
      if (!db) return;
      const acc = { id: ACC, userId: USER, exchange: 'bitget' as const };
      const now = new Date();
      const pending = [
        {
          leg: 'takeProfit' as const,
          orderId: 'tp-child',
          price: '0.4114',
          quantity: '1',
          filledQuantity: '0',
        },
      ];
      await db.transaction(async (tx) => {
        await lib.writePositionSnapshot(
          tx,
          acc,
          [position('BTC-USDT-PERP', '130'), position('SOL-USDT-PERP', '51')],
          now,
          {
            tpsl: new Map(),
            triggered: new Map([['BTC-USDT-PERP|long', pending]]),
          },
        );
      });
      let r = await rows();
      expect((r[0] as Row).triggered_tpsl).toEqual(pending);
      expect((r[1] as Row).triggered_tpsl).toEqual([]);
      await db.transaction(async (tx) => {
        await lib.writePositionSnapshot(
          tx,
          acc,
          [position('BTC-USDT-PERP', '131'), position('SOL-USDT-PERP', '52')],
          now,
          { tpsl: 'keep' },
        );
      });
      r = await rows();
      expect((r[0] as Row).triggered_tpsl).toEqual(pending);
      await db.transaction(async (tx) => {
        await lib.writePositionSnapshot(tx, acc, [], now, { tpsl: 'keep' });
      });
    });

    test('persistence guard: old readings never overwrite newer ones, the same reading passes, concurrency is decided by reading time', async () => {
      if (!db) return;
      const acct = { id: ACC, userId: USER, exchange: 'bitget' as const };
      const base = Date.now();
      const btc = (mark: string) => [position('BTC-USDT-PERP', mark)];

      const first = await lib.commitPositionSnapshot(acct, btc('201'), base, {
        tpsl: undefined,
      });
      expect(first.written).toBe(true);
      expect((await rows()).map((r) => r.mark)).toEqual(['201']);

      const stale = await lib.commitPositionSnapshot(
        acct,
        btc('199'),
        base - 500,
        { tpsl: 'keep' },
      );
      expect(stale.written).toBe(false);
      expect(stale.syncedAt).toBe(first.syncedAt);
      expect((await rows()).map((r) => r.mark)).toEqual(['201']);

      const again = await lib.commitPositionSnapshot(acct, btc('202'), base, {
        tpsl: undefined,
        triggered: new Map(),
      });
      expect(again.written).toBe(true);
      expect((await rows()).map((r) => r.mark)).toEqual(['202']);

      const [newer, older] = await Promise.all([
        lib.commitPositionSnapshot(acct, btc('300'), base + 2, {
          tpsl: 'keep',
        }),
        lib.commitPositionSnapshot(acct, btc('250'), base + 1, {
          tpsl: 'keep',
        }),
      ]);
      expect(newer.written).toBe(true);
      expect(older.written).toBe(false);
      expect((await rows()).map((r) => r.mark)).toEqual(['300']);
      const a = await account();
      expect(new Date(a.perps_positions_synced_at as string).getTime()).toBe(
        newer.syncedAt,
      );
    });

    test('changed: only size counts (including added/vanished rows), mark price changes do not; always false when the guard skips', async () => {
      if (!db) return;
      const acct = { id: ACC, userId: USER, exchange: 'bitget' as const };
      const base = Date.now();
      const btc = (mark: string, qty = '1') => [
        position('BTC-USDT-PERP', mark, qty),
      ];
      const same = await lib.commitPositionSnapshot(acct, btc('301'), base, {
        tpsl: 'keep',
      });
      expect(same.written).toBe(true);
      expect(same.changed).toBe(false);
      const qty = await lib.commitPositionSnapshot(
        acct,
        btc('301', '2'),
        base + 1,
        {
          tpsl: 'keep',
        },
      );
      expect(qty.changed).toBe(true);
      const added = await lib.commitPositionSnapshot(
        acct,
        [...btc('301', '2'), position('ETH-USDT-PERP', '10')],
        base + 2,
        { tpsl: 'keep' },
      );
      expect(added.changed).toBe(true);
      const removed = await lib.commitPositionSnapshot(
        acct,
        btc('301', '2'),
        base + 3,
        { tpsl: 'keep' },
      );
      expect(removed.changed).toBe(true);
      const skipped = await lib.commitPositionSnapshot(
        acct,
        btc('301', '9'),
        base,
        { tpsl: 'keep' },
      );
      expect(skipped.written).toBe(false);
      expect(skipped.changed).toBe(false);
    });

    test('after an amend patch: rounds with readings older than the patch do not overwrite tpsl (positions still written), newer ones do', async () => {
      if (!db) return;
      const wm = await import('../apps/api/src/lib/snapshot-watermark');
      const acct = { id: ACC, userId: USER, exchange: 'bitget' as const };
      const btc = (mark: string, qty = '2') => [
        position('BTC-USDT-PERP', mark, qty),
      ];
      const t0 = Date.now();
      await lib.commitPositionSnapshot(acct, btc('310'), t0, {
        tpsl: new Map([['BTC-USDT-PERP|long', STOP_LEG as never]]),
      });
      expect((await rows())[0]?.tpsl).toEqual(STOP_LEG);
      await Bun.sleep(2);
      wm.markMirrorPatched('tpsl', ACC);
      const patched = [{ ...STOP_LEG[0], triggerPrice: '95' }];
      await db.execute(
        sql`update hoko.perp_positions set tpsl = ${JSON.stringify(patched)}::jsonb where exchange_account_id = ${ACC}`,
      );
      const stale = await lib.commitPositionSnapshot(acct, btc('311'), t0, {
        tpsl: new Map([['BTC-USDT-PERP|long', STOP_LEG as never]]),
      });
      expect(stale.written).toBe(true);
      expect(stale.tpslDeferred).toBe(true);
      const afterStale = await rows();
      expect(afterStale[0]?.tpsl).toEqual(patched);
      expect(afterStale[0]?.mark).toBe('311');
      await Bun.sleep(2);
      const fresh = await lib.commitPositionSnapshot(
        acct,
        btc('312'),
        Date.now(),
        { tpsl: new Map([['BTC-USDT-PERP|long', patched as never]]) },
      );
      expect(fresh.tpslDeferred).toBe(false);
      expect((await rows())[0]?.tpsl).toEqual(patched);
      wm.resetMirrorWatermark(ACC);
    });

    test('position reading loses to the fast path: positions not written, the two protection leg columns still written (only for positions read this round)', async () => {
      if (!db) return;
      const wm = await import('../apps/api/src/lib/snapshot-watermark');
      const acct = { id: ACC, userId: USER, exchange: 'bitget' as const };
      await Bun.sleep(2);
      const t0 = Date.now();
      const fast = await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '400'), position('SOL-USDT-PERP', '60')],
        t0 + 5,
        { tpsl: 'keep' },
      );
      expect(fast.written).toBe(true);
      const triggered = [{ kind: 'tp', orderId: 'child-1' }] as never;
      const full = await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '399')],
        t0,
        {
          tpsl: new Map([['BTC-USDT-PERP|long', STOP_LEG as never]]),
          triggered: new Map([['BTC-USDT-PERP|long', triggered]]),
        },
      );
      expect(full.written).toBe(false);
      expect(full.tpslDeferred).toBe(false);
      let r = await rows();
      expect(r.map((x) => [x.symbol, x.mark])).toEqual([
        ['BTC-USDT-PERP', '400'],
        ['SOL-USDT-PERP', '60'],
      ]);
      expect((r[0] as Row).tpsl).toEqual(STOP_LEG);
      expect((r[0] as Row).triggered_tpsl).toEqual(triggered);
      expect((r[1] as Row).tpsl).toBeNull();
      expect((r[1] as Row).triggered_tpsl).toBeNull();

      const older = await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '398')],
        t0 - 10,
        { tpsl: new Map([['BTC-USDT-PERP|long', []]]) },
      );
      expect(older.written).toBe(false);
      expect((await rows())[0]?.tpsl).toEqual(STOP_LEG);

      await Bun.sleep(2);
      const t1 = Date.now();
      await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '401'), position('SOL-USDT-PERP', '61')],
        t1 + 5,
        { tpsl: 'keep' },
      );
      await Bun.sleep(2);
      wm.markMirrorPatched('tpsl', ACC);
      const deferred = await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '400')],
        t1,
        {
          tpsl: new Map([['BTC-USDT-PERP|long', []]]),
          triggered: new Map(),
        },
      );
      expect(deferred.written).toBe(false);
      expect(deferred.tpslDeferred).toBe(true);
      r = await rows();
      expect((r[0] as Row).tpsl).toEqual(STOP_LEG);
      expect((r[0] as Row).triggered_tpsl).toEqual([]);
      expect((r[0] as Row).mark).toBe('401');

      await Bun.sleep(2);
      const t2 = Date.now();
      await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '402'), position('SOL-USDT-PERP', '62')],
        t2 + 5,
        { tpsl: 'keep' },
      );
      await Bun.sleep(2);
      wm.markMirrorPatched('positions', ACC);
      await lib.commitPositionSnapshot(
        acct,
        [position('BTC-USDT-PERP', '402')],
        t2,
        {
          tpsl: new Map([['BTC-USDT-PERP|long', []]]),
          triggered: new Map([['BTC-USDT-PERP|long', triggered]]),
        },
      );
      r = await rows();
      expect((r[0] as Row).tpsl).toEqual(STOP_LEG);
      expect((r[0] as Row).triggered_tpsl).toEqual([]);
      wm.resetMirrorWatermark(ACC);
      await Bun.sleep(10);
    });

    test('after close / reverse / margin adjustment: rounds with readings older than it write nothing at all (including the in-flight fast-path call)', async () => {
      if (!db) return;
      const wm = await import('../apps/api/src/lib/snapshot-watermark');
      const acct = { id: ACC, userId: USER, exchange: 'bitget' as const };
      const btc = (mark: string, qty = '2') => [
        position('BTC-USDT-PERP', mark, qty),
      ];
      await Bun.sleep(2);
      const t0 = Date.now();
      const base = await lib.commitPositionSnapshot(acct, btc('320'), t0, {
        tpsl: 'keep',
      });
      expect(base.written).toBe(true);
      await Bun.sleep(2);
      wm.markMirrorPatched('positions', ACC);
      const stale = await lib.commitPositionSnapshot(
        acct,
        btc('321', '9'),
        t0,
        {
          tpsl: 'keep',
        },
      );
      expect(stale.written).toBe(false);
      expect(stale.changed).toBe(false);
      expect(stale.syncedAt).toBe(base.syncedAt);
      expect((await rows())[0]?.mark).toBe('320');
      await Bun.sleep(2);
      const fresh = await lib.commitPositionSnapshot(
        acct,
        btc('322', '2'),
        Date.now(),
        { tpsl: 'keep' },
      );
      expect(fresh.written).toBe(true);
      expect((await rows())[0]?.mark).toBe('322');
      wm.resetMirrorWatermark(ACC);
    });

    test('fast path: calls the follow-up callback once only when size changed', async () => {
      if (!db) return;
      const acct = {
        id: ACC,
        userId: USER,
        exchange: 'bitget',
        simulated: true,
      } as Parameters<typeof lib.runPositionsFastLane>[0];
      const clientOf = (qty: string) =>
        ({
          getPositions: async () => [position('BTC-USDT-PERP', '301', qty)],
          close: async () => undefined,
        }) as unknown as Parameters<typeof lib.runPositionsFastLane>[1];
      let calls = 0;
      const bump = () => {
        calls += 1;
      };
      await Bun.sleep(10);
      await lib.runPositionsFastLane(acct, clientOf('2'), bump);
      expect(calls).toBe(0);
      await lib.runPositionsFastLane(acct, clientOf('3'), bump);
      expect(calls).toBe(1);
      await lib.runPositionsFastLane(acct, clientOf('3'), bump);
      expect(calls).toBe(1);
    });

    test('the fast path may only call getPositions; dedupes only against its own in-flight call, never waits for a full sync', async () => {
      const src = await Bun.file(
        new URL('../apps/api/src/lib/perp-activity.ts', import.meta.url),
      ).text();
      const lane = src.slice(
        src.indexOf('export async function runPositionsFastLane'),
        src.indexOf('export async function runPositionsFastLane') + 1_600,
      );
      expect(lane).toContain(
        "Pick<PrivateTradingClient, 'getPositions' | 'close'>",
      );
      expect(lane).not.toContain('getOpenOrders');
      expect(lane).not.toContain('getFills');
      expect(lane).not.toContain('claimExchangeOrders');
      const entry = src.slice(
        src.indexOf('export async function syncPerpPositions'),
        src.indexOf('export async function runPositionsFastLane'),
      );
      expect(entry).toMatch(
        /const running = positionsInflight\.get\(account\.id\);\s*if \(running\) \{\s*if \(!opts\?\.force\) return running;[\s\S]*?return queueAfter\(\s*queuedPositions,[\s\S]*?return startPositionsFastLane\(/,
      );
      expect(entry).not.toMatch(/inflight\.get\(account\.id\) \?\?/);
      expect(lane).toContain('commitPositionSnapshot(');
      expect(lane).not.toContain('writePositionSnapshot(');
      const round = src.slice(
        src.indexOf('async function doSync'),
        src.indexOf('export async function writePositionSnapshot'),
      );
      expect(round).not.toContain('writePositionSnapshot(');
      expect(round.indexOf('commitPositionSnapshot(')).toBeLessThan(
        round.indexOf('await reconcileOrders('),
      );
    });
  },
);
