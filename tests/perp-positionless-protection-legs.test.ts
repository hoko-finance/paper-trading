import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { PAPER_ONLY_BUILD } from '@hoko/schemas';
import { sql } from 'drizzle-orm';
import {
  parsePositionlessClock,
  positionlessLegAction,
  positionlessResetClears,
  positionlessSinceKey,
  positionlessStreakStart,
} from '../apps/api/src/lib/perp-plan';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-positionless-legs',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '候选取法的真库集成测试',
});

const USER = '00000000-0000-4000-8000-00000000ba01';
const ACC = '00000000-0000-4000-8000-00000000ba02';
const SYMBOL = 'BTC-USDT-PERP';

type PlanLib = typeof import('../apps/api/src/lib/perp-plan');
let plan: PlanLib;

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.perp_plan_orders where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.perp_plan_order_requests where user_id = ${USER}`,
  );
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
      privyDid: 'test:positionless-legs',
      termsVersion: '2026-08-10',
    }),
  );
  await db.execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id)
    values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test')
  `);
}

async function seedLedger(
  id: string,
  clid: string,
  planOrderId: string | null,
  opts: {
    status?: string;
    ageMs?: number;
    request?: Record<string, unknown> | null;
  } = {},
): Promise<void> {
  if (!db) return;
  const at = new Date(Date.now() - (opts.ageMs ?? 10 * 60_000));
  const request =
    opts.request === undefined
      ? {
          symbol: SYMBOL,
          side: 'sell',
          quantity: '0.001',
          triggerPrice: '97000',
          reduceOnly: true,
        }
      : opts.request;
  await db.execute(sql`
    insert into hoko.perp_plan_order_requests
      (id, user_id, exchange_account_id, exchange, symbol, client_order_id,
       request_digest, status, plan_order_id, request, created_at)
    values (${id}, ${USER}, ${ACC}, 'bitget', ${SYMBOL}, ${clid},
            'digest', ${sql.raw(`'${opts.status ?? 'placed'}'`)},
            ${planOrderId},
            ${request === null ? null : JSON.stringify(request)}::jsonb,
            ${at.toISOString()}::timestamptz)
  `);
}

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await seed();
  plan = await import('../apps/api/src/lib/perp-plan');
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;

describe('positionlessLegAction (three-tier boundaries)', () => {
  test('position on that side still exists → timer cleared, nothing done', () => {
    expect(
      positionlessLegAction({ positionQty: 0.5, positionlessForMs: 999_999 }),
    ).toBe('reset');
  });

  test('first time seeing "no position" → only recorded, no action', () => {
    expect(
      positionlessLegAction({ positionQty: 0, positionlessForMs: undefined }),
    ).toBe('observe');
  });

  test('no position but not yet past the confirmation duration → keep observing', () => {
    expect(
      positionlessLegAction({ positionQty: 0, positionlessForMs: 30_000 }),
    ).toBe('observe');
  });

  test('no position continuously past the confirmation duration → reap', () => {
    expect(
      positionlessLegAction({ positionQty: 0, positionlessForMs: 90_000 }),
    ).toBe('cancel');
    expect(
      positionlessLegAction({ positionQty: 0, positionlessForMs: 600_000 }),
    ).toBe('cancel');
  });
});

describe('how candidates are selected (reduce-only + still open + past grace)', () => {
  const TP_LEG = '00000000-0000-4000-8000-00000000bb01';
  const OPEN_ORDER = '00000000-0000-4000-8000-00000000bb02';
  const NOT_LIVE = '00000000-0000-4000-8000-00000000bb03';
  const FRESH = '00000000-0000-4000-8000-00000000bb04';
  const ACK_UNKNOWN = '00000000-0000-4000-8000-00000000bb05';
  const NO_INTENT = '00000000-0000-4000-8000-00000000bb06';
  const SHORT_LEG = '00000000-0000-4000-8000-00000000bb07';

  t('只取 reduceOnly、还在途、过了宽限期的 placed 行', async () => {
    await seedLedger(TP_LEG, 'hkTp', 'ex-tp');
    await seedLedger(OPEN_ORDER, 'hkOpen', 'ex-open', {
      request: { symbol: SYMBOL, side: 'buy', quantity: '0.001' },
    });
    await seedLedger(NOT_LIVE, 'hkGone', 'ex-gone');
    await seedLedger(FRESH, 'hkFresh', 'ex-fresh', { ageMs: 10_000 });
    await seedLedger(ACK_UNKNOWN, 'hkAck', 'ex-ack', {
      status: 'ack_unknown',
    });
    await seedLedger(NO_INTENT, 'hkNoIntent', 'ex-nointent', {
      request: null,
    });
    await seedLedger(SHORT_LEG, 'hkShort', 'ex-short', {
      request: {
        symbol: SYMBOL,
        side: 'buy',
        quantity: '0.001',
        reduceOnly: true,
      },
    });

    const live = new Set([
      'ex-tp',
      'ex-open',
      'ex-fresh',
      'ex-ack',
      'ex-nointent',
      'ex-short',
    ]);
    const got = await plan.positionlessProtectionCandidates(ACC, live);
    expect(got.map((c) => c.id).sort()).toEqual([TP_LEG, SHORT_LEG].sort());
    expect(got.find((c) => c.id === TP_LEG)?.positionSide).toBe('long');
    expect(got.find((c) => c.id === SHORT_LEG)?.positionSide).toBe('short');
    expect(got.find((c) => c.id === TP_LEG)?.triggerPrice).toBe('97000');
  });

  t('在途全集为空 → 一条都不取（读失败时是空转，不是全撤）', async () => {
    expect(await plan.positionlessProtectionCandidates(ACC, new Set())).toEqual(
      [],
    );
  });
});

