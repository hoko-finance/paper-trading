import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  test,
} from 'bun:test';
import type {
  MarketDataEntitlements,
  MarketDataProvider,
  MarketDataRouting,
  MarketDataSettings,
} from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { setupDom, typeInto } from '../test/dom';

mock.module('../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));
Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});

const { MarketDataSection, routeState, keyRequest } = await import(
  './market-data-section'
);
const { t } = await import('../i18n');

setupDom();

let configured: Partial<Record<MarketDataProvider, string>> = {};
let routing: MarketDataRouting = {};
let plans: Partial<Record<MarketDataProvider, MarketDataEntitlements>> = {};
let putAnswer: 200 | 422 | 502 = 200;
const calls: { method: string; url: string; body?: unknown }[] = [];

const settings = (): MarketDataSettings => ({
  providers: (['alpaca', 'massive'] as const).map((provider) => ({
    provider,
    configured: configured[provider] !== undefined,
    keyHint: configured[provider] ?? null,
    verifiedAt: configured[provider] ? '2026-12-15T08:00:00.000Z' : null,
    entitlements: plans[provider] ?? {},
  })),
  routing,
});

const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      const method = (init?.method ?? 'GET').toUpperCase();
      const body =
        typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
      calls.push({ method, url, body });
      const json = (status: number, b: unknown) =>
        new Response(JSON.stringify(b), {
          status,
          headers: { 'content-type': 'application/json' },
        });
      if (url.endsWith('/market-data/settings')) return json(200, settings());
      if (url.endsWith('/market-data/credentials') && method === 'PUT') {
        if (putAnswer !== 200) {
          return json(putAnswer, {
            error:
              putAnswer === 422 ? 'credentials_invalid' : 'vendor_unreachable',
          });
        }
        const c = body.credentials as Record<string, string>;
        const id = (c.keyId ?? c.apiKey) as string;
        configured[body.provider as MarketDataProvider] = id.slice(-4);
        return json(200, settings());
      }
      if (url.includes('/market-data/credentials/') && method === 'DELETE') {
        delete configured[url.split('/').pop() as MarketDataProvider];
        return json(200, settings());
      }
      if (url.endsWith('/market-data/routing') && method === 'PUT') {
        routing = body;
        return json(200, settings());
      }
      return json(404, {});
    },
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

beforeEach(() => {
  configured = {};
  routing = {};
  plans = {};
  putAnswer = 200;
  calls.length = 0;
});

function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const r = render(
    <QueryClientProvider client={client}>
      <MarketDataSection />
    </QueryClientProvider>,
  );
  return { section: within(r.container), body: within(document.body) };
}

const note = (s: ReturnType<typeof within>, cls: string) =>
  s.getByTestId(`market-data-route-note-${cls}`).textContent;

