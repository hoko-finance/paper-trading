import { describe, expect, test } from 'bun:test';
import { render, within } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { t } from '../../i18n';
import {
  newRule,
  type PositionCtx,
  type PositionRuleDraft,
  type RuleScale,
  type RuleSide,
  type RuleSource,
} from '../../lib/position-tpsl-rules';
import { fmtPrice } from '../../lib/price-format';
import { setupDom } from '../../test/dom';
import { PositionTpslEditor } from './position-tpsl-editor';

setupDom();

const CTX: PositionCtx = { entry: 0.05, lev: 1, qty: 2, long: true };

function renderEditor(
  rules: PositionRuleDraft[],
  scale: RuleScale,
  ctx: PositionCtx = CTX,
  sides: RuleSide[] = ['tp'],
  extra: Partial<ComponentProps<typeof PositionTpslEditor>> = {},
) {
  const { container } = render(
    <PositionTpslEditor
      rules={rules}
      ctx={ctx}
      base='BTC'
      quote='USD'
      priceDp={4}
      scale={scale}
      sources={['premium']}
      kinds={['fixed']}
      addKinds={['fixed']}
      sides={sides}
      limitMode='offsetPct'
      onChange={() => undefined}
      {...extra}
    />,
  );
  return { q: within(container), container };
}

const pnlLine = (pnl: string, roi: string) =>
  t('tpsl-expected-pnl-pnl-quote-roi', { pnl, quote: 'USD', roi });

const relRule = (init: Partial<PositionRuleDraft> = {}) =>
  newRule('tp', 'fixed', {
    id: 'r1',
    src: 'premium',
    basis: 'change',
    pct: '30',
    qty: '100',
    exec: 'market',
    open: true,
    ...init,
  });

describe('relative tier: enter a move and a ratio, not an absolute price', () => {
  test('shows a "Trigger change %" field instead of the "Trigger price" field', () => {
    const { q } = renderEditor([relRule()], 'relative');
    expect(q.queryByLabelText(t('positions-trigger-price'))).toBeNull();
    const input = q.getByLabelText(t('tpsl-trigger-distance'));
    expect(input.previousElementSibling?.getAttribute('role')).toBe('combobox');
  });

  test('the close field is a ratio (unit %), not a coin qty', () => {
    const { q } = renderEditor([relRule()], 'relative');
    expect(q.getByText(t('positions-share-close'))).toBeTruthy();
    expect(q.queryByText(t('option-close-size'))).toBeNull();
    expect(q.queryByText('BTC')).toBeNull();
  });

  test('the allocated amount in the group header is scored against 100%, not the position size (still 100 / 100 % with a 2 BTC position)', () => {
    const { q } = renderEditor([relRule({ qty: '60' })], 'relative');
    expect(q.getByText('60 / 100 %')).toBeTruthy();
  });

  test('ratio above 100 shows an over-allocation hint (the bound is the ratio, not ctx.qty)', () => {
    const { q } = renderEditor([relRule({ qty: '120' })], 'relative');
    expect(q.getByText(t('tpsl-share-close-cannot-exceed-100'))).toBeTruthy();
    expect(
      q.getByText(t('tpsl-allocated-share-exceeds-100-excess-not')),
    ).toBeTruthy();
  });

  test('the expected return of the SL is a **loss**: −0.03 USD (−30%), not +0.03', () => {
    const { q } = renderEditor(
      [relRule({ id: 'sl1', side: 'sl' })],
      'relative',
      CTX,
      ['sl'],
    );
    expect(q.getByText(pnlLine('-0.03', '-30.00'))).toBeTruthy();
    expect(q.queryByText(pnlLine('0.03', '30.00'))).toBeNull();
  });

  test('the TP side is still a gain: +0.03 USD (+30%)', () => {
    const { q } = renderEditor([relRule()], 'relative');
    expect(q.getByText(pnlLine('0.03', '30.00'))).toBeTruthy();
  });

  test('without an anchor it does not promise an expected return once filled in — the average fill price differs per order', () => {
    const { q } = renderEditor([relRule()], 'relative', {
      entry: 0,
      lev: 1,
      qty: 0,
      long: true,
    });
    expect(
      q.getByText(t('tpsl-each-opening-order-has-own-average')),
    ).toBeTruthy();
  });
});

