import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { sql } from 'drizzle-orm';
import { createDb } from '../packages/db/src/client';
import { testUsersInsert } from './helpers/users';
import { infraUp } from './infra';

const DATABASE_URL = process.env.DATABASE_URL;
const db = DATABASE_URL ? createDb(DATABASE_URL) : undefined;

const DB_UP = await infraUp({
  tag: 'perp-opening-carrier-gate',
  probe: db ? () => db.execute(sql`select 1`) : undefined,
  what: 'DATABASE_URL',
  group: '载体闸门的真库集成测试',
});

const USER = '00000000-0000-4000-8000-00000000bb01';
const ACC = '00000000-0000-4000-8000-00000000bb02';
const LEDGER = '00000000-0000-4000-8000-00000000bb03';
const LEG = '00000000-0000-4000-8000-00000000bb04';

type GateLib = typeof import('../apps/api/src/lib/perp-tpsl-carrier-gate');
let gate: GateLib;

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
  await db.execute(
    sql`delete from hoko.exchange_accounts where user_id = ${USER}`,
  );
  await db.execute(sql`delete from hoko.users where id = ${USER}`);
}

async function seed(): Promise<void> {
  await conn().execute(
    testUsersInsert({
      id: USER,
      privyDid: 'test:opening-carrier-gate',
      termsVersion: '2026-08-10',
    }),
  );
  await conn().execute(sql`
    insert into hoko.exchange_accounts
      (id, user_id, exchange, status, credentials_ciphertext, dek_ciphertext,
       kms_key_id)
    values (${ACC}, ${USER}, 'bitget', 'active', 'x', 'x', 'test')
  `);
  await conn().execute(sql`
    insert into hoko.perp_plan_order_requests
      (id, user_id, exchange_account_id, exchange, symbol, client_order_id,
       request_digest, status, plan_order_id)
    values (${LEDGER}, ${USER}, ${ACC}, 'bitget', 'BTC-USDT-PERP', 'hk-ocg-1',
            'digest', 'placed', 'ex-ocg-1')
  `);
  const spec = {
    kind: 'sl',
    marketType: 'perp',
    anchorPremium: '100000',
    positionSide: 'long',
    ratioPct: '100',
    execution: 'market',
    trigger: { source: 'mark', price: '97000', direction: 'fallsTo' },
  };
  await conn().execute(sql`
    insert into hoko.conditional_orders
      (id, user_id, exchange_account_id, exchange, market_type, symbol, kind,
       status, client_order_id, spec, plan_request_id, group_id)
    values (${LEG}, ${USER}, ${ACC}, 'bitget', 'perp', 'BTC-USDT-PERP', 'sl',
            'pending'::hoko.conditional_status, 'c-ocg-1',
            ${JSON.stringify(spec)}::jsonb, ${LEDGER}, ${LEDGER})
  `);
}

beforeAll(async () => {
  if (!DB_UP) return;
  await cleanup();
  await seed();
  gate = await import('../apps/api/src/lib/perp-tpsl-carrier-gate');
});

afterAll(async () => {
  if (DB_UP) await cleanup();
});

const t = DB_UP ? test : test.skip;

function fakeClient(opts: {
  positionTpsl?: unknown[];
  openPlans?: unknown[];
  throwOnRead?: boolean;
}): GateLib extends {
  openingCarrierConflict: (a: { client: infer C }) => unknown;
}
  ? C
  : never {
  return {
    getPositionTpsl: async () => {
      if (opts.throwOnRead) throw new Error('exchange down');
      return (opts.positionTpsl ?? []) as never;
    },
    getOpenConditionalOrders: async () => {
      if (opts.throwOnRead) throw new Error('exchange down');
      return (opts.openPlans ?? []) as never;
    },
  } as never;
}

