import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import {
  getAdapter,
  InvalidOrderError,
  type PrivateTradingClient,
  registerAdapter,
} from '../packages/exchange-adapters/src';
import type { PositionTpsl } from '../packages/schemas/src';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-tpsl-amendments',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '止盈止损改单审计的真库集成测试',
});

const USER = '00000000-0000-4000-8000-0000000390a1';
const ACC = '00000000-0000-4000-8000-0000000390a2';
const PARENT = '00000000-0000-4000-8000-0000000390a3';
const OPEN_ORDER = '00000000-0000-4000-8000-0000000390a4';
const SYMBOL = 'AMENDAUDIT-USDT-PERP';
const SL_ORDER_ID = 'SL390';
const MARK = '0.078';
const BIG_SYMBOL = 'AMENDAUDITBIG-USDT-PERP';
const BIG_TP_ORDER_ID = 'TP394';
const BIG_MARK = '90000';
const FROZEN_TPSL = [
  {
    leg: 'stopLoss',
    triggerPrice: '0.07607',
    orderPrice: '0.07607',
    source: 'last',
  },
];

type Lib = {
  pos: typeof import('../apps/api/src/lib/perp-position-tpsl');
  ord: typeof import('../apps/api/src/lib/perp-order-tpsl');
  market: typeof import('../apps/api/src/lib/market');
  crypto: typeof import('../apps/api/src/lib/crypto');
  redis: typeof import('../apps/api/src/lib/redis');
};
let lib: Lib;

const exchangeLegs = (): PositionTpsl[] => [
  {
    symbol: SYMBOL,
    positionSide: 'long',
    legs: [
      {
        leg: 'takeProfit',
        orderId: SL_ORDER_ID,
        triggerPrice: '0.09',
        source: 'last',
        execution: 'market',
        quantity: '12974',
      },
      {
        leg: 'stopLoss',
        orderId: SL_ORDER_ID,
        triggerPrice: '0.07607',
        source: 'last',
        execution: 'limit',
        orderPrice: '0.07607',
        quantity: '12974',
      },
    ],
  },
  {
    symbol: BIG_SYMBOL,
    positionSide: 'long',
    legs: [
      {
        leg: 'takeProfit',
        orderId: BIG_TP_ORDER_ID,
        triggerPrice: '100000',
        source: 'mark',
        execution: 'market',
        quantity: '0.01',
      },
    ],
  },
];

let amendBehavior: 'ok' | 'timeout' | 'reject' | 'missing' = 'ok';
let lastAmendReq: { quantity?: string } | undefined;
let livePositions:
  | 'fail'
  | { ref: { symbol: string }; side: 'long' | 'short'; quantity: string }[] =
  [];
const act = async (req?: { quantity?: string }) => {
  lastAmendReq = req;
  if (amendBehavior === 'timeout') throw new Error('timeout after 10000ms');
  if (amendBehavior === 'reject') {
    throw new InvalidOrderError('bitget', 'UNKNOWN', 'rejected');
  }
};
const fakeClient = {
  getPositionTpsl: async () => exchangeLegs(),
  getPositions: async () => {
    if (livePositions === 'fail') throw new Error('positions unavailable');
    return livePositions;
  },
  get amendPositionTpsl() {
    return amendBehavior === 'missing' ? undefined : act;
  },
  get amendAttachedTpsl() {
    return amendBehavior === 'missing' ? undefined : act;
  },
  getAttachedTpslState: async () => ({ stopLoss: true }),
  close: async () => {},
} as unknown as PrivateTradingClient;

