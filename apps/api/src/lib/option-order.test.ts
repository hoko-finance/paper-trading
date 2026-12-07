import { describe, expect, test } from 'bun:test';
import type { Order } from '@hoko/schemas';
import {
  alignCloseBaseQty,
  alignOptionPrice,
  amendFieldChanges,
  clampToPriceBand,
  closeOrderDigestInput,
  crossingOwnSells,
  foreignReservedQty,
  MATCH_RECORD_PENDING_UQ,
  noviceOrderDigestInput,
  type OwnSell,
  optionPriceTick,
  type ReplayRow,
  replayReceipt,
  simulateStp,
  uniqueViolationConstraint,
  validateOptionBaseQty,
} from './option-order';

function sell(
  orderId: string,
  price: string,
  quantity = '1',
  filled = '0',
): Order {
  return {
    ref: { exchange: 'okx', marketType: 'option', symbol: 'BTC-X-C' },
    orderId,
    clientOrderId: `cl-${orderId}`,
    side: 'sell',
    type: 'limit',
    price,
    quantity,
    filledQuantity: filled,
    status: 'open',
    reduceOnly: false,
    createdTs: 0,
    updatedTs: 0,
  };
}
const own = (o: Order, protective = false): OwnSell => ({
  order: o,
  protective,
});

describe('simulateStp (STP fixed-point loop simulation)', () => {
  test('best ask is not our own order: converges in zero rounds, nothing to cancel', () => {
    const sim = simulateStp(
      [
        ['100', '5'],
        ['101', '5'],
      ],
      [own(sell('a', '105'))],
    );
    expect(sim.kind).toBe('converged');
    if (sim.kind === 'converged') {
      expect(sim.ask).toBe('100');
      expect(sim.toCancel).toHaveLength(0);
      expect(sim.rounds).toBe(0);
    }
  });

  test('best ask is ours, and after canceling it the second ask is ours too: a second round cancels and prices at the third level', () => {
    const sim = simulateStp(
      [
        ['100', '1'],
        ['101', '1'],
        ['102', '3'],
      ],
      [own(sell('a', '100')), own(sell('b', '101'))],
    );
    expect(sim.kind).toBe('converged');
    if (sim.kind === 'converged') {
      expect(sim.ask).toBe('102');
      expect(sim.toCancel.map((o) => o.order.orderId).sort()).toEqual([
        'a',
        'b',
      ]);
    }
  });

  test('top level is a protective order placed on behalf of the user: cannot be canceled nor priced through → blocked_protective', () => {
    const sim = simulateStp(
      [
        ['100', '1'],
        ['101', '2'],
      ],
      [own(sell('tp', '100'), true)],
    );
    expect(sim.kind).toBe('blocked_protective');
  });

  test('protective and regular orders at the same level: after canceling the regular one, still blocked by the protective one → blocked_protective', () => {
    const sim = simulateStp(
      [
        ['100', '2'],
        ['101', '2'],
      ],
      [own(sell('x', '100')), own(sell('tp', '100'), true)],
    );
    expect(sim.kind).toBe('blocked_protective');
  });

  test('still not clear after three rounds: unconverged (caller returns 409 with zero cancels)', () => {
    const sim = simulateStp(
      [
        ['100', '1'],
        ['101', '1'],
        ['102', '1'],
        ['103', '1'],
      ],
      [
        own(sell('a', '100')),
        own(sell('b', '101')),
        own(sell('c', '102')),
        own(sell('d', '103')),
      ],
    );
    expect(sim.kind).toBe('unconverged');
  });

  test('our order has only a partial remainder: converges immediately if others still rest at that price after deducting it', () => {
    const sim = simulateStp([['100', '5']], [own(sell('a', '100', '2', '0'))]);
    expect(sim.kind).toBe('converged');
    if (sim.kind === 'converged') {
      expect(sim.ask).toBe('100');
      expect(sim.toCancel).toHaveLength(1);
    }
  });

  test('empty book side: no_liquidity (no order placed)', () => {
    expect(simulateStp([], []).kind).toBe('no_liquidity');
  });
});