describe('absolute tier (default) unchanged word for word', () => {
  test('still trigger price + close qty (coin qty)', () => {
    const { q } = renderEditor(
      [
        newRule('tp', 'fixed', {
          id: 'r1',
          src: 'premium',
          basis: 'change',
          trigger: '0.08',
          qty: '1',
          open: true,
        }),
      ],
      'absolute',
    );
    expect(q.getByText(t('positions-trigger-price'))).toBeTruthy();
    expect(q.getByText(t('option-close-size'))).toBeTruthy();
    expect(q.queryByText(t('tpsl-trigger-distance'))).toBeNull();
    expect(q.getByText('1 / 2 BTC')).toBeTruthy();
  });
});

const absRule = (init: Partial<PositionRuleDraft> = {}) =>
  newRule('tp', 'fixed', {
    id: 'a1',
    src: 'premium',
    basis: 'change',
    trigger: '0.08',
    qty: '1',
    exec: 'market',
    open: true,
    ...init,
  });

describe('percentage track for close qty (allowQtyPct)', () => {
  test('entry points without allowQtyPct: no track selector, still a labeled coin qty input', () => {
    const { q } = renderEditor([absRule()], 'absolute');
    expect(q.getByText(t('option-close-size'))).toBeTruthy();
    expect(q.queryByText(t('tpsl-size'))).toBeNull();
    expect(q.queryByText(t('tpsl-percent'))).toBeNull();
  });

  test('once enabled the default is still by qty: unit is the coin, value unchanged', () => {
    const { q } = renderEditor([absRule()], 'absolute', CTX, ['tp'], {
      allowQtyPct: true,
    });
    expect(q.getByLabelText(t('option-close-size'))).toBeTruthy();
    expect(q.queryByLabelText(t('positions-share-close'))).toBeNull();
    expect(q.getByText('BTC')).toBeTruthy();
    expect(q.getByText('1 / 2 BTC')).toBeTruthy();
  });

  test('percentage track: unit becomes %, allocated and summary print the converted coin qty (50% of a 2 BTC position = 1)', () => {
    const { q } = renderEditor(
      [absRule({ qty: '50', qtyPct: true })],
      'absolute',
      CTX,
      ['tp'],
      { allowQtyPct: true },
    );
    expect(q.getByLabelText(t('positions-share-close'))).toBeTruthy();
    expect(q.getByText('1 / 2 BTC')).toBeTruthy();
    expect(
      q.getByText(
        t('tpsl-v0-base-converted-from-current-position', {
          v0: 1,
          base: 'BTC',
        }),
      ),
    ).toBeTruthy();
  });

  test('the bound of the percentage track is 100, not the position size (120% is blocked, 1.5 coins is not)', () => {
    const { q } = renderEditor(
      [absRule({ qty: '120', qtyPct: true })],
      'absolute',
      CTX,
      ['tp'],
      { allowQtyPct: true },
    );
    expect(q.getByText(t('tpsl-share-close-cannot-exceed-100'))).toBeTruthy();
    expect(q.queryByText(t('tpsl-exceeds-position-size'))).toBeNull();
    const plain = renderEditor(
      [absRule({ qty: '1.5' })],
      'absolute',
      CTX,
      ['tp'],
      { allowQtyPct: true },
    );
    expect(
      plain.q.queryByText(t('tpsl-share-close-cannot-exceed-100')),
    ).toBeNull();
    expect(plain.q.queryByText(t('tpsl-exceeds-position-size'))).toBeNull();
  });

  test('no selector when there is no position size to convert from (nothing entered there could become a coin qty)', () => {
    const { q } = renderEditor(
      [absRule()],
      'absolute',
      { ...CTX, qty: 0 },
      ['tp'],
      { allowQtyPct: true },
    );
    expect(q.getByText(t('option-close-size'))).toBeTruthy();
    expect(q.queryByText(t('tpsl-size'))).toBeNull();
  });
});

