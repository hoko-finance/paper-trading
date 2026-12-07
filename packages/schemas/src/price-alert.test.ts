import { describe, expect, test } from 'bun:test';
import { priceAlert, priceAlertLineTarget } from './price-alert';

const base = {
  id: '00000000-0000-4000-8000-000000000001',
  exchange: 'bitget',
  env: 'demo',
  symbol: 'BTCUSDT',
  target: { kind: 'price', price: '65000.5' },
  condition: 'crossUp',
  frequency: { kind: 'every', cooldownSec: 300 },
  note: 'breakout',
  status: 'active',
  createdAt: 1_800_000_000_000,
};

const trend = {
  kind: 'line',
  drawingId: 'abc',
  tool: 'trendline',
  anchors: [
    { time: 1_800_000_000_000, price: '60000' },
    { time: 1_800_003_600_000, price: '61000' },
  ],
  extend: { left: false, right: true },
  scale: 'log',
};

describe('priceAlert', () => {
  test('accepts a full record, with and without a line target', () => {
    expect(priceAlert.safeParse(base).success).toBe(true);
    expect(priceAlert.safeParse({ ...base, target: trend }).success).toBe(true);
  });

  test('strict: unknown fields are rejected at every level', () => {
    expect(priceAlert.safeParse({ ...base, extra: 1 }).success).toBe(false);
    expect(
      priceAlert.safeParse({ ...base, target: { ...base.target, x: 1 } })
        .success,
    ).toBe(false);
    expect(
      priceAlert.safeParse({ ...base, target: { ...trend, x: 1 } }).success,
    ).toBe(false);
    expect(
      priceAlert.safeParse({
        ...base,
        frequency: { kind: 'once', cooldownSec: 5 },
      }).success,
    ).toBe(false);
  });

  test('prices must be positive decimal strings', () => {
    for (const price of [65000, '6.5e4', '', 'abc', '0', '-1', '1.']) {
      expect(
        priceAlert.safeParse({ ...base, target: { kind: 'price', price } })
          .success,
      ).toBe(false);
    }
    const badAnchor = {
      ...trend,
      anchors: [trend.anchors[0], { time: 1_800_003_600_000, price: 61000 }],
    };
    expect(priceAlertLineTarget.safeParse(badAnchor).success).toBe(false);
  });

  test('every needs a cooldown of at least one second', () => {
    for (const frequency of [
      { kind: 'every' },
      { kind: 'every', cooldownSec: 0 },
      { kind: 'every', cooldownSec: 1.5 },
    ]) {
      expect(priceAlert.safeParse({ ...base, frequency }).success).toBe(false);
    }
  });

  test('note length is capped', () => {
    expect(
      priceAlert.safeParse({ ...base, note: 'x'.repeat(201) }).success,
    ).toBe(false);
  });
});

describe('priceAlertLineTarget', () => {
  test('only the five level-reporting Vela tools', () => {
    expect(
      priceAlertLineTarget.safeParse({ ...trend, tool: 'fibretracement' })
        .success,
    ).toBe(false);
  });

  test('anchor count follows the tool', () => {
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        tool: 'hline',
        extend: { left: true, right: true },
      }).success,
    ).toBe(false);
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        anchors: [trend.anchors[0]],
      }).success,
    ).toBe(false);
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        tool: 'hline',
        anchors: [trend.anchors[0]],
        extend: { left: true, right: true },
      }).success,
    ).toBe(true);
  });

  test('two points at the same time (vertical) are rejected', () => {
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        anchors: [
          trend.anchors[0],
          { ...trend.anchors[1], time: 1_800_000_000_000 },
        ],
      }).success,
    ).toBe(false);
  });

  test('extend must match what Vela fixes for the tool', () => {
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        tool: 'ray',
        extend: { left: true, right: true },
      }).success,
    ).toBe(false);
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        tool: 'ray',
        extend: { left: false, right: true },
      }).success,
    ).toBe(true);
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        tool: 'extendedline',
        extend: { left: false, right: true },
      }).success,
    ).toBe(false);
    expect(
      priceAlertLineTarget.safeParse({
        ...trend,
        extend: { left: true, right: false },
      }).success,
    ).toBe(true);
  });
});
