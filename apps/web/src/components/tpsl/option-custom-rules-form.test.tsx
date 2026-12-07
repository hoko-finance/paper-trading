import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TpslRulesUpsert } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, within } from '@testing-library/react';
import {
  optionRulesOfLegs,
  optionStrategyLegs,
} from '../../../../../packages/schemas/src/planners/legs-testkit';
import { t } from '../../i18n';
import { BREAKEVEN_BLOCKER_TEXT } from '../../lib/breakeven-blocker-text';
import { setupDom } from '../../test/dom';
import { OptionCustomRulesForm } from './option-custom-rules-form';

setupDom();

const SYMBOL = 'BTC-25SEP26-65000-C';

let realFetch: typeof globalThis.fetch;
beforeAll(() => {
  realFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async () =>
      new Response('{}', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

function renderForm(initial?: TpslRulesUpsert) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  const { container } = render(
    <QueryClientProvider client={client}>
      <OptionCustomRulesForm
        {...(initial ? { initial: asRuleList(initial) } : {})}
        exchange='okx'
        symbol={SYMBOL}
        onChange={() => undefined}
      />
    </QueryClientProvider>,
  );
  return within(container);
}

const leg = (r: Partial<TpslRulesUpsert['takeProfit']> = {}) => ({
  triggerType: 'market_trigger' as const,
  value: '30',
  execution: 'market' as const,
  triggerPriceSource: 'premium' as const,
  ...r,
});

const asRuleList = (legs: TpslRulesUpsert): TpslRulesUpsert => ({
  breakevenAfterTp: false,
  optionRules: optionRulesOfLegs(legs),
});

const BREAKEVEN_LABEL = t('tpsl-move-stop-loss-entry-price-once');

function breakevenReason(q: ReturnType<typeof renderForm>, text: string) {
  const el = q.getByText(text);
  expect(el.className).toBe('sr-only');
  expect(el.closest('label')?.getAttribute('data-slot')).toBe(
    'tooltip-trigger',
  );
}

describe('breakeven switch: the three prerequisites are explained in place', () => {
  test('no rules at all → says "add a TP rule first"', () => {
    const q = renderForm();
    expect(q.getByText(BREAKEVEN_LABEL)).toBeTruthy();
    breakevenReason(q, BREAKEVEN_BLOCKER_TEXT.no_take_profit);
  });

  test('only a TP closing everything → says the TP closes everything', () => {
    const q = renderForm({ takeProfit: leg(), breakevenAfterTp: false });
    breakevenReason(q, BREAKEVEN_BLOCKER_TEXT.tp_closes_all);
  });

  test('only a TP closing 50% (#1645) → clickable; ticked, it warns there is no stop until the first TP fills', () => {
    const tpOnly = {
      takeProfit: leg({
        value: undefined,
        execution: 'staged' as const,
        stages: [{ value: '20', ratio: '50' }],
      }),
    };
    let q = renderForm({ ...tpOnly, breakevenAfterTp: false });
    const box = q.getByText(BREAKEVEN_LABEL).closest('label');
    expect(box?.querySelector('input[type=checkbox]')).not.toHaveProperty(
      'disabled',
      true,
    );
    for (const text of Object.values(BREAKEVEN_BLOCKER_TEXT)) {
      expect(q.queryByText(text)).toBeNull();
    }
    cleanup();
    q = renderForm({ ...tpOnly, breakevenAfterTp: true });
    expect(
      q.getByText(t('tpsl-breakeven-no-stop-until-first-tp')),
    ).toBeTruthy();
  });

  test('only an SL → says "add a TP rule first"', () => {
    const q = renderForm({ stopLoss: leg(), breakevenAfterTp: false });
    breakevenReason(q, BREAKEVEN_BLOCKER_TEXT.no_take_profit);
  });

  test('SL triggered by underlying price → says the trigger price and the breakeven price are not comparable', () => {
    const q = renderForm({
      takeProfit: leg({
        value: undefined,
        execution: 'staged',
        stages: [{ value: '20', ratio: '50' }],
      }),
      stopLoss: leg({ triggerPriceSource: 'underlying' }),
      breakevenAfterTp: false,
    });
    breakevenReason(q, t('tpsl-break-even-requires-option-mark-price'));
  });

  test('single-stage TP + premium SL → says the TP closes everything (not "all conditions met")', () => {
    const q = renderForm({
      takeProfit: leg(),
      stopLoss: leg(),
      breakevenAfterTp: false,
    });
    breakevenReason(q, BREAKEVEN_BLOCKER_TEXT.tp_closes_all);
  });

  test('one TP closing 50% + premium SL → clickable (a remainder is left; counting rules would get this wrong)', () => {
    const q = renderForm({
      takeProfit: leg({
        value: undefined,
        execution: 'staged',
        stages: [{ value: '20', ratio: '50' }],
      }),
      stopLoss: leg(),
      breakevenAfterTp: false,
    });
    const box = q.getByText(BREAKEVEN_LABEL).closest('label');
    expect(box?.querySelector('input[type=checkbox]')).not.toHaveProperty(
      'disabled',
      true,
    );
    for (const text of Object.values(BREAKEVEN_BLOCKER_TEXT)) {
      expect(q.queryByText(text)).toBeNull();
    }
  });

  test('staged TP + premium SL → the switch is clickable, no reason shown anymore', () => {
    const q = renderForm({
      takeProfit: leg({
        value: undefined,
        execution: 'staged',
        stages: [
          { value: '20', ratio: '40' },
          { value: '60', ratio: '60' },
        ],
      }),
      stopLoss: leg(),
      breakevenAfterTp: false,
    });
    const box = q.getByText(BREAKEVEN_LABEL).closest('label');
    expect(box?.querySelector('input[type=checkbox]')).not.toHaveProperty(
      'disabled',
      true,
    );
    for (const text of Object.values(BREAKEVEN_BLOCKER_TEXT)) {
      expect(q.queryByText(text)).toBeNull();
    }
  });
});

describe('the side that does not close fully: explains what happens to the remaining position', () => {
  test('SL covers only 40% → risk notice shown', () => {
    const q = renderForm({
      takeProfit: leg(),
      stopLoss: leg({
        value: undefined,
        execution: 'staged',
        stages: [{ value: '30', ratio: '40' }],
      }),
      breakevenAfterTp: false,
    });
    expect(
      q.getByText(
        t('tpsl-stop-loss-covers-only-cover-remaining', {
          cover: 40,
          left: 60,
        }),
      ),
    ).toBeTruthy();
  });

  test('SL 40% + breakeven (staged TP) → "no stop only until the first TP" instead', () => {
    const q = renderForm({
      takeProfit: leg({
        value: undefined,
        execution: 'staged',
        stages: [
          { value: '20', ratio: '50' },
          { value: '40', ratio: '50' },
        ],
      }),
      stopLoss: leg({
        value: undefined,
        execution: 'staged',
        stages: [{ value: '30', ratio: '40' }],
      }),
      breakevenAfterTp: true,
    });
    expect(
      q.getByText(t('tpsl-stop-loss-uncovered-until-first-tp', { left: 60 })),
    ).toBeTruthy();
    expect(
      q.queryByText(
        t('tpsl-stop-loss-covers-only-cover-remaining', {
          cover: 40,
          left: 60,
        }),
      ),
    ).toBeNull();
  });

  test('both sides close the whole position → neither sentence shown', () => {
    const q = renderForm({
      takeProfit: leg(),
      stopLoss: leg(),
      breakevenAfterTp: false,
    });
    expect(
      q.queryByText(
        t('tpsl-stop-loss-covers-only-cover-remaining', {
          cover: 40,
          left: 60,
        }),
      ),
    ).toBeNull();
    expect(
      q.queryByText(t('tpsl-left-has-no-take-profit-stays', { left: 60 })),
    ).toBeNull();
  });
});

describe('same-side total > 100%: first come first served (#729)', () => {
  test('TP 50% + 100% → lowered to staged with ratios as is, the group header says first come first served, no issue reported', () => {
    let last: TpslRulesUpsert | null | undefined;
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <OptionCustomRulesForm
          initial={asRuleList({
            takeProfit: leg({
              execution: 'staged',
              value: undefined,
              stages: [
                { value: '20', ratio: '50' },
                { value: '50', ratio: '100' },
              ],
            }),
            stopLoss: leg(),
            breakevenAfterTp: false,
          })}
          exchange='okx'
          symbol={SYMBOL}
          onChange={(v) => {
            last = v as TpslRulesUpsert | null;
          }}
        />
      </QueryClientProvider>,
    );
    const text = container.textContent ?? '';
    expect(text).toContain(
      t('tpsl-allocation-exceeds-position-legs-execute-first'),
    );
    expect(text).not.toContain(
      t('tpsl-allocated-share-exceeds-100-excess-not'),
    );
    expect(text).not.toContain(t('tpsl-lone-trailing-rule-must-close-100'));
    const tp = last ? optionStrategyLegs(last).takeProfit : undefined;
    expect(tp?.execution).toBe('staged');
    expect(tp?.stages?.map((s) => s.ratio)).toEqual(['50', '100']);
  });
});

describe('expected return printed with 8 decimals for coin-margined (2026-10-15 user feedback)', () => {
  test('premium 0.0005 BTC, TP +30% closing fully → amount is not 0.00', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    const { container } = render(
      <QueryClientProvider client={client}>
        <OptionCustomRulesForm
          initial={asRuleList({ takeProfit: leg(), breakevenAfterTp: false })}
          anchor={{ entry: '0.0005', qty: '1' }}
          exchange='okx'
          symbol={SYMBOL}
          onChange={() => undefined}
        />
      </QueryClientProvider>,
    );
    const MARK = '\u0000';
    const [head = '', tail = ''] = t('tpsl-expected-pnl-pnl-quote-roi', {
      pnl: MARK,
      quote: 'BTC',
      roi: MARK,
    }).split(MARK);
    const line = [...container.querySelectorAll('div')]
      .map((d) => d.textContent ?? '')
      .find((s) => s.startsWith(head) && s.includes(tail));
    expect(line).toBeDefined();
    const amount = (line ?? '').slice(head.length).split(tail)[0] ?? '';
    expect(Number(amount)).toBeGreaterThan(0);
    expect((amount.split('.')[1] ?? '').length).toBeGreaterThan(2);
  });
});

describe('per-side rule help: a ? after each side rule count', () => {
  test('one help trigger in the TP section and one in the SL section', () => {
    const q = renderForm();
    for (const label of [t('perp-take-profit'), t('perp-stop-loss')]) {
      const section = q.getByText(label).closest('section');
      expect(section).not.toBeNull();
      const tips = (section as HTMLElement).querySelectorAll(
        `button[data-slot="tooltip-trigger"][aria-label="${t('order-about-field')}"]`,
      );
      expect(tips.length).toBe(1);
    }
    const text = document.body.textContent ?? '';
    expect(text).not.toContain(t('tpsl-tp-side-rules-help'));
    expect(text).not.toContain(t('tpsl-sl-side-rules-help'));
  });
});
