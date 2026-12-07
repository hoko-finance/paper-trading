import { describe, expect, test } from 'bun:test';
import type { ConditionalOrder } from '@hoko/exchange-adapters';
import { stepDecimals } from './decimal';
import {
  alignTriggerAway,
  amendedPlanIntent,
  closedSidePlanLegs,
  expectedPlanDirection,
  indexPlanLedger,
  planAmendLimitSide,
  planSnapshotSeedRow,
  refPriceOf,
  toPerpPlanOrder,
} from './perp-plan';

function open(
  conditionalOrderId: string,
  clientOrderId = '',
): ConditionalOrder {
  return {
    ref: { exchange: 'bitget', marketType: 'perp', symbol: 'BTC-USDT-PERP' },
    conditionalOrderId,
    clientOrderId,
    status: 'active',
    request: {
      ref: { exchange: 'bitget', marketType: 'perp', symbol: 'BTC-USDT-PERP' },
      side: 'buy',
      quantity: '0.001',
      trigger: { source: 'mark', price: '120000', direction: 'risesTo' },
      execution: { type: 'market' },
      clientOrderId,
    },
    createdTs: 1756180800000,
  };
}

const placedRow = (over: Record<string, unknown> = {}) => ({
  clientOrderId: 'hkplan1',
  planOrderId: 'ex-1',
  status: 'placed',
  result: { planOrderId: 'ex-1', side: 'sell', reduceOnly: true },
  ...over,
});

describe('indexPlanLedger dual-key claim', () => {
  test('a clientOrderId hit claims (OKX: algoClOrdId reads back normally)', () => {
    const ledger = indexPlanLedger([placedRow()]);
    expect(ledger.claim(open('别的单号', 'hkplan1'))?.clientOrderId).toBe(
      'hkplan1',
    );
  });

  test('when clientOid reads back empty, claims by the exchange-side planOrderId (Bitget trigger)', () => {
    const ledger = indexPlanLedger([placedRow()]);
    const entry = ledger.claim(open('ex-1', ''));
    expect(entry?.clientOrderId).toBe('hkplan1');
    expect(entry?.side).toBe('sell');
    expect(entry?.reduceOnly).toBe(true);
  });

  test('neither key matches → order from another client, not claimed', () => {
    const ledger = indexPlanLedger([placedRow()]);
    expect(ledger.claim(open('ex-999', 'someone-else'))).toBeUndefined();
  });

  test('an empty clientOid does not wrongly claim a ledger row that also lacks a planOrderId', () => {
    const ledger = indexPlanLedger([
      {
        clientOrderId: 'hkplan9',
        planOrderId: null,
        status: 'rejected',
        result: null,
      },
    ]);
    expect(ledger.claim(open('ex-other', ''))).toBeUndefined();
  });

  test('ack_unknown rows are still claimed, but side/reduceOnly stay empty', () => {
    const ledger = indexPlanLedger([
      placedRow({ status: 'ack_unknown', result: null, planOrderId: null }),
    ]);
    const entry = ledger.claim(open('别的单号', 'hkplan1'));
    expect(entry?.ackUnknown).toBe(true);
    expect(entry?.side).toBeUndefined();
    expect(entry?.reduceOnly).toBeUndefined();
  });

  test('settled rows (placed without a result) are no longer treated as pending settlement', () => {
    const ledger = indexPlanLedger([
      placedRow({ result: null, planOrderId: 'ex-1' }),
    ]);
    const entry = ledger.claim(open('ex-1', ''));
    expect(entry?.clientOrderId).toBe('hkplan1');
    expect(entry?.ackUnknown).toBe(false);
    expect(entry?.side).toBeUndefined();
  });

  test('rejected rows are not pending settlement (only ack_unknown is settled)', () => {
    const ledger = indexPlanLedger([
      placedRow({ status: 'rejected', result: null }),
    ]);
    expect(ledger.claim(open('ex-1', ''))?.ackUnknown).toBe(false);
  });

  test('clientOrderId takes precedence over planOrderId (the idempotency key is the stronger key)', () => {
    const ledger = indexPlanLedger([
      placedRow({ clientOrderId: 'byClient', planOrderId: 'p-A' }),
      placedRow({ clientOrderId: 'byPlan', planOrderId: 'p-B' }),
    ]);
    expect(ledger.claim(open('p-B', 'byClient'))?.clientOrderId).toBe(
      'byClient',
    );
  });
});

