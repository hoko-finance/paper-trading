import { describe, expect, test } from 'bun:test';
import { entryPriceFollowsAsk } from './entry-executor';

describe('entryPriceFollowsAsk', () => {
  test('recognizes both forms of "take the best ask at trigger time"', () => {
    expect(entryPriceFollowsAsk({ execution: 'taker_limit' })).toBe(true);
    expect(
      entryPriceFollowsAsk({ execution: 'limit', priceOption: 'ask' }),
    ).toBe(true);
    expect(entryPriceFollowsAsk({ priceOption: 'ask' })).toBe(true);
  });

  test('best bid / mark price / custom do not re-fetch the best ask', () => {
    for (const priceOption of ['bid', 'mark', 'custom'] as const) {
      expect(entryPriceFollowsAsk({ execution: 'limit', priceOption })).toBe(
        false,
      );
    }
  });
});
