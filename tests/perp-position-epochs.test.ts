import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { Position } from '@hoko/schemas';
import { eq, sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { schema } from '../packages/db/src/index';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-position-epochs',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '仓位通知按建仓轮次分线程、外部开仓不发仓位类通知的真库回归',
});

const USER = '00000000-0000-4000-8000-0000000013f1';
const ACC = '00000000-0000-4000-8000-0000000013f2';

const { orders, perpPositionEpochs } = schema;

type Notifications = typeof import('@hoko/notifications');
type PerpActivity = typeof import('../apps/api/src/lib/perp-activity');
type ApiNotify = typeof import('../apps/api/src/lib/notify-events');
type EngineNotify = typeof import('../apps/engine/src/lib/notify-events');
let n: Notifications;
let activity: PerpActivity;
let apiNotify: ApiNotify;
let engineNotify: EngineNotify;

function conn() {
  if (!db) throw new Error('db unavailable');
  return db;
}

const key = (
  symbol: string,
  side: 'long' | 'short',
  marginMode: 'cross' | 'isolated' = 'cross',
) => n.perpPositionKey(ACC, symbol, side, marginMode);

function position(
  symbol: string,
  side: 'long' | 'short',
  quantity = '1',
): Position {
  return {
    ref: { exchange: 'bitget' as const, marketType: 'perp' as const, symbol },
    side,
    quantity,
    entryPrice: '78572',
    markPrice: '78600',
    unrealizedPnl: '0',
    marginMode: 'cross' as const,
    leverage: 10,
    ts: 1,
  };
}

async function snapshot(positions: Position[], readAt: number): Promise<void> {
  await conn().transaction((tx) =>
    activity.writePositionSnapshot(
      tx as Parameters<PerpActivity['writePositionSnapshot']>[0],
      { id: ACC, userId: USER, exchange: 'bitget' },
      positions,
      new Date(readAt + 500),
      { tpsl: 'keep', readAt },
    ),
  );
}

let seq = 0;
async function seedOrder(
  symbol: string,
  side: 'buy' | 'sell',
  opts: { reduceOnly?: boolean; placedAt?: number } = {},
): Promise<string> {
  seq += 1;
  const [row] = await conn()
    .insert(orders)
    .values({
      userId: USER,
      exchangeAccountId: ACC,
      exchange: 'bitget',
      marketType: 'perp',
      symbol,
      exchangeOrderId: `ex-epoch-${seq}`,
      clientOrderId: `epoch-test-${seq}`,
      side,
      type: 'market',
      quantity: '1',
      status: 'open',
      reduceOnly: opts.reduceOnly ?? false,
      marginMode: 'cross',
      ...(opts.placedAt ? { createdAt: new Date(opts.placedAt) } : {}),
    })
    .returning({ id: orders.id });
  if (!row) throw new Error('seed failed');
  return row.id;
}

async function fill(orderId: string, filledAt: number): Promise<void> {
  const before = await conn().query.orders.findFirst({
    where: eq(orders.id, orderId),
  });
  if (!before) throw new Error('order missing');
  await conn()
    .update(orders)
    .set({ filledQuantity: '1', status: 'filled', avgFillPrice: '78600' })
    .where(eq(orders.id, orderId));
  await n.notifyOrderFill(conn(), before, {
    filledQuantity: '1',
    avgFillPrice: '78600',
    status: 'filled',
    filledAt,
  });
}

async function round(positionKey: string) {
  const [row] = await conn()
    .select()
    .from(perpPositionEpochs)
    .where(eq(perpPositionEpochs.positionKey, positionKey));
  return row;
}

const thread = (positionKey: string) =>
  n.resolvePositionThreadKey(conn(), positionKey);

async function notes(
  prefix: string,
): Promise<{ threadKey: string | null; category: string }[]> {
  return (await conn().execute(sql`
    select thread_key as "threadKey", category from hoko.notifications
     where user_id = ${USER} and dedupe_key like ${`${prefix}%`}
     order by created_at
  `)) as unknown as { threadKey: string | null; category: string }[];
}

