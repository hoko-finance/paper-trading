import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-positions-order',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '仓位行序的真库回归',
});

const USER = '00000000-0000-4000-8000-0000000000d1';
const ACC_A = '00000000-0000-4000-8000-0000000000d2';
const ACC_B = '00000000-0000-4000-8000-0000000000d3';

type PerpActivity = typeof import('../apps/api/src/lib/perp-activity');
let lib: PerpActivity;

function snapshot(symbol: string, side: 'long' | 'short', mode: string) {
  return {
    ref: { exchange: 'okx', marketType: 'perp', symbol },
    side,
    quantity: '1',
    entryPrice: '100',
    markPrice: '100',
    marginMode: mode,
    leverage: 3,
  };
}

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

const EXPECTED = [
  ['BTC-USDT-PERP', 'long', 'cross', ACC_A],
  ['BTC-USDT-PERP', 'long', 'cross', ACC_B],
  ['BTC-USDT-PERP', 'long', 'isolated', ACC_A],
  ['BTC-USDT-PERP', 'short', 'cross', ACC_A],
  ['ETH-USDT-PERP', 'long', 'cross', ACC_A],
  ['ZRO-USDT-PERP', 'long', 'cross', ACC_A],
] as const;

async function seed(): Promise<void> {
  if (!db) return;
  await db.execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:perp-positions-order',
      termsVersion: '2026-08-10',
    }),
  );
  for (const [acc, exch] of [
    [ACC_A, 'okx'],
    [ACC_B, 'bitget'],
  ] as const) {
    await db.execute(sql`
      insert into hoko.exchange_accounts
        (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
         kms_key_id, perps_synced_at, options_synced_at)
      values (${acc}, ${USER}, ${exch}, 'active', 'x', 'x', 'test', now(), now())
    `);
  }
  for (const [symbol, side, mode, acc] of [...EXPECTED].reverse()) {
    await db.execute(sql`
      insert into hoko.perp_positions
        (user_id, exchange_account_id, exchange, symbol, side, margin_mode,
         data, synced_at)
      values (${USER}, ${acc}, ${acc === ACC_A ? 'okx' : 'bitget'},
              ${symbol}, ${sql.raw(`'${side}'`)}, ${sql.raw(`'${mode}'`)},
              ${JSON.stringify(snapshot(symbol, side, mode))}::jsonb, now())
    `);
  }
}

describe.skipIf(!DB_UP)(
  'position row order (snapshots are rebuilt each round; without sorting it is heap order)',
  () => {
    beforeAll(async () => {
      await cleanup();
      await seed();
      lib = await import('../apps/api/src/lib/perp-activity');
    });
    afterAll(cleanup);

    test('returned by contract → side → margin mode → account, regardless of insertion order', async () => {
      const { positions } = await lib.listLocalPerpPositions(USER);
      expect(
        positions.map((p) => [p.ref.symbol, p.side, p.marginMode]),
      ).toEqual(EXPECTED.map(([s, side, mode]) => [s, side, mode]));
    });

    test('row order unchanged after delete and reinsert (the sync rebuild step)', async () => {
      if (!db) return;
      const before = (await lib.listLocalPerpPositions(USER)).positions.map(
        (p) => `${p.ref.symbol}|${p.side}|${p.marginMode}`,
      );
      const rows = await db.execute(
        sql`select symbol, side, margin_mode, exchange
            from hoko.perp_positions
           where exchange_account_id = ${ACC_A}`,
      );
      await db.execute(
        sql`delete from hoko.perp_positions where exchange_account_id = ${ACC_A}`,
      );
      for (const r of rows as unknown as {
        symbol: string;
        side: 'long' | 'short';
        margin_mode: string;
        exchange: string;
      }[]) {
        await db.execute(sql`
        insert into hoko.perp_positions
          (user_id, exchange_account_id, exchange, symbol, side, margin_mode,
           data, synced_at)
        values (${USER}, ${ACC_A}, ${sql.raw(`'${r.exchange}'`)},
                ${r.symbol}, ${sql.raw(`'${r.side}'`)},
                ${sql.raw(`'${r.margin_mode}'`)},
                ${JSON.stringify(snapshot(r.symbol, r.side, r.margin_mode))}::jsonb,
                now())
      `);
      }
      const after = (await lib.listLocalPerpPositions(USER)).positions.map(
        (p) => `${p.ref.symbol}|${p.side}|${p.marginMode}`,
      );
      expect(after).toEqual(before);
    });
  },
);
