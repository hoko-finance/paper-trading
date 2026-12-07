import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { closeGroupKeySql } from '../apps/api/src/lib/close-group-key';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'settlement-lot-projection',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '期权交割入 lot 台账的真库集成测试',
});

const USER = '00000000-0000-4000-8000-0000000000e1';
const ACC = '00000000-0000-4000-8000-0000000000e2';
const SYMBOL = 'BTC-01JAN26-50000-C';
const SETTLED_AT = new Date(Date.UTC(2026, 0, 1, 8)).toISOString();

type Lots = typeof import('../apps/api/src/lib/position-lots');
let lib: Lots;
type AccountRow = Parameters<Lots['applySettlementCloses']>[0];
const account = {
  id: ACC,
  userId: USER,
  exchange: 'okx',
  simulated: false,
} as AccountRow;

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
  await db.execute(
    sql`delete from hoko.option_settlements where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

async function seedBase(): Promise<void> {
  await conn().execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:settlement-lots',
      termsVersion: '2026-08-10',
    }),
  );
  await conn().execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id)
    values (${ACC}, ${USER}, 'okx', 'active', 'x', 'x', 'test')
  `);
}

async function seedLot(id: string, qty: string, entry: string): Promise<void> {
  await conn().execute(sql`
    insert into hoko.position_lots
      (id, user_id, exchange_account_id, exchange, market_type, symbol, side,
       margin_mode, source, open_qty, remaining_qty, entry_price, entry_fee,
       opened_at)
    values (${id}, ${USER}, ${ACC}, 'okx', 'option', ${SYMBOL}, 'long',
            'cross', 'hoko', ${qty}, ${qty}, ${entry}, '0',
            '2025-12-01T00:00:00.000Z'::timestamptz)
  `);
}

async function seedSettlement(
  id: string,
  recordId: string,
  pnl: string,
  ccy = 'USDT',
  qty: string | null = null,
): Promise<void> {
  await conn().execute(sql`
    insert into hoko.option_settlements
      (id, user_id, exchange_account_id, exchange, symbol, side, quantity,
       settlement_price, pnl, pnl_currency, exchange_record_id, settled_at)
    values (${id}, ${USER}, ${ACC}, 'okx', ${SYMBOL}, 'long', ${qty},
            '0', ${pnl}, ${ccy}, ${recordId}, ${SETTLED_AT}::timestamptz)
  `);
}

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await seedBase();
  lib = await import('../apps/api/src/lib/position-lots');
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;

