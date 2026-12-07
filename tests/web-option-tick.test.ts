import { describe, expect, test } from 'bun:test';
import {
  optionPriceStep,
  optionPriceStepBelow,
} from '../apps/web/src/lib/option-tick';

const okxBtc = {
  tickSize: '0.0001',
  tickSizeSteps: [{ abovePrice: '0.005', tickSize: '0.0005' }],
};

describe('optionPriceStep', () => {
  test('below the band threshold uses the base tick, at the threshold switches to the coarser band (boundary belongs to the coarse band)', () => {
    expect(optionPriceStep(okxBtc, 0.0049, 0.1)).toBe(0.0001);
    expect(optionPriceStep(okxBtc, 0.005, 0.1)).toBe(0.0005);
    expect(optionPriceStep(okxBtc, 0.0263, 0.1)).toBe(0.0005);
  });

  test('when several bands match, takes the coarsest (taking the finer one yields invalid prices)', () => {
    const meta = {
      tickSize: '0.0001',
      tickSizeSteps: [
        { abovePrice: '0.005', tickSize: '0.0005' },
        { abovePrice: '0.1', tickSize: '0.005' },
      ],
    };
    expect(optionPriceStep(meta, 0.05, 0.1)).toBe(0.0005);
    expect(optionPriceStep(meta, 0.2, 0.1)).toBe(0.005);
  });

  test('band order is irrelevant: ascending and shuffled give the same result', () => {
    const shuffled = {
      tickSize: '0.0001',
      tickSizeSteps: [
        { abovePrice: '0.1', tickSize: '0.005' },
        { abovePrice: '0.005', tickSize: '0.0005' },
      ],
    };
    expect(optionPriceStep(shuffled, 0.2, 0.1)).toBe(0.005);
    expect(optionPriceStep(shuffled, 0.05, 0.1)).toBe(0.0005);
  });

  test('bands finer than the base tick are not trusted: only coarsen, never refine', () => {
    const meta = {
      tickSize: '0.001',
      tickSizeSteps: [{ abovePrice: '0.005', tickSize: '0.0001' }],
    };
    expect(optionPriceStep(meta, 0.01, 0.1)).toBe(0.001);
  });

  test('no band table = base tick (upstreams like Bitget give no ladder)', () => {
    expect(optionPriceStep({ tickSize: '0.0001' }, 0.5, 0.1)).toBe(0.0001);
    expect(
      optionPriceStep({ tickSize: '0.0001', tickSizeSteps: [] }, 0.5, 0.1),
    ).toBe(0.0001);
  });

  test('contract rules unavailable entirely = fallback step (the dialog does not block submission over an auxiliary table)', () => {
    expect(optionPriceStep(undefined, 0.5, 0.1)).toBe(0.1);
    expect(optionPriceStep({ tickSize: '0' }, 0.5, 0.0001)).toBe(0.0001);
  });

  test('price not entered yet (NaN) or negative: no band to judge, gives the base band rather than NaN', () => {
    expect(optionPriceStep(okxBtc, Number.NaN, 0.1)).toBe(0.0001);
    expect(optionPriceStep(okxBtc, -1, 0.1)).toBe(0.0001);
    expect(optionPriceStep(okxBtc, 0, 0.1)).toBe(0.0001);
  });

  test('does not return NaN when neither the bands nor the base tick parse', () => {
    const meta = {
      tickSize: 'n/a',
      tickSizeSteps: [{ abovePrice: '0.005', tickSize: 'n/a' }],
    };
    expect(optionPriceStep(meta, 0.01, 0.1)).toBe(0.1);
  });
});

describe('optionPriceStepBelow: step size for decrementing one tick', () => {
  test('at the threshold price it belongs to the finer band (optionPriceStep picks the coarser), their only divergence', () => {
    expect(optionPriceStep(okxBtc, 0.005, 0.1)).toBe(0.0005);
    expect(optionPriceStepBelow(okxBtc, 0.005, 0.1)).toBe(0.0001);
  });

  test('agrees with optionPriceStep above and below the threshold', () => {
    for (const px of [0.0001, 0.0045, 0.0049, 0.0055, 0.03]) {
      expect(optionPriceStepBelow(okxBtc, px, 0.1)).toBe(
        optionPriceStep(okxBtc, px, 0.1),
      );
    }
  });

  test('without a band table the two are always equal (degenerating to a plain uniform grid)', () => {
    const flat = { tickSize: '0.0001' };
    for (const px of [0.0001, 0.005, 0.03]) {
      expect(optionPriceStepBelow(flat, px, 0.1)).toBe(
        optionPriceStep(flat, px, 0.1),
      );
    }
  });
});

describe('increment/decrement one tick: still one tick per step across band thresholds', () => {
  const DP = 4;
  const BASE = 0.0001;
  const snap = (v: number, step: number) => {
    const x = Math.round(v / step) * step;
    return Number((x < step ? step : x).toFixed(DP));
  };
  const bump = (v: number, dir: 1 | -1) => {
    const from = snap(v, optionPriceStep(okxBtc, v, BASE));
    const to =
      from +
      dir *
        (dir > 0
          ? optionPriceStep(okxBtc, from, BASE)
          : optionPriceStepBelow(okxBtc, from, BASE));
    return snap(to, optionPriceStep(okxBtc, to, BASE));
  };

  test('one step each way from the threshold price lands on the adjacent valid price', () => {
    expect(bump(0.005, -1)).toBe(0.0049);
    expect(bump(0.0049, 1)).toBe(0.005);
    expect(bump(0.005, 1)).toBe(0.0055);
    expect(bump(0.0055, -1)).toBe(0.005);
  });

  test('far from the threshold each uses its own band', () => {
    expect(bump(0.0045, -1)).toBe(0.0044);
    expect(bump(0.0045, 1)).toBe(0.0046);
    expect(bump(0.03, 1)).toBe(0.0305);
    expect(bump(0.03, -1)).toBe(0.0295);
  });

  test('round trip: decrement then increment returns to the start (including across the threshold)', () => {
    for (const px of [0.005, 0.0055, 0.0045, 0.0049, 0.03]) {
      expect(bump(bump(px, -1), 1)).toBe(px);
      expect(bump(bump(px, 1), -1)).toBe(px);
    }
  });
});
