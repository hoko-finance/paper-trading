import { describe, expect, test } from 'bun:test';
import { timeframeSpec } from '@/lib/vela/timeframes';
import {
  optionChartIntervals,
  resolveOptionInterval,
} from './option-timeframe-picker';

describe('optionChartIntervals', () => {
  test('drops 3M: Vela would read it as 3 minutes', () => {
    expect(optionChartIntervals('okx', 'last')).not.toContain('3M');
    expect(optionChartIntervals('okx', 'last')).toContain('1M');
  });

  test('follows the price basis (OKX mark lacks 2D)', () => {
    expect(optionChartIntervals('okx', 'last')).toContain('2D');
    expect(optionChartIntervals('okx', 'mark')).not.toContain('2D');
  });
});

describe('resolveOptionInterval', () => {
  const deribit = optionChartIntervals('deribit', 'last');

  test('keeps a supported choice', () => {
    expect(resolveOptionInterval('2H', deribit)).toBe('2H');
  });

  test('falls back to the nearest shorter one the exchange has', () => {
    expect(resolveOptionInterval('1W', deribit)).toBe('1D');
    expect(resolveOptionInterval('2D', deribit)).toBe('1D');
  });

  test('garbage reads as 1H-or-shorter, never crashes', () => {
    expect(resolveOptionInterval('nope', deribit)).toBe('1H');
  });
});

describe('option interval labels', () => {
  test('every interval offered on any exchange / basis gets a translated label', () => {
    for (const exchange of ['okx', 'deribit'] as const) {
      for (const basis of ['last', 'mark'] as const) {
        for (const tf of optionChartIntervals(exchange, basis)) {
          expect(timeframeSpec(tf)?.tf).toBe(tf);
        }
      }
    }
  });
});