describe('uniqueViolationConstraint (identifies the constraint name of a unique violation, audit R1)', () => {
  test('constraint_name directly on the driver error', () => {
    expect(
      uniqueViolationConstraint({
        code: '23505',
        constraint_name: MATCH_RECORD_PENDING_UQ,
      }),
    ).toBe(MATCH_RECORD_PENDING_UQ);
  });

  test('wrapped error (cause.constraint_name)', () => {
    expect(
      uniqueViolationConstraint({
        message: 'insert failed',
        cause: {
          code: '23505',
          constraint_name: 'orders_client_order_id_unique',
        },
      }),
    ).toBe('orders_client_order_id_unique');
  });

  test('extracts the constraint name from message when only the standard text is available', () => {
    expect(
      uniqueViolationConstraint({
        message:
          'duplicate key value violates unique constraint "orders_match_record_pending_uq"',
      }),
    ).toBe(MATCH_RECORD_PENDING_UQ);
  });

  test('text in cause.message is recognized too', () => {
    expect(
      uniqueViolationConstraint({
        message: 'query failed',
        cause: {
          message:
            'duplicate key value violates unique constraint "orders_client_order_id_unique"',
        },
      }),
    ).toBe('orders_client_order_id_unique');
  });

  test('constraint name unavailable (not a unique violation / bare error) returns undefined', () => {
    expect(uniqueViolationConstraint(new Error('boom'))).toBeUndefined();
    expect(uniqueViolationConstraint(null)).toBeUndefined();
    expect(uniqueViolationConstraint('str')).toBeUndefined();
  });
});

describe('foreignReservedQty (size reserved by same-direction orders from other clients, audit R2)', () => {
  const known = (exIds: string[] = [], clIds: string[] = []) => ({
    exchangeOrderIds: new Set(exIds),
    clientOrderIds: new Set(clIds),
  });

  test('same contract and direction remainders with no matching local row count as reserved', () => {
    const qty = foreignReservedQty(
      [sell('x1', '100', '2', '0.5'), sell('x2', '101', '1', '0')],
      'BTC-X-C',
      'sell',
      known(),
    );
    expect(qty).toBeCloseTo(2.5, 9);
  });

  test('deduplicates by exchangeOrderId: rows already local are not counted twice', () => {
    const qty = foreignReservedQty(
      [sell('x1', '100', '2'), sell('x2', '101', '1')],
      'BTC-X-C',
      'sell',
      known(['x1']),
    );
    expect(qty).toBe(1);
  });

  test('deduplicates by clientOrderId: the window before the local row gets its exchange order id', () => {
    const qty = foreignReservedQty(
      [sell('x1', '100', '2'), sell('x2', '101', '1')],
      'BTC-X-C',
      'sell',
      known([], ['cl-x1']),
    );
    expect(qty).toBe(1);
  });

  test('orders on other contracts / the opposite direction are excluded', () => {
    const other = sell('y1', '100', '3');
    other.ref = { ...other.ref, symbol: 'ETH-Y-C' };
    const buy = sell('y2', '100', '3');
    buy.side = 'buy';
    expect(foreignReservedQty([other, buy], 'BTC-X-C', 'sell', known())).toBe(
      0,
    );
  });

  test('the remainder of an overfilled order counts as 0 (no negative reservation)', () => {
    expect(
      foreignReservedQty(
        [sell('x1', '100', '1', '1.2')],
        'BTC-X-C',
        'sell',
        known(),
      ),
    ).toBe(0);
  });
});

