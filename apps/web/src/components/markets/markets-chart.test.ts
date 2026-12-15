import { describe, expect, test } from 'bun:test';
import { readPerpUrlTarget } from '@/lib/perp-url-target';
import {
  baseOfMarket,
  isOwnVenue,
  parseMarketsSymbol,
  perpsTradeUrl,
  venueSymbolFor,
} from './markets-chart';
import { venueBase, venuePerps } from './venue-picker';

describe('markets windows ⇄ the perps page', () => {
  test('a window symbol splits into exchange and contract; unknown venues and demo providers are not ours', () => {
    expect(parseMarketsSymbol('okx:BTC-USDT-PERP')).toEqual({
      exchange: 'okx',
      symbol: 'BTC-USDT-PERP',
    });
    expect(parseMarketsSymbol('bitget:ETH-USDT-PERP')).toEqual({
      exchange: 'bitget',
      symbol: 'ETH-USDT-PERP',
    });
    expect(parseMarketsSymbol('okx_sess:AAPL-USDT-PERP')).toEqual({
      exchange: 'okx',
      symbol: 'AAPL-USDT-PERP',
    });
    expect(parseMarketsSymbol('okx_demo_sess:BTC-USDT-PERP')).toBeNull();
    expect(parseMarketsSymbol('okx_demo:BTC-USDT-PERP')).toBeNull();
    expect(parseMarketsSymbol('deribit:BTC-PERPETUAL')).toBeNull();
    expect(parseMarketsSymbol('BTC-USDT-PERP')).toBeNull();
    expect(parseMarketsSymbol(undefined)).toBeNull();
    expect(parseMarketsSymbol('md_stock:AAPL')).toEqual({
      exchange: 'md_stock',
      symbol: 'AAPL',
    });
    expect(parseMarketsSymbol('md_futures:ES1!')).toEqual({
      exchange: 'md_futures',
      symbol: 'ES1!',
    });
    expect(isOwnVenue('md_stock')).toBe(false);
    expect(parseMarketsSymbol('md_etf_sess:SPY')).toEqual({
      exchange: 'md_etf',
      symbol: 'SPY',
    });
  });

  test('the trade URL is exactly what the perps page reads back', () => {
    for (const m of [
      { exchange: 'okx', symbol: 'BTC-USDT-PERP' },
      { exchange: 'bitget', symbol: 'SKHY-USDT-PERP' },
    ] as const) {
      const url = perpsTradeUrl(m);
      expect(url.startsWith('/perps?')).toBe(true);
      expect(readPerpUrlTarget(url.slice('/perps'.length))).toEqual(m);
    }
  });

  test('our venues are the perps page’s', () => {
    expect(isOwnVenue('okx')).toBe(true);
    expect(isOwnVenue('bitget')).toBe(true);
    expect(isOwnVenue('deribit')).toBe(false);
  });

  test('switching between our venues keeps the coin', () => {
    const base = baseOfMarket({ exchange: 'okx', symbol: 'ETH-USDT-PERP' });
    expect(base).toBe('ETH');
    expect(venueSymbolFor('bitget', base)).toBe('ETH-USDT-PERP');
  });
});

describe('the venue picker', () => {
  test('a venue ticker’s base coin, whatever the spelling', () => {
    expect(venueBase('BTCUSDT.P')).toBe('BTC');
    expect(venueBase('ETH')).toBe('ETH');
    expect(venueBase('xyz:TSLA')).toBe('TSLA');
  });

  test('lists perpetuals only, the majors first', () => {
    const rows = venuePerps([
      { ticker: 'AAVEUSDT.P', type: 'futures' },
      { ticker: 'BTCUSDT', type: 'crypto' },
      { ticker: 'ETHUSDT.P', type: 'futures' },
      { ticker: 'BTCUSDT.P', type: 'futures' },
    ]);
    expect(rows.map((r) => r.ticker)).toEqual([
      'BTCUSDT.P',
      'ETHUSDT.P',
      'AAVEUSDT.P',
    ]);
  });
});
