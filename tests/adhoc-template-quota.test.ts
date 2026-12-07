import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import {
  adhocQuotaExhausted,
  MAX_ADHOC_TEMPLATES_PER_24H,
  recentAdhocCountQuery,
} from '../apps/api/src/lib/adhoc-template-quota';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'adhoc-template-quota',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '一次性策略配额的真库测试',
});

const USER = '00000000-0000-4000-8000-0000000004a1';
const OTHER = '00000000-0000-4000-8000-0000000004a2';

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.tpsl_templates where user_id in (${USER}::uuid, ${OTHER}::uuid)`,
  );
  await db.execute(
    sql`delete from hoko.users where id in (${USER}::uuid, ${OTHER}::uuid)`,
  );
}

async function insertRows(opts: {
  user: string;
  n: number;
  adhoc: boolean;
  createdAgo?: string;
  deleted?: boolean;
}): Promise<void> {
  if (!db) return;
  const ago = opts.createdAgo ?? '0 seconds';
  await db.execute(sql`
    insert into hoko.tpsl_templates
      (user_id, name, scope, mode, adhoc, created_at, deleted_at)
    select ${opts.user}::uuid, 'test-adhoc-quota', 'perp', 'all', ${opts.adhoc},
           now() - ${ago}::interval,
           ${opts.deleted ? sql`now()` : sql`null`}
      from generate_series(1, ${opts.n})`);
}

async function exhausted(limit: number): Promise<boolean> {
  if (!db) throw new Error('unreachable');
  return db.transaction((tx) => adhocQuotaExhausted(tx, USER, limit));
}

beforeAll(async () => {
  if (!DB_UP || !db) return;
  await cleanup();
  await db.execute(
    testUsersInsert(
      { id: USER, privyDid: 'test:adhoc-quota' },
      { id: OTHER, privyDid: 'test:adhoc-quota-other' },
    ),
  );
});

afterAll(async () => {
  await cleanup();
});

describe('ad-hoc strategy quota basis', () => {
  test('the cap is far above normal manual order volume', () => {
    expect(MAX_ADHOC_TEMPLATES_PER_24H).toBeGreaterThanOrEqual(100);
  });
});

describe.skipIf(!DB_UP)('ad-hoc strategy 24h quota (real DB)', () => {
  test('counts only rows owned by the user, adhoc, within 24h, not soft-deleted', async () => {
    await insertRows({ user: USER, n: 5, adhoc: false });
    await insertRows({ user: OTHER, n: 5, adhoc: true });
    await insertRows({ user: USER, n: 5, adhoc: true, createdAgo: '25 hours' });
    await insertRows({ user: USER, n: 5, adhoc: true, deleted: true });
    expect(await exhausted(1)).toBe(false);

    await insertRows({ user: USER, n: 2, adhoc: true, createdAgo: '23 hours' });
    await insertRows({ user: USER, n: 1, adhoc: true });
    expect(await exhausted(4)).toBe(false);
    expect(await exhausted(3)).toBe(true);
  }, 20_000);

  test('the count query uses tpsl_templates_user_adhoc_created_idx', async () => {
    if (!db) throw new Error('unreachable');
    const plan = await db.transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const q = recentAdhocCountQuery(tx, USER).toSQL();
      let text = q.sql;
      q.params.forEach((p, i) => {
        const lit = typeof p === 'boolean' ? String(p) : `'${String(p)}'`;
        text = text.replace(new RegExp(`\\$${i + 1}(?!\\d)`), lit);
      });
      const rows = await tx.execute(sql.raw(`explain ${text}`));
      return (rows as unknown as Record<string, string>[])
        .map((r) => r['QUERY PLAN'])
        .join('\n');
    });
    expect(plan).toContain('tpsl_templates_user_adhoc_created_idx');
  }, 20_000);
});
