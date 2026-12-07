import { describe, expect, test } from 'bun:test';
import { closePnl, grossClosePnl } from './close-pnl';

const perp = { marketType: 'perp' as const, symbol: 'BTC-USDT-PERP' };

describe('grossClosePnl', () => {
  test('long: a rise is a gain', () => {
    expect(
      grossClosePnl({
        positionSide: 'long',
        entryPrice: 100,
        closePrice: 110,
        qty: 2,
      }),
    ).toBe(20);
  });
  test('short: a rise is a loss', () => {
    expect(
      grossClosePnl({
        positionSide: 'short',
        entryPrice: 100,
        closePrice: 110,
        qty: 2,
      }),
    ).toBe(-20);
  });
});

describe('closePnl', () => {
  test('USD-quoted perp: carries the quote currency', () => {
    expect(
      closePnl({
        ref: perp,
        positionSide: 'long',
        entryPrice: '60000',
        closePrice: '61000',
        qty: '0.01',
      }),
    ).toEqual({ pnl: 10, currency: 'USDT', priceChangeRatio: 10 / 600 });
  });

  test('perp: price change is the market move itself; ROE is signed by position side × leverage', () => {
    const long = closePnl({
      ref: perp,
      positionSide: 'long',
      entryPrice: '60000',
      closePrice: '60600',
      qty: '0.01',
      leverage: 10,
    });
    expect(long?.priceChangeRatio).toBeCloseTo(0.01, 12);
    expect(long?.roe).toBeCloseTo(0.1, 12);

    const short = closePnl({
      ref: perp,
      positionSide: 'short',
      entryPrice: '60000',
      closePrice: '60600',
      qty: '0.01',
      leverage: '5',
    });
    expect(short?.pnl).toBeCloseTo(-6, 9);
    expect(short?.priceChangeRatio).toBeCloseTo(0.01, 12);
    expect(short?.roe).toBeCloseTo(-0.05, 12);
  });

  test('short with falling price: price change negative, PnL and ROE positive', () => {
    const short = closePnl({
      ref: perp,
      positionSide: 'short',
      entryPrice: '80000',
      closePrice: '79200',
      qty: '0.1',
      leverage: 10,
    });
    expect(short?.pnl).toBeCloseTo(80, 9);
    expect(short?.priceChangeRatio).toBeCloseTo(-0.01, 12);
    expect(short?.roe).toBeCloseTo(0.1, 12);
  });

  test('leverage unavailable / non-positive: gives only the price change, no ROE', () => {
    const base = {
      ref: perp,
      positionSide: 'long' as const,
      entryPrice: '60000',
      closePrice: '60600',
      qty: '0.01',
    };
    expect(closePnl(base)).not.toHaveProperty('roe');
    expect(closePnl({ ...base, leverage: 0 })).not.toHaveProperty('roe');
    expect(closePnl({ ...base, leverage: '' })).not.toHaveProperty('roe');
  });

  test('coin-margined option: not computed', () => {
    expect(
      closePnl({
        ref: { marketType: 'option', symbol: 'BTC-26DEC25-100000-C' },
        positionSide: 'long',
        entryPrice: '0.02',
        closePrice: '0.03',
        qty: '1',
      }),
    ).toBeUndefined();
  });

  test('USD-margined option: computed', () => {
    expect(
      closePnl({
        ref: { marketType: 'option', symbol: 'BTC_USDC-26DEC25-100000-C' },
        positionSide: 'long',
        entryPrice: '100',
        closePrice: '150',
        qty: '0.1',
        leverage: 10,
      }),
    ).toEqual({ pnl: 5, currency: 'USDC', priceChangeRatio: 0.5 });
  });

  test('USD-margined option seller: premium falls → price change negative, PnL positive, no ROE', () => {
    const r = closePnl({
      ref: { marketType: 'option', symbol: 'BTC_USDC-26DEC25-100000-C' },
      positionSide: 'short',
      entryPrice: '100',
      closePrice: '80',
      qty: '0.1',
      leverage: 10,
    });
    expect(r?.pnl).toBeCloseTo(2, 9);
    expect(r?.priceChangeRatio).toBeCloseTo(-0.2, 12);
    expect(r).not.toHaveProperty('roe');
  });

  test('no fill average price / no position average price / zero size: all omitted', () => {
    const base = {
      ref: perp,
      positionSide: 'long' as const,
      entryPrice: '60000',
      closePrice: '61000',
      qty: '0.01',
    };
    expect(closePnl({ ...base, closePrice: undefined })).toBeUndefined();
    expect(closePnl({ ...base, closePrice: '' })).toBeUndefined();
    expect(closePnl({ ...base, entryPrice: null })).toBeUndefined();
    expect(closePnl({ ...base, entryPrice: '0' })).toBeUndefined();
    expect(closePnl({ ...base, qty: '0' })).toBeUndefined();
    expect(closePnl({ ...base, qty: 'NaN' })).toBeUndefined();
  });
});