describe('openingCarrierConflict', () => {
  t(
    '平台载体：交易所侧已有该方向的仓位级保护 → carrier_conflict_native',
    async () => {
      const conflict = await gate.openingCarrierConflict({
        client: fakeClient({
          positionTpsl: [
            {
              symbol: 'ETH-USDT-PERP',
              positionSide: 'long',
              legs: [{ leg: 'stopLoss', triggerPrice: '3000' }],
            },
          ],
        }),
        accountId: ACC,
        exchange: 'bitget',
        vehicle: 'plan',
        positionMode: 'one_way',
        symbol: 'ETH-USDT-PERP',
        openSide: 'buy',
        carrier: 'platform',
      });
      expect(conflict).toBe('carrier_conflict_native');
    },
  );

  t('平台载体：交易所侧保护在另一方向 → 放行', async () => {
    const conflict = await gate.openingCarrierConflict({
      client: fakeClient({
        positionTpsl: [
          {
            symbol: 'ETH-USDT-PERP',
            positionSide: 'short',
            legs: [{ leg: 'stopLoss', triggerPrice: '4000' }],
          },
        ],
      }),
      accountId: ACC,
      exchange: 'bitget',
      vehicle: 'plan',
      positionMode: 'one_way',
      symbol: 'ETH-USDT-PERP',
      openSide: 'buy',
      carrier: 'platform',
    });
    expect(conflict).toBeUndefined();
  });

  t(
    '平台载体：交易所侧读不到 → fail-closed carrier_check_unavailable',
    async () => {
      const conflict = await gate.openingCarrierConflict({
        client: fakeClient({ throwOnRead: true }),
        accountId: ACC,
        exchange: 'bitget',
        vehicle: 'plan',
        positionMode: 'one_way',
        symbol: 'ETH-USDT-PERP',
        openSide: 'buy',
        carrier: 'platform',
      });
      expect(conflict).toBe('carrier_check_unavailable');
    },
  );

  t(
    '原生载体：本地有该方向未触发计划委托的随单平台腿 → carrier_conflict_platform',
    async () => {
      const conflict = await gate.openingCarrierConflict({
        client: fakeClient({}),
        accountId: ACC,
        exchange: 'bitget',
        vehicle: 'plan',
        positionMode: 'one_way',
        symbol: 'BTC-USDT-PERP',
        openSide: 'buy',
        carrier: 'native',
      });
      expect(conflict).toBe('carrier_conflict_platform');
    },
  );

  t('原生载体：平台腿在另一方向 / 另一合约 → 放行', async () => {
    expect(
      await gate.openingCarrierConflict({
        client: fakeClient({}),
        accountId: ACC,
        exchange: 'bitget',
        vehicle: 'plan',
        positionMode: 'one_way',
        symbol: 'BTC-USDT-PERP',
        openSide: 'sell',
        carrier: 'native',
      }),
    ).toBeUndefined();
    expect(
      await gate.openingCarrierConflict({
        client: fakeClient({}),
        accountId: ACC,
        exchange: 'bitget',
        vehicle: 'plan',
        positionMode: 'one_way',
        symbol: 'ETH-USDT-PERP',
        openSide: 'buy',
        carrier: 'native',
      }),
    ).toBeUndefined();
  });

  t('原生载体不看交易所：读接口抛也放行（本地表是权威读源）', async () => {
    const conflict = await gate.openingCarrierConflict({
      client: fakeClient({ throwOnRead: true }),
      accountId: ACC,
      exchange: 'bitget',
      vehicle: 'plan',
      positionMode: 'one_way',
      symbol: 'ETH-USDT-PERP',
      openSide: 'buy',
      carrier: 'native',
    });
    expect(conflict).toBeUndefined();
  });
});

