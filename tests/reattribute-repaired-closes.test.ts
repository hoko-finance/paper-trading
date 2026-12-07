import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { closeGroupKeySql } from '../apps/api/src/lib/close-group-key';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'reattribute-repaired-closes',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '补归属后重算核销行的真库集成测试',
});

const USER = '00000000-0000-4000-8000-000000768001';
const ACC = '00000000-0000-4000-8000-000000768002';
const SYMBOL = 'COMP-USDT-PERP';

type Lots = typeof import('../apps/api/src/lib/position-lots');
let lib: Lots;
const account = {
  id: ACC,
  exchange: 'bitget' as const,
  perpPositionMode: 'hedge' as const,
};

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.position_lot_closes where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.position_lots where user_id = ${USER}`);
  await db.execute(sql`delete from hoko.fills where user_id = ${USER}`);
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

let seq = 0;
async function seedClosed(opts: {
  fillMarginMode: 'cross' | 'isolated' | null;
  fillReduceOnly: boolean | null;
  lotSource?: 'hoko' | 'genesis';
  closedAgoDays?: number;
  pnlBasis?: 'unknown' | 'attributed';
  withOrder?: boolean;
}): Promise<string> {
  seq += 1;
  let orderId: string | null = null;
  if (opts.withOrder) {
    const [order] = (await conn().execute(sql`
      insert into hoko.orders
        (user_id, exchange_account_id, exchange, market_type, symbol,
         exchange_order_id, client_order_id, side, type, quantity,
         filled_quantity, status)
      values (${USER}, ${ACC}, 'bitget', 'perp', ${SYMBOL},
              ${`ex-768-${seq}`}, ${`ho768${seq}`}, 'sell', 'market', '3.16',
              '3.16', 'filled'::hoko.order_status)
      returning id
    `)) as unknown as { id: string }[];
    orderId = order?.id ?? null;
  }
  const closedAt = new Date(
    Date.now() - (opts.closedAgoDays ?? 0) * 86_400_000,
  ).toISOString();
  const [fill] = (await conn().execute(sql`
    insert into hoko.fills
      (user_id, exchange_account_id, exchange, market_type, symbol, side,
       exchange_fill_id, exchange_order_id, order_id, price, quantity, fee,
       fee_currency, liquidity, source, reduce_only, margin_mode, ts)
    values (${USER}, ${ACC}, 'bitget', 'perp', ${SYMBOL}, 'sell',
            ${`fill-768-${seq}`}, ${`ex-768-${seq}`}, ${orderId}::uuid, '26.3',
            '3.16', '0.05', 'USDT', 'taker', 'hoko', ${opts.fillReduceOnly},
            ${opts.fillMarginMode}, ${closedAt}::timestamptz)
    returning id
  `)) as unknown as { id: string }[];
  const genesis = opts.lotSource === 'genesis';
  const [lot] = (await conn().execute(sql`
    insert into hoko.position_lots
      (user_id, exchange_account_id, exchange, market_type, symbol, side,
       margin_mode, source, open_qty, remaining_qty, entry_price, entry_fee,
       fee_currency, opened_at, closed_at)
    values (${USER}, ${ACC}, 'bitget', 'perp', ${SYMBOL}, 'long',
            'isolated', ${genesis ? 'genesis' : 'hoko'}, '6.32', '0',
            ${genesis ? null : '26.18'}, ${genesis ? '0' : '0.1'},
            ${genesis ? null : 'USDT'},
            ${closedAt}::timestamptz - interval '1 minute',
            ${closedAt}::timestamptz)
    returning id
  `)) as unknown as { id: string }[];
  if (!fill || !lot) throw new Error('seed failed');
  const [close] = (await conn().execute(sql`
    insert into hoko.position_lot_closes
      (lot_id, user_id, exchange_account_id, exchange, market_type, symbol,
       side, close_fill_id, close_kind, qty, close_price, fee, fee_currency,
       realized_pnl_usd, fee_usd, pnl_basis, closed_at, close_group_key)
    values (${lot.id}, ${USER}, ${ACC}, 'bitget', 'perp', ${SYMBOL}, 'long',
            ${fill.id}, 'fill', '3.16', '26.3', '0.1', 'USDT',
            ${opts.pnlBasis === 'attributed' ? '9.99' : null},
            ${opts.pnlBasis === 'attributed' ? '0.1' : null},
            ${opts.pnlBasis ?? 'unknown'}, ${closedAt}::timestamptz,
            ${closeGroupKeySql({
              closeOrderId: null,
              exchangeAccountId: ACC,
              settlementId: null,
              closeFillId: fill.id,
              symbol: SYMBOL,
              side: 'long',
              closedAtMs: Date.parse(closedAt),
            })})
    returning id
  `)) as unknown as { id: string }[];
  if (!close) throw new Error('seed failed');
  return close.id;
}

async function closeRow(id: string) {
  const [row] = (await conn().execute(sql`
    select pnl_basis, realized_pnl_usd, fee_usd, close_order_id,
           close_group_key
      from hoko.position_lot_closes where id = ${id}
  `)) as unknown as {
    pnl_basis: string;
    realized_pnl_usd: string | null;
    fee_usd: string | null;
    close_order_id: string | null;
    close_group_key: string;
  }[];
  return row;
}

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await conn().execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:reattribute-768',
      termsVersion: '2026-08-10',
    }),
  );
  await conn().execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id, perp_position_mode)
    values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test', 'hedge')
  `);
  lib = await import('../apps/api/src/lib/position-lots');
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;

