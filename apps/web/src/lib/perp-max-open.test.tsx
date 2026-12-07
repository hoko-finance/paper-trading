import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import type { PerpMaxOpenInfo, PerpMaxOpenRequest } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupDom } from '../test/dom';
import { maxOpenAtPrice, planMaxOpen } from './perp-max-open';

mock.module('./privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));
const { usePerpMaxOpen } = await import('./perp-orders');

setupDom();

describe('maxOpenAtPrice', () => {
  const INFO: PerpMaxOpenInfo = { buy: '3', sell: '6' };

  test('price raised: both sides scale by old price/new price', () => {
    const r = maxOpenAtPrice(INFO, '60000', '90000');
    expect(Number(r.buy)).toBeCloseTo(2, 12);
    expect(Number(r.sell)).toBeCloseTo(4, 12);
  });

  test('price lowered or unchanged: reused as is (the conservative side)', () => {
    expect(maxOpenAtPrice(INFO, '90000', '60000')).toEqual(INFO);
    expect(maxOpenAtPrice(INFO, '60000', '60000')).toEqual(INFO);
  });

  test('only one side given: the missing side stays missing, nothing made up', () => {
    expect(maxOpenAtPrice({ sell: '6' }, '60000', '90000')).toEqual({
      sell: '4',
    });
  });

  test('answer asked at market (from absent): returned as is, behavior unchanged', () => {
    expect(maxOpenAtPrice(INFO, undefined, '90000')).toBe(INFO);
    expect(maxOpenAtPrice(INFO, undefined, undefined)).toBe(INFO);
  });

  test('a limit answer paired with market / an empty price field: both sides cleared, the panel falls back to the local estimate', () => {
    expect(maxOpenAtPrice(INFO, '60000', undefined)).toEqual({});
    expect(maxOpenAtPrice(INFO, '60000', '')).toEqual({});
    expect(maxOpenAtPrice(INFO, '60000', '0')).toEqual({});
  });
});

describe('planMaxOpen', () => {
  const INFO: PerpMaxOpenInfo = { buy: '3', sell: '6' };

  test('anchor above market: both sides scale by market/anchor', () => {
    const r = planMaxOpen(INFO, 60000, 72000);
    expect(Number(r.buy)).toBeCloseTo(2.5, 12);
    expect(Number(r.sell)).toBeCloseTo(5, 12);
  });

  test('anchor at or below market: reused as is (the market answer is the smaller side)', () => {
    expect(planMaxOpen(INFO, 60000, 50000)).toBe(INFO);
    expect(planMaxOpen(INFO, 60000, 60000)).toBe(INFO);
  });

  test('market price not yet read: returned as is, never divides by 0', () => {
    expect(planMaxOpen(INFO, 0, 72000)).toBe(INFO);
    expect(planMaxOpen(INFO, Number.NaN, 72000)).toBe(INFO);
  });

  test('anchor absent (plan order trigger price not entered yet): both sides cleared, the panel falls back to the local estimate', () => {
    expect(planMaxOpen(INFO, 60000, 0)).toEqual({});
  });
});

describe('usePerpMaxOpen while the limit price is being changed', () => {
  const realFetch = globalThis.fetch;
  const answers: Record<string, PerpMaxOpenInfo> = {
    '60000': { buy: '3', sell: '6' },
  };

  beforeEach(() => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost');
      const answer = answers[url.searchParams.get('price') ?? ''];
      if (answer === undefined) return new Promise<Response>(() => {});
      return new Response(JSON.stringify(answer), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
  });
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  const req = (price: string): PerpMaxOpenRequest => ({
    exchange: 'okx',
    symbol: 'BTC-USDT',
    marginMode: 'cross',
    orderType: 'limit',
    price,
    longLeverage: 10,
    shortLeverage: 10,
  });

  function setup(initial: { req: PerpMaxOpenRequest; live?: string }) {
    const client = new QueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    return renderHook(
      (p: { req: PerpMaxOpenRequest; live?: string }) =>
        usePerpMaxOpen(p.req, p.live),
      { wrapper, initialProps: initial },
    );
  }

  test('until the answer for the new price arrives (placeholder), the qty for the old price is scaled by price', async () => {
    const h = setup({ req: req('60000') });
    await waitFor(() => expect(h.result.current.data?.buy).toBe('3'));
    h.rerender({ req: req('90000') });
    expect(h.result.current.isPlaceholderData).toBe(true);
    expect(Number(h.result.current.data?.buy)).toBeCloseTo(2, 12);
    expect(Number(h.result.current.data?.sell)).toBeCloseTo(4, 12);
  });

  test('debounce window (queryKey still on the old price, price field already new) scales by price too', async () => {
    const h = setup({ req: req('60000'), live: '60000' });
    await waitFor(() => expect(h.result.current.data?.buy).toBe('3'));
    h.rerender({ req: req('60000'), live: '90000' });
    expect(Number(h.result.current.data?.buy)).toBeCloseTo(2, 12);
    expect(Number(h.result.current.data?.sell)).toBeCloseTo(4, 12);
    h.rerender({ req: req('60000'), live: '50000' });
    expect(h.result.current.data).toEqual({ buy: '3', sell: '6' });
  });
});
