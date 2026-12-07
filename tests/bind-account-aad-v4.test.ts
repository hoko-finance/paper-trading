import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'bind-account-aad-v4',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '绑定写入 AAD v4 的真库集成测试',
});

const USER = '00000000-0000-4000-8000-0000000828a1';
const ACC_EXISTING = '00000000-0000-4000-8000-0000000828a2';

const creds = {
  exchange: 'okx' as const,
  apiKey: 'test-828-key',
  apiSecret: 'test-828-secret',
  passphrase: 'Test-828!',
  simulated: true,
};

const values = {
  label: null,
  simulated: true,
  exchangeAccountRef: 'uid-828',
  apiKeyMasked: 'test-*****',
  status: 'active' as const,
};

type Lib = {
  write: typeof import('../apps/api/src/lib/account-row-write');
  crypto: typeof import('../apps/api/src/lib/crypto');
  db: typeof import('../apps/api/src/lib/db');
};
let lib: Lib;

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

async function readRow(id: string) {
  const rows = await lib.db.db.query.exchangeAccounts.findMany({
    where: (t, { eq }) => eq(t.id, id),
  });
  const [row] = rows;
  if (!row) throw new Error(`row ${id} missing`);
  return row;
}

async function write(
  target: { id: string } | undefined,
  credentials: typeof creds = creds,
) {
  const rows = await lib.db.db.transaction((tx) =>
    lib.write.writeBoundAccount(tx, {
      target,
      userId: USER,
      exchange: 'okx',
      credentials,
      values,
    }),
  );
  const [row] = rows;
  if (!row) throw new Error('writeBoundAccount returned no row');
  return row;
}

function expectV4For(
  row: Awaited<ReturnType<typeof readRow>>,
  expected: typeof creds = creds,
) {
  const warn = console.warn;
  const warned: string[] = [];
  console.warn = (m: string) => warned.push(m);
  try {
    expect(lib.crypto.decryptCredentials<typeof creds>(row)).toEqual(expected);
  } finally {
    console.warn = warn;
  }
  expect(warned.filter((m) => m.includes('旧版 AAD'))).toEqual([]);
  expect(() =>
    lib.crypto.decryptCredentials({ ...row, id: crypto.randomUUID() }),
  ).toThrow();
}

describe.skipIf(!DB_UP)(
  'binding write: the ciphertext is bound to the id of the row finally stored (#828)',
  () => {
    beforeAll(async () => {
      lib = {
        write: await import('../apps/api/src/lib/account-row-write'),
        crypto: await import('../apps/api/src/lib/crypto'),
        db: await import('../apps/api/src/lib/db'),
      };
      await cleanup();
      await conn().execute(
        testUsersInsert({
          id: USER,
          privyDid: 'test:bind-account-aad-v4',
          termsVersion: '2026-08-10',
        }),
      );
    });
    afterAll(cleanup);

    test('new insert: the id of the stored row is the id used for encryption', async () => {
      const row = await write(undefined);
      expectV4For(await readRow(row.id));
      await conn().execute(
        sql`delete from hoko.exchange_accounts where id = ${row.id}`,
      );
    });

    test('overwriting an existing row (including reviving an unbound row): reseals with the id of that row', async () => {
      await conn().execute(sql`
      insert into hoko.exchange_accounts
        (id, user_id, exchange, status, simulated, credentials_ciphertext,
         dek_ciphertext, kms_key_id, exchange_account_ref)
      values (${ACC_EXISTING}, ${USER}, 'okx', 'unbound', true, '', '', 'local-dev',
              'uid-828')
    `);
      const row = await write({ id: ACC_EXISTING });
      expect(row.id).toBe(ACC_EXISTING);
      const stored = await readRow(ACC_EXISTING);
      expect(stored.status).toBe('active');
      expectV4For(stored);
    });

    test('concurrent unique-index collision: lands on the existing row, ciphertext resealed with the id of that row', async () => {
      const next = { ...creds, apiKey: 'test-828-key-2' };
      const row = await write(undefined, next);
      expect(row.id).toBe(ACC_EXISTING);
      const all = await conn().execute(
        sql`select id from hoko.exchange_accounts where user_id = ${USER}`,
      );
      expect(all).toHaveLength(1);
      expectV4For(await readRow(ACC_EXISTING), next);
    });
  },
);