describe('recompute reconcile rows after attribution backfill (#768)', () => {
  t('一次跑：该升的升、不该动的不动', async () => {
    const good = await seedClosed({
      fillMarginMode: 'isolated',
      fillReduceOnly: true,
      withOrder: true,
    });
    const noMode = await seedClosed({
      fillMarginMode: null,
      fillReduceOnly: true,
    });
    const wrongBucket = await seedClosed({
      fillMarginMode: 'cross',
      fillReduceOnly: true,
    });
    const noDirection = await seedClosed({
      fillMarginMode: 'isolated',
      fillReduceOnly: null,
    });
    const genesis = await seedClosed({
      fillMarginMode: 'isolated',
      fillReduceOnly: true,
      lotSource: 'genesis',
    });
    const old = await seedClosed({
      fillMarginMode: 'isolated',
      fillReduceOnly: true,
      closedAgoDays: 30,
    });
    const alreadyDone = await seedClosed({
      fillMarginMode: 'isolated',
      fillReduceOnly: true,
      pnlBasis: 'attributed',
    });

    const n = await lib.reattributeRepairedCloses(account, {
      since: new Date(Date.now() - 7 * 86_400_000),
    });
    expect(n).toBe(1);

    const g = await closeRow(good);
    expect(g?.pnl_basis).toBe('attributed');
    expect(g?.close_order_id).toBeTruthy();
    expect(g?.close_group_key).toBe(`o:${g?.close_order_id}`);
    expect(Number(g?.realized_pnl_usd)).toBeCloseTo(0.2792, 6);
    expect(Number(g?.fee_usd)).toBeCloseTo(0.1, 6);

    for (const id of [noMode, wrongBucket, noDirection, genesis, old]) {
      expect((await closeRow(id))?.pnl_basis).toBe('unknown');
    }
    expect(Number((await closeRow(alreadyDone))?.realized_pnl_usd)).toBe(9.99);

    expect(await lib.reattributeRepairedCloses(account)).toBe(1);
    const o = await closeRow(old);
    expect(o?.pnl_basis).toBe('attributed');
    expect(o?.close_order_id).toBeNull();
    expect(o?.close_group_key).toMatch(/^x:/);
    expect(await lib.reattributeRepairedCloses(account)).toBe(0);
  });
});
