import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-plan-orphan-legs',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '孤儿腿收割的真库集成测试',
});

const USER = '00000000-0000-4000-8000-00000000ab01';
const ACC = '00000000-0000-4000-8000-00000000ab02';
const SRC_ORDER = '00000000-0000-4000-8000-00000000ab03';

async function loadLib<T>(path: string, name: string): Promise<T | undefined> {
  try {
    return (await import(path)) as T;
  } catch (e) {
    console.warn(
      `[perp-plan-orphan-legs] ${name} 加载失败（多半是没配 DATABASE_URL），相关用例跳过：`,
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

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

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
    sql`delete from hoko.conditional_orders where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.perp_plan_orders where user_id = ${USER}`,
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
      privyDid: 'test:orphan-plan-legs',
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
    values (${SRC_ORDER}, ${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP',
            'ex-src', 'x:src', 'buy', 'market', '0.001', '0.001',
            'filled'::hoko.order_status)
  `);
}

const spec = {
  kind: 'sl',
  marketType: 'perp',
  anchorPremium: '100000',
  positionSide: 'long',
  ratioPct: '100',
  execution: 'market',
  trigger: { source: 'mark', price: '97000', direction: 'fallsTo' },
};

async function seedLedger(
  id: string,
  clid: string,
  planOrderId: string | null,
  opts: { status?: string; ageMs?: number } = {},
): Promise<void> {
  const at = new Date(Date.now() - (opts.ageMs ?? 10 * 60_000));
  await conn().execute(sql`
    insert into hoko.perp_plan_order_requests
      (id, user_id, exchange_account_id, exchange, symbol, client_order_id,
       request_digest, status, plan_order_id, created_at)
    values (${id}, ${USER}, ${ACC}, 'bitget', 'BTC-USDT-PERP', ${clid},
            'digest', ${sql.raw(`'${opts.status ?? 'placed'}'`)},
            ${planOrderId}, ${at.toISOString()}::timestamptz)
  `);
}

async function seedLeg(
  id: string,
  clid: string,
  ledgerId: string,
  opts: { status?: string; sourceOrderId?: string | null } = {},
): Promise<void> {
  await conn().execute(sql`
    insert into hoko.conditional_orders
      (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
       status, client_order_id, spec, plan_request_id, group_id,
       source_order_id)
    values (${id}, ${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP', 'sl',
            ${sql.raw(`'${opts.status ?? 'pending'}'::hoko.conditional_status`)},
            ${clid}, ${JSON.stringify(spec)}::jsonb, ${ledgerId}, ${ledgerId},
            ${opts.sourceOrderId ?? null})
  `);
}

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await seed();
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;
const pure = planLib ? test : test.skip;

describe('how orphan candidates are selected (§6 item 2)', () => {
  const GONE = '00000000-0000-4000-8000-00000000ac01';
  const LIVE = '00000000-0000-4000-8000-00000000ac02';
  const TRIGGERED_LEG = '00000000-0000-4000-8000-00000000ac03';
  const BOUND_LEG = '00000000-0000-4000-8000-00000000ac04';
  const FRESH = '00000000-0000-4000-8000-00000000ac05';
  const NO_LEG = '00000000-0000-4000-8000-00000000ac06';

  t('只取「不在途 + 还有 pending 未绑源单的腿」的 placed 行', async () => {
    await seedLedger(GONE, 'hkGone', 'ex-gone');
    await seedLeg('00000000-0000-4000-8000-00000000ad01', 'lg1', GONE);
    await seedLedger(LIVE, 'hkLive', 'ex-live');
    await seedLeg('00000000-0000-4000-8000-00000000ad02', 'lg2', LIVE);
    await seedLedger(TRIGGERED_LEG, 'hkActive', 'ex-active');
    await seedLeg(
      '00000000-0000-4000-8000-00000000ad03',
      'lg3',
      TRIGGERED_LEG,
      {
        status: 'active',
      },
    );
    await seedLedger(BOUND_LEG, 'hkBound', 'ex-bound');
    await seedLeg('00000000-0000-4000-8000-00000000ad04', 'lg4', BOUND_LEG, {
      sourceOrderId: SRC_ORDER,
    });
    await seedLedger(FRESH, 'hkFresh', 'ex-fresh', { ageMs: 10_000 });
    await seedLeg('00000000-0000-4000-8000-00000000ad05', 'lg5', FRESH);
    await seedLedger(NO_LEG, 'hkNoLeg', 'ex-noleg');

    const { gone, stillLive } = await plan().orphanPlanLegCandidates(
      ACC,
      new Set(['ex-live']),
    );
    expect(gone.map((g) => g.id).sort()).toEqual([GONE]);
    expect(gone[0]?.planOrderId).toBe('ex-gone');
    expect(stillLive).toEqual([LIVE]);
  });

  t(
    '空的在途全集会把在途的那张也算成孤儿——故调用点必须守 planOrders.ok',
    async () => {
      const { gone } = await plan().orphanPlanLegCandidates(ACC, new Set());
      expect(gone.map((g) => g.id).sort()).toEqual([GONE, LIVE].sort());
      for (const id of [TRIGGERED_LEG, BOUND_LEG, FRESH, NO_LEG]) {
        expect(gone.map((g) => g.id)).not.toContain(id);
      }
    },
  );

  t(
    'ack_unknown / rejected 的台账行不进候选（没有 planOrderId 可问）',
    async () => {
      const UNKNOWN = '00000000-0000-4000-8000-00000000ac07';
      await seedLedger(UNKNOWN, 'hkUnknown', null, { status: 'ack_unknown' });
      await seedLeg('00000000-0000-4000-8000-00000000ad07', 'lg7', UNKNOWN);
      const { gone } = await plan().orphanPlanLegCandidates(
        ACC,
        new Set(['ex-live']),
      );
      expect(gone.map((g) => g.id)).not.toContain(UNKNOWN);
    },
  );
});

describe('orphanPlanLegAction (does whatever the exchange says)', () => {
  pure('明确被撤 → 收口', () => {
    expect(plan().orphanPlanLegAction('canceled')).toBe('cancel');
  });

  pure('已触发但未认领 → 单独一档：不收口、超时告警', () => {
    expect(plan().orphanPlanLegAction('triggered')).toBe('awaitClaim');
  });

  pure('其实还挂着（在途列表这一轮不完整）→ 什么都不做', () => {
    expect(plan().orphanPlanLegAction('live')).toBe('ignore');
  });

  pure('问不出来 → 留着并告警，不收口', () => {
    expect(plan().orphanPlanLegAction('unknown')).toBe('alert');
  });
});

describe('placeholder/unknown-result ledger rows stuck with legs (unackedPlanLegCandidates)', () => {
  const STUCK_ACK = '00000000-0000-4000-8000-00000000ba01';
  const STUCK_PENDING = '00000000-0000-4000-8000-00000000ba02';
  const FRESH_ACK = '00000000-0000-4000-8000-00000000ba03';
  const PLACED = '00000000-0000-4000-8000-00000000ba04';
  const BOUND_ACK = '00000000-0000-4000-8000-00000000ba05';

  t(
    '取法：pending/ack_unknown + 腿 pending 未绑源 + 超过 10 分钟',
    async () => {
      await seedLedger(STUCK_ACK, 'hk-ba01', null, {
        status: 'ack_unknown',
        ageMs: 11 * 60_000,
      });
      await seedLeg(
        '00000000-0000-4000-8000-00000000ba11',
        'c-ba11',
        STUCK_ACK,
      );
      await seedLedger(STUCK_PENDING, 'hk-ba02', null, {
        status: 'pending',
        ageMs: 11 * 60_000,
      });
      await seedLeg(
        '00000000-0000-4000-8000-00000000ba12',
        'c-ba12',
        STUCK_PENDING,
      );
      await seedLedger(FRESH_ACK, 'hk-ba03', null, {
        status: 'ack_unknown',
        ageMs: 60_000,
      });
      await seedLeg(
        '00000000-0000-4000-8000-00000000ba13',
        'c-ba13',
        FRESH_ACK,
      );
      await seedLedger(PLACED, 'hk-ba04', 'ex-ba04', { ageMs: 11 * 60_000 });
      await seedLeg('00000000-0000-4000-8000-00000000ba14', 'c-ba14', PLACED);
      await seedLedger(BOUND_ACK, 'hk-ba05', null, {
        status: 'ack_unknown',
        ageMs: 11 * 60_000,
      });
      await seedLeg(
        '00000000-0000-4000-8000-00000000ba15',
        'c-ba15',
        BOUND_ACK,
        {
          sourceOrderId: SRC_ORDER,
        },
      );

      const rows = await plan().unackedPlanLegCandidates(ACC);
      const ids = new Set(rows.map((r) => r.id));
      expect(ids.has(STUCK_ACK)).toBe(true);
      expect(ids.has(STUCK_PENDING)).toBe(true);
      expect(ids.has(FRESH_ACK)).toBe(false);
      expect(ids.has(PLACED)).toBe(false);
      expect(ids.has(BOUND_ACK)).toBe(false);
      expect(rows.find((r) => r.id === STUCK_ACK)?.status).toBe('ack_unknown');
    },
  );
});

describe('the scheduled scan set covers accounts with only plan orders (§6 item 3)', () => {
  const LEDGER = '00000000-0000-4000-8000-00000000ae01';

  t('只有平台腿（连交易所镜像行都没有）也进扫描集', async () => {
    await seedLedger(LEDGER, 'hkScan', 'ex-scan');
    await seedLeg('00000000-0000-4000-8000-00000000af01', 'lgScan', LEDGER);
    const targets = await activity().scheduledSyncTargets();
    expect(targets.map((x) => x.accountId)).toContain(ACC);
  });

  t('只有交易所镜像行（计划委托在途、腿还没建）同样进扫描集', async () => {
    await conn().execute(
      sql`delete from hoko.conditional_orders where user_id = ${USER}`,
    );
    await conn().execute(sql`
      insert into hoko.perp_plan_orders
        (user_id, exchange_account_id, exchange, symbol, plan_order_id,
         client_order_id, data)
      values (${USER}, ${ACC}, 'bitget', 'BTC-USDT-PERP', 'ex-scan',
              'hkScan', ${JSON.stringify({
                planOrderId: 'ex-scan',
                exchange: 'bitget',
                symbol: 'BTC-USDT-PERP',
                quantity: '0.001',
                triggerPrice: '90000',
                triggerSource: 'last',
                execution: 'market',
              })}::jsonb)
    `);
    const targets = await activity().scheduledSyncTargets();
    expect(targets.map((x) => x.accountId)).toContain(ACC);
  });

  t('计划委托没了（镜像行与腿都清空）→ 账户自己退出扫描集', async () => {
    await conn().execute(
      sql`delete from hoko.perp_plan_orders where user_id = ${USER}`,
    );
    await conn().execute(
      sql`delete from hoko.conditional_orders where user_id = ${USER}`,
    );
    const targets = await activity().scheduledSyncTargets();
    expect(targets.map((x) => x.accountId)).not.toContain(ACC);
  });
});