describe('indexPlanLedger intent claim (the third key)', () => {
  const intent = (over: Record<string, unknown> = {}) => ({
    symbol: 'BTC-USDT-PERP',
    side: 'sell' as const,
    quantity: '0.001',
    triggerPrice: '120000',
    triggerSource: 'mark' as const,
    execution: 'market' as const,
    reduceOnly: true,
    marginMode: 'cross' as const,
    ...over,
  });
  const unknownRow = (over: Record<string, unknown> = {}) => ({
    clientOrderId: 'hkplan-timeout',
    planOrderId: null,
    status: 'ack_unknown',
    result: null,
    request: intent(),
    ...over,
  });

  test('when neither id matches, claims by "contract + size + trigger price"', () => {
    const ledger = indexPlanLedger([unknownRow()]);
    const entry = ledger.claim(open('ex-live-1', ''));
    expect(entry?.clientOrderId).toBe('hkplan-timeout');
    expect(entry?.ackUnknown).toBe(true);
  });

  test('claiming also restores side / reduceOnly (falls back to the intent snapshot when result is absent)', () => {
    const entry = indexPlanLedger([unknownRow()]).claim(open('ex-live-1', ''));
    expect(entry?.side).toBe('sell');
    expect(entry?.reduceOnly).toBe(true);
  });

  test('no claim when size or trigger price mismatch (better unclaimed than claiming the wrong row)', () => {
    expect(
      indexPlanLedger([
        unknownRow({ request: intent({ quantity: '0.002' }) }),
      ]).claim(open('ex-live-1', '')),
    ).toBeUndefined();
    expect(
      indexPlanLedger([
        unknownRow({ request: intent({ triggerPrice: '119000' }) }),
      ]).claim(open('ex-live-1', '')),
    ).toBeUndefined();
  });

  test('decimal formatting differences are not inequality (0.001 vs 0.0010)', () => {
    const ledger = indexPlanLedger([
      unknownRow({ request: intent({ quantity: '0.0010' }) }),
    ]);
    expect(ledger.claim(open('ex-live-1', ''))?.clientOrderId).toBe(
      'hkplan-timeout',
    );
  });

  test('gives up the claim when two rows have colliding intents (a wrong claim would permanently write the wrong planOrderId)', () => {
    const ledger = indexPlanLedger([
      unknownRow({ clientOrderId: 'a' }),
      unknownRow({ clientOrderId: 'b' }),
    ]);
    expect(ledger.claim(open('ex-live-1', ''))).toBeUndefined();
  });

  test('one ledger row claims only one in-flight order (claiming consumes it)', () => {
    const ledger = indexPlanLedger([unknownRow()]);
    expect(ledger.claim(open('ex-live-1', ''))?.clientOrderId).toBe(
      'hkplan-timeout',
    );
    expect(ledger.claim(open('ex-live-2', ''))).toBeUndefined();
  });

  test('settled rows do not take part in intent matching (with a planOrderId they go through the second key)', () => {
    const ledger = indexPlanLedger([
      unknownRow({ planOrderId: 'ex-other', status: 'placed' }),
    ]);
    expect(ledger.claim(open('ex-live-1', ''))).toBeUndefined();
  });

  test('rejected rows are never intent-claimed (that order was definitely not placed)', () => {
    const ledger = indexPlanLedger([unknownRow({ status: 'rejected' })]);
    expect(ledger.claim(open('ex-live-1', ''))).toBeUndefined();
  });

  test('an id hit takes precedence over intent matching (the idempotency key is the strongest key)', () => {
    const ledger = indexPlanLedger([
      unknownRow({ clientOrderId: 'byIntent' }),
      placedRow({ clientOrderId: 'byKey', planOrderId: 'ex-live-1' }),
    ]);
    expect(ledger.claim(open('ex-live-1', ''))?.clientOrderId).toBe('byKey');
  });

  test('legacy rows from before 0023 (no intent snapshot) do not take part in matching', () => {
    const ledger = indexPlanLedger([unknownRow({ request: null })]);
    expect(ledger.claim(open('ex-live-1', ''))).toBeUndefined();
  });
});

