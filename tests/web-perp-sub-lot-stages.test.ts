import { describe, expect, test } from 'bun:test';
import { type PerpTpslRule, perpRulesShape } from '@hoko/schemas';
import { perpSubLotStagesOf } from '../apps/web/src/lib/perp-sub-lot';

const rules: PerpTpslRule[] = [
  {
    kind: 'fixed',
    side: 'tp',
    basis: 'change',
    value: '1.5',
    ratio: '5',
    exec: 'market',
  },
  {
    kind: 'trailing',
    side: 'tp',
    actBasis: 'change',
    act: '2',
    cbMode: 'ratio',
    cb: '1.5',
    ratio: '95',
  },
  {
    kind: 'fixed',
    side: 'sl',
    basis: 'change',
    value: '1',
    ratio: '100',
    exec: 'market',
  },
  { kind: 'breakeven', side: 'sl' },
];
const shaped = perpRulesShape(rules);
if (!shaped.ok) throw new Error(shaped.reason);
const tail = shaped;

describe('perpSubLotStagesOf', () => {
  test('small position: the 5% stage under 1 lot is named; the 95% finish and the 100% stop-loss are not', () => {
    const out = perpSubLotStagesOf(tail, 0.001, 0.0001);
    expect(out.map((s) => [s.kind, s.stage, s.ratio])).toEqual([['tp', 0, 5]]);
    expect(out[0]?.qty).toBeCloseTo(0.00005, 10);
  });
  test('not named when the base is large enough', () => {
    expect(perpSubLotStagesOf(tail, 0.01, 0.0001)).toEqual([]);
  });
  test('minimum executable size = max(minSize, lotSize): uses minSize when it is tighter', () => {
    const out = perpSubLotStagesOf(tail, 0.004, 0.0001, 0.001);
    expect(out.map((s) => s.stage)).toEqual([0]);
  });
  test('finishing legs can be named too: with a tiny base both stages fall short', () => {
    const out = perpSubLotStagesOf(tail, 0.0001, 0.0001);
    expect(out.map((s) => s.stage)).toEqual([0, 'tail']);
  });
  test('single-stage whole leg: ratio 100 but base under 1 lot is named too (stage=whole)', () => {
    const single = perpRulesShape([
      {
        kind: 'fixed',
        side: 'sl',
        basis: 'change',
        value: '1',
        ratio: '100',
        exec: 'market',
      },
    ]);
    if (!single.ok) throw new Error(single.reason);
    expect(
      perpSubLotStagesOf(single, 0.00005, 0.0001).map((s) => [s.kind, s.stage]),
    ).toEqual([['sl', 'whole']]);
  });
  test('missing grid / missing base → empty (no guessing)', () => {
    expect(perpSubLotStagesOf(tail, 0.0001, 0)).toEqual([]);
    expect(perpSubLotStagesOf(tail, 0, 0.0001)).toEqual([]);
  });
});
