import { describe, expect, test } from 'bun:test';
import type { OptionPanelPosition } from '@hoko/schemas';
import { render } from '@testing-library/react';
import { t } from '../i18n';
import { setupDom } from '../test/dom';
import { OptionRatioHintBody } from './option-ratio-hint';

setupDom();

const LONG: OptionPanelPosition = {
  ref: {
    exchange: 'okx',
    symbol: 'BTC-USD-261225-100000-C',
    marketType: 'option',
  },
  side: 'long',
  quantity: '0.05',
  entryPrice: '0.037',
  markPrice: '0.0443',
  unrealizedPnl: '0.00039',
  unrealizedPnlRatio: '0.2109088458133622',
  realizedPnl: '-0.000015',
  realizedPnlParts: { closingPnl: '0', funding: '0', fee: '-0.000015' },
} as OptionPanelPosition;

const PREMIUM = 0.00185;
const fmt = (v: string | number) => `${Number(v)} BTC`;

function body(p: OptionPanelPosition) {
  const { container } = render(
    <OptionRatioHintBody position={p} entryPremium={PREMIUM} format={fmt} />,
  );
  return container.textContent ?? '';
}

describe('option return explanation', () => {
  test('buyer: the definition formula + after fees (ratio + fees ÷ opening premium)', () => {
    const text = body(LONG);
    expect(text).toContain(t('perp-after-fees'));
    expect(text).toContain('+20.28%');
    expect(text).toContain(t('positions-net-fees'));
  });

  test('seller: only the source sentence, no percentage computed', () => {
    const text = body({ ...LONG, side: 'short' });
    expect(text).not.toContain(t('perp-after-fees'));
    expect(text).not.toContain('%');
    expect(text).toContain(t('option-roe-comes-from-exchange-matches-figure'));
  });

  test('no fee breakdown (Deribit only gives the total): only the definition formula', () => {
    const { realizedPnlParts: _drop, ...noParts } = LONG;
    const text = body(noParts as OptionPanelPosition);
    expect(text).not.toContain(t('perp-after-fees'));
    expect(text).toContain(t('option-roe-unrealized-pnl-entry-premium'));
  });
});
