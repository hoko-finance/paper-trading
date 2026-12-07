import { describe, expect, test } from 'bun:test';
import { type PriceAlert, priceAlert } from '@hoko/schemas';
import { t } from '@/i18n';
import { describeFiring, firingBody } from './describe';
import { newAlert, T0 } from './test-fixtures';

function fired(over: Partial<PriceAlert> = {}): PriceAlert {
  return priceAlert.parse({
    ...newAlert(),
    id: '00000000-0000-4000-8000-000000000001',
    status: 'triggered',
    createdAt: T0,
    ...over,
  });
}

describe('describeFiring', () => {
  test('level alert: direction actually crossed, level, price, note', () => {
    const text = describeFiring({
      alert: fired({ note: 'breakout', condition: 'cross' }),
      direction: 'down',
      level: 64_200,
      price: 64_199.5,
      late: false,
    });
    expect(text.title).toBe(
      t('price-alert-fired-title', { symbol: 'BTC-USDT-PERP' }),
    );
    expect(text.what).toBe(
      t('price-alert-crossed-down', { level: '64,200.0' }),
    );
    expect(text.now).toBe(t('price-alert-now', { price: '64,199.5' }));
    expect(text.note).toBe('breakout');
    expect(text.late).toBeUndefined();
    expect(firingBody(text)).toBe(`${text.what} · ${text.now}\nbreakout`);
  });

  test('line alert says so; a late firing carries the warning', () => {
    const text = describeFiring({
      alert: fired({
        target: {
          kind: 'line',
          drawingId: 'd1',
          tool: 'hline',
          anchors: [{ time: T0, price: '100' }],
          extend: { left: true, right: true },
          scale: 'linear',
        },
      }),
      direction: 'up',
      level: 100,
      price: 100.5,
      late: true,
    });
    expect(text.what).toBe(
      t('price-alert-crossed-up-line', { level: '100.00' }),
    );
    expect(text.late).toBe(t('price-alert-late'));
  });
});