describe('routeState', () => {
  const both = new Set<MarketDataProvider>(['alpaca', 'massive']);
  const massiveOnly = new Set<MarketDataProvider>(['massive']);

  test('in use, fallback, none, and the free-tier index caveat', () => {
    expect(routeState('stock', {}, both)).toMatchObject({
      chosen: 'alpaca',
      actual: 'alpaca',
      tone: 'ok',
    });
    expect(routeState('stock', {}, massiveOnly)).toMatchObject({
      chosen: 'alpaca',
      actual: 'massive',
      tone: 'warn',
      note: t('market-data-route-fallback', {
        chosen: 'Alpaca',
        actual: 'Massive',
      }),
    });
    expect(routeState('forex', {}, new Set())).toMatchObject({
      actual: null,
      tone: 'none',
    });
    expect(routeState('index', {}, massiveOnly).note).toBe(
      t('market-data-index-paid'),
    );
  });

  test('some indices refused, the class not (#2311): "some indices", in use', () => {
    expect(
      routeState('index', {}, massiveOnly, {
        massive: { index: true, tickers: { 'index:SPX': false } },
      }),
    ).toMatchObject({
      actual: 'massive',
      tone: 'warn',
      note: t('market-data-route-partial', {
        cls: t('market-data-class-index'),
      }),
    });
  });

  test("a key's known plan (#2311): lacking → named, included → no caveat", () => {
    expect(
      routeState('index', {}, massiveOnly, { massive: { index: false } }),
    ).toMatchObject({
      actual: null,
      tone: 'warn',
      note: t('market-data-route-plan-lacks', { provider: 'Massive' }),
    });
    expect(
      routeState('index', {}, massiveOnly, { massive: { index: true } }),
    ).toMatchObject({ actual: 'massive', tone: 'ok' });
    expect(
      routeState('stock', { stock: 'massive' }, both, {
        massive: { stock: false },
      }),
    ).toMatchObject({
      actual: 'alpaca',
      tone: 'warn',
      note: t('market-data-route-plan-fallback', {
        chosen: 'Massive',
        actual: 'Alpaca',
      }),
    });
  });

  test('keyRequest: trimmed and complete, or null', () => {
    expect(keyRequest('alpaca', { keyId: ' PKABCDEFGH ' })).toBeNull();
    expect(
      keyRequest('alpaca', { keyId: ' PKABCDEFGH ', secretKey: 'secret123' }),
    ).toEqual({
      provider: 'alpaca',
      credentials: { keyId: 'PKABCDEFGH', secretKey: 'secret123' },
    });
    expect(keyRequest('massive', { apiKey: 'has space 1234' })).toBeNull();
  });
});

