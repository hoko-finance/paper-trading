import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import type { TradeNoteDoc, TradeNoteView } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, waitFor, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { setupDom } from '../../test/dom';

mock.module('../../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));
Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});

const { TradeNoteEntry, useTradeNoteAddAction } = await import(
  './trade-note-entry'
);
const { ownTradeNote, tradeNoteQueryKeys, writeTargetOf } = await import(
  '../../lib/trade-notes'
);

const calls: { url: string; method: string; body: unknown }[] = [];
let reply: { status: number; body: unknown } = { status: 200, body: {} };
const realFetch = globalThis.fetch;
setupDom();
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      return new Response(JSON.stringify(reply.body), {
        status: reply.status,
        headers: { 'content-type': 'application/json' },
      });
    },
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});
beforeEach(() => {
  calls.length = 0;
  reply = { status: 200, body: {} };
});

const ORDER = '11111111-1111-4111-8111-111111111111';
const LOT = '22222222-2222-4222-8222-222222222222';
const OTHER_LOT = '33333333-3333-4333-8333-333333333333';

const para = (text: string): TradeNoteDoc => ({
  type: 'doc',
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});
const note = (
  text: string,
  over: Partial<TradeNoteView> = {},
): TradeNoteView => ({
  id: crypto.randomUUID(),
  kind: 'open',
  doc: para(text),
  at: 1_764_000_000_000,
  updatedAt: 1_764_000_000_000,
  ...over,
});
const orderNote = note('Breakout retest', { orderId: ORDER });
const positionNote = note('Holding for 72k', {
  kind: 'position',
  anchorLotId: OTHER_LOT,
});

function setup(ui: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidate = spyOn(client, 'invalidateQueries');
  const r = render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>,
  );
  return { ...r, invalidate, body: within(document.body) };
}

describe('write layer', () => {
  test('a position edits only its own (position) note, on the lot it sits on', () => {
    const target = { kind: 'position', anchorLotId: LOT } as const;
    const notes = [orderNote, positionNote];
    expect(ownTradeNote(target, notes)).toBe(positionNote);
    expect(writeTargetOf(target, notes)).toEqual({
      kind: 'position',
      anchorLotId: OTHER_LOT,
    });
    expect(writeTargetOf(target, [orderNote])).toEqual(target);
    expect(ownTradeNote(target, [orderNote])).toBeUndefined();
  });

  test('query keys: positions + review always, order tables for order layers', () => {
    expect(tradeNoteQueryKeys({ kind: 'position', anchorLotId: LOT })).toEqual([
      ['perp-positions'],
      ['option-positions'],
      ['positions-history'],
    ]);
    expect(tradeNoteQueryKeys({ kind: 'order', orderId: ORDER })).toEqual([
      ['perp-positions'],
      ['option-positions'],
      ['positions-history'],
      ['activity'],
    ]);
  });
});