const realBitget = getAdapter('bitget');

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function seedMarket(): Promise<void> {
  const tag = lib.market.marketEnvTag('bitget', true);
  for (const [symbol, mark, tickSize] of [
    [SYMBOL, MARK, 0.00001],
    [BIG_SYMBOL, BIG_MARK, 0.01],
  ] as const) {
    await lib.market.cached(
      `perp:mark:bitget${tag}:${symbol}`,
      60_000,
      async () => ({ last: mark, markPrice: mark, indexPrice: mark }),
    );
    await lib.market.cached(
      `perp:inst:bitget${tag}:${symbol}`,
      60_000,
      async () => ({
        lotSize: 1,
        minTradeSize: 1,
        tickSize,
        maxLeverage: 50,
        inverse: false,
      }),
    );
  }
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.perp_tpsl_amendments where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.perp_positions where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

async function seed(): Promise<void> {
  const enc = lib.crypto.encryptCredentials(
    { apiKey: 'test', apiSecret: 'test', passphrase: 'test' },
    { userId: USER, exchange: 'bitget', accountId: ACC },
  );
  await conn().execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:perp-tpsl-amendments',
      termsVersion: '2026-08-10',
    }),
  );
  await conn().execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, simulated, credentials_ciphertext,
       dek_ciphertext, kms_key_id, perps_synced_at)
    values (${ACC}, ${USER}, 'bitget', 'active', true,
            ${enc.credentialsCiphertext}, ${enc.dekCiphertext},
            ${enc.kmsKeyId}, now())
  `);
  await conn().execute(sql`
    insert into hoko.perp_positions
      (user_id, exchange_account_id, exchange, symbol, side, margin_mode,
       data, tpsl, synced_at)
    values (${USER}, ${ACC}, 'bitget', ${SYMBOL}, 'long', 'cross',
            ${JSON.stringify({
              ref: { exchange: 'bitget', marketType: 'perp', symbol: SYMBOL },
              side: 'long',
              quantity: '12974',
              entryPrice: '0.07669',
              markPrice: MARK,
              unrealizedPnl: '0',
              unrealizedPnlUsd: '0',
              notionalUsd: '1000',
              marginMode: 'cross',
              ts: 1,
            })}::jsonb,
            ${JSON.stringify(exchangeLegs()[0]?.legs)}::jsonb, now())
  `);
  await conn().execute(sql`
    insert into hoko.perp_positions
      (user_id, exchange_account_id, exchange, symbol, side, margin_mode,
       data, tpsl, synced_at)
    values (${USER}, ${ACC}, 'bitget', ${BIG_SYMBOL}, 'long', 'cross',
            ${JSON.stringify({
              ref: {
                exchange: 'bitget',
                marketType: 'perp',
                symbol: BIG_SYMBOL,
              },
              side: 'long',
              quantity: '0.01',
              entryPrice: BIG_MARK,
              markPrice: BIG_MARK,
              unrealizedPnl: '0',
              unrealizedPnlUsd: '0',
              notionalUsd: '900',
              marginMode: 'cross',
              ts: 1,
            })}::jsonb,
            ${JSON.stringify(exchangeLegs()[1]?.legs)}::jsonb, now())
  `);
  await conn().execute(sql`
    insert into hoko.orders
      (id, user_id, exchange_account_id, exchange, simulated, market_type,
       symbol, exchange_order_id, client_order_id, side, type, price, quantity,
       filled_quantity, status, raw)
    values (${PARENT}, ${USER}, ${ACC}, 'bitget', true, 'perp', ${SYMBOL},
            'P390', 'hk390parent', 'buy', 'limit', '0.07669', '12974',
            '12974', 'filled',
            ${JSON.stringify({ tpsl: FROZEN_TPSL })}::jsonb)
  `);
  await conn().execute(sql`
    insert into hoko.orders
      (id, user_id, exchange_account_id, exchange, simulated, market_type,
       symbol, exchange_order_id, client_order_id, side, type, price, quantity,
       status, raw)
    values (${OPEN_ORDER}, ${USER}, ${ACC}, 'bitget', true, 'perp', ${SYMBOL},
            'O390', 'hk390open', 'buy', 'limit', '0.07669', '12974', 'open',
            ${JSON.stringify({ tpsl: FROZEN_TPSL })}::jsonb)
  `);
}

type AuditRow = {
  target: string;
  leg: string;
  exchange_order_id: string;
  local_order_id: string | null;
  position_side: string | null;
  outcome: string;
  before: Record<string, string> | null;
  after: Record<string, string> | null;
};
async function auditRows(): Promise<AuditRow[]> {
  return (await conn().execute(sql`
    select target, leg, exchange_order_id, local_order_id, position_side,
           outcome, before, after
    from hoko.perp_tpsl_amendments where user_id = ${USER}
    order by created_at
  `)) as unknown as AuditRow[];
}
async function clearAudit(): Promise<void> {
  await conn().execute(
    sql`delete from hoko.perp_tpsl_amendments where user_id = ${USER}`,
  );
}
async function rawTpslOf(id: string): Promise<unknown> {
  const r = (await conn().execute(
    sql`select raw -> 'tpsl' as tpsl from hoko.orders where id = ${id}`,
  )) as unknown as { tpsl: unknown }[];
  return r[0]?.tpsl;
}

const amendSl = () =>
  lib.pos.amendPerpPositionTpsl(USER, {
    exchange: 'bitget',
    symbol: SYMBOL,
    orderId: SL_ORDER_ID,
    stopLossTriggerPrice: '0.0768',
    stopLossOrderPrice: '0.07645',
  });

describe.skipIf(!DB_UP)(
  'position-level amend audit (amendPerpPositionTpsl)',
  () => {
    beforeAll(async () => {
      lib = {
        pos: await import('../apps/api/src/lib/perp-position-tpsl'),
        ord: await import('../apps/api/src/lib/perp-order-tpsl'),
        market: await import('../apps/api/src/lib/market'),
        crypto: await import('../apps/api/src/lib/crypto'),
        redis: await import('../apps/api/src/lib/redis'),
      };
      registerAdapter({ ...realBitget, createPrivateClient: () => fakeClient });
      await cleanup();
      await seed();
    });
    afterAll(async () => {
      registerAdapter(realBitget);
      await cleanup();
    });

    test('accepted: records only the amended stop-loss with complete before/after; raw.tpsl of the parent order stays as is', async () => {
      amendBehavior = 'ok';
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      expect(r).toEqual({ ok: true });
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        target: 'position_leg',
        leg: 'stopLoss',
        exchange_order_id: SL_ORDER_ID,
        local_order_id: null,
        position_side: 'long',
        outcome: 'accepted',
        before: {
          triggerPrice: '0.07607',
          source: 'last',
          execution: 'limit',
          orderPrice: '0.07607',
          quantity: '12974',
        },
        after: {
          triggerPrice: '0.0768',
          source: 'last',
          execution: 'limit',
          orderPrice: '0.07645',
          quantity: '12974',
        },
      });
      expect(await rawTpslOf(PARENT)).toEqual(FROZEN_TPSL);
    });

    test('timeout (unknown result) still leaves an ack_unknown row, and the endpoint still truthfully reports 502', async () => {
      amendBehavior = 'timeout';
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      expect(r).toMatchObject({ ok: false, status: 502, ackUnknown: true });
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.outcome).toBe('ack_unknown');
      expect(rows[0]?.after?.triggerPrice).toBe('0.0768');
    });

    test('explicit exchange rejection: not recorded (nothing changed there)', async () => {
      amendBehavior = 'reject';
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      expect(r).toMatchObject({ ok: false, status: 422 });
      expect('ackUnknown' in r).toBe(false);
      expect(await auditRows()).toHaveLength(0);
    });

    test('adapter has no amend method: nothing was sent, no ack_unknown recorded (release #401 review)', async () => {
      amendBehavior = 'missing';
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      expect(r).toMatchObject({ ok: false });
      expect(await auditRows()).toHaveLength(0);
    });

    test('rejected by local validation (never reached the exchange): not recorded', async () => {
      amendBehavior = 'ok';
      await clearAudit();
      await seedMarket();
      const r = await lib.pos.amendPerpPositionTpsl(USER, {
        exchange: 'bitget',
        symbol: SYMBOL,
        orderId: SL_ORDER_ID,
        stopLossTriggerPrice: '0.08',
      });
      expect(r).toMatchObject({ ok: false, error: 'sl_trigger_side_invalid' });
      expect(await auditRows()).toHaveLength(0);
    });

    test('leg size > live position size: sends the position size, audit after records the clamped size (#566)', async () => {
      amendBehavior = 'ok';
      livePositions = [
        { ref: { symbol: SYMBOL }, side: 'long', quantity: '5000' },
      ];
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      livePositions = [];
      expect(r).toEqual({ ok: true });
      expect(lastAmendReq?.quantity).toBe('5000');
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.before?.quantity).toBe('12974');
      expect(rows[0]?.after?.quantity).toBe('5000');
    });

    test('leg size ≤ live position size: sent back as is (#566 clamps only when over)', async () => {
      amendBehavior = 'ok';
      livePositions = [
        { ref: { symbol: SYMBOL }, side: 'long', quantity: '12974.0' },
      ];
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      livePositions = [];
      expect(r).toEqual({ ok: true });
      expect(lastAmendReq?.quantity).toBe('12974');
      expect((await auditRows())[0]?.after?.quantity).toBe('12974');
    });

    test('live position unreadable: sent back as is, no fallback to the local snapshot (#566)', async () => {
      amendBehavior = 'ok';
      livePositions = 'fail';
      await clearAudit();
      await seedMarket();
      const r = await amendSl();
      livePositions = [];
      expect(r).toEqual({ ok: true });
      expect(lastAmendReq?.quantity).toBe('12974');
    });

    test('amendQuantityFor: clamps only for "one row, same side, has size, leg size over" (#566)', async () => {
      const run = (
        legQuantity: string | undefined,
        side: 'long' | 'short' | undefined,
        rows: { symbol: string; side: 'long' | 'short'; quantity: string }[],
      ) =>
        lib.pos.amendQuantityFor({
          legQuantity,
          side,
          symbol: 'X-USDT-PERP',
          livePositions: async () =>
            rows.map((r) => ({
              ref: { symbol: r.symbol },
              side: r.side,
              quantity: r.quantity,
            })),
        });
      const long1 = {
        symbol: 'X-USDT-PERP',
        side: 'long' as const,
        quantity: '1',
      };
      expect(await run('3', 'long', [long1])).toEqual({
        quantity: '1',
        cappedFrom: '3',
      });
      expect(await run(undefined, 'long', [long1])).toEqual({
        quantity: undefined,
      });
      expect(await run('3', undefined, [long1])).toEqual({ quantity: '3' });
      expect(
        await run('3', 'long', [
          { ...long1, side: 'short' },
          { ...long1, symbol: 'Y-USDT-PERP' },
        ]),
      ).toEqual({ quantity: '3' });
      expect(
        await run('3', 'long', [long1, { ...long1, quantity: '1' }]),
      ).toEqual({ quantity: '3' });
      expect(await run('3', 'long', [{ ...long1, quantity: '0' }])).toEqual({
        quantity: '3',
      });
    });

    test('high-priced contracts: aligned trigger prices are stringified per tick, no float noise in audit or mirror (#394)', async () => {
      amendBehavior = 'ok';
      await clearAudit();
      await seedMarket();
      const r = await lib.pos.amendPerpPositionTpsl(USER, {
        exchange: 'bitget',
        symbol: BIG_SYMBOL,
        orderId: BIG_TP_ORDER_ID,
        takeProfitTriggerPrice: '94944.56',
      });
      expect(r).toEqual({ ok: true });
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.after?.triggerPrice).toBe('94944.56');
      const mirror = (await conn().execute(sql`
      select tpsl from hoko.perp_positions
      where user_id = ${USER} and symbol = ${BIG_SYMBOL}
    `)) as unknown as { tpsl: { triggerPrice: string }[] }[];
      expect(mirror[0]?.tpsl[0]?.triggerPrice).toBe('94944.56');
    });
  },
);

const REDIS_UP =
  DB_UP &&
  (await infraUp({
    tag: 'perp-tpsl-amendments',
    probe: async () => (await import('../apps/api/src/lib/redis')).redis.ping(),
    what: 'Redis',
    group: '在途委托改附带腿的审计用例',
  }));

describe.skipIf(!REDIS_UP)(
  'open order attached leg amend audit (amendPerpOrderTpsl)',
  () => {
    beforeAll(async () => {
      lib = {
        pos: await import('../apps/api/src/lib/perp-position-tpsl'),
        ord: await import('../apps/api/src/lib/perp-order-tpsl'),
        market: await import('../apps/api/src/lib/market'),
        crypto: await import('../apps/api/src/lib/crypto'),
        redis: await import('../apps/api/src/lib/redis'),
      };
      registerAdapter({ ...realBitget, createPrivateClient: () => fakeClient });
      await cleanup();
      await seed();
    });
    afterAll(async () => {
      registerAdapter(realBitget);
      await cleanup();
    });

    test('amending stop-loss: records one order_attached row (with the local parent order id), raw.tpsl still written back as a whole group', async () => {
      amendBehavior = 'ok';
      await clearAudit();
      await seedMarket();
      const r = await lib.ord.amendPerpOrderTpsl(USER, {
        exchange: 'bitget',
        symbol: SYMBOL,
        orderId: 'O390',
        stopLoss: {
          triggerPrice: '0.0760',
          source: 'mark',
          execution: 'limit',
          price: '0.0759',
        },
      });
      expect(r.ok).toBe(true);
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        target: 'order_attached',
        leg: 'stopLoss',
        exchange_order_id: 'O390',
        local_order_id: OPEN_ORDER,
        position_side: null,
        outcome: 'accepted',
        before: {
          triggerPrice: '0.07607',
          source: 'last',
          execution: 'limit',
          orderPrice: '0.07607',
        },
        after: {
          triggerPrice: '0.076',
          source: 'mark',
          execution: 'limit',
          orderPrice: '0.0759',
        },
      });
      const tpsl = (await rawTpslOf(OPEN_ORDER)) as { triggerPrice: string }[];
      expect(tpsl[0]?.triggerPrice).toBe('0.076');
    });

    test('deleting stop-loss: after is empty; a timeout likewise records ack_unknown', async () => {
      amendBehavior = 'timeout';
      await clearAudit();
      const r = await lib.ord.amendPerpOrderTpsl(USER, {
        exchange: 'bitget',
        symbol: SYMBOL,
        orderId: 'O390',
        stopLoss: { remove: true },
      });
      expect(r).toMatchObject({ ok: false, status: 502, ackUnknown: true });
      const rows = await auditRows();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.outcome).toBe('ack_unknown');
      expect(rows[0]?.before?.triggerPrice).toBe('0.076');
      expect(rows[0]?.after).toBeNull();
    });
  },
);