describe('by exchange × carrier × position mode (#1012 / #1015)', () => {
  const native = (
    exchange: 'okx' | 'bitget',
    vehicle: 'order' | 'plan' | 'order_amend' | 'plan_amend',
    positionMode: 'one_way' | 'hedge' | null = 'one_way',
  ) =>
    gate.openingCarrierConflict({
      client: fakeClient({}),
      accountId: ACC,
      exchange,
      vehicle,
      positionMode,
      symbol: 'BTC-USDT-PERP',
      openSide: 'buy',
      carrier: 'native',
    });

  test('registry: cells measured as per-order under net mode', async () => {
    const lib = await import('../apps/api/src/lib/perp-tpsl-carrier-gate');
    const scoped = lib.nativeAttachIsOrderScoped;
    expect(scoped('okx', 'order', 'one_way')).toBe(true);
    expect(scoped('bitget', 'order', 'one_way')).toBe(true);
    expect(scoped('okx', 'plan', 'one_way')).toBe(true);
    expect(scoped('okx', 'plan_amend', 'one_way')).toBe(true);
    expect(scoped('okx', 'order_amend', 'one_way')).toBe(true);
    expect(scoped('bitget', 'order_amend', 'one_way')).toBe(true);
    expect(scoped('bitget', 'plan', 'one_way')).toBe(false);
    expect(scoped('bitget', 'plan_amend', 'one_way')).toBe(false);
    expect(scoped('deribit', 'order', 'one_way')).toBe(false);
  });

  test('registry: hedge mode uses the same cells as net mode; unknown position modes are always position-level', async () => {
    const lib = await import('../apps/api/src/lib/perp-tpsl-carrier-gate');
    const scoped = lib.nativeAttachIsOrderScoped;
    for (const vehicle of [
      'order',
      'plan',
      'order_amend',
      'plan_amend',
    ] as const) {
      expect(scoped('okx', vehicle, 'hedge')).toBe(true);
      expect(scoped('bitget', vehicle, 'hedge')).toBe(
        vehicle === 'order' || vehicle === 'order_amend',
      );
      expect(scoped('okx', vehicle, null)).toBe(false);
      expect(scoped('bitget', vehicle, undefined)).toBe(false);
    }
  });

  t('OKX 普通委托：同向已有平台腿 → 放行', async () => {
    expect(await native('okx', 'order')).toBeUndefined();
  });

  t('OKX 计划委托与其事后加腿（#1015）：同向已有平台腿 → 放行', async () => {
    expect(await native('okx', 'plan')).toBeUndefined();
    expect(await native('okx', 'plan_amend')).toBeUndefined();
  });

  t(
    'Bitget 普通委托：同向已有平台腿 → 放行；计划委托（不解析预设，无此格）照拒',
    async () => {
      expect(await native('bitget', 'order')).toBeUndefined();
      expect(await native('bitget', 'plan')).toBe('carrier_conflict_platform');
    },
  );

  t(
    '双向持仓（#1015 实测按单）：两所普通委托放行；Bitget 计划委托照拒',
    async () => {
      expect(await native('okx', 'order', 'hedge')).toBeUndefined();
      expect(await native('okx', 'plan', 'hedge')).toBeUndefined();
      expect(await native('bitget', 'order', 'hedge')).toBeUndefined();
      expect(await native('bitget', 'plan', 'hedge')).toBe(
        'carrier_conflict_platform',
      );
    },
  );

  t('持仓模式未知：照拒 carrier_conflict_platform（fail-closed）', async () => {
    expect(await native('okx', 'order', null)).toBe(
      'carrier_conflict_platform',
    );
    expect(await native('okx', 'plan_amend', null)).toBe(
      'carrier_conflict_platform',
    );
  });

  t(
    'OKX 普通委托走平台载体：交易所侧原生保护读不出按单 / 整仓（scope 缺省）仍拒',
    async () => {
      const conflict = await gate.openingCarrierConflict({
        client: fakeClient({
          positionTpsl: [
            {
              symbol: 'BTC-USDT-PERP',
              positionSide: undefined,
              legs: [
                { leg: 'stopLoss', orderId: 'oco-x', triggerPrice: '60000' },
              ],
            },
          ],
        }),
        accountId: ACC,
        exchange: 'okx',
        vehicle: 'order',
        positionMode: 'one_way',
        symbol: 'BTC-USDT-PERP',
        openSide: 'buy',
        carrier: 'platform',
      });
      expect(conflict).toBe('carrier_conflict_native');
    },
  );
});