describe('settlement records → batch reconciliation', () => {
  t('批次还开着：FIFO 冲抵、close_kind=settlement、盈亏归因成功', async () => {
    await seedLot('00000000-0000-4000-8000-0000000000e3', '2', '100');
    await seedSettlement(
      '00000000-0000-4000-8000-0000000000e4',
      'bill-1',
      '-200',
    );
    const n = await lib.applySettlementCloses(account);
    expect(n).toBe(1);
    const rows = (await conn().execute(sql`
      select close_kind, pnl_basis, realized_pnl_usd, qty, close_fill_id,
             settlement_id
        from hoko.position_lot_closes where user_id = ${USER}
    `)) as unknown as Record<string, unknown>[];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.close_kind).toBe('settlement');
    expect(rows[0]?.pnl_basis).toBe('attributed');
    expect(Number(rows[0]?.realized_pnl_usd)).toBe(-200);
    expect(Number(rows[0]?.qty)).toBe(2);
    expect(rows[0]?.close_fill_id).toBeNull();
    expect(rows[0]?.settlement_id).toBe('00000000-0000-4000-8000-0000000000e4');
    const [lot] = (await conn().execute(sql`
      select remaining_qty, closed_at from hoko.position_lots
       where id = '00000000-0000-4000-8000-0000000000e3'
    `)) as unknown as Record<string, unknown>[];
    expect(Number(lot?.remaining_qty)).toBe(0);
    expect(lot?.closed_at).not.toBeNull();
  });

  t('重复投影同一条流水：不再核销第二次', async () => {
    expect(await lib.applySettlementCloses(account)).toBe(0);
    const [n] = (await conn().execute(sql`
      select count(*)::int as n from hoko.position_lot_closes
       where user_id = ${USER}
    `)) as unknown as { n: number }[];
    expect(n?.n).toBe(1);
  });

  t('币本位计价、流水无指数价 → pnl_basis=unknown，不估算', async () => {
    await seedLot('00000000-0000-4000-8000-0000000000e5', '1', '100');
    await seedSettlement(
      '00000000-0000-4000-8000-0000000000e6',
      'bill-2',
      '0.01',
      'BTC',
    );
    expect(await lib.applySettlementCloses(account)).toBe(1);
    const [row] = (await conn().execute(sql`
      select pnl_basis, realized_pnl_usd from hoko.position_lot_closes
       where settlement_id = '00000000-0000-4000-8000-0000000000e6'
    `)) as unknown as Record<string, unknown>[];
    expect(row?.pnl_basis).toBe('unknown');
    expect(row?.realized_pnl_usd).toBeNull();
  });

  t('币本位计价、流水带指数价 → 按交割时指数价折 USD', async () => {
    await seedLot('00000000-0000-4000-8000-0000000000f1', '1', '100');
    await conn().execute(sql`
      insert into hoko.option_settlements
        (id, user_id, exchange_account_id, exchange, symbol, side, quantity,
         settlement_price, index_price, pnl, pnl_currency, exchange_record_id,
         settled_at)
      values ('00000000-0000-4000-8000-0000000000f2', ${USER}, ${ACC}, 'okx',
              ${SYMBOL}, 'long', null, '76421.5', '76421.5', '0.01', 'BTC',
              'bill-774', ${SETTLED_AT}::timestamptz)
    `);
    expect(await lib.applySettlementCloses(account)).toBe(1);
    const [row] = (await conn().execute(sql`
      select pnl_basis, realized_pnl_usd, realized_pnl_ccy, pnl_ccy,
             pnl_usd_rate
        from hoko.position_lot_closes
       where settlement_id = '00000000-0000-4000-8000-0000000000f2'
    `)) as unknown as Record<string, unknown>[];
    expect(row?.pnl_basis).toBe('attributed');
    expect(Number(row?.realized_pnl_usd)).toBeCloseTo(764.215, 6);
    expect(Number(row?.realized_pnl_ccy)).toBeCloseTo(0.01, 12);
    expect(row?.pnl_ccy).toBe('BTC');
    expect(Number(row?.pnl_usd_rate)).toBe(76421.5);
  });

  t('批次已被对账冲平：就地升级那条 reconcile 核销行', async () => {
    const LOT = '00000000-0000-4000-8000-0000000000e7';
    await seedLot(LOT, '3', '100');
    await conn().execute(sql`
      update hoko.position_lots set remaining_qty = '0',
             closed_at = ${SETTLED_AT}::timestamptz where id = ${LOT}
    `);
    await conn().execute(sql`
      insert into hoko.position_lot_closes
        (lot_id, user_id, exchange_account_id, exchange, market_type, symbol,
         side, close_kind, qty, pnl_basis, closed_at, close_group_key)
      values (${LOT}, ${USER}, ${ACC}, 'okx', 'option', ${SYMBOL}, 'long',
              'reconcile', '3', 'unknown',
              ${new Date(Date.UTC(2026, 0, 1, 12)).toISOString()}::timestamptz,
              ${closeGroupKeySql({
                closeOrderId: null,
                exchangeAccountId: ACC,
                settlementId: null,
                closeFillId: null,
                symbol: SYMBOL,
                side: 'long',
                closedAtMs: Date.UTC(2026, 0, 1, 12),
              })})
    `);
    await seedSettlement(
      '00000000-0000-4000-8000-0000000000e8',
      'bill-3',
      '150',
    );
    expect(await lib.applySettlementCloses(account)).toBe(1);
    const [row] = (await conn().execute(sql`
      select close_kind, pnl_basis, realized_pnl_usd, settlement_id,
             close_group_key
        from hoko.position_lot_closes where lot_id = ${LOT}
    `)) as unknown as Record<string, unknown>[];
    expect(row?.close_kind).toBe('settlement');
    expect(row?.pnl_basis).toBe('attributed');
    expect(Number(row?.realized_pnl_usd)).toBe(150);
    expect(row?.settlement_id).toBe('00000000-0000-4000-8000-0000000000e8');
    expect(row?.close_group_key).toBe('s:00000000-0000-4000-8000-0000000000e8');
    const [stl] = (await conn().execute(sql`
      select lot_status from hoko.option_settlements
       where id = '00000000-0000-4000-8000-0000000000e8'
    `)) as unknown as Record<string, unknown>[];
    expect(stl?.lot_status).toBe('applied');
  });

  t('批次不止一个：升级时盈亏按量分摊，不是每行整笔', async () => {
    const L1 = '00000000-0000-4000-8000-0000000000e9';
    const L2 = '00000000-0000-4000-8000-0000000000ea';
    await seedLot(L1, '1', '100');
    await seedLot(L2, '3', '100');
    const reconciledAt = new Date(Date.UTC(2026, 0, 1, 12)).toISOString();
    for (const [lot, qty] of [
      [L1, '1'],
      [L2, '3'],
    ] as const) {
      await conn().execute(sql`
        update hoko.position_lots set remaining_qty = '0',
               closed_at = ${SETTLED_AT}::timestamptz where id = ${lot}
      `);
      await conn().execute(sql`
        insert into hoko.position_lot_closes
          (lot_id, user_id, exchange_account_id, exchange, market_type, symbol,
           side, close_kind, qty, pnl_basis, closed_at, close_group_key)
        values (${lot}, ${USER}, ${ACC}, 'okx', 'option', ${SYMBOL}, 'long',
                'reconcile', ${qty}, 'unknown', ${reconciledAt}::timestamptz,
                ${closeGroupKeySql({
                  closeOrderId: null,
                  exchangeAccountId: ACC,
                  settlementId: null,
                  closeFillId: null,
                  symbol: SYMBOL,
                  side: 'long',
                  closedAtMs: Date.parse(reconciledAt),
                })})
      `);
    }
    await seedSettlement(
      '00000000-0000-4000-8000-0000000000eb',
      'bill-4',
      '120',
    );
    expect(await lib.applySettlementCloses(account)).toBe(1);
    const rows = (await conn().execute(sql`
      select lot_id, realized_pnl_usd, pnl_basis from hoko.position_lot_closes
       where settlement_id = '00000000-0000-4000-8000-0000000000eb'
       order by lot_id
    `)) as unknown as Record<string, unknown>[];
    expect(rows).toHaveLength(2);
    expect(Number(rows[0]?.realized_pnl_usd)).toBe(30);
    expect(Number(rows[1]?.realized_pnl_usd)).toBe(90);
    expect(rows.every((r) => r.pnl_basis === 'attributed')).toBe(true);
  });

  t(
    '落不了地：宽限内 / backlog 未消费完不标；过了宽限且已追平 → skipped',
    async () => {
      const S = '00000000-0000-4000-8000-0000000000ec';
      await conn().execute(sql`
      insert into hoko.option_settlements
        (id, user_id, exchange_account_id, exchange, symbol, side, quantity,
         settlement_price, pnl, pnl_currency, exchange_record_id, settled_at)
      values (${S}, ${USER}, ${ACC}, 'okx', 'ETH-01JAN26-3000-C', 'long', null,
              '0', '10', 'USDT', 'bill-5', ${SETTLED_AT}::timestamptz)
    `);
      const settledAtMs = Date.parse(SETTLED_AT);
      const status = async () => {
        const [row] = (await conn().execute(
          sql`select lot_status from hoko.option_settlements where id = ${S}`,
        )) as unknown as Record<string, unknown>[];
        return row?.lot_status ?? null;
      };
      expect(
        await lib.applySettlementCloses(account, {
          caughtUp: true,
          now: settledAtMs + 3_600_000,
        }),
      ).toBe(0);
      expect(await status()).toBeNull();
      expect(
        await lib.applySettlementCloses(account, {
          caughtUp: false,
          now: settledAtMs + 48 * 3_600_000,
        }),
      ).toBe(0);
      expect(await status()).toBeNull();
      expect(
        await lib.applySettlementCloses(account, {
          caughtUp: true,
          now: settledAtMs + 48 * 3_600_000,
        }),
      ).toBe(0);
      expect(await status()).toBe('skipped');
    },
  );
});