describe('plan order protection leg verification (declared list vs exchange in-flight list)', () => {
  const declared = ['takeProfit', 'stopLoss'] as const;
  const withAttached = (
    attached: ConditionalOrder['attached'],
  ): ConditionalOrder => ({ ...open('ex-9', 'hkplan9'), attached });

  test('the declared list is taken from tpsl.attached in the receipt and attached to the ledger row', () => {
    const ledger = indexPlanLedger([
      placedRow({
        result: {
          planOrderId: 'ex-1',
          side: 'buy',
          reduceOnly: false,
          tpsl: {
            templateId: 't',
            templateVersion: 1,
            attached: [
              { leg: 'takeProfit', triggerPrice: '9', source: 'mark' },
              { leg: 'stopLoss', triggerPrice: '7', source: 'mark' },
            ],
          },
        },
      }),
    ]);
    expect(ledger.claim(open('ex-1'))?.declaredTpsl).toEqual([
      'takeProfit',
      'stopLoss',
    ]);
  });

  test('both legs readable → no missing leg reported', () => {
    const row = toPerpPlanOrder(
      'okx',
      withAttached({
        takeProfit: { triggerPrice: '9', source: 'mark', execution: 'market' },
        stopLoss: { triggerPrice: '7', source: 'mark', execution: 'market' },
      }),
      { declaredTpsl: [...declared] },
    );
    expect(row.tpslMissing).toBeUndefined();
    expect(row.tpTriggerPrice).toBe('9');
  });

  test('two declared, the exchange returns one → reports exactly the missing one', () => {
    const row = toPerpPlanOrder(
      'okx',
      withAttached({
        takeProfit: { triggerPrice: '9', source: 'mark', execution: 'market' },
      }),
      { declaredTpsl: [...declared] },
    );
    expect(row.tpslMissing).toEqual(['stopLoss']);
  });

  test('ledger has no declared list (ack_unknown row) → never reports missing legs', () => {
    const row = toPerpPlanOrder('okx', withAttached(undefined), {
      side: 'buy',
    });
    expect(row.tpslMissing).toBeUndefined();
  });

  test('an empty declared array also reports nothing (nothing declared, nothing missing)', () => {
    const row = toPerpPlanOrder('okx', withAttached(undefined), {
      declaredTpsl: [],
    });
    expect(row.tpslMissing).toBeUndefined();
  });

  const platformResult = (carrier?: 'native' | 'platform') => ({
    planOrderId: 'ex-1',
    side: 'buy' as const,
    reduceOnly: false,
    tpsl: {
      templateId: 't',
      templateVersion: 1,
      ...(carrier ? { carrier } : {}),
      attached: [
        { leg: 'takeProfit' as const, triggerPrice: '9', source: 'mark' },
        { leg: 'stopLoss' as const, triggerPrice: '7', source: 'mark' },
      ],
    },
  });

  test('carrier=platform → the ledger row has no declared list (the exchange side never had these two legs)', () => {
    const ledger = indexPlanLedger([
      placedRow({ result: platformResult('platform') }),
    ]);
    expect(ledger.claim(open('ex-1'))?.declaredTpsl).toBeUndefined();
  });

  test('carrier=native and unset (legacy rows) still take part in verification', () => {
    for (const carrier of ['native', undefined] as const) {
      const ledger = indexPlanLedger([
        placedRow({ result: platformResult(carrier) }),
      ]);
      expect(ledger.claim(open('ex-1'))?.declaredTpsl).toEqual([
        'takeProfit',
        'stopLoss',
      ]);
    }
  });

  test('platform-carried plan orders: nothing readable on the exchange, and still no missing leg reported', () => {
    const ledger = indexPlanLedger([
      placedRow({ result: platformResult('platform') }),
    ]);
    const entry = ledger.claim(open('ex-1'));
    const row = toPerpPlanOrder('bitget', withAttached(undefined), entry);
    expect(row.tpslMissing).toBeUndefined();
  });
});