describe('where the timer is stored (cross-process contract)', () => {
  test('key format is fixed as perp-sync:positionless:{ledger row id}', () => {
    expect(positionlessSinceKey('req-1')).toBe('perp-sync:positionless:req-1');
    expect(positionlessSinceKey('a')).not.toBe(positionlessSinceKey('b'));
  });

  test('reap reads the timer from Redis, no longer using a module-level Map as the timer', async () => {
    const src = await Bun.file(
      new URL('../apps/api/src/lib/perp-plan.ts', import.meta.url),
    ).text();
    expect(src).not.toContain('const positionlessSince = new Map');
    expect(src).toContain('redis.mget(...ids.map(positionlessSinceKey))');
    expect(src).toContain('falling back to in-process timing');
  });

  test.skipIf(PAPER_ONLY_BUILD)(
    'degraded or not, the same clear is shared (clearing always hits Redis)',
    async () => {
      const src = await Bun.file(
        new URL('../apps/api/src/lib/perp-plan.ts', import.meta.url),
      ).text();
      const from = src.indexOf('async function positionlessClock');
      const to = src.indexOf('**无仓保护腿收割**', from);
      expect(from).toBeGreaterThan(0);
      expect(to).toBeGreaterThan(from);
      const body = src.slice(from, to);
      expect(body.split('clear: clearPositionlessClock').length - 1).toBe(2);
      expect(body).not.toContain('clear: async (id) => {');
    },
  );
});

describe('positionlessResetClears (#1587)', () => {
  test('a degraded round always clears; a normal round only when there is something to clear', () => {
    expect(
      positionlessResetClears({
        since: undefined,
        dirty: false,
        degraded: true,
      }),
    ).toBe(true);
    expect(
      positionlessResetClears({
        since: undefined,
        dirty: false,
        degraded: false,
      }),
    ).toBe(false);
    expect(
      positionlessResetClears({ since: 1, dirty: false, degraded: false }),
    ).toBe(true);
    expect(
      positionlessResetClears({
        since: undefined,
        dirty: true,
        degraded: false,
      }),
    ).toBe(true);
  });

  test('the reset branch asks it, and both clock branches say whether they are degraded', async () => {
    const src = await Bun.file(
      new URL('../apps/api/src/lib/perp-plan.ts', import.meta.url),
    ).text();
    const clock = src.slice(
      src.indexOf('async function positionlessClock'),
      src.indexOf('**无仓保护腿收割**'),
    );
    expect(clock).toContain('degraded: true');
    expect(clock).toContain('degraded: false');
    const reset = src.slice(src.indexOf("case 'reset':"));
    expect(reset.slice(0, 900)).toContain(
      'positionlessResetClears({ since, dirty, degraded: clock.degraded })',
    );
  });
});

describe('positionlessStreakStart (correcting a dirty timer)', () => {
  test('no shared timer → observe from scratch this round', () => {
    expect(
      positionlessStreakStart({ shared: undefined, positionSeenAt: 1_000 }),
    ).toEqual({ since: undefined, dirty: false });
  });

  test('this process never saw a position → trust the shared timer directly (a new instance may not veto it)', () => {
    expect(
      positionlessStreakStart({ shared: 5_000, positionSeenAt: undefined }),
    ).toEqual({ since: 5_000, dirty: false });
  });

  test('shared start later than "saw a position" → restarted after that, still trusted', () => {
    expect(
      positionlessStreakStart({ shared: 5_000, positionSeenAt: 4_000 }),
    ).toEqual({ since: 5_000, dirty: false });
  });

  test('shared start earlier than "saw a position" → the clear never reached Redis; discard and restart', () => {
    expect(
      positionlessStreakStart({ shared: 4_000, positionSeenAt: 5_000 }),
    ).toEqual({ since: undefined, dirty: true });
  });

  test('start at the same instant as "saw a position" → not dirty', () => {
    expect(
      positionlessStreakStart({ shared: 5_000, positionSeenAt: 5_000 }),
    ).toEqual({ since: 5_000, dirty: false });
  });
});

describe('how writes happen after correction', () => {
  test('the observe branch passes dirty through to mark, which picks NX / overwrite by it', async () => {
    const src = await Bun.file(
      new URL('../apps/api/src/lib/perp-plan.ts', import.meta.url),
    ).text();
    expect(src).toContain('await clock.mark(c.id, now, dirty)');
    expect(src).toContain(
      "redis.set(key, String(at), 'PX', POSITIONLESS_PRUNE_MS)",
    );
    expect(src).toContain(
      "redis.set(key, String(at), 'PX', POSITIONLESS_PRUNE_MS, 'NX')",
    );
  });
});

describe('parsePositionlessClock (missing key ≠ timer starting at 0)', () => {
  const ids = ['a', 'b', 'c', 'd', 'e'];

  test('null / empty string / 0 / non-numeric all parse as "no timer"', () => {
    const got = parsePositionlessClock(ids, ['', null, '0', 'x', '-1']);
    expect([...got.keys()]).toEqual([]);
  });

  test('normal millisecond instants come back as is, aligned to ids position by position', () => {
    const got = parsePositionlessClock(ids, [
      '1700000000000',
      null,
      '1700000000001',
      null,
      null,
    ]);
    expect(got.get('a')).toBe(1_700_000_000_000);
    expect(got.get('c')).toBe(1_700_000_000_001);
    expect(got.has('b')).toBe(false);
    expect(got.size).toBe(2);
  });

  test('unparseable timer → the three-tier decision lands on observe (not cancel)', () => {
    const since = parsePositionlessClock(['a'], [null]).get('a');
    expect(
      positionlessLegAction({
        positionQty: 0,
        positionlessForMs: since === undefined ? undefined : Date.now() - since,
      }),
    ).toBe('observe');
  });
});
