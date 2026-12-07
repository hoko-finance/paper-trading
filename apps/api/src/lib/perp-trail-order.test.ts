import { describe, expect, test } from 'bun:test';
import {
  activationAlreadyMet,
  resolveTrailActivation,
  resolveTrailHardStop,
} from './perp-trail-order';

describe('activationAlreadyMet', () => {
  test('empty activation price (activation = reference price): counts as met in both directions', () => {
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: 2394,
        activationPrice: 2394,
      }),
    ).toBe(true);
    expect(
      activationAlreadyMet({
        side: 'short',
        refPrice: 2394,
        activationPrice: 2394,
      }),
    ).toBe(true);
  });

  test('long: an activation price above must wait; already crossed activates immediately', () => {
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: 2392,
        activationPrice: 2630,
      }),
    ).toBe(false);
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: 2394,
        activationPrice: 2203,
      }),
    ).toBe(true);
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: 2700,
        activationPrice: 2630,
      }),
    ).toBe(true);
  });

  test('short: the direction is reversed', () => {
    expect(
      activationAlreadyMet({
        side: 'short',
        refPrice: 2394,
        activationPrice: 2200,
      }),
    ).toBe(false);
    expect(
      activationAlreadyMet({
        side: 'short',
        refPrice: 2394,
        activationPrice: 2500,
      }),
    ).toBe(true);
  });

  test('direction undeterminable (legacy rows without positionSide): does not claim "immediate activation"', () => {
    expect(
      activationAlreadyMet({
        side: undefined,
        refPrice: 2394,
        activationPrice: 2200,
      }),
    ).toBe(false);
  });

  test('activation = reference price is direction-independent (the legacy "empty" form is preserved as-is)', () => {
    expect(
      activationAlreadyMet({
        side: undefined,
        refPrice: 2394,
        activationPrice: 2394,
      }),
    ).toBe(true);
  });

  test('unavailable / invalid prices are always "not met" (no pre-activation; the engine decides again)', () => {
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: 0,
        activationPrice: 2203,
      }),
    ).toBe(false);
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: Number.NaN,
        activationPrice: 2203,
      }),
    ).toBe(false);
    expect(
      activationAlreadyMet({
        side: 'long',
        refPrice: 2394,
        activationPrice: 0,
      }),
    ).toBe(false);
  });
});

describe('resolveTrailActivation: checks pre-activation on the raw price first, then decides whether to align', () => {
  test('long with an activation price below current: pre-activated, persisted as-is, not aligned', () => {
    expect(
      resolveTrailActivation({
        side: 'long',
        current: 2394,
        activationPrice: '2203',
        tickSize: 0.1,
      }),
    ).toEqual({ activation: '2203', activateNow: true });
  });
  test('short with an activation price above current: also pre-activated', () => {
    expect(
      resolveTrailActivation({
        side: 'short',
        current: 2394,
        activationPrice: '2500',
        tickSize: 0.1,
      }),
    ).toEqual({ activation: '2500', activateNow: true });
  });
  test('only activation prices still waiting are snapped to the grid, in the favorable direction away from the current price', () => {
    expect(
      resolveTrailActivation({
        side: 'long',
        current: 2394,
        activationPrice: '2630.05',
        tickSize: 0.1,
      }),
    ).toEqual({ activation: '2630.1', activateNow: false });
    expect(
      resolveTrailActivation({
        side: 'short',
        current: 2394,
        activationPrice: '2200.05',
        tickSize: 0.1,
      }),
    ).toEqual({ activation: '2200', activateNow: false });
  });
  test('empty = current price, activates on placement; not aligned even without a grid', () => {
    expect(
      resolveTrailActivation({
        side: 'long',
        current: 2394,
        activationPrice: undefined,
        tickSize: 0.1,
      }),
    ).toEqual({ activation: '2394', activateNow: true });
    expect(
      resolveTrailActivation({
        side: 'long',
        current: 2394,
        activationPrice: '2630.05',
        tickSize: undefined,
      }),
    ).toEqual({ activation: '2630.05', activateNow: false });
  });
});

describe('resolveTrailHardStop', () => {
  const base = {
    current: 2394,
    tickSize: 0.1,
    liquidationPrice: undefined,
  };

  test('long below current, short above: allowed and snapped toward the side farther from the current price', () => {
    expect(
      resolveTrailHardStop({ ...base, side: 'long', hardStopPrice: '2300.05' }),
    ).toEqual({ ok: true, hardStopPrice: '2300' });
    expect(
      resolveTrailHardStop({
        ...base,
        side: 'short',
        hardStopPrice: '2500.05',
      }),
    ).toEqual({ ok: true, hardStopPrice: '2500.1' });
  });

  test('on the wrong side of the current price (including equal) → hard_stop_crossed: placing it would close the whole position', () => {
    for (const hardStopPrice of ['2394', '2400']) {
      expect(
        resolveTrailHardStop({ ...base, side: 'long', hardStopPrice }),
      ).toEqual({ ok: false, error: 'hard_stop_crossed' });
    }
    for (const hardStopPrice of ['2394', '2300']) {
      expect(
        resolveTrailHardStop({ ...base, side: 'short', hardStopPrice }),
      ).toEqual({ ok: false, error: 'hard_stop_crossed' });
    }
  });

  test('beyond the liquidation price → sl_beyond_liquidation (would never be reached)', () => {
    expect(
      resolveTrailHardStop({
        ...base,
        side: 'long',
        hardStopPrice: '2000',
        liquidationPrice: 2100,
      }),
    ).toEqual({ ok: false, error: 'sl_beyond_liquidation' });
    expect(
      resolveTrailHardStop({
        ...base,
        side: 'short',
        hardStopPrice: '2800',
        liquidationPrice: 2700,
      }),
    ).toEqual({ ok: false, error: 'sl_beyond_liquidation' });
  });

  test('also rejected when outward rounding pushes it just past the liquidation price (rechecked after alignment)', () => {
    expect(
      resolveTrailHardStop({
        ...base,
        side: 'long',
        hardStopPrice: '2100.05',
        liquidationPrice: 2100,
      }),
    ).toEqual({ ok: false, error: 'sl_beyond_liquidation' });
  });

  test('tick / liquidation price unavailable: persisted as-is, not blocked', () => {
    expect(
      resolveTrailHardStop({
        side: 'long',
        current: 2394,
        hardStopPrice: '2300.05',
        tickSize: undefined,
        liquidationPrice: undefined,
      }),
    ).toEqual({ ok: true, hardStopPrice: '2300.05' });
  });
});