describe('plan order margin mode / leverage backfill (the ledger is the only source)', () => {
  const resultRow = (result: Record<string, unknown>) => ({
    clientOrderId: 'hkplan-lev',
    planOrderId: 'ex-lev',
    status: 'placed',
    result: {
      planOrderId: 'ex-lev',
      side: 'buy',
      reduceOnly: false,
      ...result,
    },
  });

  test('receipt has both → carried along on claim, landing on the panel row', () => {
    const entry = indexPlanLedger([
      resultRow({ marginMode: 'isolated', leverage: 20 }),
    ]).claim(open('ex-lev'));
    expect(entry?.marginMode).toBe('isolated');
    expect(entry?.leverage).toBe(20);
    const row = toPerpPlanOrder('okx', open('ex-lev'), entry);
    expect(row.marginMode).toBe('isolated');
    expect(row.leverage).toBe(20);
  });

  test('receipt has only the mode → only the mode is given; the leverage key is absent', () => {
    const entry = indexPlanLedger([resultRow({ marginMode: 'cross' })]).claim(
      open('ex-lev'),
    );
    expect(entry?.marginMode).toBe('cross');
    expect(entry).not.toHaveProperty('leverage');
    expect(toPerpPlanOrder('okx', open('ex-lev'), entry)).not.toHaveProperty(
      'leverage',
    );
  });

  test('receipt absent (placement timed out) → falls back to the intent snapshot, likewise mode only', () => {
    const entry = indexPlanLedger([
      {
        clientOrderId: 'hkplan-timeout',
        planOrderId: 'ex-lev',
        status: 'ack_unknown',
        result: null,
        request: {
          symbol: 'BTC-USDT-PERP',
          side: 'sell',
          quantity: '0.001',
          triggerPrice: '120000',
          triggerSource: 'mark',
          execution: 'market',
          reduceOnly: true,
          marginMode: 'isolated',
        },
      },
    ]).claim(open('ex-lev'));
    expect(entry?.marginMode).toBe('isolated');
    expect(entry).not.toHaveProperty('leverage');
  });

  test('neither present in the ledger → both keys absent; the panel does not draw the section', () => {
    const row = toPerpPlanOrder(
      'okx',
      open('ex-lev'),
      indexPlanLedger([
        {
          clientOrderId: 'hkplan-old',
          planOrderId: 'ex-lev',
          status: 'ack_unknown',
          result: null,
          request: null,
        },
      ]).claim(open('ex-lev')),
    );
    expect(row).not.toHaveProperty('marginMode');
    expect(row).not.toHaveProperty('leverage');
  });
});

describe('refPriceOf: reference price uses the same basis as the trigger source', () => {
  const ticker = { last: '100', markPrice: '101', indexPrice: '102' };

  test('each of the three sources takes its own price', () => {
    expect(refPriceOf(ticker, 'last')).toBe(100);
    expect(refPriceOf(ticker, 'mark')).toBe(101);
    expect(refPriceOf(ticker, 'index')).toBe(102);
  });

  test('last price / mark price back each other up (both are almost always present; one missing should not reject the order)', () => {
    expect(refPriceOf({ last: '100' }, 'mark')).toBe(100);
    expect(refPriceOf({ markPrice: '101' }, 'last')).toBe(101);
  });

  test('no fallback to another price when the index price is unavailable', () => {
    expect(refPriceOf({ last: '100', markPrice: '101' }, 'index')).toBeNaN();
  });
});