describe('noviceOrderDigestInput / closeOrderDigestInput (plaintext of the idempotency digest, audit R4)', () => {
  const noviceReq = (patch: Record<string, unknown> = {}) =>
    ({
      auditId: 'a1',
      symbol: 'BTC-27MAR26-70000-C',
      priceOption: 'best',
      match: {},
      ...patch,
    }) as Parameters<typeof noviceOrderDigestInput>[0];

  test('same effective request → same plaintext (stable key order / default fields)', () => {
    expect(noviceOrderDigestInput(noviceReq(), 30)).toBe(
      noviceOrderDigestInput(noviceReq(), 30),
    );
  });

  test('different symbol / ttl / template → different plaintext', () => {
    const base = noviceOrderDigestInput(noviceReq(), 30);
    expect(
      noviceOrderDigestInput(noviceReq({ symbol: 'BTC-27MAR26-80000-C' }), 30),
    ).not.toBe(base);
    expect(noviceOrderDigestInput(noviceReq(), 60)).not.toBe(base);
    expect(
      noviceOrderDigestInput(noviceReq({ templateId: 't1' }), 30),
    ).not.toBe(base);
  });

  test('customPrice is ignored for non-custom tiers (same digest whether passed or not)', () => {
    expect(noviceOrderDigestInput(noviceReq({ customPrice: '0.05' }), 30)).toBe(
      noviceOrderDigestInput(noviceReq(), 30),
    );
    expect(
      noviceOrderDigestInput(
        noviceReq({ priceOption: 'custom', customPrice: '0.05' }),
        30,
      ),
    ).not.toBe(
      noviceOrderDigestInput(
        noviceReq({ priceOption: 'custom', customPrice: '0.06' }),
        30,
      ),
    );
  });

  const closeReq = (patch: Record<string, unknown> = {}) =>
    ({
      exchange: 'okx',
      symbol: 'BTC-27MAR26-70000-C',
      positionSide: 'long',
      baseQty: '0.02',
      ...patch,
    }) as Parameters<typeof closeOrderDigestInput>[0];

  test('close: contracts excluded from the digest, size decimal-normalized, execution defaults applied', () => {
    expect(closeOrderDigestInput(closeReq({ contracts: '2' }))).toBe(
      closeOrderDigestInput(closeReq()),
    );
    expect(closeOrderDigestInput(closeReq({ baseQty: '0.020' }))).toBe(
      closeOrderDigestInput(closeReq()),
    );
    expect(closeOrderDigestInput(closeReq({ execution: 'limit' }))).toBe(
      closeOrderDigestInput(closeReq()),
    );
  });

  test('close: market path ignores price, limit path includes it', () => {
    expect(
      closeOrderDigestInput(closeReq({ execution: 'market', price: '0.1' })),
    ).toBe(closeOrderDigestInput(closeReq({ execution: 'market' })));
    expect(closeOrderDigestInput(closeReq({ price: '0.1' }))).not.toBe(
      closeOrderDigestInput(closeReq({ price: '0.2' })),
    );
  });

  test('close: different size / direction / limit changed to market → different plaintext', () => {
    const base = closeOrderDigestInput(closeReq());
    expect(closeOrderDigestInput(closeReq({ baseQty: '0.03' }))).not.toBe(base);
    expect(closeOrderDigestInput(closeReq({ positionSide: 'short' }))).not.toBe(
      base,
    );
    expect(closeOrderDigestInput(closeReq({ execution: 'market' }))).not.toBe(
      base,
    );
  });
});

describe('crossingOwnSells (STP crossing check for simple-mode buys, audit R5)', () => {
  test('own sells at an equal or lower price count as crossing; higher prices do not', () => {
    const open = [sell('a', '0.05'), sell('b', '0.049'), sell('c', '0.051')];
    const hit = crossingOwnSells(open, 'BTC-X-C', 0.05);
    expect(hit.map((o) => o.orderId).sort()).toEqual(['a', 'b']);
  });

  test('other contracts / buy direction / orders without a price are excluded', () => {
    const other = sell('x', '0.04');
    other.ref = { ...other.ref, symbol: 'ETH-Y-C' };
    const buy = sell('y', '0.04');
    buy.side = 'buy';
    const noPrice = sell('z', '0.04');
    (noPrice as { price?: string }).price = undefined;
    expect(crossingOwnSells([other, buy, noPrice], 'BTC-X-C', 0.05)).toEqual(
      [],
    );
  });

  test('last-digit decimal representation differences are not missed (tolerance on the samePrice scale)', () => {
    expect(
      crossingOwnSells([sell('a', '0.3')], 'BTC-X-C', 0.1 + 0.2),
    ).toHaveLength(1);
  });

  test('no crossing check for non-positive buy prices (rejected upstream; this is only a fallback)', () => {
    expect(crossingOwnSells([sell('a', '0.05')], 'BTC-X-C', 0)).toEqual([]);
  });
});

