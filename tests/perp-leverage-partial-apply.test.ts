import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import {
  getAdapter,
  type PrivateTradingClient,
  RequestTimeoutError,
  registerAdapter,
} from '../packages/exchange-adapters/src';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-leverage-partial-apply',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '多空分设杠杆部分生效的真库集成测试',
});

const USER = '00000000-0000-4000-8000-000000057201';
const ACC = '00000000-0000-4000-8000-000000057202';
const SYMBOL = 'LEVPARTIAL-USDT-PERP';

type Lib = {
  perpOrder: typeof import('../apps/api/src/lib/perp-order');
  market: typeof import('../apps/api/src/lib/market');
  crypto: typeof import('../apps/api/src/lib/crypto');
};
let lib: Lib;

const realBitget = getAdapter('bitget');

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

let calls: { posSide: string | undefined; leverage: number }[] = [];
let timeoutOn: 'long' | 'short' | undefined;

const fakeClient = {
  getLeverage: async () => ({ perSide: true, long: 5, short: 5 }),
  setLeverage: async (
    _ref: unknown,
    leverage: number,
    _marginMode: string,
    posSide?: 'long' | 'short',
  ) => {
    calls.push({ posSide, leverage });
    if (posSide === timeoutOn) {
      throw new RequestTimeoutError(
        'bitget',
        'probe: pre-write read hung: /api/v3/account/settings',
        8_000,
      );
    }
  },
  close: async () => {},
} as unknown as PrivateTradingClient;

async function cleanup(): Promise<void> {
  if (!db) return;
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
      privyDid: 'test:perp-leverage-partial-apply',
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
    `perp:inst:bitget${tag}:${SYMBOL}`,
    3_600_000,
    async () => ({
      lotSize: 1,
      minTradeSize: 1,
      tickSize: 0.01,
      maxLeverage: 50,
      inverse: false,
    }),
  );
}

const setLeverage = (long: number, short: number) =>
  lib.perpOrder.setPerpLeverage(USER, {
    exchange: 'bitget',
    symbol: SYMBOL,
    marginMode: 'isolated',
    long,
    short,
  });

describe.skipIf(!DB_UP)('per-side leverage partially applied (#572)', () => {
  beforeAll(async () => {
    lib = {
      perpOrder: await import('../apps/api/src/lib/perp-order'),
      market: await import('../apps/api/src/lib/market'),
      crypto: await import('../apps/api/src/lib/crypto'),
    };
    registerAdapter({ ...realBitget, createPrivateClient: () => fakeClient });
    await cleanup();
    await seed();
  });
  afterAll(async () => {
    registerAdapter(realBitget);
    await cleanup();
  });

  test('long written, short pre-read times out before writing → 422 leverage_partially_applied (not "upstream unavailable")', async () => {
    calls = [];
    timeoutOn = 'short';
    const r = await setLeverage(20, 10);
    expect(r).toEqual({
      ok: false,
      status: 422,
      error: 'leverage_partially_applied',
    });
    expect(calls).toEqual([
      { posSide: 'long', leverage: 20 },
      { posSide: 'short', leverage: 10 },
    ]);
  });

  test('the long call itself times out → nothing written, not partially_applied', async () => {
    calls = [];
    timeoutOn = 'long';
    const r = await setLeverage(20, 10);
    expect(r.ok).toBe(false);
    if (r.ok) throw new Error('unreachable');
    expect(r.error).not.toBe('leverage_partially_applied');
    expect(r.status).toBe(502);
    expect(calls).toEqual([{ posSide: 'long', leverage: 20 }]);
  });

  test('both sides succeed → ok', async () => {
    calls = [];
    timeoutOn = undefined;
    expect(await setLeverage(20, 10)).toEqual({ ok: true });
    expect(calls).toHaveLength(2);
  });
});