describe('alignTriggerAway: aligned results carry no floating-point noise', () => {
  test('pins back to the grid at the decimal places of the tick', () => {
    const aligned = alignTriggerAway(82015.20000000001, 78860, 0.1);
    expect(aligned).toBe(82015.2);
    expect(alignTriggerAway(78860.05, 78860, 0.1)).toBe(78860.1);
  });

  test('direction semantics unchanged: ceil above the current price, floor below', () => {
    expect(alignTriggerAway(100.04, 90, 0.1)).toBe(100.1);
    expect(alignTriggerAway(80.06, 90, 0.1)).toBe(80);
    expect(alignTriggerAway(90, 90, 0.1)).toBeUndefined();
  });

  test('returns as-is when the tick is missing (alignment can be skipped; the direction check still runs upstream)', () => {
    expect(alignTriggerAway(100.04, 90, 0)).toBe(100.04);
  });
});

describe('stepDecimals', () => {
  test('decimal places counted from the step; scientific notation recognized separately', () => {
    expect(stepDecimals('0.1')).toBe(1);
    expect(stepDecimals(0.001)).toBe(3);
    expect(stepDecimals('1')).toBe(0);
    expect(stepDecimals(1e-7)).toBe(7);
    expect(stepDecimals(2.5e-7)).toBe(8);
    expect(stepDecimals(undefined)).toBe(0);
  });
});

describe('toPerpPlanOrder carries the OCO group and trigger direction', () => {
  test('ledger row with oco_group_id and intent direction → carried into the snapshot row as-is', () => {
    const ledger = indexPlanLedger([
      placedRow({
        ocoGroupId: '97c22968-9827-70d6-d8e1-24946bc8e802',
        request: {
          symbol: 'BTC-USDT-PERP',
          side: 'sell',
          quantity: '0.0005',
          triggerPrice: '84956.3',
          triggerSource: 'mark',
          execution: 'market',
          reduceOnly: true,
          marginMode: 'cross',
          triggerDirection: 'risesTo',
        },
      }),
    ]);
    const entry = ledger.claim(open('ex-1'));
    expect(entry?.ocoGroupId).toBe('97c22968-9827-70d6-d8e1-24946bc8e802');
    expect(entry?.triggerDirection).toBe('risesTo');
    const row = toPerpPlanOrder('bitget', open('ex-1'), entry);
    expect(row.ocoGroupId).toBe('97c22968-9827-70d6-d8e1-24946bc8e802');
    expect(row.triggerDirection).toBe('risesTo');
  });

  test('after ungrouping (oco_group_id cleared) and legacy rows (no intent direction) → both omitted, nothing invented', () => {
    const ledger = indexPlanLedger([placedRow({ ocoGroupId: null })]);
    const entry = ledger.claim(open('ex-1'));
    expect(entry).not.toHaveProperty('ocoGroupId');
    expect(entry).not.toHaveProperty('triggerDirection');
    const row = toPerpPlanOrder('bitget', open('ex-1'), entry);
    expect(row).not.toHaveProperty('ocoGroupId');
    expect(row).not.toHaveProperty('triggerDirection');
  });

  test('direction comes from the intent snapshot, independent of side/reduceOnly taken from the receipt', () => {
    const ledger = indexPlanLedger([
      placedRow({
        request: {
          symbol: 'BTC-USDT-PERP',
          side: 'sell',
          quantity: '0.0005',
          triggerPrice: '73371.3',
          triggerSource: 'mark',
          execution: 'market',
          reduceOnly: true,
          marginMode: 'cross',
          triggerDirection: 'fallsTo',
        },
      }),
    ]);
    const entry = ledger.claim(open('ex-1'));
    expect(entry?.side).toBe('sell');
    expect(entry?.triggerDirection).toBe('fallsTo');
  });
});