let isPhone = true;
let realMatchMedia: typeof window.matchMedia;
beforeAll(() => {
  realMatchMedia = window.matchMedia;
  window.matchMedia = ((query: string) => ({
    matches: isPhone && query === '(max-width: 767px)',
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as typeof window.matchMedia;
});
afterAll(() => {
  if (typeof window !== 'undefined') window.matchMedia = realMatchMedia;
});
beforeEach(() => {
  isPhone = true;
});

describe('TradeNoteEntry', () => {
  test('desktop: the icon is a Popover trigger', async () => {
    isPhone = false;
    const { container } = setup(<TradeNoteEntry notes={[orderNote]} />);
    const icon = within(container).getByRole('button', {
      name: t('trade-note-view-note'),
    });
    expect(icon.getAttribute('aria-expanded')).toBe('false');
    await act(async () => icon.click());
    expect(icon.getAttribute('aria-expanded')).toBe('true');
  });

  test('no notes: nothing, unless addable with a target', () => {
    const a = setup(<TradeNoteEntry notes={[]} />);
    expect(a.container.querySelector('button')).toBeNull();
    a.unmount();
    const b = setup(<TradeNoteEntry notes={[]} addable />);
    expect(b.container.querySelector('button')).toBeNull();
    b.unmount();
    const c = setup(
      <TradeNoteEntry
        notes={[]}
        addable
        target={{ kind: 'order', orderId: ORDER }}
      />,
    );
    within(c.container).getByRole('button', {
      name: t('trade-note-add-note'),
    });
  });

  test('notes without an anchor: icon and notes, no edit button', async () => {
    const { container, body } = setup(<TradeNoteEntry notes={[orderNote]} />);
    const icon = within(container).getByRole('button', {
      name: t('trade-note-view-note'),
    });
    await act(async () => icon.click());
    await waitFor(() => body.getByText('Breakout retest'));
    expect(
      body.queryByRole('button', { name: t('trade-note-table-edit') }),
    ).toBeNull();
  });

  test('position: order notes read-only, save writes the position layer and refetches', async () => {
    reply = { status: 200, body: { note: positionNote } };
    const { container, body, invalidate } = setup(
      <TradeNoteEntry
        notes={[orderNote, positionNote]}
        target={{ kind: 'position', anchorLotId: LOT }}
      />,
    );
    await act(async () =>
      within(container)
        .getByRole('button', { name: t('trade-note-view-note') })
        .click(),
    );
    body.getByText(t('trade-note-table-order-notes-read-only'));
    await act(async () =>
      body
        .getByRole('button', { name: t('trade-note-table-edit-position') })
        .click(),
    );
    await waitFor(() =>
      expect(body.getByRole('textbox').textContent).toBe('Holding for 72k'),
    );
    await act(async () =>
      body.getByRole('button', { name: t('trade-note-save') }).click(),
    );
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]?.method).toBe('PUT');
    expect(calls[0]?.url).toBe(`/api/trade-notes/positions/${OTHER_LOT}`);
    expect(calls[0]?.body).toEqual({ doc: positionNote.doc });
    await waitFor(() =>
      expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toEqual([
        ['perp-positions'],
        ['option-positions'],
        ['positions-history'],
      ]),
    );
    await waitFor(() => expect(body.queryByRole('textbox')).toBeNull());
  });

  test('opensEditor: the icon goes straight to the editor, order notes shown read-only above it', async () => {
    isPhone = false;
    const { container, body } = setup(
      <TradeNoteEntry
        opensEditor
        notes={[orderNote, positionNote]}
        target={{ kind: 'position', anchorLotId: LOT }}
      />,
    );
    const icon = within(container).getByRole('button', {
      name: t('trade-note-table-edit-position'),
    });
    expect(icon.getAttribute('aria-expanded')).toBeNull();
    await act(async () => icon.click());
    await waitFor(() =>
      expect(body.getByRole('textbox').textContent).toBe('Holding for 72k'),
    );
    body.getByText('Breakout retest');
    body.getByText(t('trade-note-table-order-notes-read-only'));
  });

  test('facts: the row figures sit above the editor, label and value', async () => {
    const { container, body } = setup(
      <TradeNoteEntry
        opensEditor
        notes={[orderNote]}
        target={{ kind: 'order', orderId: ORDER }}
        facts={[
          { label: 'Order price', value: '53,757.9 USDT' },
          { label: 'Order size', value: '0.0001 BTC' },
        ]}
      />,
    );
    await act(async () =>
      within(container)
        .getByRole('button', { name: t('trade-note-table-edit') })
        .click(),
    );
    await waitFor(() => body.getByRole('textbox'));
    const terms = [...document.body.querySelectorAll('dt')].map(
      (d) => d.textContent,
    );
    const values = [...document.body.querySelectorAll('dd')].map(
      (d) => d.textContent,
    );
    expect(terms).toEqual(['Order price', 'Order size']);
    expect(values).toEqual(['53,757.9 USDT', '0.0001 BTC']);
  });

  test('opensEditor without a target: still the viewer (nothing to write to)', async () => {
    const { container, body } = setup(
      <TradeNoteEntry opensEditor notes={[orderNote]} />,
    );
    await act(async () =>
      within(container)
        .getByRole('button', { name: t('trade-note-view-note') })
        .click(),
    );
    await waitFor(() => body.getByText('Breakout retest'));
    expect(body.queryByRole('textbox')).toBeNull();
  });

  test('delete: DELETE on the order, then the order tables refetch', async () => {
    reply = { status: 200, body: { ok: true } };
    const { container, body, invalidate } = setup(
      <TradeNoteEntry
        notes={[orderNote]}
        target={{ kind: 'order', orderId: ORDER }}
      />,
    );
    await act(async () =>
      within(container)
        .getByRole('button', { name: t('trade-note-view-note') })
        .click(),
    );
    await act(async () =>
      body.getByRole('button', { name: t('trade-note-table-edit') }).click(),
    );
    await waitFor(() => body.getByRole('textbox'));
    await act(async () =>
      body.getByRole('button', { name: t('trade-note-delete') }).click(),
    );
    await act(async () =>
      body
        .getByRole('button', { name: t('trade-note-confirm-delete') })
        .click(),
    );
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]).toEqual({
      url: `/api/trade-notes/orders/${ORDER}`,
      method: 'DELETE',
      body: undefined,
    });
    await waitFor(() =>
      expect(invalidate.mock.calls.map((c) => c[0]?.queryKey)).toContainEqual([
        'activity',
      ]),
    );
  });

  test('failure: the error stays in the dialog, nothing is resent', async () => {
    reply = { status: 404, body: { error: 'not_found' } };
    const { container, body, invalidate } = setup(
      <TradeNoteEntry
        notes={[orderNote]}
        target={{ kind: 'order', orderId: ORDER }}
      />,
    );
    await act(async () =>
      within(container)
        .getByRole('button', { name: t('trade-note-view-note') })
        .click(),
    );
    await act(async () =>
      body.getByRole('button', { name: t('trade-note-table-edit') }).click(),
    );
    await waitFor(() => body.getByRole('textbox'));
    await act(async () =>
      body.getByRole('button', { name: t('trade-note-save') }).click(),
    );
    await waitFor(() => body.getByText(t('trade-note-table-not-found')));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.length).toBe(1);
    expect(invalidate).not.toHaveBeenCalled();
    body.getByRole('textbox');
  });
});

