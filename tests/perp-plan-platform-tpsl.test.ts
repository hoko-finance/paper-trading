import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { API_LIB_DIR, functionBody } from './helpers/source-scan';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-plan-platform-tpsl',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '计划委托平台腿的真库集成测试',
});

const USER = '00000000-0000-4000-8000-0000000000f1';
const ACC = '00000000-0000-4000-8000-0000000000f2';
const CHILD = '00000000-0000-4000-8000-0000000000f3';

type PlanLib = typeof import('../apps/api/src/lib/perp-plan');
type CondLib = typeof import('../apps/api/src/lib/conditional-orders');
let plan: PlanLib;
let cond: CondLib;

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.conditional_orders where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.perp_plan_order_requests where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

async function seed(): Promise<void> {
  if (!db) return;
  await db.execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:plan-platform-tpsl',
      termsVersion: '2026-08-10',
    }),
  );
  await db.execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id)
    values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test')
  `);
  await db.execute(sql`
    insert into hoko.orders
      (id, user_id, exchange_account_id, exchange, market_type, symbol,
       exchange_order_id, client_order_id, side, type, quantity,
       filled_quantity, status)
    values (${CHILD}, ${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP',
            'ex-child', 'x:child', 'sell', 'market', '0.001', '0.001',
            'filled'::hoko.order_status)
  `);
}

async function seedLedger(id: string, clid: string): Promise<void> {
  await conn().execute(sql`
    insert into hoko.perp_plan_order_requests
      (id, user_id, exchange_account_id, exchange, symbol, client_order_id,
       request_digest, status, plan_order_id)
    values (${id}, ${USER}, ${ACC}, 'bitget', 'BTC-USDT-PERP', ${clid},
            'digest', 'placed', ${`ex-${clid}`})
  `);
}

const spec = (kind: 'tp' | 'sl') => ({
  kind,
  marketType: 'perp' as const,
  anchorPremium: '100000',
  positionSide: 'long' as const,
  marginMode: 'cross' as const,
  ratioPct: '100',
  execution: 'market' as const,
  trigger: {
    source: 'mark' as const,
    price: kind === 'tp' ? '110000' : '97000',
    direction: kind === 'tp' ? ('risesTo' as const) : ('fallsTo' as const),
  },
});

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await seed();
  plan = await import('../apps/api/src/lib/perp-plan');
  cond = await import('../apps/api/src/lib/conditional-orders');
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;

function legArgs(ledgerId: string) {
  return {
    userId: USER,
    account: {
      id: ACC,
      userId: USER,
      simulated: true,
    } as Parameters<CondLib['insertTpslLegs']>[1]['account'],
    ref: {
      exchange: 'bitget' as const,
      marketType: 'perp' as const,
      symbol: 'BTC-USDT-PERP',
    },
    orderId: ledgerId,
    planRequestId: ledgerId,
    template: { breakevenAfterTp: false },
    deferred: [],
    anchorPremium: '100000',
  };
}

describe('persisted shape of platform legs', () => {
  const LEDGER = '00000000-0000-4000-8000-0000000000fa';

  t(
    'source_order_id 留空、plan_request_id 与 group_id 指向台账行',
    async () => {
      await seedLedger(LEDGER, 'hkplanA');
      const created = await cond.insertTpslLegs(conn(), legArgs(LEDGER), [
        spec('tp'),
        spec('sl'),
      ] as never);
      expect(created).toHaveLength(2);

      const rows = (await conn().execute(sql`
      select kind, status, source_order_id, plan_request_id, group_id, revision
        from hoko.conditional_orders where plan_request_id = ${LEDGER}
       order by kind
    `)) as unknown as Record<string, unknown>[];
      expect(rows).toHaveLength(2);
      for (const r of rows) {
        expect(r.source_order_id).toBeNull();
        expect(r.plan_request_id).toBe(LEDGER);
        expect(r.group_id).toBe(LEDGER);
        expect(r.status).toBe('pending');
        expect(r.revision).toBe(0);
      }
      expect([...rows.map((r) => String(r.kind))].sort()).toEqual(['sl', 'tp']);
    },
  );

  t('腿落在载体互斥闸门认得出的形状里（含 spec.positionSide）', async () => {
    const rows = (await conn().execute(sql`
      select spec->>'positionSide' as position_side, market_type
        from hoko.conditional_orders where plan_request_id = ${LEDGER}
    `)) as unknown as Record<string, unknown>[];
    for (const r of rows) {
      expect(r.position_side).toBe('long');
      expect(r.market_type).toBe('perp');
    }
  });
});

describe('legs and the ledger placeholder in the same transaction', () => {
  const LEDGER = '00000000-0000-4000-8000-0000000000fb';

  t('腿插失败 → 台账占位行一起回滚，不留「有台账没腿」的单', async () => {
    await seedLedger('00000000-0000-4000-8000-0000000000fc', 'hkplanClash');
    const [clash] = (await conn().execute(sql`
      insert into hoko.conditional_orders
        (user_id, exchange_account_id, exchange, market_type, symbol, kind,
         status, client_order_id, spec, plan_request_id, group_id)
      values (${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP', 'sl',
              'pending', 'hkclash1', ${JSON.stringify(spec('sl'))}::jsonb,
              '00000000-0000-4000-8000-0000000000fc',
              '00000000-0000-4000-8000-0000000000fc')
      returning client_order_id
    `)) as unknown as { client_order_id: string }[];
    expect(clash?.client_order_id).toBe('hkclash1');

    await expect(
      conn().transaction(async (tx) => {
        await tx.execute(sql`
          insert into hoko.perp_plan_order_requests
            (id, user_id, exchange_account_id, exchange, symbol,
             client_order_id, request_digest, status)
          values (${LEDGER}, ${USER}, ${ACC}, 'bitget', 'BTC-USDT-PERP',
                  'hkplanTx', 'digest', 'pending')
        `);
        await tx.execute(sql`
          insert into hoko.conditional_orders
            (user_id, exchange_account_id, exchange, market_type, symbol, kind,
             status, client_order_id, spec, plan_request_id, group_id)
          values (${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP', 'tp',
                  'pending', 'hkclash1', ${JSON.stringify(spec('tp'))}::jsonb,
                  ${LEDGER}, ${LEDGER})
        `);
      }),
    ).rejects.toThrow();

    const ledgerRows = (await conn().execute(
      sql`select count(*)::int as n from hoko.perp_plan_order_requests where id = ${LEDGER}`,
    )) as unknown as { n: number }[];
    expect(ledgerRows[0]?.n).toBe(0);
  });

  t('insertTpslLegs 用的是传进来的事务句柄，不是全局 db', async () => {
    await expect(
      conn().transaction(async (tx) => {
        await tx.execute(sql`
          insert into hoko.perp_plan_order_requests
            (id, user_id, exchange_account_id, exchange, symbol,
             client_order_id, request_digest, status)
          values (${LEDGER}, ${USER}, ${ACC}, 'bitget', 'BTC-USDT-PERP',
                  'hkplanTx2', 'digest', 'pending')
        `);
        await cond.insertTpslLegs(tx, legArgs(LEDGER), [spec('tp')] as never);
        throw new Error('rollback');
      }),
    ).rejects.toThrow('rollback');

    const legRows = (await conn().execute(
      sql`select count(*)::int as n from hoko.conditional_orders where plan_request_id = ${LEDGER}`,
    )) as unknown as { n: number }[];
    expect(legRows[0]?.n).toBe(0);
  });
});

describe('scope of the cancel cascade', () => {
  const LEDGER = '00000000-0000-4000-8000-0000000000fd';
  const PENDING = '00000000-0000-4000-8000-0000000000e1';
  const ACTIVE = '00000000-0000-4000-8000-0000000000e2';
  const BOUND = '00000000-0000-4000-8000-0000000000e3';

  async function seedLeg(
    id: string,
    clid: string,
    status: string,
    sourceOrderId: string | null,
  ): Promise<void> {
    await conn().execute(sql`
      insert into hoko.conditional_orders
        (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
         status, client_order_id, spec, plan_request_id, group_id,
         source_order_id, revision)
      values (${id}, ${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP', 'sl',
              ${sql.raw(`'${status}'::hoko.conditional_status`)}, ${clid},
              ${JSON.stringify(spec('sl'))}::jsonb, ${LEDGER}, ${LEDGER},
              ${sourceOrderId}, 0)
    `);
  }

  t('pending + 未绑源单 → 撤掉，并带 revision +1 与拒因', async () => {
    await seedLedger(LEDGER, 'hkplanCancel');
    await seedLeg(PENDING, 'hkleg-pending', 'pending', null);
    await seedLeg(ACTIVE, 'hkleg-active', 'active', null);
    await seedLeg(BOUND, 'hkleg-bound', 'pending', CHILD);

    const n = await plan.cancelPlanPlatformLegs([LEDGER], 'plan_canceled');
    expect(n).toBe(1);

    const rows = (await conn().execute(sql`
      select id, status, revision, error from hoko.conditional_orders
       where plan_request_id = ${LEDGER} order by client_order_id
    `)) as unknown as Record<string, unknown>[];
    const byId = new Map(rows.map((r) => [String(r.id), r]));

    expect(byId.get(PENDING)?.status).toBe('canceled');
    expect(byId.get(PENDING)?.revision).toBe(1);
    expect(byId.get(PENDING)?.error).toBe('plan_canceled');

    expect(byId.get(ACTIVE)?.status).toBe('active');
    expect(byId.get(ACTIVE)?.revision).toBe(0);

    expect(byId.get(BOUND)?.status).toBe('pending');
    expect(byId.get(BOUND)?.revision).toBe(0);
  });

  t('重复撤销幂等：已经 canceled 的腿不再被第二次 revision +1', async () => {
    const n = await plan.cancelPlanPlatformLegs([LEDGER], 'plan_canceled');
    expect(n).toBe(0);
    const [row] = (await conn().execute(
      sql`select revision from hoko.conditional_orders where id = ${PENDING}`,
    )) as unknown as { revision: number }[];
    expect(row?.revision).toBe(1);
  });

  t('空入参不发 SQL（拒单路径上台账 id 可能压根没拿到）', async () => {
    expect(await plan.cancelPlanPlatformLegs([], 'plan_rejected')).toBe(0);
  });
});

describe('the two outcomes of a failed placement', () => {
  async function placeBody(): Promise<string> {
    return functionBody(API_LIB_DIR, 'placePerpPlanOrder');
  }

  test('every rejected close-out is followed by canceling legs', async () => {
    const body = await placeBody();
    const calls = [
      ...body.matchAll(/settleLedger\([^;]*?'rejected'[^;]*?\);/gs),
    ];
    expect(calls.length).toBeGreaterThanOrEqual(2);
    for (const m of calls) {
      const after = body.slice(
        (m.index ?? 0) + m[0].length,
        (m.index ?? 0) + m[0].length + 200,
      );
      expect(
        after.includes('cancelPlanPlatformLegs'),
        '新加了一条「确定没挂出去」的出路却没撤腿。面板会留下一条等待触发的保护，' +
          '而它等的那张计划委托根本不存在——载体互斥闸门还会拿它挡住该方向的补挂。',
      ).toBe(true);
    }
  });

  test('the ack_unknown path does **not** cancel legs (the order may really be resting)', async () => {
    const body = await placeBody();
    const m = /settleLedger\([^;]*?'ack_unknown'[^;]*?\);/s.exec(body);
    expect(m).not.toBeNull();
    const after = body.slice((m?.index ?? 0) + (m?.[0].length ?? 0));
    expect(
      after.includes('cancelPlanPlatformLegs'),
      '结果未知时撤了腿。那张计划委托可能已经被交易所受理，撤掉腿就是把它变成裸单' +
        '——幂等台账的保守语义（pending → 绝不重发）正是为这种情形设的。',
    ).toBe(false);
  });
});
