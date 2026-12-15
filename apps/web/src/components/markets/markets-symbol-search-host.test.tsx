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
const { hostSurface } = await import('@/host-edition');
const { MarketsSymbolSearch, marketDataSearchSurface } = await import(
  './markets-symbol-search'
);
const { SymbolSearchPanel } = await import('./symbol-search-dialog');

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

async function openSearch(paper: boolean): Promise<string[]> {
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
          host={hostSurface(paper)}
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

describe('market-data in the symbol search, by host', () => {
  test('paper: opening the search sends no /market-data request', async () => {
    expect(await openSearch(true)).toEqual([]);
  });

  test('live: opening the search reads the key settings', async () => {
    const urls = await openSearch(false);
    expect(urls.some((u) => u.endsWith('/market-data/settings'))).toBe(true);
  });

  test('paper: no market-data classes, nothing locked, crypto the only category', () => {
    expect(marketDataSearchSurface(false, undefined)).toEqual({
      dataClasses: [],
      lockedCategories: {},
      categories: ['crypto'],
    });
  });

  test('live without a key: every class locked behind its key, all categories', () => {
    const s = marketDataSearchSurface(true, { providers: [], routing: {} });
    expect(s.dataClasses).toEqual([]);
    expect(Object.keys(s.lockedCategories).sort()).toEqual([
      'etf',
      'forex',
      'futures',
      'index',
      'stock',
    ]);
    expect(s.categories).toContain('stock');
  });

  test('a Massive plan without indices (#2311): indices locked for the plan, the rest open', () => {
    const s = marketDataSearchSurface(true, {
      routing: {},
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

  test('live, settings not answered yet: nothing locked (no flash of key panels)', () => {
    expect(marketDataSearchSurface(true, undefined).lockedCategories).toEqual(
      {},
    );
  });

  test('the panel offers only the categories it is given', () => {
    const { container } = render(
      <SymbolSearchPanel
        onClose={() => {}}
        rows={[]}
        venues={[]}
        onSelect={() => {}}
        categories={['crypto']}
      />,
    );
    const body = within(container);
    expect(body.queryByText(t('markets-search-tab-stock'))).toBeNull();
    expect(body.queryByText(t('markets-search-tab-forex'))).toBeNull();
    expect(body.getByText(t('markets-search-tab-crypto'))).toBeTruthy();
    expect(body.getByText(t('markets-search-tab-all'))).toBeTruthy();
  });
});
