import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import {
  getAdapter,
  type PrivateTradingClient,
  registerAdapter,
} from '../packages/exchange-adapters/src';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-close-mirror-watermark',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '平仓 / 反手镜像水位取点的真库用例',
});

const USER = '00000000-0000-4000-8000-000000054701';
const ACC = '00000000-0000-4000-8000-000000054702';
const SYM = 'WMARK547-USDT-PERP';
const MARK = '100';

type Lib = {
  order: typeof import('../apps/api/src/lib/perp-order');
  wm: typeof import('../apps/api/src/lib/snapshot-watermark');
  market: typeof import('../apps/api/src/lib/market');
  crypto: typeof import('../apps/api/src/lib/crypto');
};
let lib: Lib;

const realBitget = getAdapter('bitget');
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function conn(): NonNullable<typeof db> {
  if (!db) throw new Error('db unavailable');
  return db;
}

let placed: { reduceOnly: boolean; markedBefore: boolean }[] = [];
let since = 0;
let heldQty = '10';

const fakeClient = new Proxy(
  {
    getPositions: async () =>
      Number(heldQty) > 0
        ? [
            {
              ref: { exchange: 'bitget', marketType: 'perp', symbol: SYM },
              side: 'long',
              quantity: heldQty,
              entryPrice: MARK,
              markPrice: MARK,
              unrealizedPnl: '0',
              marginMode: 'cross',
              ts: Date.now(),
            },
          ]
        : [],
    placeOrder: async (o: { reduceOnly?: boolean }) => {
      placed.push({
        reduceOnly: o.reduceOnly === true,
        markedBefore: lib.wm.patchedSince('positions', ACC, since),
      });
      await sleep(3);
      since = Date.now();
      await sleep(3);
      return { orderId: `WM547-${placed.length}`, status: 'open' };
    },
    getOrder: async (_ref: unknown, orderId: string) => ({
      orderId,
      status: 'filled',
      filledQuantity: heldQty,
      avgFillPrice: MARK,
      updatedTs: Date.now(),
    }),
    getOpenOrders: async () => [],
    close: async () => {},
  },
  {
    get(target, prop) {
      if (prop in target) return target[prop as keyof typeof target];
      if (prop === 'then') return undefined;
      return () => {
        throw new Error(`fake client: unexpected call ${String(prop)}`);
      };
    },
  },
) as unknown as PrivateTradingClient;

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  for (let i = 0; ; i++) {
    await db.execute(
      sql`delete from hoko.notifications where user_id = ${USER}`,
    );
    try {
      await db.execute(sql`delete from hoko.users where id = ${USER}`);
      return;
    } catch (e) {
      if (i >= 20) throw e;
      await sleep(100);
    }
  }
}

async function seed(): Promise<void> {
  const enc = lib.crypto.encryptCredentials(
    { apiKey: 'test', apiSecret: 'test', passphrase: 'test' },
    { userId: USER, exchange: 'bitget', accountId: ACC },
  );
  await conn().execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:perp-close-mirror-watermark',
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
  const tag = lib.market.marketEnvTag('bitget', true);
  await lib.market.cached(
    `perp:inst:bitget${tag}:${SYM}`,
    3_600_000,
    async () => ({
      lotSize: 1,
      minTradeSize: 1,
      tickSize: 0.01,
      maxLeverage: 50,
      inverse: false,
    }),
  );
  await lib.market.cached(
    `perp:mark:bitget${tag}:${SYM}`,
    3_600_000,
    async () => ({ last: MARK, markPrice: MARK, indexPrice: MARK }),
  );
}

async function arm(): Promise<void> {
  await conn().execute(sql`delete from hoko.orders where user_id = ${USER}`);
  lib.wm.resetMirrorWatermark(ACC);
  placed = [];
  heldQty = '10';
  since = Date.now() - 1;
}

describe.skipIf(!DB_UP)(
  'close / reverse: mirror watermark taken before sending the order (#522)',
  () => {
    beforeAll(async () => {
      lib = {
        order: await import('../apps/api/src/lib/perp-order'),
        wm: await import('../apps/api/src/lib/snapshot-watermark'),
        market: await import('../apps/api/src/lib/market'),
        crypto: await import('../apps/api/src/lib/crypto'),
      };
      registerAdapter({ ...realBitget, createPrivateClient: () => fakeClient });
      await cleanup();
      await seed();
    });
    afterAll(async () => {
      registerAdapter(realBitget);
      if (lib) lib.wm.resetMirrorWatermark(ACC);
      await cleanup();
    });

    test.each(['limit', 'market'] as const)(
      'close (%s): the watermark is raised at send time and not raised again after closing',
      async (execution) => {
        await arm();
        const r = await lib.order.closePerpPosition(USER, {
          exchange: 'bitget',
          symbol: SYM,
          positionSide: 'long',
          execution,
          ...(execution === 'limit' ? { price: '101' } : {}),
        });
        expect(r).toMatchObject({ ok: true });
        expect(placed).toEqual([{ reduceOnly: true, markedBefore: true }]);
        expect(lib.wm.patchedSince('positions', ACC, since)).toBe(false);
      },
    );

    test('reverse: the close leg and the open leg each raise the watermark before sending; no extra raise at the end', async () => {
      await arm();
      const r = await lib.order.reversePerpPosition(USER, {
        exchange: 'bitget',
        symbol: SYM,
        positionSide: 'long',
      });
      expect(r).toMatchObject({ ok: true, result: { open: {} } });
      expect(placed).toEqual([
        { reduceOnly: true, markedBefore: true },
        { reduceOnly: false, markedBefore: true },
      ]);
      expect(lib.wm.patchedSince('positions', ACC, since)).toBe(false);
    });
  },
);
