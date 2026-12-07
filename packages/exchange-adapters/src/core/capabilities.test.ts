import { describe, expect, test } from 'bun:test';
import { getAdapter } from '../index';

describe('product dimension of orders.attachedTpSl', () => {
  test('OKX: perps supported, options not (option attachAlgoOrds skips validation)', () => {
    const caps = getAdapter('okx').capabilities;
    expect(caps.orders.attachedTpSl.perp).toBe(true);
    expect(caps.orders.attachedTpSl.option).toBe(false);
  });

  test('Deribit: neither product supported', () => {
    const caps = getAdapter('deribit').capabilities;
    expect(caps.orders.attachedTpSl.perp).toBe(false);
    expect(caps.orders.attachedTpSl.option).toBe(false);
  });

  test('Bitget: no option product, option always false', () => {
    const caps = getAdapter('bitget').capabilities;
    expect(caps.marketTypes).not.toContain('option');
    expect(caps.orders.attachedTpSl.option).toBe(false);
  });

  test('for every exchange that supports options, native attach on the option side is false', () => {
    for (const ex of ['okx', 'deribit'] as const) {
      const caps = getAdapter(ex).capabilities;
      if (!caps.marketTypes.includes('option')) continue;
      expect(caps.orders.attachedTpSl.option).toBe(false);
    }
  });
});
