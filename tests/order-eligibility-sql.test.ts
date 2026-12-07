import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import {
  contributesToPosition,
  contributesToPositionSql,
  isProtectable,
  protectableOrderSql,
} from '@hoko/tpsl-domain';
import { and, eq, sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { orderStatusEnum, orders } from '../packages/db/src/schema';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'order-eligibility-sql',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: 'protectableOrderSql 与 isProtectable 的真库对拍',
});

const USER = '00000000-0000-4000-8000-000000545101';
const ACC = '00000000-0000-4000-8000-000000545102';

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

const FILLS = ['0', '0.0', '0.4'] as const;
const cells: { id: string; status: string; filled: string }[] = [];

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await conn().execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:order-eligibility-sql',
      termsVersion: '2026-08-10',
    }),
  );
  await conn().execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id)
    values (${ACC}, ${USER}, 'okx', 'active', 'x', 'x', 'test')
  `);
  for (const status of orderStatusEnum.enumValues) {
    for (const filled of FILLS) {
      const id = crypto.randomUUID();
      cells.push({ id, status, filled });
      await conn().execute(sql`
        insert into hoko.orders
          (id, user_id, exchange_account_id, exchange, market_type, symbol,
           client_order_id, side, type, price, quantity, filled_quantity,
           status)
        values (${id}, ${USER}, ${ACC}, 'okx', 'option',
                'ELIG545-USD-261231-100000-C', ${`cl-${id}`}, 'buy', 'limit',
                '0.05', '1', ${filled}, ${status}::hoko.order_status)
      `);
    }
  }
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;

describe('protectableOrderSql ⇔ isProtectable (all statuses × filled size)', () => {
  t('逐格一致', async () => {
    const hit = new Set(
      (
        await conn()
          .select({ id: orders.id })
          .from(orders)
          .where(and(eq(orders.exchangeAccountId, ACC), protectableOrderSql()))
      ).map((r) => r.id),
    );
    const mismatches = cells
      .filter(
        (c) =>
          hit.has(c.id) !==
          isProtectable({ status: c.status, filledBaseQty: c.filled }),
      )
      .map((c) => `${c.status}/${c.filled}: sql=${hit.has(c.id)}`);
    expect(mismatches).toEqual([]);
    const pick = (status: string, filled: string) =>
      cells.find((c) => c.status === status && c.filled === filled)?.id ?? '';
    expect(hit.has(pick('canceled', '0.4'))).toBe(true);
    expect(hit.has(pick('expired', '0.4'))).toBe(true);
    expect(hit.has(pick('canceled', '0'))).toBe(false);
  });
});

describe('contributesToPositionSql ⇔ contributesToPosition (all statuses × filled size)', () => {
  t('逐格一致', async () => {
    const hit = new Set(
      (
        await conn()
          .select({ id: orders.id })
          .from(orders)
          .where(
            and(eq(orders.exchangeAccountId, ACC), contributesToPositionSql()),
          )
      ).map((r) => r.id),
    );
    const mismatches = cells
      .filter(
        (c) =>
          hit.has(c.id) !==
          contributesToPosition({ status: c.status, filledBaseQty: c.filled }),
      )
      .map((c) => `${c.status}/${c.filled}: sql=${hit.has(c.id)}`);
    expect(mismatches).toEqual([]);
    const pick = (status: string, filled: string) =>
      cells.find((c) => c.status === status && c.filled === filled)?.id ?? '';
    expect(hit.has(pick('canceled', '0.4'))).toBe(true);
    expect(hit.has(pick('expired', '0.4'))).toBe(true);
    expect(hit.has(pick('open', '0'))).toBe(false);
    expect(hit.has(pick('pending', '0.0'))).toBe(false);
  });
});
