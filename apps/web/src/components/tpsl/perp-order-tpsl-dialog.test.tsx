import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import type { ActivityOrder } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render } from '@testing-library/react';
import { t } from '../../i18n';
import { setupDom } from '../../test/dom';

mock.module('../../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

const { PerpOrderTpslDialog } = await import('./perp-order-tpsl-dialog');

const realFetch = globalThis.fetch;
setupDom();
beforeAll(() => {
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

const ORDER = {
  orderId: 'o-1',
  accountId: '11111111-1111-4111-8111-111111111111',
  ref: { exchange: 'okx', marketType: 'perp', symbol: 'BTC-USDT-PERP' },
  side: 'buy',
  type: 'limit',
  price: '65000',
  quantity: '0.01',
  filledQuantity: '0',
  status: 'live',
  hasExchangeId: true,
  chasing: false,
  reduceOnly: false,
  createdAt: '2026-10-17T00:00:00.000Z',
} as unknown as ActivityOrder;

function mount(props: {
  initialTrigger?: string;
  order?: ActivityOrder;
  removeSide?: 'tp' | 'sl';
}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <PerpOrderTpslDialog
        order={props.order ?? ORDER}
        exchange='okx'
        tick='0.1'
        focusSide={props.removeSide ? undefined : 'tp'}
        initialTrigger={props.initialTrigger}
        removeSide={props.removeSide}
        onClose={() => {}}
      />
    </QueryClientProvider>,
  );
}

const values = () =>
  [...document.body.querySelectorAll('input')].map((i) => i.value);

describe('PerpOrderTpslDialog initialTrigger', () => {
  test('fills the new leg on the focused side', () => {
    const r = mount({ initialTrigger: '66000' });
    expect(values()).toContain('66000');
    r.unmount();
  });
  test('without it the new leg is empty, as before', () => {
    const r = mount({});
    expect(values()).not.toContain('66000');
    r.unmount();
  });
  test("replaces an existing leg's trigger on that side (a merged group's picked order already had one)", () => {
    const order = {
      ...ORDER,
      perpTpsl: [{ leg: 'takeProfit', triggerPrice: '67000', source: 'mark' }],
    } as unknown as ActivityOrder;
    const r = mount({ initialTrigger: '66000', order });
    expect(values()).toContain('66000');
    expect(values()).not.toContain('67000');
    r.unmount();
  });
});

describe('PerpOrderTpslDialog removeSide', () => {
  const order = {
    ...ORDER,
    perpTpsl: [
      { leg: 'takeProfit', triggerPrice: '67000', source: 'mark' },
      { leg: 'stopLoss', triggerPrice: '63000', source: 'mark' },
    ],
  } as unknown as ActivityOrder;
  const note = t('tpsl-order-remove-sl-v0', { v0: '63,000.0' });
  const submit = () => [...document.body.querySelectorAll('button')].at(-1);
  test('states the removal, and confirming submits it', () => {
    const r = mount({ order, removeSide: 'sl' });
    expect(document.body.textContent ?? '').toContain(note);
    expect(submit()?.textContent).toBe(t('tpsl-confirm'));
    expect(submit()?.disabled).toBe(false);
    r.unmount();
  });
  test('without it nothing is removed: no note, nothing changed', () => {
    const r = mount({ order });
    expect(document.body.textContent ?? '').not.toContain(note);
    expect(submit()?.textContent).toBe(t('perp-nothing-changed'));
    r.unmount();
  });
});
