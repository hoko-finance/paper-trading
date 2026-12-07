import { describe, expect, test } from 'bun:test';
import {
  decimalString,
  gridDecimalString,
  PRICE_DP,
} from '../apps/api/src/lib/decimal';

async function read(rel: string): Promise<string> {
  return Bun.file(new URL(`../${rel}`, import.meta.url)).text();
}

function code(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

describe('gridDecimalString', () => {
  test('stringifies with the decimal places of the tick, without binary float tails', () => {
    expect(decimalString(46130.3, PRICE_DP)).toBe('46130.3');
    expect(gridDecimalString(46130.3, 0.1)).toBe('46130.3');
    expect(gridDecimalString(61422.8, 0.1)).toBe('61422.8');
    expect(gridDecimalString(0.3 / 0.1 / 10, 0.1)).toBe('0.3');
  });

  test('integer tick → no decimal point', () => {
    expect(gridDecimalString(46130.4, 1)).toBe('46130');
    expect(gridDecimalString(46130.6, 1)).toBe('46131');
  });

  test('fine ticks of low-priced coins lose no digit (scientific-notation steps are accepted too)', () => {
    expect(gridDecimalString(0.0000123, 1e-7)).toBe('0.0000123');
    expect(gridDecimalString(0.00001234567, '0.0000001')).toBe('0.0000123');
  });

  test('no truncation when the tick is unavailable (on both exchanges 0 means "delete this leg")', () => {
    expect(gridDecimalString(0.18, 0)).toBe('0.18');
    expect(gridDecimalString(0.18, undefined)).toBe('0.18');
    expect(gridDecimalString(0.18, Number.NaN)).toBe('0.18');
    expect(gridDecimalString(0.123456789, 0, 8)).toBe('0.12345679');
  });

  test('truncation does not change the tier: the result is still the same tick grid point', () => {
    for (const [px, tick] of [
      [46130.3, 0.1],
      [61422.8, 0.1],
      [0.0000123, 1e-7],
    ] as const) {
      expect(Math.abs(Number(gridDecimalString(px, tick)) - px)).toBeLessThan(
        tick / 2,
      );
    }
  });
});

describe('all trigger price exits use the grid basis', () => {
  test('perp-plan alignment results are no longer stringified with PRICE_DP', async () => {
    const src = code(await read('apps/api/src/lib/perp-plan.ts'));
    expect(src).not.toMatch(/decimalString\(\s*aligned\s*,\s*PRICE_DP\s*\)/);
    expect(src).toMatch(/gridDecimalString\(aligned, meta\.tickSize\)/);
  });
});
