import { expect, test } from 'bun:test';
import { resolvePerpChartMode } from '@/stores/ui';
import { PerpTvChart, TV_AVAILABLE } from './chart-edition';

test('component presence matches TV_AVAILABLE (callers checking only one never render an empty chart)', () => {
  expect(PerpTvChart !== null).toBe(TV_AVAILABLE);
});

test('unrecognized stored values (field missing in old versions, hand-edited) are treated as the basic chart on both sides', () => {
  for (const tv of [true, false]) {
    for (const v of [undefined, null, '', 'TV', 'tradingview', 1]) {
      expect(resolvePerpChartMode(v, tv)).toBe('basic');
    }
  }
});
