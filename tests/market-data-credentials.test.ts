import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { putMarketDataCredentials } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'market-data-credentials',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '行情数据源 Key（#2282）真库集成测试',
});

const USER = '00000000-0000-4000-8000-000000002282';
const OTHER = '00000000-0000-4000-8000-000000012282';

type Lib = typeof import('../apps/api/src/lib/market-data/credentials');
let lib: Lib;

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  for (const user of [USER, OTHER]) {
    await db.execute(sql`delete from hoko.users where id = ${user}`);
  }
}

const alpacaKey = {
  keyId: 'PKTEST00002282ABCD',
  secretKey: 'sEcReT2282sEcReT2282',
};
const massiveKey = { apiKey: 'mAsSiVe2282KeyWXYZ' };
const alpaca = putMarketDataCredentials.parse({
  provider: 'alpaca',
  credentials: alpacaKey,
});
const massive = putMarketDataCredentials.parse({
  provider: 'massive',
  credentials: massiveKey,
});

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await conn().execute(
    testUsersInsert(
      { id: USER, privyDid: 'test:market-data-2282' },
      { id: OTHER, privyDid: 'test:market-data-2282-other' },
    ),
  );
  lib = await import('../apps/api/src/lib/market-data/credentials');
});

afterAll(async () => {
  await cleanup();
});

describe.skipIf(!DB_UP)('market-data credentials (#2282)', () => {
  test('nothing stored: both providers unconfigured, no routing', async () => {
    expect(await lib.readMarketDataSettings(USER)).toEqual({
      providers: [
        {
          provider: 'alpaca',
          configured: false,
          keyHint: null,
          verifiedAt: null,
        },
        {
          provider: 'massive',
          configured: false,
          keyHint: null,
          verifiedAt: null,
        },
      ],
      routing: {},
    });
    expect(await lib.loadMarketDataCredentials(USER, 'alpaca')).toBeNull();
  });

  test('save → settings show the hint only; load returns the plaintext', async () => {
    const at = new Date('2026-12-15T08:00:00.000Z');
    await lib.saveMarketDataCredentials(USER, alpaca, at);
    const settings = await lib.readMarketDataSettings(USER);
    expect(settings.providers[0]).toEqual({
      provider: 'alpaca',
      configured: true,
      keyHint: 'ABCD',
      verifiedAt: at.toISOString(),
    });
    const text = JSON.stringify(settings);
    expect(text).not.toContain(alpacaKey.keyId);
    expect(text).not.toContain('sEcReT2282');

    expect(await lib.loadMarketDataCredentials(USER, 'alpaca')).toEqual(
      alpacaKey,
    );
    const [row] = await conn().execute<{ c: string }>(
      sql`select credentials_ciphertext as c from hoko.market_data_credentials
           where user_id = ${USER} and provider = 'alpaca'`,
    );
    expect(row?.c).not.toContain('sEcReT2282');
  });

  test('saving again replaces the key in the same row', async () => {
    const before = await conn().execute<{ id: string }>(
      sql`select id from hoko.market_data_credentials
           where user_id = ${USER} and provider = 'alpaca'`,
    );
    const nextKey = {
      keyId: 'PKTEST00002282EFGH',
      secretKey: 'another2282secret',
    };
    await lib.saveMarketDataCredentials(
      USER,
      putMarketDataCredentials.parse({
        provider: 'alpaca',
        credentials: nextKey,
      }),
    );
    const after = await conn().execute<{ id: string }>(
      sql`select id from hoko.market_data_credentials
           where user_id = ${USER} and provider = 'alpaca'`,
    );
    expect(after.map((r) => r.id)).toEqual(before.map((r) => r.id));
    expect(await lib.loadMarketDataCredentials(USER, 'alpaca')).toEqual(
      nextKey,
    );
    expect((await lib.readMarketDataSettings(USER)).providers[0]?.keyHint).toBe(
      'EFGH',
    );
  });

  test('concurrent first saves: one row, and it decrypts', async () => {
    await Promise.all([
      lib.saveMarketDataCredentials(OTHER, massive),
      lib.saveMarketDataCredentials(OTHER, massive),
      lib.saveMarketDataCredentials(OTHER, massive),
    ]);
    const rows = await conn().execute<{ n: number }>(
      sql`select count(*)::int as n from hoko.market_data_credentials
           where user_id = ${OTHER} and provider = 'massive'`,
    );
    expect(rows[0]?.n).toBe(1);
    expect(await lib.loadMarketDataCredentials(OTHER, 'massive')).toEqual(
      massiveKey,
    );
  });

  test("a user never reads another's key", async () => {
    expect(await lib.loadMarketDataCredentials(USER, 'massive')).toBeNull();
    expect(
      (await lib.readMarketDataSettings(USER)).providers[1]?.configured,
    ).toBe(false);
  });

  test('ciphertext moved to another user does not decrypt', async () => {
    await conn().execute(
      sql`insert into hoko.market_data_credentials
            (id, user_id, provider, credentials_ciphertext, dek_ciphertext,
             kms_key_id, key_hint, verified_at)
          select gen_random_uuid(), ${USER}, provider, credentials_ciphertext,
                 dek_ciphertext, kms_key_id, key_hint, verified_at
            from hoko.market_data_credentials
           where user_id = ${OTHER} and provider = 'massive'`,
    );
    await expect(
      lib.loadMarketDataCredentials(USER, 'massive'),
    ).rejects.toThrow();
    expect(await lib.deleteMarketDataCredentials(USER, 'massive')).toBe(true);
  });

  test('routing: saved, read back, replaced; delete clears only the key', async () => {
    await lib.saveMarketDataRouting(USER, { stock: 'massive' });
    expect((await lib.readMarketDataSettings(USER)).routing).toEqual({
      stock: 'massive',
    });
    await lib.saveMarketDataRouting(USER, { etf: 'alpaca' });
    expect((await lib.readMarketDataSettings(USER)).routing).toEqual({
      etf: 'alpaca',
    });

    expect(await lib.deleteMarketDataCredentials(USER, 'alpaca')).toBe(true);
    expect(await lib.deleteMarketDataCredentials(USER, 'alpaca')).toBe(false);
    const after = await lib.readMarketDataSettings(USER);
    expect(after.providers[0]?.configured).toBe(false);
    expect(after.routing).toEqual({ etf: 'alpaca' });
  });

  test('a stored routing that no longer validates reads as none', async () => {
    await conn().execute(
      sql`update hoko.market_data_settings
             set routing = '{"forex":"alpaca"}'::jsonb
           where user_id = ${USER}`,
    );
    expect((await lib.readMarketDataSettings(USER)).routing).toEqual({});
  });
});
