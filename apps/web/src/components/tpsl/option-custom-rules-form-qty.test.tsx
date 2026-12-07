import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import type { TpslRulesUpsert } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, within } from '@testing-library/react';
import {
  optionRulesOfLegs,
  optionStrategyLegs,
} from '../../../../../packages/schemas/src/planners/legs-testkit';
import { t } from '../../i18n';
import { setupDom, typeInto } from '../../test/dom';
import { OptionCustomRulesForm } from './option-custom-rules-form';

const asRuleList = (legs: TpslRulesUpsert): TpslRulesUpsert => ({
  breakevenAfterTp: false,
  optionRules: optionRulesOfLegs(legs),
});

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

const OKX_INSTRUMENT = {
  lotSize: '0.01',
  minTradeSize: '0.01',
  contractMultiplier: '0.01',
};

const leg = (r: Partial<TpslRulesUpsert['takeProfit']> = {}) => ({
  triggerType: 'market_trigger' as const,
  value: '30',
  execution: 'market' as const,
  triggerPriceSource: 'premium' as const,
  ...r,
});

function renderForm(props: {
  initial?: TpslRulesUpsert;
  anchor?: { entry: string; qty: string };
  bulk?: { orders: { qty: string; entry?: string }[] };
  onChange?: (r: TpslRulesUpsert | undefined) => void;
}) {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        gcTime: Number.POSITIVE_INFINITY,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  client.setQueryData(['exchange-accounts'], []);
  client.setQueryData(['opt-instrument', 'okx', SYMBOL, false], OKX_INSTRUMENT);
  const { container } = render(
    <QueryClientProvider client={client}>
      <OptionCustomRulesForm
        {...(props.initial ? { initial: asRuleList(props.initial) } : {})}
        {...(props.anchor ? { anchor: props.anchor } : {})}
        {...(props.bulk ? { bulk: props.bulk } : {})}
        exchange='okx'
        symbol={SYMBOL}
        onChange={props.onChange ?? (() => undefined)}
      />
    </QueryClientProvider>,
  );
  return { q: within(container), container };
}

const qtyInput = (q: ReturnType<typeof within>) =>
  q.getByLabelText(t('option-close-size')) as HTMLInputElement;

describe('close size in contracts (single order)', () => {
  test('a 100% TP on 5 contracts reads "5" with the 张 unit', () => {
    const { q, container } = renderForm({
      initial: { takeProfit: leg(), breakevenAfterTp: false },
      anchor: { entry: '0.01', qty: '0.05' },
    });
    expect(qtyInput(q).value).toBe('5');
    expect(container.textContent).toContain(
      `5 / 5 ${t('order-contracts-unit')}`,
    );
  });

  test('typing 2 contracts submits 40%', () => {
    let last: TpslRulesUpsert | undefined;
    const { q } = renderForm({
      initial: { takeProfit: leg(), breakevenAfterTp: false },
      anchor: { entry: '0.01', qty: '0.05' },
      onChange: (r) => {
        last = r;
      },
    });
    typeInto(qtyInput(q), '2');
    const tp = last && optionStrategyLegs(last).takeProfit;
    expect(tp?.execution).toBe('staged');
    expect(tp?.stages?.[0]?.ratio).toBe('40');
  });

  test('more than held: capped to the holding on blur, with the reason', () => {
    const { q } = renderForm({
      initial: { takeProfit: leg(), breakevenAfterTp: false },
      anchor: { entry: '0.01', qty: '0.05' },
    });
    const input = qtyInput(q);
    typeInto(input, '10');
    expect(input.value).toBe('10');
    fireEvent.blur(input);
    expect(input.value).toBe('5');
    expect(
      q.getByText(
        t('option-close-qty-capped', {
          max: t('option-v0-contract', { v0: '5' }),
        }),
      ),
    ).toBeTruthy();
  });

  test('summary line names the size in contracts, not a ratio', () => {
    const { container } = renderForm({
      initial: {
        takeProfit: leg({
          value: undefined,
          execution: 'staged',
          stages: [{ value: '30', ratio: '40' }],
        }),
        breakevenAfterTp: false,
      },
      anchor: { entry: '0.01', qty: '0.05' },
    });
    const two = t('option-v0-contract', { v0: '2' });
    expect(container.textContent).toContain(two);
  });
});

describe('position-wide attach (several orders, no single anchor)', () => {
  test('expected PnL is shown, summed over the orders, and says so', () => {
    const { q, container } = renderForm({
      initial: { takeProfit: leg(), breakevenAfterTp: false },
      bulk: {
        orders: [
          { qty: '0.03', entry: '0.01' },
          { qty: '0.02', entry: '0.02' },
        ],
      },
    });
    expect(q.getByText(t('tpsl-pnl-summed-over-entry-orders'))).toBeTruthy();
    expect(
      q.queryByText(t('tpsl-each-opening-order-has-own-average')),
    ).toBeNull();
    expect(container.textContent).toContain(
      `5 / 5 ${t('order-contracts-unit')}`,
    );
  });

  test('per-order rounding that changes the total is stated', () => {
    const { q } = renderForm({
      initial: { takeProfit: leg(), breakevenAfterTp: false },
      bulk: {
        orders: [
          { qty: '0.01', entry: '0.01' },
          { qty: '0.01', entry: '0.01' },
        ],
      },
    });
    typeInto(qtyInput(q), '1');
    expect(
      q.getByText(
        t('option-close-qty-per-order', {
          v: t('option-v0-contract', { v0: '2' }),
        }),
      ),
    ).toBeTruthy();
  });
});