describe('replayReceipt (idempotent replay receipts are built entirely from the persisted row, audit R4)', () => {
  const row = (patch: Partial<ReplayRow> = {}): ReplayRow => ({
    id: 'uuid-1',
    exchange: 'okx',
    symbol: 'BTC-27MAR26-70000-C',
    clientOrderId: 'hkabc',
    exchangeOrderId: 'ex-1',
    side: 'buy',
    price: '0.05',
    quantity: '0.02',
    status: 'open',
    simulated: true,
    orderIntent: 'market',
    timeInForce: 'gtc',
    ttlMinutes: 30,
    tpsl: null,
    raw: { priceOption: 'best', lots: '2' },
    ...patch,
  });

  test('ref / size / environment all come from the row: contracts read back from raw.lots, base from the quantity column', () => {
    const r = replayReceipt(row());
    expect(r.ref).toEqual({
      exchange: 'okx',
      marketType: 'option',
      symbol: 'BTC-27MAR26-70000-C',
    });
    expect(r.quantity).toBe('2');
    expect(r.baseQty).toBe('0.02');
    expect(r.price).toBe('0.05');
    expect(r.simulated).toBe(true);
    expect(r.orderType).toBe('market');
    expect(r.timeInForce).toBe('gtc');
    expect(r.ttlMinutes).toBe(30);
  });

  test('old rows from before the migration have no lots: falls back to the base basis instead of inventing a contract count', () => {
    const r = replayReceipt(row({ raw: { priceOption: 'best' } }));
    expect(r.quantity).toBe('0.02');
    expect(r.baseQty).toBe('0.02');
  });

  test('optional fields absent from the row do not appear in the receipt', () => {
    const r = replayReceipt(
      row({ orderIntent: null, timeInForce: null, ttlMinutes: null }),
    );
    expect('orderType' in r).toBe(false);
    expect('timeInForce' in r).toBe(false);
    expect('ttlMinutes' in r).toBe(false);
    expect('tpsl' in r).toBe(false);
  });
});