describe('the limit price field gets an ⓘ when limit', () => {
  const infoCount = (el: HTMLElement) =>
    el.querySelectorAll('svg.lucide-info').length;
  const perp = { sources: ['mark'] satisfies RuleSource[] as RuleSource[] };
  const perpRule = (init: Partial<PositionRuleDraft> = {}) =>
    absRule({ src: 'mark', ...init });

  test('none for market, one for limit', () => {
    const market = renderEditor([perpRule()], 'absolute', CTX, ['tp'], {
      ...perp,
    });
    expect(infoCount(market.container)).toBe(0);
    const limit = renderEditor(
      [perpRule({ exec: 'limit', limit: '1' })],
      'absolute',
      CTX,
      ['tp'],
      { ...perp },
    );
    expect(infoCount(limit.container)).toBe(1);
  });

  test('mixed-basis leg + absolute order price: nothing to say, no empty bubble', () => {
    const { container } = renderEditor(
      [perpRule({ exec: 'limit', limit: '1' })],
      'absolute',
      CTX,
      ['tp'],
      {
        ...perp,
        limitMode: 'price',
        factsOf: () => ({ anchored: false }),
      },
    );
    expect(infoCount(container)).toBe(0);
  });

  test('concession track: a mixed-basis leg must also explain that this field is the concession', () => {
    const { container } = renderEditor(
      [perpRule({ exec: 'limit', limit: '1' })],
      'absolute',
      CTX,
      ['tp'],
      {
        ...perp,
        limitMode: 'offsetPct',
        factsOf: () => ({ anchored: false }),
      },
    );
    expect(infoCount(container)).toBe(1);
  });
});

describe('hard stop-loss for trailing rules (allowHardStop, #225)', () => {
  const PERP: PositionCtx = { entry: 8000, lev: 3, qty: 1.2, long: true };
  const trailRule = (init: Partial<PositionRuleDraft> = {}) =>
    newRule('sl', 'trailing', {
      id: 't1',
      src: 'mark',
      pct: '30',
      cb: '3',
      qty: '1.2',
      exec: 'market',
      open: true,
      ...init,
    });
  const renderTrail = (
    rule: PositionRuleDraft,
    extra: Partial<ComponentProps<typeof PositionTpslEditor>> = {},
  ) =>
    renderEditor([rule], 'absolute', PERP, ['sl'], {
      sources: ['mark'],
      kinds: ['trailing'],
      addKinds: ['trailing'],
      ...extra,
    });

  test('entry points without allowHardStop: no such field', () => {
    const { q } = renderTrail(trailRule());
    expect(q.queryByText(t('tpsl-hard-stop-roe'))).toBeNull();
  });

  test('enabled but empty: shows the field with the "Optional" note', () => {
    const { q } = renderTrail(trailRule(), { allowHardStop: true });
    expect(q.getByText(t('tpsl-hard-stop-roe'))).toBeTruthy();
    expect(
      q.getByText(t('tpsl-optional-stop-also-holds-before-activation')),
    ).toBeTruthy();
  });

  test('filled in: the note becomes the converted price + "active before and after activation", and the summary includes it too', () => {
    const { q } = renderTrail(trailRule({ hardStopPct: '-15' }), {
      allowHardStop: true,
      refPrice: 8100,
    });
    const px = fmtPrice('7600', String(10 ** -4));
    expect(
      q.getByText(
        t('tpsl-price-active-before-after-activation', { price: px }),
      ),
    ).toBeTruthy();
    expect(
      q.getByText(
        `${t('tpsl-track-after-act-roe-close-qty', {
          act: '30',
          cb: '3%',
          qty: '1.2',
          base: 'BTC',
        })}${t('tpsl-hard-stop-price', { price: px })}`,
      ),
    ).toBeTruthy();
  });

  test('beyond the current price: highlighted red with "would close immediately once placed"', () => {
    const { q } = renderTrail(trailRule({ hardStopPct: '-15' }), {
      allowHardStop: true,
      refPrice: 7500,
    });
    expect(
      q.getByText(t('tpsl-already-past-current-price-placing-would')),
    ).toBeTruthy();
  });

  test('fixed rules have no such field even when enabled', () => {
    const { q } = renderEditor(
      [
        newRule('sl', 'fixed', {
          id: 'f1',
          src: 'mark',
          trigger: '7600',
          qty: '1.2',
          open: true,
        }),
      ],
      'absolute',
      PERP,
      ['sl'],
      { sources: ['mark'], allowHardStop: true },
    );
    expect(q.queryByText(t('tpsl-hard-stop-roe'))).toBeNull();
  });
});
