import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  mock,
  test,
} from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { setupDom } from '../../test/dom';

mock.module('../../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

const { t } = await import('@/i18n');
const { MarketsSymbolSearch, marketDataSearchSurface } = await import(
  './markets-symbol-search'
);

setupDom();

const realFetch = globalThis.fetch;
const asked: string[] = [];
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = String(input instanceof Request ? input.url : input);
      asked.push(url);
      const body = url.includes('/market-data/settings')
        ? { providers: [], routing: {} }
        : {};
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterEach(() => {
  asked.length = 0;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

async function openSearch(): Promise<string[]> {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, networkMode: 'always' } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <MarketsSymbolSearch
          active={{ exchange: 'okx', symbol: 'BTC-USDT-PERP' }}
          ownVenues={[]}
          extraVenues={[]}
          venueName={(v) => v}
          sourceOf={() => undefined}
          onPick={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(
    within(view.container).getByRole('button', {
      name: t('markets-search-trigger'),
    }),
  );
  await act(async () => {
    await new Promise((r) => setTimeout(r, 50));
  });
  return asked.filter((u) => u.includes('/market-data'));
}

describe('market-data in the symbol search', () => {
  test('opening the search reads the key settings', async () => {
    const urls = await openSearch();
    expect(urls.some((u) => u.endsWith('/market-data/settings'))).toBe(true);
  });

  test('without a key: every class locked behind its key', () => {
    const s = marketDataSearchSurface({
      providers: [],
      routing: {},
      yahoo: { enabled: false },
    });
    expect(s.dataClasses).toEqual([]);
    expect(Object.keys(s.lockedCategories).sort()).toEqual([
      'etf',
      'forex',
      'futures',
      'index',
      'stock',
    ]);
  });

  test('a Massive plan without indices (#2311): indices locked for the plan, the rest open', () => {
    const s = marketDataSearchSurface({
      routing: {},
      yahoo: { enabled: false },
      providers: [
        {
          provider: 'alpaca',
          configured: false,
          keyHint: null,
          verifiedAt: null,
          entitlements: {},
        },
        {
          provider: 'massive',
          configured: true,
          keyHint: 'WXYZ',
          verifiedAt: '2026-12-15T08:00:00.000Z',
          entitlements: { index: false, forex: true },
        },
      ],
    });
    expect(s.lockedCategories.index).toEqual({
      provider: 'Massive',
      reason: 'plan',
    });
    expect(s.dataClasses).toContain('forex');
    expect(s.dataClasses).toContain('futures');
    expect(s.dataClasses).not.toContain('index');
  });

  test('settings not answered yet: nothing locked (no flash of key panels)', () => {
    expect(marketDataSearchSurface(undefined).lockedCategories).toEqual({});
  });
});
