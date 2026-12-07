import { describe, expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { setupDom } from '../test/dom';

mock.module('./privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

const { usePerpPositions } = await import('./perp-orders');

setupDom();

describe('usePerpPositions', () => {
  test('same data object across re-renders while the query data is unchanged', () => {
    const client = new QueryClient({
      defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
    });
    client.setQueryData(['exchange-accounts'], []);
    client.setQueryData(['perp-positions'], {
      positions: [
        { ref: { exchange: 'okx', symbol: 'BTC-USDT-PERP' }, accountId: 'a' },
        {
          ref: { exchange: 'bitget', symbol: 'BTC-USDT-PERP' },
          accountId: 'b',
        },
      ],
    });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const h = renderHook(() => usePerpPositions('okx'), { wrapper });
    const first = h.result.current.data;
    expect(first?.positions.length).toBe(1);
    h.rerender();
    h.rerender();
    expect(h.result.current.data).toBe(first);
  });
});
