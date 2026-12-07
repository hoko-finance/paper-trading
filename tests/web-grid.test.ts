import { describe, expect, test } from 'bun:test';
import {
  ceilToStep,
  floorToStep,
  snapToStep,
  snapToStepAtLeastOne,
} from '../apps/web/src/lib/grid';

describe('floorToStep', () => {
  test('floors to the nearest step', () => {
    expect(floorToStep(0.157, 0.01, 2)).toBe(0.15);
    expect(floorToStep(7.9, 1, 0)).toBe(7);
  });

  test('values already on the grid must not lose a step to float jitter', () => {
    expect(0.29 / 0.01).not.toBe(29);
    expect(floorToStep(0.29, 0.01, 2)).toBe(0.29);
    expect(floorToStep(0.07, 0.01, 2)).toBe(0.07);
    expect(floorToStep(1.1, 0.1, 1)).toBe(1.1);
  });

  test('less than one step gives 0 — "size may be a step short, never a step over"', () => {
    expect(floorToStep(0.004, 0.01, 2)).toBe(0);
    expect(floorToStep(0.009, 0.01, 2)).toBe(0);
  });

  test('invalid step / non-finite input: returned as is, does not block submission', () => {
    expect(floorToStep(1.23, 0, 2)).toBe(1.23);
    expect(floorToStep(1.23, Number.NaN, 2)).toBe(1.23);
    expect(floorToStep(Number.NaN, 0.01, 2)).toBeNaN();
  });
});

describe('ceilToStep', () => {
  test('ceils to the nearest step', () => {
    expect(ceilToStep(0.123, 0.01, 2)).toBe(0.13);
    expect(ceilToStep(7.1, 1, 0)).toBe(8);
    expect(ceilToStep(0.0031, 0.001, 3)).toBe(0.004);
  });

  test('values already on the grid are not pushed up a step by float jitter', () => {
    expect(ceilToStep(0.29, 0.01, 2)).toBe(0.29);
    expect(ceilToStep(0.58, 0.01, 2)).toBe(0.58);
    expect(ceilToStep(5, 1, 0)).toBe(5);
  });

  test('differs from floorToStep only between grid points, and is never smaller', () => {
    for (const v of [0.12, 0.123, 0.1299, 7, 7.5, 0.007]) {
      expect(ceilToStep(v, 0.01, 2)).toBeGreaterThanOrEqual(
        floorToStep(v, 0.01, 2),
      );
    }
    expect(ceilToStep(0.12, 0.01, 2)).toBe(floorToStep(0.12, 0.01, 2));
  });

  test('invalid step / non-finite input: returned as is', () => {
    expect(ceilToStep(0.123, 0, 2)).toBe(0.123);
    expect(ceilToStep(Number.NaN, 0.01, 2)).toBeNaN();
  });
});

describe('snapToStep', () => {
  test('rounds to the nearest step', () => {
    expect(snapToStep(0.157, 0.01, 2)).toBe(0.16);
    expect(snapToStep(0.154, 0.01, 2)).toBe(0.15);
    expect(snapToStep(79858.2, 0.1, 1)).toBe(79858.2);
  });

  test('where half-step values land (the amend no_changes check depends on it)', () => {
    expect(snapToStep(79858.15, 0.1, 1)).toBe(79858.1);
  });

  test('long float tails are absorbed by dp', () => {
    expect(Math.round(0.0065 / 0.0005) * 0.0005).not.toBe(0.0065);
    expect(snapToStep(0.0065, 0.0005, 4)).toBe(0.0065);
    expect(snapToStep(0.0045, 0.0005, 4)).toBe(0.0045);
    expect(snapToStepAtLeastOne(0.0065, 0.0005, 4)).toBe(0.0065);
  });

  test('positives under half a step round to 0 (intentional on the perp side)', () => {
    expect(snapToStep(0.04, 0.1, 1)).toBe(0);
    expect(snapToStep(0.4, 1, 0)).toBe(0);
  });

  test('invalid step / non-finite input: returned as is', () => {
    expect(snapToStep(1.23, 0, 2)).toBe(1.23);
    expect(snapToStep(1.23, -0.1, 2)).toBe(1.23);
    expect(snapToStep(Number.NaN, 0.01, 2)).toBeNaN();
  });
});

describe('snapToStepAtLeastOne', () => {
  test('gives one step when the result is under one step, never returns 0', () => {
    expect(snapToStepAtLeastOne(0.00004, 0.0001, 4)).toBe(0.0001);
    expect(snapToStepAtLeastOne(0.4, 1, 0)).toBe(1);
  });

  test('0 and negatives are also raised to one step — the floor of the ▼ button', () => {
    expect(snapToStepAtLeastOne(0, 0.0001, 4)).toBe(0.0001);
    expect(snapToStepAtLeastOne(-0.0001, 0.0001, 4)).toBe(0.0001);
    expect(snapToStepAtLeastOne(-5, 0.1, 1)).toBe(0.1);
  });

  test('invalid step / non-finite input: returned as is (the floor does not get past this gate)', () => {
    expect(snapToStepAtLeastOne(1.23, 0, 2)).toBe(1.23);
    expect(snapToStepAtLeastOne(Number.NaN, 0.01, 2)).toBeNaN();
  });
});

describe('snapToStep vs snapToStepAtLeastOne', () => {
  test('they are two different implementations', () => {
    expect(snapToStepAtLeastOne).not.toBe(snapToStep);
  });

  test('identical value by value when the result is at least one step', () => {
    const step = 0.0005;
    let compared = 0;
    for (let i = 1; i <= 400; i++) {
      const v = i * 0.0001;
      if (snapToStep(v, step, 4) < step) continue;
      compared++;
      expect(snapToStepAtLeastOne(v, step, 4)).toBe(snapToStep(v, step, 4));
    }
    expect(compared).toBe(398);
  });

  test('in the differing range one gives 0 and the other gives one step', () => {
    const step = 0.0005;
    for (const v of [0.0001, 0.0002, 0.00024]) {
      expect(snapToStep(v, step, 4)).toBe(0);
      expect(snapToStepAtLeastOne(v, step, 4)).toBe(step);
    }
  });
});
