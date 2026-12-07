import { describe, expect, test } from 'bun:test';
import { orderLeverageBadge } from '../apps/web/src/lib/perp-format';

const POS = { marginMode: 'cross' as const, leverage: 20 };

describe('orderLeverageBadge', () => {
  test('the order froze its own values → uses those of the order, ignoring the position', () => {
    expect(
      orderLeverageBadge({ marginMode: 'isolated', leverage: 5 }, POS),
    ).toEqual({ marginMode: 'isolated', leverage: 5 });
  });

  test('the order has only the mode (no leverage declared at placement / close order / placed child order) → prints only the mode', () => {
    expect(orderLeverageBadge({ marginMode: 'isolated' }, POS)).toEqual({
      marginMode: 'isolated',
    });
  });

  test('the order has only the leverage → prints only the leverage, likewise without mixing in the position mode', () => {
    expect(orderLeverageBadge({ leverage: 5 }, POS)).toEqual({ leverage: 5 });
  });

  test('the order has neither (history rows before 0033) → falls back entirely to the position snapshot', () => {
    expect(orderLeverageBadge({}, POS)).toEqual(POS);
  });

  test('neither source → empty object, and the caller skips drawing the whole section', () => {
    expect(orderLeverageBadge({}, undefined)).toEqual({});
    expect(orderLeverageBadge({}, {})).toEqual({});
  });
});