describe('MarketDataSection', () => {
  test('no keys: both sources unset, every class says no key', async () => {
    const { section } = open();
    await waitFor(() =>
      expect(section.getByTestId('market-data-provider-alpaca')).toBeTruthy(),
    );
    for (const p of ['alpaca', 'massive']) {
      expect(
        within(section.getByTestId(`market-data-provider-${p}`)).getByRole(
          'button',
          { name: t('market-data-key-add') },
        ),
      ).toBeTruthy();
    }
    expect(note(section, 'forex')).toBe(t('market-data-route-none'));
  });

  test("a plan without indices (#2311): a red ✗ in Massive's column, the class says why", async () => {
    configured = { massive: 'WXYZ' };
    plans = { massive: { index: false, forex: true } };
    const { section } = open();
    await waitFor(() =>
      expect(
        section.getByTestId('market-data-plan-lacks-index-massive'),
      ).toBeTruthy(),
    );
    expect(
      section
        .getByTestId('market-data-plan-lacks-index-massive')
        .getAttribute('aria-label'),
    ).toBe(
      t('market-data-plan-lacks', {
        provider: 'Massive',
        cls: t('market-data-class-index'),
      }),
    );
    expect(note(section, 'index')).toBe(
      t('market-data-route-plan-lacks', { provider: 'Massive' }),
    );
    expect(
      section.queryByTestId('market-data-plan-lacks-forex-massive'),
    ).toBeNull();
    expect(note(section, 'forex')).toBe(t('market-data-route-in-use'));
  });

  test('save: the PUT carries the trimmed key, the card shows only its tail', async () => {
    const { section, body } = open();
    await waitFor(() =>
      expect(section.getByTestId('market-data-provider-alpaca')).toBeTruthy(),
    );
    fireEvent.click(
      within(section.getByTestId('market-data-provider-alpaca')).getByRole(
        'button',
        { name: t('market-data-key-add') },
      ),
    );
    const save = () =>
      body.getByRole('button', {
        name: t('market-data-key-save'),
      }) as HTMLButtonElement;
    expect(save().disabled).toBe(true);
    typeInto(
      body.getByLabelText(t('market-data-alpaca-key-id')),
      ' PKTEST2284WXYZ ',
    );
    typeInto(
      body.getByLabelText(t('market-data-alpaca-secret')),
      'secretvalue2284',
    );
    expect(save().disabled).toBe(false);
    fireEvent.click(save());
    await waitFor(() =>
      expect(
        section.getByTestId('market-data-provider-alpaca').textContent,
      ).toContain('WXYZ'),
    );
    const put = calls.find((c) => c.method === 'PUT');
    expect(put?.body).toEqual({
      provider: 'alpaca',
      credentials: { keyId: 'PKTEST2284WXYZ', secretKey: 'secretvalue2284' },
    });
    expect(section.queryByText(/secretvalue2284/)).toBeNull();
    expect(
      body.queryByRole('button', { name: t('market-data-key-save') }),
    ).toBeNull();
  });

  test('the Alpaca dialog advises a paper-account key; Massive has no such line', async () => {
    const { section, body } = open();
    await waitFor(() =>
      expect(section.getByTestId('market-data-provider-alpaca')).toBeTruthy(),
    );
    const openDialog = (p: string) =>
      fireEvent.click(
        within(section.getByTestId(`market-data-provider-${p}`)).getByRole(
          'button',
          { name: t('market-data-key-add') },
        ),
      );
    openDialog('alpaca');
    expect(body.getByText(t('market-data-alpaca-paper-key'))).toBeTruthy();
    fireEvent.click(
      body.getByRole('button', { name: t('market-data-key-cancel') }),
    );
    openDialog('massive');
    expect(body.queryByText(t('market-data-alpaca-paper-key'))).toBeNull();
  });

  test('a refused key keeps the dialog open with the reason', async () => {
    putAnswer = 422;
    const { section, body } = open();
    await waitFor(() =>
      expect(section.getByTestId('market-data-provider-massive')).toBeTruthy(),
    );
    fireEvent.click(
      within(section.getByTestId('market-data-provider-massive')).getByRole(
        'button',
        { name: t('market-data-key-add') },
      ),
    );
    typeInto(
      body.getByLabelText(t('market-data-massive-api-key')),
      'wrongkey1234',
    );
    fireEvent.click(
      body.getByRole('button', { name: t('market-data-key-save') }),
    );
    await waitFor(() =>
      expect(body.getByRole('alert').textContent).toBe(
        t('market-data-key-invalid'),
      ),
    );
  });

  test('delete asks first, then the source reads as unset', async () => {
    configured = { massive: 'ABCD' };
    const { section, body } = open();
    await waitFor(() =>
      expect(
        section.getByTestId('market-data-provider-massive').textContent,
      ).toContain('ABCD'),
    );
    fireEvent.click(
      within(section.getByTestId('market-data-provider-massive')).getByRole(
        'button',
        { name: t('market-data-key-delete') },
      ),
    );
    expect(calls.some((c) => c.method === 'DELETE')).toBe(false);
    const dialog = within(body.getByRole('alertdialog'));
    fireEvent.click(
      dialog.getByRole('button', { name: t('market-data-key-delete') }),
    );
    await waitFor(() =>
      expect(note(section, 'forex')).toBe(t('market-data-route-none')),
    );
    expect(calls.some((c) => c.method === 'DELETE')).toBe(true);
  });

  test('coverage: pick Massive for stocks; single-source classes have no choice', async () => {
    configured = { alpaca: 'AAAA', massive: 'MMMM' };
    const { section } = open();
    await waitFor(() =>
      expect(note(section, 'stock')).toBe(t('market-data-route-in-use')),
    );
    const pickMassive = section.getByRole('radio', {
      name: t('market-data-pick-source', {
        provider: 'Massive',
        cls: t('market-data-class-stock'),
      }),
    }) as HTMLButtonElement;
    fireEvent.click(pickMassive);
    await waitFor(() =>
      expect(calls.find((c) => c.url.endsWith('/routing'))?.body).toEqual({
        stock: 'massive',
      }),
    );
    const forex = within(section.getByTestId('market-data-route-forex'));
    expect(
      (
        forex.getByRole('radio', {
          name: t('market-data-pick-source', {
            provider: 'Massive',
            cls: t('market-data-class-forex'),
          }),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      forex.getByRole('img', {
        name: t('market-data-not-covered', { provider: 'Alpaca' }),
      }),
    ).toBeTruthy();
  });
});
