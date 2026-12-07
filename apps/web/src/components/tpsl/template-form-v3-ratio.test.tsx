import {
  afterAll,
  beforeAll,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import type { TpslTemplate } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { toast } from 'react-toastify';
import { t } from '../../i18n';
import { setupDom } from '../../test/dom';

mock.module('../../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));
const { TemplateFormV3Sheet } = await import('./template-form-v3-sheet');

setupDom();

const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async () =>
      new Response(JSON.stringify({ error: 'internal' }), {
        status: 500,
        headers: { 'content-type': 'application/json' },
      }),
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

const ID = '00000000-0000-4000-8000-000000000979';
const tpl = (rules: unknown[]) =>
  ({
    id: ID,
    name: 'ratio',
    scope: 'perp',
    mode: 'all',
    triggerPriceType: 'mark',
    breakevenAfterTp: false,
    trailingStop: false,
    laddered: false,
    isDefault: false,
    version: 1,
    rules,
  }) as unknown as TpslTemplate;
const tp = (value: string, ratio: string) => ({
  kind: 'fixed',
  side: 'tp',
  basis: 'change',
  value,
  ratio,
  exec: 'market',
});

function renderForm(rules: unknown[]) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(['template-inflight', ID], {
    count: 0,
    excluded: { perpUnsupported: 0 },
  });
  render(
    <QueryClientProvider client={client}>
      <TemplateFormV3Sheet editing={tpl(rules)} onClose={() => {}} />
    </QueryClientProvider>,
  );
  return within(document.body);
}

describe('template per-rule close ratio and save errors (#979)', () => {
  test('single rule at 150%: the group header reports the per-rule error, not "first come first served"; save rejected locally', () => {
    const err = spyOn(toast, 'error');
    const q = renderForm([tp('5', '150')]);
    const msg = t('tpsl-label-close-ratio-max-100', {
      label: t('perp-take-profit'),
    });
    expect(q.getByText(msg)).toBeTruthy();
    expect(
      q.queryByText(
        t('tpsl-total-cover-whichever-triggers-first-closes', { cover: 150 }),
      ),
    ).toBeNull();
    fireEvent.click(q.getByRole('button', { name: t('tpsl-save-strategy') }));
    expect(err).toHaveBeenCalledWith(msg);
    err.mockRestore();
  });

  test('two rules of 80% each (total 160): allowed, the group header hints first come first served', () => {
    const q = renderForm([tp('5', '80'), tp('8', '80')]);
    expect(
      q.getByText(
        t('tpsl-total-cover-whichever-triggers-first-closes', { cover: 160 }),
      ),
    ).toBeTruthy();
  });

  test('save failure: a toast appears with the same content as the red text (not only at the end of the scroll area)', async () => {
    const err = spyOn(toast, 'error');
    const q = renderForm([tp('5', '50')]);
    fireEvent.click(q.getByRole('button', { name: t('tpsl-save-strategy') }));
    await waitFor(() => expect(err).toHaveBeenCalled());
    const msg = String(err.mock.calls[0]?.[0]);
    expect(q.getByText(msg)).toBeTruthy();
    err.mockRestore();
  });
});