describe('gate exclusion set (#957)', () => {
  const okxLegs = [
    {
      symbol: 'ETH-USDT-PERP',
      positionSide: 'long',
      legs: [
        { leg: 'takeProfit', orderId: 'oco-1', triggerPrice: '4000' },
        { leg: 'stopLoss', orderId: 'oco-1', triggerPrice: '3000' },
      ],
    },
  ];

  t('仓位级保护单在排除集内 → 不算冲突；集外 → 照拒', async () => {
    const client = fakeClient({ positionTpsl: okxLegs });
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'ETH-USDT-PERP',
        'long',
        'sell',
        { ignoreOrderIds: new Set(['oco-1']) },
      ),
    ).toBe(false);
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'ETH-USDT-PERP',
        'long',
        'sell',
        { ignoreOrderIds: new Set(['oco-other']) },
      ),
    ).toBe(true);
  });

  t('我方计划委托按 planOrderId 排除；集外照拒', async () => {
    const plan = {
      ref: { symbol: 'BTC-USDT-PERP' },
      conditionalOrderId: 'ex-ocg-1',
      clientOrderId: '',
      status: 'active',
    };
    await conn().execute(sql`
      update hoko.perp_plan_order_requests
         set request = ${JSON.stringify({ reduceOnly: true, side: 'sell' })}::jsonb
       where id = ${LEDGER}
    `);
    const client = fakeClient({ openPlans: [plan] });
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'BTC-USDT-PERP',
        'long',
        'sell',
      ),
    ).toBe(true);
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'BTC-USDT-PERP',
        'long',
        'sell',
        { ignoreOrderIds: new Set(['ex-ocg-1']) },
      ),
    ).toBe(false);
  });

  t('平台腿按条件单 id 排除；集外照拒', async () => {
    expect(
      await gate.platformProtectionLive(ACC, 'BTC-USDT-PERP', 'long'),
    ).toBe(true);
    expect(
      await gate.platformProtectionLive(ACC, 'BTC-USDT-PERP', 'long', {
        ignoreConditionalIds: new Set([LEG]),
      }),
    ).toBe(false);
    expect(
      await gate.platformProtectionLive(ACC, 'BTC-USDT-PERP', 'long', {
        ignoreConditionalIds: new Set(['00000000-0000-4000-8000-00000000bbff']),
      }),
    ).toBe(true);
  });
});

