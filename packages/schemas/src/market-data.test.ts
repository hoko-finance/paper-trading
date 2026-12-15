import { describe, expect, test } from 'bun:test';
import {
  MARKET_DATA_ASSET_CLASSES,
  MARKET_DATA_COVERAGE,
  type MarketDataProvider,
  marketDataRouting,
  putMarketDataCredentials,
  resolveMarketDataSource,
} from './market-data';

const both = new Set<MarketDataProvider>(['alpaca', 'massive']);
const onlyMassive = new Set<MarketDataProvider>(['massive']);
const none = new Set<MarketDataProvider>();

describe('market-data coverage and routing (#2282)', () => {
  test('every class has at least one source; Alpaca first where it covers', () => {
    for (const cls of MARKET_DATA_ASSET_CLASSES) {
      expect(MARKET_DATA_COVERAGE[cls].length).toBeGreaterThan(0);
    }
    expect(MARKET_DATA_COVERAGE.stock[0]).toBe('alpaca');
    expect(MARKET_DATA_COVERAGE.forex).toEqual(['massive']);
  });

  test('routing refuses a source that cannot serve the class', () => {
    expect(marketDataRouting.safeParse({ stock: 'massive' }).success).toBe(
      true,
    );
    expect(marketDataRouting.safeParse({ forex: 'alpaca' }).success).toBe(
      false,
    );
    expect(marketDataRouting.safeParse({ crypto: 'alpaca' }).success).toBe(
      false,
    );
  });

  test('resolve: the choice when it has a key, else the coverage order', () => {
    expect(resolveMarketDataSource('stock', {}, both)).toBe('alpaca');
    expect(resolveMarketDataSource('stock', { stock: 'massive' }, both)).toBe(
      'massive',
    );
    expect(
      resolveMarketDataSource('stock', { stock: 'alpaca' }, onlyMassive),
    ).toBe('massive');
    expect(resolveMarketDataSource('futures', {}, onlyMassive)).toBe('massive');
    expect(resolveMarketDataSource('forex', {}, none)).toBeNull();
  });

  test('credentials: trimmed, pasted whitespace and quotes refused, no extra fields', () => {
    const ok = putMarketDataCredentials.parse({
      provider: 'massive',
      credentials: { apiKey: '  abcd1234EFGH  ' },
    });
    expect(ok.credentials).toEqual({ apiKey: 'abcd1234EFGH' });
    for (const apiKey of ['abc"1234567', 'abcd 1234567', 'short']) {
      expect(
        putMarketDataCredentials.safeParse({
          provider: 'massive',
          credentials: { apiKey },
        }).success,
      ).toBe(false);
    }
    expect(
      putMarketDataCredentials.safeParse({
        provider: 'massive',
        credentials: { keyId: 'abcd12345678', secretKey: 'abcd12345678' },
      }).success,
    ).toBe(false);
  });
});

describe('finest interval per source (#2283)', () => {
  test('every covered class has a finest bar; finer intervals are not served', async () => {
    const { MARKET_DATA_FINEST, finestIntervalOf, servesInterval } =
      await import('./market-data');
    for (const cls of MARKET_DATA_ASSET_CLASSES) {
      for (const p of MARKET_DATA_COVERAGE[cls]) {
        expect(finestIntervalOf(p, cls)).not.toBeNull();
      }
    }
    expect(finestIntervalOf('alpaca', 'forex')).toBeNull();
    expect(servesInterval('alpaca', 'stock', '1m')).toBe(true);
    expect(servesInterval('alpaca', 'forex', '1D')).toBe(false);
    const saved = MARKET_DATA_FINEST.massive.futures;
    (MARKET_DATA_FINEST.massive as Record<string, string>).futures = '1D';
    try {
      expect(servesInterval('massive', 'futures', '4H')).toBe(false);
      expect(servesInterval('massive', 'futures', '1D')).toBe(true);
    } finally {
      (
        MARKET_DATA_FINEST.massive as Record<string, string | undefined>
      ).futures = saved;
    }
  });
});
