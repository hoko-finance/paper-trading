import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { putMarketDataCredentials } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'market-data-service-cache',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '行情数据源缓存命中不取 Key（PR #2301 review）真库集成测试',
});

const USER = '00000000-0000-4000-8000-000000022301';

type Credentials = typeof import('../apps/api/src/lib/market-data/credentials');
type Service = typeof import('../apps/api/src/lib/market-data/service');
let credentials: Credentials;
let service: Service;

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

const realFetch = globalThis.fetch;
let vendorCalls = 0;

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await conn().execute(
    testUsersInsert({ id: USER, privyDid: 'test:market-data-cache-2301' }),
  );
  credentials = await import('../apps/api/src/lib/market-data/credentials');
  service = await import('../apps/api/src/lib/market-data/service');
  await credentials.saveMarketDataCredentials(
    USER,
    putMarketDataCredentials.parse({
      provider: 'alpaca',
      credentials: { keyId: 'PKTEST00022301ABCD', secretKey: 'sEcReT22301' },
    }),
  );
  globalThis.fetch = Object.assign(
    async () => {
      vendorCalls += 1;
      return new Response(
        JSON.stringify({
          bars: [
            { t: '2026-12-14T05:00:00Z', o: 1, h: 2, l: 0.5, c: 1.5, v: 10 },
          ],
        }),
        { status: 200 },
      );
    },
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  await cleanup();
});

const REQ = { ticker: 'AAPL', interval: '1D', limit: 2 } as const;

describe.skipIf(!DB_UP)('market-data cache and the stored key', () => {
  test('a cache hit is served without loading the key', async () => {
    const first = await service.bars(USER, 'stock', REQ);
    expect(first).toHaveLength(1);
    expect(vendorCalls).toBe(1);

    await conn().execute(
      sql`update hoko.market_data_credentials
             set credentials_ciphertext = 'broken'
           where user_id = ${USER} and provider = 'alpaca'`,
    );
    expect(await service.bars(USER, 'stock', REQ)).toEqual(first);
    expect(vendorCalls).toBe(1);
  });

  test('a deleted key stops the cached page being served', async () => {
    await credentials.deleteMarketDataCredentials(USER, 'alpaca');
    await expect(service.bars(USER, 'stock', REQ)).rejects.toMatchObject({
      failure: 'no_source',
    });
  });
});