describe('platform carrier meets per-order native protection (#1016)', () => {
  const groups = (
    ...scopes: ('order' | 'position' | 'unknown' | undefined)[]
  ) => [
    {
      symbol: 'SOL-USDT-PERP',
      positionSide: undefined,
      legs: scopes.map((scope, i) => ({
        leg: 'stopLoss',
        orderId: `n-${i}`,
        triggerPrice: '100',
        ...(scope ? { scope } : {}),
      })),
    },
  ];
  const platform = (
    exchange: 'okx' | 'bitget',
    positionTpsl: unknown[],
    positionMode: 'one_way' | 'hedge' | null = 'one_way',
  ) =>
    gate.openingCarrierConflict({
      client: fakeClient({ positionTpsl }),
      accountId: ACC,
      exchange,
      vehicle: 'order',
      positionMode,
      symbol: 'SOL-USDT-PERP',
      openSide: 'buy',
      carrier: 'platform',
    });

  test('registered cells: OKX / Bitget net and hedge mode', async () => {
    const lib = await import('../apps/api/src/lib/perp-tpsl-carrier-gate');
    const ok = lib.platformCoexistsWithOrderScoped;
    expect(ok('okx', 'one_way')).toBe(true);
    expect(ok('bitget', 'one_way')).toBe(true);
    expect(ok('okx', 'hedge')).toBe(true);
    expect(ok('bitget', 'hedge')).toBe(true);
    expect(ok('okx', null)).toBe(false);
    expect(ok('bitget', undefined)).toBe(false);
    expect(ok('deribit', 'one_way')).toBe(false);
  });

  t('单向持仓：按单 → 放行（OKX / Bitget）', async () => {
    expect(await platform('okx', groups('order'))).toBeUndefined();
    expect(
      await platform('bitget', [
        { ...groups('order', 'order')[0], positionSide: 'long' },
      ]),
    ).toBeUndefined();
  });

  t('单向持仓：整仓 → 照拒', async () => {
    expect(await platform('okx', groups('position'))).toBe(
      'carrier_conflict_native',
    );
  });

  t('单向持仓：未知 / 缺省 → 照拒（未知按整仓）', async () => {
    expect(await platform('bitget', groups('unknown'))).toBe(
      'carrier_conflict_native',
    );
    expect(await platform('okx', groups(undefined))).toBe(
      'carrier_conflict_native',
    );
  });

  t('按单与整仓并存：有一张整仓就拒', async () => {
    expect(await platform('okx', groups('order', 'position'))).toBe(
      'carrier_conflict_native',
    );
  });

  t('模式未知：按单也照拒', async () => {
    expect(await platform('okx', groups('order'), null)).toBe(
      'carrier_conflict_native',
    );
    expect(await platform('bitget', groups('order'), null)).toBe(
      'carrier_conflict_native',
    );
  });

  t('双向持仓（OKX / Bitget）：按同侧判，另一侧的整仓单不牵连', async () => {
    const hedgeGroups = (
      long: 'order' | 'position',
      short: 'order' | 'position',
    ) => [
      {
        symbol: 'SOL-USDT-PERP',
        positionSide: 'long',
        legs: [
          { leg: 'stopLoss', orderId: 'L', triggerPrice: '90', scope: long },
        ],
      },
      {
        symbol: 'SOL-USDT-PERP',
        positionSide: 'short',
        legs: [
          { leg: 'stopLoss', orderId: 'S', triggerPrice: '110', scope: short },
        ],
      },
    ];
    const open = (
      side: 'buy' | 'sell',
      g: unknown[],
      exchange: 'okx' | 'bitget' = 'bitget',
    ) =>
      gate.openingCarrierConflict({
        client: fakeClient({ positionTpsl: g }),
        accountId: ACC,
        exchange,
        vehicle: 'order',
        positionMode: 'hedge',
        symbol: 'SOL-USDT-PERP',
        openSide: side,
        carrier: 'platform',
      });
    expect(await open('buy', hedgeGroups('order', 'position'))).toBeUndefined();
    expect(await open('sell', hedgeGroups('order', 'position'))).toBe(
      'carrier_conflict_native',
    );
    expect(await open('buy', hedgeGroups('position', 'order'))).toBe(
      'carrier_conflict_native',
    );
    expect(
      await open('buy', hedgeGroups('order', 'position'), 'okx'),
    ).toBeUndefined();
    expect(await open('sell', hedgeGroups('order', 'position'), 'okx')).toBe(
      'carrier_conflict_native',
    );
  });

  t('不传 allowOrderScoped（同载体叠挂那道闸）：按单的照算在途', async () => {
    const client = fakeClient({ positionTpsl: groups('order') });
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'SOL-USDT-PERP',
        'long',
        'sell',
      ),
    ).toBe(true);
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'SOL-USDT-PERP',
        'long',
        'sell',
        { allowOrderScoped: true },
      ),
    ).toBe(false);
  });

  t('保护集编辑器：排除集与按单放行叠加，集外整仓照拒', async () => {
    const client = fakeClient({ positionTpsl: groups('order', 'position') });
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'SOL-USDT-PERP',
        'long',
        'sell',
        { allowOrderScoped: true, ignoreOrderIds: new Set(['n-1']) },
      ),
    ).toBe(false);
    expect(
      await gate.nativeProtectionLive(
        client,
        ACC,
        'SOL-USDT-PERP',
        'long',
        'sell',
        { allowOrderScoped: true },
      ),
    ).toBe(true);
  });
});
