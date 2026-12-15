import { describe, expect, test } from 'bun:test';
import { rankSymbols } from './service';
import type { MarketDataSymbol } from './types';

const row = (ticker: string, description = ticker): MarketDataSymbol => ({
  ticker,
  description,
  type: 'stock',
});

describe('rankSymbols (#2283)', () => {
  const rows = [
    row('AAPB', 'Leveraged Apple'),
    row('APLE', 'Apple Hospitality'),
    row('AAPL', 'Apple Inc.'),
    row('MSFT', 'Microsoft'),
  ];

  test('exact ticker, then prefix, then contains, then name', () => {
    expect(rankSymbols(rows, 'aapl').map((r) => r.ticker)).toEqual(['AAPL']);
    expect(rankSymbols(rows, 'aap').map((r) => r.ticker)).toEqual([
      'AAPB',
      'AAPL',
    ]);
    expect(rankSymbols(rows, 'apple').map((r) => r.ticker)).toEqual([
      'AAPB',
      'APLE',
      'AAPL',
    ]);
  });

  test('empty query: leaders in their order first, then the list', () => {
    expect(
      rankSymbols(rows, ' ', ['MSFT', 'AAPL', 'NOPE']).map((r) => r.ticker),
    ).toEqual(['MSFT', 'AAPL', 'AAPB', 'APLE']);
  });

  test('at most 50 rows', () => {
    const many = Array.from({ length: 80 }, (_, i) => row(`T${i}`));
    expect(rankSymbols(many, '')).toHaveLength(50);
  });
});
