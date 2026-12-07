import { describe, expect, test } from 'bun:test';
import { positionLotsAmbiguous } from './coverage';
import {
  contributesToPosition,
  isProtectable,
  LIVE_ORDER_STATUSES,
} from './order-eligibility';

const IOC_PARTIAL = { status: 'canceled', filledBaseQty: '0.99' };
const MARKET_FILLED = { status: 'filled', filledBaseQty: '0.01' };

describe('F1: partially filled terminal orders must count', () => {
  test('IOC partially filled ends status=canceled but opened a position → counted in localKnown', () => {
    expect(contributesToPosition(IOC_PARTIAL)).toBe(true);
  });

  test('protection can still be attached after an IOC partial fill (the old code returned order_not_open_or_filled)', () => {
    expect(isProtectable(IOC_PARTIAL)).toBe(true);
  });

  test('missing the IOC misreports position_lots_ambiguous; counting it passes', () => {
    const totalBaseQty = 0.99;
    const orders = [MARKET_FILLED, IOC_PARTIAL];

    const buggyKnown = orders
      .filter((o) =>
        [...LIVE_ORDER_STATUSES, 'filled'].includes(o.status as never),
      )
      .reduce((n, o) => n + Number(o.filledBaseQty), 0);
    expect(buggyKnown).toBeCloseTo(0.01, 10);
    expect(
      positionLotsAmbiguous({ localKnownBaseQty: buggyKnown, totalBaseQty }),
    ).toBe(true);

    const fixedKnown = orders
      .filter(contributesToPosition)
      .reduce((n, o) => n + Number(o.filledBaseQty), 0);
    expect(fixedKnown).toBeCloseTo(1.0, 10);
    expect(
      positionLotsAmbiguous({
        localKnownBaseQty: fixedKnown,
        totalBaseQty: 1.0,
      }),
    ).toBe(false);
  });
});

describe('zero-fill terminal orders are still rejected (no overcorrection)', () => {
  test.each([
    ['canceled', '0'],
    ['rejected', '0'],
    ['expired', '0'],
  ])(
    '%s with zero fill → not protectable, not counted in the position',
    (status, filledBaseQty) => {
      const o = { status, filledBaseQty };
      expect(contributesToPosition(o)).toBe(false);
      expect(isProtectable(o)).toBe(false);
    },
  );

  test('FOK voided whole (0 fill) is not protectable', () => {
    expect(isProtectable({ status: 'canceled', filledBaseQty: '0' })).toBe(
      false,
    );
  });
});

describe('active orders unaffected', () => {
  test.each([...LIVE_ORDER_STATUSES])(
    '%s with zero fill can still attach (legs pending until fill)',
    (status) => {
      expect(isProtectable({ status, filledBaseQty: '0' })).toBe(true);
      expect(contributesToPosition({ status, filledBaseQty: '0' })).toBe(false);
    },
  );

  test('partially filled open order: both criteria true', () => {
    const o = { status: 'partiallyFilled', filledBaseQty: '0.5' };
    expect(isProtectable(o)).toBe(true);
    expect(contributesToPosition(o)).toBe(true);
  });
});
