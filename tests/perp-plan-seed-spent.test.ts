import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-plan-seed-spent',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '计划委托播种与差集的真库守卫',
});

const USER = '00000000-0000-4000-8000-00000000ac01';
const ACC = '00000000-0000-4000-8000-00000000ac02';

async function loadLib<T>(path: string, name: string): Promise<T | undefined> {
  try {
    return (await import(path)) as T;
  } catch (e) {
    console.warn(
      `[perp-plan-seed-spent] ${name} 加载失败（多半是没配 DATABASE_URL），真库用例跳过：`,
      e,
    );
    return undefined;
  }
}

type PlanLib = typeof import('../apps/api/src/lib/perp-plan');
type ActivityLib = typeof import('../apps/api/src/lib/perp-activity');
const planLib = await loadLib<PlanLib>(
  '../apps/api/src/lib/perp-plan',
  'perp-plan',
);
const activityLib = await loadLib<ActivityLib>(
  '../apps/api/src/lib/perp-activity',
  'perp-activity',
);

function plan(): PlanLib {
  if (!planLib) throw new Error('perp-plan unavailable');
  return planLib;
}

function activity(): ActivityLib {
  if (!activityLib) throw new Error('perp-activity unavailable');
  return activityLib;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.perp_plan_orders where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

const account = { id: ACC, userId: USER, exchange: 'bitget' as const };
const result = {
  planOrderId: 'ex-plan-seeded',
  clientOrderId: 'hk-plan-seeded',
  exchange: 'bitget' as const,
  symbol: 'BTC-USDT-PERP',
  side: 'buy' as const,
  quantity: '0.01',
  triggerPrice: '90000',
  triggerSource: 'last' as const,
  execution: 'market' as const,
  reduceOnly: false,
  marginMode: 'cross' as const,
  simulated: true,
};
const intent = {
  symbol: 'BTC-USDT-PERP',
  side: 'buy' as const,
  quantity: '0.01',
  triggerPrice: '90000',
  triggerSource: 'last' as const,
  execution: 'market' as const,
  reduceOnly: false,
  marginMode: 'cross' as const,
  triggerDirection: 'fallsTo' as const,
};

describe.skipIf(!DB_UP)(
  'seeded rows enter the "just disappeared this round" diff (real DB)',
  () => {
    beforeAll(async () => {
      if (!db) return;
      await cleanup();
      await db.execute(
        testUsersInsert({
          id: USER,
          privyDid: 'test:plan-seed-spent',
          termsVersion: '2026-08-10',
        }),
      );
      await db.execute(sql`
      insert into hoko.exchange_accounts
        (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
         kms_key_id)
      values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test')
    `);
    });
    afterAll(cleanup);

    test('triggered before any sync round saw it after placement: the seeded row makes it appear in the diff', async () => {
      expect([
        ...(await activity().spentPlanOrderIdsFor(ACC, new Set())),
      ]).toEqual([]);

      await plan().seedPlanSnapshot(account, result, intent);

      expect([
        ...(await activity().spentPlanOrderIdsFor(ACC, new Set())),
      ]).toEqual(['ex-plan-seeded']);
    });

    test('still resting (present in the open list) is not consumed', async () => {
      const spent = await activity().spentPlanOrderIdsFor(
        ACC,
        new Set(['ex-plan-seeded']),
      );
      expect(spent.size).toBe(0);
    });

    test('sync wrote the same row first: seeding again neither throws nor duplicates', async () => {
      await plan().seedPlanSnapshot(account, result, intent);
      const spent = await activity().spentPlanOrderIdsFor(ACC, new Set());
      expect([...spent]).toEqual(['ex-plan-seeded']);
    });
  },
);

function functionBody(file: string, signature: string): string {
  const src = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const start = src.indexOf(signature);
  if (start < 0) throw new Error(`${signature} not found in ${file}`);
  const rest = src.slice(start + signature.length);
  const next = rest.search(/\n(?:export )?(?:async )?function /);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('order of seeding vs the diff (source check, #226)', () => {
  test('doSync: the diff is read before rebuilding the mirror (delete then insert) and handed to claim', () => {
    const body = functionBody(
      'apps/api/src/lib/perp-activity.ts',
      'async function doSync(',
    );
    const read = body.indexOf('await spentPlanOrderIdsFor(');
    const rebuild = body.indexOf('.delete(perpPlanOrders)');
    expect(read).toBeGreaterThan(-1);
    expect(rebuild).toBeGreaterThan(-1);
    expect(read).toBeLessThan(rebuild);
    expect(body).toContain('spentPlanOrderIds } : {}');
  });

  test('placePerpPlanOrder: always seeds after persisting placed and before returning', () => {
    const body = functionBody(
      'apps/api/src/lib/perp-plan.ts',
      'export async function placePerpPlanOrder(',
    );
    const placed = body.indexOf("await settleLedger(ledgerId, 'placed'");
    const seed = body.indexOf('await seedPlanSnapshot(');
    const ret = body.indexOf('return { ok: true, result }');
    expect(placed).toBeGreaterThan(-1);
    expect(seed).toBeGreaterThan(placed);
    expect(ret).toBeGreaterThan(seed);
  });
});
