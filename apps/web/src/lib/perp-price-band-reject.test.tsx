import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupDom } from '../test/dom';

mock.module('../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

const { isDeterministicPerpReject, perpRejectText, useAmendPerpOrder } =
  await import('./perp-orders');
const { t } = await import('@/i18n');

setupDom();

const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async () =>
      new Response(JSON.stringify({ error: 'PRICE_OUT_OF_RANGE' }), {
        status: 422,
        headers: { 'content-type': 'application/json' },
      }),
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

const PRICE_BAND = t('perp-order-price-outside-exchanges-price-band');
const UNAVAILABLE = t('perp-exchange-temporarily-unavailable-v0-please-try', {
  v0: '',
});

describe('price-band reject copy (#1225)', () => {
  test('PRICE_OUT_OF_RANGE on Bitget reads as the price band, not "unavailable"', () => {
    const text = perpRejectText('PRICE_OUT_OF_RANGE', 'bitget');
    expect(text).toBe(PRICE_BAND);
    expect(text).not.toBe(UNAVAILABLE);
  });

  test('amend (the chart-drag path): 422 PRICE_OUT_OF_RANGE → price-band toast, deterministic reject', async () => {
    const client = new QueryClient({
      defaultOptions: { mutations: { retry: false } },
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result, unmount } = renderHook(() => useAmendPerpOrder(), {
      wrapper,
    });
    let caught: unknown;
    await act(async () => {
      await result.current
        .mutateAsync({
          exchange: 'bitget',
          accountId: '11111111-1111-4111-8111-111111111111',
          symbol: 'BTC-USDT-PERP',
          orderId: '1',
          newPrice: '151089.3',
        })
        .catch((e: unknown) => {
          caught = e;
        });
    });
    expect((caught as Error).message).toBe(PRICE_BAND);
    expect(isDeterministicPerpReject(caught)).toBe(true);
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    unmount();
    client.clear();
  });
});