describe('settleGoneOrder (local terminal settlement after order_gone)', () => {
  test('looks up the order first, then writes back; both UPDATEs carry a CAS on the in-flight status set', async () => {
    const src = await Bun.file(
      new URL('./option-order.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('async function settleGoneOrder'),
      src.indexOf('export type AmendOptionOrderResult'),
    );
    expect(fn.indexOf('client.getOrder')).toBeLessThan(
      fn.indexOf("status: 'canceled'"),
    );
    expect(fn).toMatch(
      /err instanceof OrderGoneError\)[\s\S]{0,200}status: 'canceled'/,
    );
    expect(fn).toContain('inArray(orders.status, [...OPEN_STATUSES])');
    expect(
      (fn.match(/\.where\(target\)/g)?.length ?? 0) +
        (fn.match(/settleOrdersWithFillNotify\(\s*target,/g)?.length ?? 0),
    ).toBe(2);
    expect(fn).toContain('eq(orders.exchange, exchange)');
    expect(fn).toContain("eq(orders.marketType, 'option')");
    expect(fn).not.toMatch(/throw /);
  });

  test('both the cancel and amend paths are wired to settlement', async () => {
    const src = await Bun.file(
      new URL('./option-order.ts', import.meta.url),
    ).text();
    const cancel = src.slice(
      src.indexOf('export async function cancelOptionOrder'),
      src.indexOf('async function settleGoneOrder'),
    );
    const amend = src.slice(
      src.indexOf('export async function amendOptionOrder'),
      src.indexOf('const CLOSE_MARKET_SLIPPAGE'),
    );
    for (const fn of [cancel, amend]) {
      expect(fn).toMatch(
        /err instanceof OrderGoneError\) \{[\s\S]{0,200}settleGoneOrder\([\s\S]{0,200}return fail\(422, 'order_gone'\)/,
      );
    }
  });
});

describe('plan order size validation validateOptionBaseQty', () => {
  test('rejects below the minimum order size', () => {
    expect(validateOptionBaseQty(0.05, { minTradeSize: '0.1' })).toBe(
      'min_size_not_met',
    );
  });

  test('exactly the minimum order size is allowed (floating-point tail error must not cause false rejections)', () => {
    expect(validateOptionBaseQty(0.1, { minTradeSize: '0.1' })).toBeUndefined();
    expect(
      validateOptionBaseQty(0.1 + 1e-15, { minTradeSize: '0.1' }),
    ).toBeUndefined();
  });

  test('rejects sizes off the size step grid', () => {
    expect(validateOptionBaseQty(0.15, { lotSize: '0.1' })).toBe(
      'invalid_quantity_step',
    );
    expect(validateOptionBaseQty(0.3, { lotSize: '0.1' })).toBeUndefined();
  });

  test('step tolerance is in grid units: a deviation of exactly one step is still detected on fine steps like 1e-8', () => {
    expect(validateOptionBaseQty(0.000000015, { lotSize: '0.00000001' })).toBe(
      'invalid_quantity_step',
    );
    expect(
      validateOptionBaseQty(0.00000002, { lotSize: '0.00000001' }),
    ).toBeUndefined();
  });

  test('not checked when the chain provides no parameters (fail-open; left to adapter validation at trigger time)', () => {
    expect(validateOptionBaseQty(0.0001, {})).toBeUndefined();
    expect(
      validateOptionBaseQty(0.0001, { minTradeSize: '0', lotSize: '0' }),
    ).toBeUndefined();
  });
});

describe('clampToPriceBand (audit T3: slippage buffer must not push the close price outside the price band)', () => {
  test('sell: buffered price below the lowest sell price → clamped to the band edge (previously the whole order was rejected with 51006)', () => {
    expect(clampToPriceBand('0.14985', 'sell', { minSell: '0.178' })).toBe(
      '0.178',
    );
  });

  test('sell: buffered price already within the band → kept as-is (no needless markup)', () => {
    expect(clampToPriceBand('0.2', 'sell', { minSell: '0.178' })).toBe('0.2');
  });

  test('buy: buffered price above the highest buy price → clamped to the band edge', () => {
    expect(clampToPriceBand('0.25', 'buy', { maxBuy: '0.22' })).toBe('0.22');
    expect(clampToPriceBand('0.2', 'buy', { maxBuy: '0.22' })).toBe('0.2');
  });

  test('no band / other side of the band missing / unavailable → returned as-is, never blocking a close', () => {
    expect(clampToPriceBand('0.14985', 'sell', undefined)).toBe('0.14985');
    expect(clampToPriceBand('0.14985', 'sell', {})).toBe('0.14985');
    expect(clampToPriceBand('0.14985', 'sell', { maxBuy: '0.3' })).toBe(
      '0.14985',
    );
  });
});

const readSrc = () =>
  Bun.file(new URL('./option-order.ts', import.meta.url)).text();

describe('alignCloseBaseQty (aligns close size to the contract grid)', () => {
  test('rounds down to the step, never exceeding the position', () => {
    const r = alignCloseBaseQty(0.157, { lotSize: 0.01, minTradeSize: 0.01 });
    expect(r).toEqual({ ok: true, qty: 0.15 });
  });
  test('an integral step count with floating-point residue still counts as whole steps (tolerance in grid units)', () => {
    const r = alignCloseBaseQty(0.3, { lotSize: 0.1, minTradeSize: 0.1 });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.qty).toBeCloseTo(0.3, 12);
  });
  test('0 after rounding → no_closable_quantity', () => {
    expect(
      alignCloseBaseQty(0.004, { lotSize: 0.01, minTradeSize: 0.01 }),
    ).toEqual({ ok: false, code: 'no_closable_quantity' });
  });
  test('below the minimum after rounding → MIN_SIZE_NOT_MET (same code as the adapter rejection)', () => {
    expect(
      alignCloseBaseQty(0.05, { lotSize: 0.01, minTradeSize: 0.1 }),
    ).toEqual({ ok: false, code: 'MIN_SIZE_NOT_MET' });
  });
  test('missing metadata (0) skips that step: fail-open', () => {
    expect(alignCloseBaseQty(0.157, { lotSize: 0, minTradeSize: 0 })).toEqual({
      ok: true,
      qty: 0.157,
    });
  });
  test('in doClose, grid alignment runs before cancelCloseConflicts, and unavailable metadata does not block', async () => {
    const src = await readSrc();
    const fn = src.slice(
      src.indexOf('async function doClose('),
      src.indexOf('async function cancelCloseConflicts('),
    );
    const meta = fn.indexOf('optionInstrumentMeta(');
    const align = fn.indexOf('alignCloseBaseQty(');
    const cancel = fn.indexOf('await cancelCloseConflicts(');
    expect(meta).toBeGreaterThan(0);
    expect(align).toBeGreaterThan(meta);
    expect(cancel).toBeGreaterThan(align);
    expect(fn.slice(meta, align)).toMatch(
      /\.catch\([\s\S]{0,300}return undefined/,
    );
  });
});

describe('postOnly terminal lookup (audit O-L2)', () => {
  test('both the order placement path and the pro-mode confirmTerminal cover postOnly', async () => {
    const src = await readSrc();
    const block = src.slice(
      src.indexOf('let terminal: Order | null = null;'),
      src.indexOf('// 成交量换算回执口径'),
    );
    expect(block).toContain("exec.timeInForce === 'postOnly'");
    expect(block).toMatch(/confirmIocOutcome\([\s\S]{0,120}exec\.timeInForce/);
    const pro = src.slice(
      src.indexOf('export async function placeProOptionOrder'),
      src.indexOf('export type CancelOptionOrderResult'),
    );
    expect(pro).toMatch(
      /confirmTerminal:[\s\S]{0,160}req\.timeInForce === 'postOnly'/,
    );
  });
  test('postOnly reading back in-flight returns null immediately (resting is a normal outcome; no retry, partiallyFilled not accepted)', async () => {
    const src = await readSrc();
    const fn = src.slice(src.indexOf('async function confirmIocOutcome('));
    expect(fn).toContain("const attempts = mode === 'postOnly' ? 1 : 3;");
    expect(fn).toMatch(
      /return o;[\s\S]{0,80}if \(mode === 'postOnly'\) return null;[\s\S]{0,400}lastPartial = o;/,
    );
  });
});

describe('settleCanceledOrder (read-then-write settlement after a successful cancel)', () => {
  test('cancelOptionOrder goes through settleCanceledOrder after a successful cancel; no blind writes remain in the function', async () => {
    const src = await readSrc();
    const cancel = src.slice(
      src.indexOf('export async function cancelOptionOrder'),
      src.indexOf('async function settleCanceledOrder('),
    );
    expect(cancel.indexOf('client.cancelOrder')).toBeLessThan(
      cancel.indexOf('await settleCanceledOrder('),
    );
    expect(cancel).not.toContain("status: 'canceled'");
    expect(cancel).toMatch(
      /err instanceof OrderGoneError\) \{[\s\S]{0,200}settleGoneOrder\([\s\S]{0,200}return fail\(422, 'order_gone'\)/,
    );
  });
  test('looks up the order (retrying once on failure) then writes back; write-back carries an in-flight status-set CAS; never throws', async () => {
    const src = await readSrc();
    const fn = src.slice(
      src.indexOf('async function settleCanceledOrder('),
      src.indexOf('async function settleGoneOrder('),
    );
    const firstWrite = Math.min(
      ...[
        fn.indexOf('settleOrdersWithFillNotify('),
        fn.indexOf('db.update(orders)'),
      ].filter((i) => i >= 0),
    );
    expect(firstWrite).toBeLessThan(Number.POSITIVE_INFINITY);
    expect(fn.indexOf('client.getOrder')).toBeLessThan(firstWrite);
    expect(fn).toContain('attempt < 2');
    expect(fn).toContain('err instanceof OrderGoneError');
    expect(fn).toContain('inArray(orders.status, [...OPEN_STATUSES])');
    expect(fn).toContain('eq(orders.exchange, exchange)');
    expect(fn).toContain("eq(orders.marketType, 'option')");
    expect(fn).toContain('filledQuantity: final.filledQuantity');
    expect(fn).not.toMatch(/throw /);
  });
  test('#438 no write without a terminal read, left to reconciliation; only gone and terminal reads are persisted', async () => {
    const src = await readSrc();
    const fn = src.slice(
      src.indexOf('async function settleCanceledOrder('),
      src.indexOf('async function settleGoneOrder('),
    );
    expect(fn).not.toContain('writing canceled blind');
    expect(fn).not.toMatch(
      /includes\(final\.status\)\s*\?\s*final\.status\s*:\s*'canceled'/,
    );
    const bail = fn.indexOf('leaving in flight for reconcile');
    expect(bail).toBeGreaterThan(0);
    expect(bail).toBeLessThan(fn.indexOf('settleOrdersWithFillNotify('));
    expect(fn).toMatch(
      /!gone &&\s*!\(final && \(TERMINAL_STATUSES as readonly string\[\]\)\.includes\(final\.status\)\)[\s\S]{0,300}?return;/,
    );
  });
});

describe('optionPriceTick (option price tick tiered by price level)', () => {
  const btcUsd = {
    tickSize: 0.0001,
    tickSizeSteps: [{ abovePrice: 0.005, tickSize: 0.0005 }],
  };

  test('low tier uses the base tick, high tier uses its tier from the ladder', () => {
    expect(optionPriceTick(btcUsd, 0.004)).toBe(0.0001);
    expect(optionPriceTick(btcUsd, 0.02)).toBe(0.0005);
  });

  test('at the boundary (exactly abovePrice) takes the coarser tier', () => {
    expect(optionPriceTick(btcUsd, 0.005)).toBe(0.0005);
  });

  test('falls back to the base tick without a ladder table', () => {
    expect(optionPriceTick({ ...btcUsd, tickSizeSteps: [] }, 0.02)).toBe(
      0.0001,
    );
  });

  test('with several tiers, takes the coarsest tier in the matching range', () => {
    const meta = {
      ...btcUsd,
      tickSizeSteps: [
        { abovePrice: 0.005, tickSize: 0.0005 },
        { abovePrice: 0.05, tickSize: 0.001 },
      ],
    };
    expect(optionPriceTick(meta, 0.06)).toBe(0.001);
    expect(optionPriceTick(meta, 0.01)).toBe(0.0005);
  });
});

describe('alignOptionPrice (buy floor / sell ceil, never past the price the user entered)', () => {
  test('buy rounds down: never pushed above the ask the user set', () => {
    expect(alignOptionPrice('0.0064', 0.0005, 'buy')).toBe('0.006');
  });

  test('sell rounds up: never pushed below the bid the user set', () => {
    expect(alignOptionPrice('0.0061', 0.0005, 'sell')).toBe('0.0065');
  });

  test('a price already on the grid is unchanged (in both directions)', () => {
    expect(alignOptionPrice('0.0065', 0.0005, 'buy')).toBe('0.0065');
    expect(alignOptionPrice('0.0065', 0.0005, 'sell')).toBe('0.0065');
  });

  test('floating-point noise does not make ceil jump a tick, and the output has no tail', () => {
    expect(alignOptionPrice('0.3', 0.1, 'sell')).toBe('0.3');
    expect(alignOptionPrice('0.00651', 0.0005, 'buy')).toBe('0.0065');
    expect(alignOptionPrice('69797.729999999996', 0.01, 'buy')).toBe(
      '69797.73',
    );
  });

  test('returns as-is when the tick is unavailable (fail-open; the adapter is the fallback)', () => {
    expect(alignOptionPrice('0.0064', 0, 'buy')).toBe('0.0064');
  });

  test('buy price below one tick: does not become 0 (0 is not a valid order price)', () => {
    expect(alignOptionPrice('0.00003', 0.0001, 'buy')).toBe('0.00003');
  });
});

describe('amendFieldChanges (compares after alignment, sending only fields that really changed)', () => {
  const live = { price: '0.006', quantity: '1', side: 'buy' };

  test('same as the current value after alignment = unchanged', () => {
    expect(amendFieldChanges({ newPrice: '0.006' }, [live]).noop).toBe(true);
  });

  test('one tick of actual change after alignment = changed, and sent', () => {
    const c = amendFieldChanges({ newPrice: '0.0065' }, [live]);
    expect(c).toEqual({ noop: false, price: true, quantity: false });
  });

  test('compares numbers, not strings: two spellings of the same price are not a change', () => {
    expect(amendFieldChanges({ newPrice: '0.00600' }, [live]).noop).toBe(true);
    expect(amendFieldChanges({ newQuantity: '1.0' }, [live]).noop).toBe(true);
  });

  test('size-only change: price is not sent when unchanged', () => {
    const c = amendFieldChanges({ newPrice: '0.006', newQuantity: '2' }, [
      live,
    ]);
    expect(c).toEqual({ noop: false, price: false, quantity: true });
  });

  test('neither field given = unchanged (sending would be a wasted trip)', () => {
    expect(amendFieldChanges({}, [live]).noop).toBe(true);
  });

  test('noop requires both fields to match the same reference, not stitched across references', () => {
    const refs = [
      { price: '0.006', quantity: '1' },
      { price: '0.0065', quantity: '2' },
    ];
    expect(
      amendFieldChanges({ newPrice: '0.006', newQuantity: '2' }, refs).noop,
    ).toBe(false);
  });

  test('sent when references disagree: skipped only when all agree nothing changed', () => {
    const refs = [
      { price: '0.006', quantity: '1' },
      { price: '0.0064', quantity: '1' },
    ];
    const c = amendFieldChanges({ newPrice: '0.006', newQuantity: '2' }, refs);
    expect(c).toEqual({ noop: false, price: true, quantity: true });
  });

  test('no reference at all = no conclusion: the whole amend is sent with every field intact', () => {
    const c = amendFieldChanges({ newPrice: '0.006', newQuantity: '1' }, []);
    expect(c).toEqual({ noop: false, price: true, quantity: true });
  });
});

describe('amendOptionOrder wiring (alignment before comparison)', () => {
  test('aligns by direction first, then checks no_changes against the aligned values', async () => {
    const src = await Bun.file(
      new URL('./option-order.ts', import.meta.url),
    ).text();
    const fn = src.slice(
      src.indexOf('export async function amendOptionOrder'),
      src.indexOf('const CLOSE_MARKET_SLIPPAGE'),
    );
    const align = fn.indexOf('alignOptionPrice(');
    const compare = fn.indexOf('amendFieldChanges(');
    expect(align).toBeGreaterThan(-1);
    expect(compare).toBeGreaterThan(align);
    expect(fn).toMatch(
      /amendFieldChanges\(\s*\{ newPrice: sentPrice, newQuantity: req\.newQuantity \}/,
    );
    expect(fn).toMatch(/priceRounding: side === 'buy' \? 'down' : 'up'/);
  });
});

describe('in-process cache keys must not collide (opt:inst family)', () => {
  const keysOf = (src: string) =>
    [
      ...src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
        .matchAll(/cached\(\s*`([^`]+)`/g),
    ].map((m) => (m[1] as string).replace(/\$\{[^}]*\}/g, '*'));

  test('the lib trading rules and the route InstrumentMeta do not share a key', async () => {
    const lib = await Bun.file(
      new URL('./option-order.ts', import.meta.url),
    ).text();
    const route = await Bun.file(
      new URL('../routes/options.ts', import.meta.url),
    ).text();
    const inst = (src: string) =>
      keysOf(src).filter((k) => k.startsWith('opt:inst'));
    expect(inst(lib).length).toBe(1);
    expect(inst(route).length).toBe(1);
    expect(inst(lib)).not.toEqual(inst(route));
  });

  test('opt:book is still the same entry shared by both (same shape, intentional)', async () => {
    const lib = await Bun.file(
      new URL('./option-order.ts', import.meta.url),
    ).text();
    const route = await Bun.file(
      new URL('../routes/options.ts', import.meta.url),
    ).text();
    const book = (src: string) =>
      keysOf(src).filter((k) => k.startsWith('opt:book:'));
    expect(book(lib)).toEqual(book(route));
    expect(book(lib).length).toBe(1);
  });

  test('same rule on the perp side (control group)', async () => {
    const lib = await Bun.file(
      new URL('./perp-order.ts', import.meta.url),
    ).text();
    const route = await Bun.file(
      new URL('../routes/perps.ts', import.meta.url),
    ).text();
    const inst = (src: string) =>
      keysOf(src).filter((k) => k.startsWith('perp:inst'));
    expect(inst(lib)).not.toEqual(inst(route));
  });
});

describe('amendFieldChanges: never sends an empty amend', () => {
  test('exhausts all combinations of 0/1/2 references × given values', () => {
    const vals = [undefined, '1', '2'];
    const refVals = [null, undefined, '1', '2'];
    const one = refVals.flatMap((p) =>
      refVals.map((q) => ({ price: p, quantity: q })),
    );
    const refSets = [
      [] as typeof one,
      ...one.map((r) => [r]),
      ...one.flatMap((a) => one.map((b) => [a, b])),
    ];
    let n = 0;
    for (const newPrice of vals) {
      for (const newQuantity of vals) {
        for (const refs of refSets) {
          const c = amendFieldChanges({ newPrice, newQuantity }, refs);
          n++;
          expect(c.noop || c.price || c.quantity).toBe(true);
          if (newPrice === undefined) expect(c.price).toBe(false);
          if (newQuantity === undefined) expect(c.quantity).toBe(false);
        }
      }
    }
    expect(n).toBeGreaterThan(2000);
  });
});