const ACCOUNT = { exchange: 'bitget', apiKeyMasked: null, simulated: true };

async function liqAlert(positionKey: string, symbol: string): Promise<void> {
  await engineNotify.notifyLiquidationRisk({
    userId: USER,
    positionKey,
    symbol,
    bucketPct: 5,
    distancePct: 4.5,
    bufferUsedPct: 70,
    liquidationPrice: '81596.1',
    account: ACCOUNT,
  });
}

async function reapNotice(
  symbol: string,
  side: 'long' | 'short',
  planOrderId: string,
): Promise<void> {
  await apiNotify.notifyProtectionLegReaped({
    userId: USER,
    exchangeAccountId: ACC,
    exchange: 'bitget',
    simulated: true,
    symbol,
    planOrderId,
    positionSide: side,
    marginMode: 'cross',
  });
}

async function cleanup(): Promise<void> {
  if (!db) return;
  await db.execute(
    sql`delete from hoko.perp_position_epochs where position_key like ${`${ACC}:%`}`,
  );
  await db.execute(sql`delete from hoko.notifications where user_id = ${USER}`);
  await db.execute(sql`delete from hoko.orders where user_id = ${USER}`);
  await db.execute(
    sql`delete from hoko.perp_positions where user_id = ${USER}`,
  );
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

const T0 = Date.now();
const at = (s: number) => T0 + s * 1000;

describe.skipIf(!DB_UP)('perp position rounds (#1346)', () => {
  beforeAll(async () => {
    await cleanup();
    await conn().execute(
      testUsersInsert({
        id: USER,
        privyDid: 'test:perp-position-epochs',
        termsVersion: '2026-08-10',
      }),
    );
    await conn().execute(sql`
      insert into hoko.exchange_accounts
        (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
         kms_key_id)
      values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test')
    `);
    n = await import('@hoko/notifications');
    activity = await import('../apps/api/src/lib/perp-activity');
    apiNotify = await import('../apps/api/src/lib/notify-events');
    engineNotify = await import('../apps/engine/src/lib/notify-events');
  });
  afterAll(cleanup);

  test('a slot no sync has written yet: sent, ungrouped (never the epoch-less key)', async () => {
    expect(await thread(key('NONE-USDT-PERP', 'long'))).toEqual({
      send: true,
      threadKey: undefined,
    });
  });

  describe('a Hoko market order opens the round', () => {
    const SYM = 'BTC-USDT-PERP';
    const LONG = () => key(SYM, 'long');
    let opener = '';

    test("its first fill anchors the round on the order's own thread", async () => {
      opener = await seedOrder(SYM, 'buy');
      await fill(opener, Date.now());
      const r = await round(LONG());
      expect(r?.origin).toBe('hoko');
      expect(r?.held).toBe(true);
      expect(r?.anchorThreadKey).toBe(`order:${opener}`);
      const [fillNote] = await notes(`fill:${opener}:`);
      expect(fillNote?.threadKey).toBe(`order:${opener}`);
    });

    test('the snapshot that then shows it keeps the round', async () => {
      await snapshot([position(SYM, 'long')], Date.now());
      expect(await thread(LONG())).toEqual({
        send: true,
        threadKey: `order:${opener}`,
      });
    });

    test('adding (another Hoko order) and growing do not move the anchor', async () => {
      const add = await seedOrder(SYM, 'buy');
      await fill(add, Date.now());
      await snapshot([position(SYM, 'long', '2')], Date.now());
      await snapshot([position(SYM, 'long', '1.5')], Date.now());
      expect((await round(LONG()))?.anchorThreadKey).toBe(`order:${opener}`);
    });

    test("the liquidation alert replies under the opening order's thread", async () => {
      await liqAlert(LONG(), SYM);
      const [alert] = await notes(`liq:${LONG()}:`);
      expect(alert?.threadKey).toBe(`order:${opener}`);
    });

    test('after the position goes flat, late notices still land in the round that ended', async () => {
      await snapshot([], Date.now() + 5_000);
      const r = await round(LONG());
      expect(r?.held).toBe(false);
      await reapNotice(SYM, 'long', 'reap-btc-1');
      const [reaped] = await notes(`tpsl:reaped:${ACC}:reap-btc-1`);
      expect(reaped?.threadKey).toBe(`order:${opener}`);
    });

    test('reopening with another Hoko order is a new thread', async () => {
      const reopener = await seedOrder(SYM, 'buy');
      await fill(reopener, Date.now() + 2_000);
      expect(await thread(LONG())).toEqual({
        send: true,
        threadKey: `order:${reopener}`,
      });
    });
  });

  test('snapshot first, then the fill that opened it: upgraded to a Hoko round', async () => {
    const SYM = 'ETH-USDT-PERP';
    await snapshot([position(SYM, 'short')], at(-30));
    expect((await round(key(SYM, 'short')))?.origin).toBe('external');
    const o = await seedOrder(SYM, 'sell', { placedAt: at(-36) });
    await fill(o, at(-35));
    const r = await round(key(SYM, 'short'));
    expect(r?.origin).toBe('hoko');
    expect(r?.anchorThreadKey).toBe(`order:${o}`);
    expect(r?.epoch.getTime()).toBe(at(-30));
  });

  describe('a position opened outside Hoko (exchange app)', () => {
    const SYM = 'SOL-USDT-PERP';
    const SHORT = () => key(SYM, 'short');

    test('its round is external: position notices are not sent', async () => {
      await snapshot([position(SYM, 'short')], at(-60));
      expect(await thread(SHORT())).toEqual({ send: false });
      await liqAlert(SHORT(), SYM);
      expect(await notes(`liq:${SHORT()}:`)).toHaveLength(0);
      await engineNotify.notifyStopLossWrongSide({
        userId: USER,
        positionKey: SHORT(),
        symbol: SYM,
        side: 'short',
        triggerPrices: ['70000'],
        liquidationPrice: '81596.1',
        fingerprint: 'fp',
        account: ACCOUNT,
      });
      expect(await notes(`liq:wrongside:${SHORT()}:`)).toHaveLength(0);
    });

    test("Hoko adding to it later doesn't adopt it — but the add's own fill notice still goes out", async () => {
      const add = await seedOrder(SYM, 'sell');
      await fill(add, Date.now());
      expect((await round(SHORT()))?.origin).toBe('external');
      const fills = await notes(`fill:${add}:`);
      expect(fills).toHaveLength(1);
      expect(fills[0]?.threadKey).toBe(`order:${add}`);
    });

    test('a reduce-only exchange child (protection placed on it) claimed for it stays silent', async () => {
      const verdict = await n.claimedChildPositionThread(conn(), {
        slot: {
          exchangeAccountId: ACC,
          symbol: SYM,
          side: 'short',
          marginMode: 'cross',
        },
        reduceOnly: true,
        filledQuantity: '1',
        claimedOrderId: '00000000-0000-4000-8000-0000000013a1',
        filledAt: Date.now(),
        placedAt: Date.now(),
      });
      expect(verdict).toEqual({ send: false });
    });

    test('closed: the late auto-cancel of its leftover protection is silent too', async () => {
      await snapshot([], Date.now() + 3_000);
      await reapNotice(SYM, 'short', 'reap-sol-1');
      expect(await notes(`tpsl:reaped:${ACC}:reap-sol-1`)).toHaveLength(0);
    });

    test('an entry plan order adding to it: its own notice still goes out, on its own thread', async () => {
      const SYM2 = 'ADA-USDT-PERP';
      await snapshot([position(SYM2, 'long')], at(-50));
      const claimed = '00000000-0000-4000-8000-0000000013a2';
      const verdict = await n.claimedChildPositionThread(conn(), {
        slot: {
          exchangeAccountId: ACC,
          symbol: SYM2,
          side: 'long',
          marginMode: 'cross',
        },
        reduceOnly: false,
        filledQuantity: '1',
        claimedOrderId: claimed,
        filledAt: Date.now(),
        placedAt: Date.now(),
      });
      expect(verdict).toEqual({ send: true, threadKey: `order:${claimed}` });
      expect((await round(key(SYM2, 'long')))?.origin).toBe('external');
    });
  });

  test('an entry plan order claimed as filled opens the round; its notice is the anchor', async () => {
    const SYM = 'XRP-USDT-PERP';
    const slot = {
      exchangeAccountId: ACC,
      symbol: SYM,
      side: 'short' as const,
      marginMode: 'cross' as const,
    };
    const claimed = '00000000-0000-4000-8000-0000000013a3';
    const verdict = await n.claimedChildPositionThread(conn(), {
      slot,
      reduceOnly: false,
      filledQuantity: '0.0062',
      claimedOrderId: claimed,
      filledAt: Date.now(),
      placedAt: Date.now(),
    });
    expect(verdict).toEqual({ send: true, threadKey: `order:${claimed}` });
    await snapshot([position(SYM, 'short')], Date.now());
    const stop = await n.claimedChildPositionThread(conn(), {
      slot,
      reduceOnly: true,
      filledQuantity: '0.0062',
      claimedOrderId: '00000000-0000-4000-8000-0000000013a4',
      filledAt: Date.now(),
      placedAt: Date.now(),
    });
    expect(stop).toEqual({ send: true, threadKey: `order:${claimed}` });
  });

  test('an unfilled entry child opens nothing', async () => {
    const SYM = 'LTC-USDT-PERP';
    const verdict = await n.claimedChildPositionThread(conn(), {
      slot: {
        exchangeAccountId: ACC,
        symbol: SYM,
        side: 'long',
        marginMode: 'cross',
      },
      reduceOnly: false,
      filledQuantity: '0',
      claimedOrderId: '00000000-0000-4000-8000-0000000013a5',
      filledAt: Date.now(),
      placedAt: Date.now(),
    });
    expect(verdict).toEqual({ send: true, threadKey: undefined });
    expect(await round(key(SYM, 'long'))).toBeUndefined();
  });

  describe('one-way mode, opposite side in the last snapshot', () => {
    test('a buy that only reduced the short: its round is ended by the next snapshot', async () => {
      const SYM = 'DOGE-USDT-PERP';
      await snapshot([position(SYM, 'short', '2')], at(-40));
      const o = await seedOrder(SYM, 'buy');
      await fill(o, Date.now());
      expect((await round(key(SYM, 'long')))?.held).toBe(true);
      await snapshot([position(SYM, 'short')], Date.now() + 5_000);
      expect((await round(key(SYM, 'long')))?.held).toBe(false);
      expect((await round(key(SYM, 'short')))?.held).toBe(true);
    });

    test("stale row: long closed in the exchange app, short opened via Hoko before the next sync — the short is Hoko's", async () => {
      const SYM = 'SUI-USDT-PERP';
      await snapshot([position(SYM, 'long')], at(-40));
      const o = await seedOrder(SYM, 'sell');
      await fill(o, Date.now());
      await snapshot([position(SYM, 'short')], Date.now() + 5_000);
      const r = await round(key(SYM, 'short'));
      expect(r?.origin).toBe('hoko');
      expect(r?.held).toBe(true);
      expect(await thread(key(SYM, 'short'))).toEqual({
        send: true,
        threadKey: `order:${o}`,
      });
      expect((await round(key(SYM, 'long')))?.held).toBe(false);
      await liqAlert(key(SYM, 'short'), SYM);
      expect(await notes(`liq:${key(SYM, 'short')}:`)).toHaveLength(1);
    });

    test("flip: buy 2 against a short of 1 — the resulting long is Hoko's", async () => {
      const SYM = 'APT-USDT-PERP';
      await snapshot([position(SYM, 'short')], at(-40));
      const o = await seedOrder(SYM, 'buy');
      await fill(o, Date.now());
      await snapshot([position(SYM, 'long')], Date.now() + 5_000);
      const r = await round(key(SYM, 'long'));
      expect(r?.origin).toBe('hoko');
      expect(r?.anchorThreadKey).toBe(`order:${o}`);
      expect((await round(key(SYM, 'short')))?.held).toBe(false);
      await liqAlert(key(SYM, 'long'), SYM);
      const [alert] = await notes(`liq:${key(SYM, 'long')}:`);
      expect(alert?.threadKey).toBe(`order:${o}`);
    });
  });

  test('hedge mode: a buy while the short is held opens the long (it cannot offset the short)', async () => {
    const SYM = 'TRX-USDT-PERP';
    await conn().execute(
      sql`update hoko.exchange_accounts set perp_position_mode = 'hedge' where id = ${ACC}`,
    );
    try {
      await snapshot([position(SYM, 'short')], at(-40));
      const o = await seedOrder(SYM, 'buy');
      await fill(o, Date.now());
      const r = await round(key(SYM, 'long'));
      expect(r?.origin).toBe('hoko');
      expect(r?.anchorThreadKey).toBe(`order:${o}`);
    } finally {
      await conn().execute(
        sql`update hoko.exchange_accounts set perp_position_mode = null where id = ${ACC}`,
      );
    }
  });

  describe('positions already held when rounds shipped (legacy)', () => {
    const SYM = 'BNB-USDT-PERP';
    const LONG = () => key(SYM, 'long');

    test('the next snapshot records them as legacy: alerts still go out, on the epoch thread', async () => {
      await snapshot([position(SYM, 'long')], at(-20));
      await conn()
        .delete(perpPositionEpochs)
        .where(eq(perpPositionEpochs.positionKey, LONG()));
      await snapshot([position(SYM, 'long')], at(-10));
      const r = await round(LONG());
      expect(r?.origin).toBe('legacy');
      expect(await thread(LONG())).toEqual({
        send: true,
        threadKey: n.positionThreadKey(LONG(), new Date(at(-10))),
      });
      await liqAlert(LONG(), SYM);
      expect(await notes(`liq:${LONG()}:`)).toHaveLength(1);
    });

    test('a Hoko fill adding to a pre-rounds position records it as legacy, not as opened by Hoko', async () => {
      const SYM2 = 'AVAX-USDT-PERP';
      await snapshot([position(SYM2, 'long')], at(-20));
      await conn()
        .delete(perpPositionEpochs)
        .where(eq(perpPositionEpochs.positionKey, key(SYM2, 'long')));
      const add = await seedOrder(SYM2, 'buy');
      await fill(add, Date.now());
      const r = await round(key(SYM2, 'long'));
      expect(r?.origin).toBe('legacy');
      expect(r?.anchorThreadKey).toBeNull();
    });
  });

  test('a round whose position no snapshot ever showed is ended by the next one', async () => {
    const SYM = 'LINK-USDT-PERP';
    const o = await seedOrder(SYM, 'buy');
    await fill(o, Date.now());
    expect((await round(key(SYM, 'long')))?.held).toBe(true);
    await snapshot([], Date.now() + 5_000);
    expect((await round(key(SYM, 'long')))?.held).toBe(false);
  });

  test('a snapshot read before the opening fill cannot end that round', async () => {
    const SYM = 'DOT-USDT-PERP';
    const readBefore = Date.now() - 2_000;
    const o = await seedOrder(SYM, 'buy');
    await fill(o, Date.now());
    await snapshot([], readBefore);
    const r = await round(key(SYM, 'long'));
    expect(r?.held).toBe(true);
    expect(r?.anchorThreadKey).toBe(`order:${o}`);
  });

  test('a reading sent within the skew after the opening fill keeps the round; the next one that shows it keeps it hoko', async () => {
    const SYM = 'NEAR-USDT-PERP';
    const filledAt = Date.now();
    const o = await seedOrder(SYM, 'buy');
    await fill(o, filledAt);
    await snapshot([], filledAt + 1_000);
    expect((await round(key(SYM, 'long')))?.held).toBe(true);
    await snapshot([position(SYM, 'long')], filledAt + 3_000);
    const r = await round(key(SYM, 'long'));
    expect(r?.origin).toBe('hoko');
    expect(r?.anchorThreadKey).toBe(`order:${o}`);
  });

  test("a round's epoch is the fill time, not when the fill was written down", async () => {
    const SYM = 'ATOM-USDT-PERP';
    const filledAt = at(-90);
    const o = await seedOrder(SYM, 'buy', { placedAt: at(-95) });
    await fill(o, filledAt);
    expect((await round(key(SYM, 'long')))?.epoch.getTime()).toBe(filledAt);
    await snapshot([], Date.now());
    expect((await round(key(SYM, 'long')))?.held).toBe(false);
  });

  test('partial fill unseen, snapshot records external, later partial seen: upgraded by placement time', async () => {
    const SYM = 'OP-USDT-PERP';
    const o = await seedOrder(SYM, 'buy', { placedAt: at(-80) });
    await snapshot([position(SYM, 'long', '0.5')], at(-70));
    expect((await round(key(SYM, 'long')))?.origin).toBe('external');
    await fill(o, Date.now());
    const r = await round(key(SYM, 'long'));
    expect(r?.origin).toBe('hoko');
    expect(r?.anchorThreadKey).toBe(`order:${o}`);
    expect(r?.epoch.getTime()).toBe(at(-70));
  });

  describe('a claimed entry child older than the notice gate', () => {
    const slot = (symbol: string) => ({
      exchangeAccountId: ACC,
      symbol,
      side: 'long' as const,
      marginMode: 'cross' as const,
    });

    test('three hours old (an outage): still upgrades the external round', async () => {
      const SYM = 'ARB-USDT-PERP';
      const filled = Date.now() - 3 * 3_600_000;
      await snapshot([position(SYM, 'long')], Date.now() - 60_000);
      expect((await round(key(SYM, 'long')))?.origin).toBe('external');
      const claimed = '00000000-0000-4000-8000-0000000013a6';
      await n.claimedChildPositionThread(conn(), {
        slot: slot(SYM),
        reduceOnly: false,
        filledQuantity: '1',
        claimedOrderId: claimed,
        filledAt: filled,
        placedAt: filled,
      });
      const r = await round(key(SYM, 'long'));
      expect(r?.origin).toBe('hoko');
      expect(r?.anchorThreadKey).toBe(`order:${claimed}`);
    });

    test('older than CLAIMED_ENTRY_ROUND_MAX_AGE_MS (history backfill): leaves the round alone', async () => {
      const SYM = 'INJ-USDT-PERP';
      const filled = Date.now() - n.CLAIMED_ENTRY_ROUND_MAX_AGE_MS - 3_600_000;
      await snapshot([position(SYM, 'long')], Date.now() - 60_000);
      const verdict = await n.claimedChildPositionThread(conn(), {
        slot: slot(SYM),
        reduceOnly: false,
        filledQuantity: '1',
        claimedOrderId: '00000000-0000-4000-8000-0000000013a7',
        filledAt: filled,
        placedAt: filled,
      });
      expect(verdict).toEqual({ send: true, threadKey: undefined });
      expect((await round(key(SYM, 'long')))?.origin).toBe('external');
    });
  });

  test("rebind / environment switch: the account's held rounds end, so the next binding's snapshot starts each slot as external", async () => {
    const SYM = 'FIL-USDT-PERP';
    const o = await seedOrder(SYM, 'buy');
    await fill(o, Date.now());
    await snapshot([position(SYM, 'long')], Date.now());
    expect((await round(key(SYM, 'long')))?.origin).toBe('hoko');
    await n.endAccountPositionRounds(conn(), ACC);
    expect((await round(key(SYM, 'long')))?.held).toBe(false);
    await conn().execute(
      sql`delete from hoko.perp_positions where exchange_account_id = ${ACC}`,
    );
    await snapshot([position(SYM, 'long')], Date.now() + 10_000);
    const r = await round(key(SYM, 'long'));
    expect(r?.held).toBe(true);
    expect(r?.origin).toBe('external');
    expect(r?.anchorThreadKey).toBeNull();
  });

  test('a hoko round without an anchor is refused by the table', async () => {
    const outcome = await conn()
      .execute(sql`
        insert into hoko.perp_position_epochs (position_key, epoch, origin)
        values (${key('BAD-USDT-PERP', 'long')}, now(), 'hoko')
      `)
      .then(
        () => 'inserted',
        () => 'refused',
      );
    expect(outcome).toBe('refused');
  });
});
