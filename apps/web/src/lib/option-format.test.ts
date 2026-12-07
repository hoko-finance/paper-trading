import { describe, expect, test } from 'bun:test';
import { isBullishOnUnderlying, parseOptionSymbol } from './option-format';

describe('isBullishOnUnderlying', () => {
  const put = parseOptionSymbol('ETH-22SEP26-2590-P').isPut;
  const call = parseOptionSymbol('BTC-09OCT26-85000-C').isPut;

  test('long call = long, short call = short', () => {
    expect(isBullishOnUnderlying('long', call)).toBe(true);
    expect(isBullishOnUnderlying('short', call)).toBe(false);
  });

  test('long put = short, short put = long', () => {
    expect(isBullishOnUnderlying('long', put)).toBe(false);
    expect(isBullishOnUnderlying('short', put)).toBe(true);
  });
});
