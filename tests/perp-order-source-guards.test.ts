import { describe, expect, test } from 'bun:test';
import { API_LIB_DIR, functionBody } from './helpers/source-scan';

describe('settleGonePerpOrder (local terminal settlement after order_gone)', () => {
  test('looks up the order first, then writes back; both UPDATEs carry a CAS on the in-flight status set', async () => {
    const fn = functionBody(API_LIB_DIR, 'settleGonePerpOrder');
    expect(fn.length).toBeGreaterThan(0);
    expect(fn.indexOf('client.getOrder')).toBeLessThan(
      fn.indexOf("status: 'canceled'"),
    );
    expect(fn).toMatch(
      /const gone = readError instanceof OrderGoneError;\s*if \(!gone\) \{[\s\S]{0,600}?return;\s*\}\s*await db/,
    );
    expect(fn).toMatch(/attempt < 2 && !final/);
    expect(fn).toMatch(/if \(e instanceof OrderGoneError\) break;/);
    expect(fn).toContain('inArray(orders.status, [...OPEN_STATUSES])');
    expect(
      (fn.match(/\.where\(target\)/g)?.length ?? 0) +
        (fn.match(/settleOrdersWithFillNotify\(\s*target,/g)?.length ?? 0),
    ).toBe(2);
    expect(fn).toContain('eq(orders.exchange, exchange)');
    expect(fn).toContain("eq(orders.marketType, 'perp')");
    expect(fn).not.toMatch(/throw /);
  });

  test('both the cancel and amend paths are wired to settlement', async () => {
    const cancel = functionBody(API_LIB_DIR, 'cancelPerpOrder');
    const amend = functionBody(API_LIB_DIR, 'amendPerpOrder');
    for (const fn of [cancel, amend]) {
      expect(fn).toMatch(
        /e instanceof OrderGoneError\) \{[\s\S]{0,240}settleGonePerpOrder\([\s\S]{0,240}return fail\(422, 'order_gone'\)/,
      );
    }
  });

  test('⑤ a successful cancel goes through settleGonePerpOrder (ackedCanceled), no more blind write of canceled', async () => {
    const cancel = functionBody(API_LIB_DIR, 'cancelPerpOrder');
    const success = cancel.slice(
      cancel.indexOf('client.cancelOrder'),
      cancel.indexOf('[audit] perp order canceled'),
    );
    expect(success).not.toContain("status: 'canceled'");
    expect(success).toMatch(
      /settleGonePerpOrder\([\s\S]{0,160}\{ ackedCanceled: true \}/,
    );
    expect(cancel).toContain('return { ok: true };');

    const fn = functionBody(API_LIB_DIR, 'settleGonePerpOrder');
    expect(fn).toMatch(
      /filledQuantity: final\.filledQuantity,[\s\S]{0,80}avgFillPrice: final\.avgFillPrice/,
    );
    expect(fn).not.toMatch(/ackedCanceled && stillOpen \? 'canceled'/);
    expect(fn).toMatch(
      /if \(opts\?\.ackedCanceled && stillOpen\) \{[\s\S]{0,300}?return;\s*\}/,
    );
    expect(fn).toMatch(
      /if \(!gone\) \{[\s\S]{0,400}?read-back failed twice[\s\S]{0,300}?return;/,
    );
    expect(fn).not.toContain('settling as canceled without fill progress');
  });

  test('⑥ amend passes priceRounding by the direction of the local row; when the direction is unreadable it is omitted and the amend not blocked', async () => {
    const amend = functionBody(API_LIB_DIR, 'amendPerpOrder');
    const lookup = amend.slice(
      amend.indexOf('const side = req.newPrice'),
      amend.indexOf('client.amendOrder('),
    );
    expect(lookup).toContain('columns: { side: true }');
    expect(lookup).toContain('eq(orders.exchange, req.exchange)');
    expect(lookup).toContain("eq(orders.marketType, 'perp')");
    expect(lookup).toContain('eq(orders.exchangeOrderId, req.orderId)');
    expect(lookup).toMatch(/\.catch\(\(\) => undefined\)/);
    expect(amend).toMatch(
      /priceRounding:\s*side === 'buy' \? \('down' as const\) : \('up' as const\)/,
    );
    expect(amend.indexOf('const side = req.newPrice')).toBeLessThan(
      amend.indexOf('client.amendOrder('),
    );
  });

  test('④ a successful amend writes back the new price/size, with exchange/marketType in the write-back condition', async () => {
    const amend = functionBody(API_LIB_DIR, 'amendPerpOrder');
    expect(amend).toContain('{ price: req.newPrice }');
    expect(amend).toContain('{ quantity: req.newQuantity }');
    expect(amend).toContain("eq(orders.marketType, 'perp')");
    expect(amend).toContain('eq(orders.exchange, req.exchange)');
    expect(amend).not.toContain('filledQuantity');
    expect(amend).toMatch(
      /\.catch\(\(e\) => \{[\s\S]{0,200}amend local sync failed/,
    );
  });
});

describe('dropPlanSnapshot (snapshot settlement after a plan order cancel)', () => {
  test('deletes from the snapshot table without touching the idempotency ledger', async () => {
    const fn = functionBody(API_LIB_DIR, 'dropPlanSnapshot');
    expect(fn.length).toBeGreaterThan(0);
    expect(fn).toContain('.delete(perpPlanOrders)');
    expect(fn).toContain(
      'eq(perpPlanOrders.exchangeAccountId, exchangeAccountId)',
    );
    expect(fn).toContain('eq(perpPlanOrders.planOrderId, planOrderId)');
    expect(fn).not.toContain('perpPlanOrderRequests');
    expect(fn).not.toMatch(/throw /);
  });

  test('both exits, successful cancel and order_gone, settle (both mean no longer in flight)', async () => {
    const fn = functionBody(API_LIB_DIR, 'cancelPlanOrderWithClient');
    expect(
      fn.match(/dropPlanSnapshot\(exchangeAccountId, planOrderId\)/g),
    ).toHaveLength(2);
    expect(fn).toMatch(
      /e instanceof OrderGoneError\) \{[\s\S]{0,240}dropPlanSnapshot\([\s\S]{0,240}return fail\(422, 'order_gone'\)/,
    );
  });

  test('the single-order entry only forwards and has no separate settlement', async () => {
    const entry = functionBody(API_LIB_DIR, 'cancelPerpPlanOrder');
    expect(entry).toContain('cancelPlanOrderWithClient({');
    expect(entry).not.toContain('dropPlanSnapshot(');
    expect(entry).not.toContain('dissolveOcoGroup(');
  });
});