describe('planSnapshotSeedRow', () => {
  const account = {
    id: '00000000-0000-4000-8000-000000000a01',
    userId: '00000000-0000-4000-8000-000000000a02',
    exchange: 'bitget' as const,
  };
  const base = {
    planOrderId: 'ex-plan-1',
    clientOrderId: 'hk-plan-1',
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
  const legs = [
    {
      leg: 'takeProfit' as const,
      triggerPrice: '99000',
      source: 'last' as const,
    },
    {
      leg: 'stopLoss' as const,
      triggerPrice: '87300',
      source: 'last' as const,
    },
  ];

  test('platform carrier: carries only tpsl, no scalar trigger prices', () => {
    const row = planSnapshotSeedRow(
      account,
      {
        ...base,
        tpsl: {
          templateId: '00000000-0000-4000-8000-000000000a03',
          templateVersion: 1,
          carrier: 'platform',
          attached: legs,
        },
      },
      intent,
      1_700_000_000_000,
    );
    expect(row.exchangeAccountId).toBe(account.id);
    expect(row.planOrderId).toBe('ex-plan-1');
    expect(row.simulated).toBe(true);
    expect(row.data.tpsl?.carrier).toBe('platform');
    expect(row.data.tpTriggerPrice).toBeUndefined();
    expect(row.data.slTriggerPrice).toBeUndefined();
    expect(row.data.triggerDirection).toBe('fallsTo');
    expect(row.data.createdTs).toBe(1_700_000_000_000);
  });

  test('native carrier: sends scalar trigger prices, no tpsl', () => {
    const row = planSnapshotSeedRow(
      account,
      {
        ...base,
        tpsl: {
          templateId: '00000000-0000-4000-8000-000000000a03',
          templateVersion: 1,
          carrier: 'native',
          attached: legs,
        },
      },
      intent,
    );
    expect(row.data.tpTriggerPrice).toBe('99000');
    expect(row.data.slTriggerPrice).toBe('87300');
    expect(row.data.tpsl).toBeUndefined();
  });

  test('no template: neither side carries either', () => {
    const row = planSnapshotSeedRow(account, base, intent);
    expect(row.data.tpsl).toBeUndefined();
    expect(row.data.tpTriggerPrice).toBeUndefined();
    expect(row.data.side).toBe('buy');
  });
});

describe('expectedPlanDirection', () => {
  test('the request field is the intent when the caller states none', () => {
    expect(expectedPlanDirection({ triggerDirection: 'risesTo' }, {})).toBe(
      'risesTo',
    );
  });

  test("the caller's intent wins over the request field", () => {
    expect(
      expectedPlanDirection(
        { triggerDirection: 'risesTo' },
        { expectTriggerDirection: 'fallsTo' },
      ),
    ).toBe('fallsTo');
  });

  test('neither stated: keep inferring (order panel plan tab)', () => {
    expect(expectedPlanDirection({}, {})).toBeUndefined();
  });
});

describe('amendedPlanIntent: the ledger intent follows the amend', () => {
  const base = {
    symbol: 'BTC-USDT-PERP',
    side: 'sell' as const,
    quantity: '0.0259',
    triggerPrice: '76000',
    triggerSource: 'mark' as const,
    execution: 'market' as const,
    reduceOnly: true,
    marginMode: 'isolated' as const,
    triggerDirection: 'fallsTo' as const,
  };

  test('changed fields are laid over the snapshot, the rest kept', () => {
    expect(
      amendedPlanIntent(base, { quantity: '0.0027', triggerPrice: '77160.3' }),
    ).toEqual({ ...base, quantity: '0.0027', triggerPrice: '77160.3' });
  });

  test('switching to limit carries the price; switching back to market drops it', () => {
    const limit = amendedPlanIntent(base, {
      execution: 'limit',
      price: '77100',
    });
    expect(limit).toEqual({ ...base, execution: 'limit', price: '77100' });
    const market = amendedPlanIntent(limit, { execution: 'market' });
    expect(market).toEqual({ ...base, execution: 'market' });
    expect(market && 'price' in market).toBe(false);
  });

  test('no snapshot to patch (pre-0023 rows) → null, never an invented one', () => {
    expect(amendedPlanIntent(null, { quantity: '0.0027' })).toBeNull();
  });
});

describe('planAmendLimitSide: a reduce-only plan order keeps its limit on the fill side (#2041)', () => {
  const base = {
    side: 'sell' as const,
    reduceOnly: true,
    execution: 'limit' as const,
    triggerPrice: '95',
    price: '94.5',
    changed: true,
  };

  test('closing a long sells: limit above the trigger is refused, at or below passes', () => {
    expect(planAmendLimitSide(base)).toBe(true);
    expect(planAmendLimitSide({ ...base, price: '95' })).toBe(true);
    expect(planAmendLimitSide({ ...base, price: '95.5' })).toBe(false);
    expect(planAmendLimitSide({ ...base, triggerPrice: '94' })).toBe(false);
  });

  test('closing a short buys: the sides flip', () => {
    const short = { ...base, side: 'buy' as const, triggerPrice: '105' };
    expect(planAmendLimitSide({ ...short, price: '105.5' })).toBe(true);
    expect(planAmendLimitSide({ ...short, price: '104.5' })).toBe(false);
  });

  test('not judged: opening orders, market execution, untouched prices, unknown side', () => {
    const bad = { ...base, price: '95.5' };
    expect(planAmendLimitSide({ ...bad, reduceOnly: false })).toBe(true);
    expect(planAmendLimitSide({ ...bad, execution: 'market' })).toBe(true);
    expect(planAmendLimitSide({ ...bad, changed: false })).toBe(true);
    expect(planAmendLimitSide({ ...bad, side: undefined })).toBe(true);
    expect(planAmendLimitSide({ ...bad, reduceOnly: undefined })).toBe(true);
    expect(planAmendLimitSide({ ...bad, price: undefined })).toBe(true);
  });

  test('sub-1e-8 ticks compare exactly', () => {
    const shib = { ...base, triggerPrice: '0.000007123' };
    expect(planAmendLimitSide({ ...shib, price: '0.000007123' })).toBe(true);
    expect(planAmendLimitSide({ ...shib, price: '0.000007124' })).toBe(false);
  });
});

describe('closedSidePlanLegs: our plan legs a confirmed-flat close cancels (#1653)', () => {
  const row = (
    id: string,
    request: Record<string, unknown> | null,
    planOrderId: string | null = `p-${id}`,
  ) => ({ id, planOrderId, request });
  const tp = { side: 'sell', reduceOnly: true, marginMode: 'isolated' };

  test('reduce-only legs closing the flattened side go, in its margin mode', () => {
    const got = closedSidePlanLegs(
      [
        row('tp', tp),
        row('sl', { ...tp, execution: 'market' }),
        row('short-tp', { ...tp, side: 'buy' }),
      ],
      { positionSide: 'long', marginMode: 'isolated' },
    );
    expect(got).toEqual([
      { id: 'tp', planOrderId: 'p-tp' },
      { id: 'sl', planOrderId: 'p-sl' },
    ]);
  });

  test('never an opening order, a leg of the other margin mode, or one it cannot read', () => {
    const got = closedSidePlanLegs(
      [
        row('entry', { side: 'sell', reduceOnly: false }),
        row('cross', { ...tp, marginMode: 'cross' }),
        row('legacy', null),
        row('no-id', tp, null),
      ],
      { positionSide: 'long', marginMode: 'isolated' },
    );
    expect(got).toEqual([]);
  });

  test('margin mode unknown on either side does not block', () => {
    const { marginMode: _, ...noMode } = tp;
    expect(
      closedSidePlanLegs([row('a', noMode)], {
        positionSide: 'long',
        marginMode: 'isolated',
      }),
    ).toEqual([{ id: 'a', planOrderId: 'p-a' }]);
    expect(
      closedSidePlanLegs([row('b', tp)], { positionSide: 'long' }),
    ).toEqual([{ id: 'b', planOrderId: 'p-b' }]);
  });
});