describe('useTradeNoteAddAction', () => {
  function Row({
    target,
    notes,
  }: {
    target?: { kind: 'plan'; planRequestId: string };
    notes?: TradeNoteView[];
  }) {
    const { addAction, dialog } = useTradeNoteAddAction(target, notes);
    return (
      <>
        {addAction ? (
          <button type='button' onClick={addAction.onSelect}>
            {addAction.label}
          </button>
        ) : null}
        {dialog}
      </>
    );
  }

  test('only with an anchor and no notes', () => {
    const plan = { kind: 'plan', planRequestId: LOT } as const;
    const a = setup(<Row />);
    expect(a.container.querySelector('button')).toBeNull();
    a.unmount();
    const b = setup(<Row target={plan} notes={[orderNote]} />);
    expect(b.container.querySelector('button')).toBeNull();
    b.unmount();
    const c = setup(<Row target={plan} />);
    within(c.container).getByRole('button', {
      name: t('trade-note-table-add'),
    });
  });

  test('add opens the editor on the plan order (an empty save deletes)', async () => {
    reply = { status: 200, body: { note: note('x') } };
    const { container, body } = setup(
      <Row target={{ kind: 'plan', planRequestId: LOT }} />,
    );
    await act(async () =>
      within(container)
        .getByRole('button', { name: t('trade-note-table-add') })
        .click(),
    );
    await waitFor(() => body.getByRole('textbox'));
    await act(async () =>
      body.getByRole('button', { name: t('trade-note-save') }).click(),
    );
    await waitFor(() => expect(calls.length).toBe(1));
    expect(calls[0]?.method).toBe('DELETE');
    expect(calls[0]?.url).toBe(`/api/trade-notes/plan-orders/${LOT}`);
  });
});
