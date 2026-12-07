import { afterAll, beforeAll, describe, expect, mock, test } from 'bun:test';
import type {
  ConditionalOrderView,
  PerpPanelPosition,
  PerpPlanOrder,
  PositionTpslLeg,
} from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, waitFor, within } from '@testing-library/react';
import { t } from '../../i18n';
import { setupDom, typeInto } from '../../test/dom';

mock.module('../../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

const { PerpRowTpslAmendDialog } = await import('./perp-row-tpsl-amend-dialog');
const { exchangeRowAmend, planRowAmend, platformRowAmend } = await import(
  '../../lib/perp-row-tpsl-targets'
);
const { perpRejectText } = await import('../../lib/perp-orders');

setupDom();

const ACC = '11111111-1111-4111-8111-111111111111';
const SYMBOL = 'BTC-USDT-PERP';
const COND = '22222222-2222-4222-8222-222222222222';
const COND_SL = '33333333-3333-4333-8333-333333333333';

const sent: { url: string; method: string; body: unknown }[] = [];
let nextReceipt: unknown;
const realFetch = globalThis.fetch;
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = input instanceof Request ? input : undefined;
      const method = (init?.method ?? req?.method ?? 'GET').toUpperCase();
      if (method !== 'GET' && !String(req?.url ?? input).endsWith('/sync')) {
        const raw = init?.body ?? (req ? await req.text() : undefined);
        sent.push({
          url: String(req?.url ?? input),
          method,
          body: typeof raw === 'string' && raw ? JSON.parse(raw) : raw,
        });
      }
      const url = String(req?.url ?? input);
      const body = url.endsWith('/perps/positions/protection')
        ? (nextReceipt ?? { ok: true, targetCarrier: 'plan', items: [] })
        : { amended: true, ok: true };
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    },
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
});

const exchangeLegs = [
  {
    leg: 'takeProfit',
    orderId: 'oco-1',
    triggerPrice: '70000',
    source: 'mark',
    execution: 'market',
    quantity: '0.01',
  },
  {
    leg: 'stopLoss',
    orderId: 'oco-1',
    triggerPrice: '60000',
    source: 'mark',
    execution: 'market',
    quantity: '0.01',
  },
] as unknown as PositionTpslLeg[];
const planOrders = [
  {
    planOrderId: 'plan-tp',
    exchange: 'okx',
    symbol: SYMBOL,
    triggerPrice: '71000',
    triggerSource: 'last',
    quantity: '0.005',
    execution: 'market',
  },
  {
    planOrderId: 'plan-sl',
    exchange: 'okx',
    symbol: SYMBOL,
    triggerPrice: '62000',
    triggerSource: 'last',
    quantity: '0.005',
    execution: 'market',
  },
] as unknown as PerpPlanOrder[];
const platformItem = {
  id: COND,
  kind: 'tp',
  status: 'active',
  revision: 7,
  exchange: 'okx',
  symbol: SYMBOL,
  marketType: 'perp',
  trigger: { source: 'mark', direction: 'risesTo', price: '72000' },
  execution: { type: 'market' },
  quantity: '50',
  baseQty: '0.01',
} as unknown as ConditionalOrderView;

const breakevenSl = {
  id: COND_SL,
  kind: 'sl',
  status: 'active',
  revision: 3,
  exchange: 'okx',
  symbol: SYMBOL,
  marketType: 'perp',
  trigger: { source: 'mark', direction: 'fallsTo', price: '61000' },
  execution: { type: 'market' },
  quantity: '100',
  baseQty: '0.01',
  breakevenAfterTp: true,
} as unknown as ConditionalOrderView;

const position = {
  ref: { exchange: 'okx', marketType: 'perp', symbol: SYMBOL },
  side: 'long',
  quantity: '0.01',
  entryPrice: '65000',
  markPrice: '66000',
  unrealizedPnl: '0',
  marginMode: 'cross',
  leverage: 10,
  simulated: true,
  accountId: ACC,
  tpsl: exchangeLegs,
  planTpsl: [
    { leg: 'takeProfit', planOrderId: 'plan-tp', triggerPrice: '71000' },
    { leg: 'stopLoss', planOrderId: 'plan-sl', triggerPrice: '62000' },
  ],
  platformTpsl: [
    { leg: 'takeProfit', triggerPrice: '72000', conditionalId: COND },
  ],
} as unknown as PerpPanelPosition;

function mount(
  row: { position: PerpPanelPosition; targets: unknown[] } | undefined,
  platformSide: ConditionalOrderView[] = [platformItem],
) {
  if (!row) throw new Error('row not matched');
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  client.setQueryData(['exchange-accounts'], []);
  client.setQueryData(['activity', 'trigger-orders', 'perp'], {
    exchangeSide: planOrders,
    platformSide,
  });
  client.setQueryData(['perp-instrument', 'okx', SYMBOL, false], {
    tickSize: '0.1',
    lotSize: '0.001',
    minSize: '0.001',
  });
  const onClose = mock(() => {});
  const r = render(
    <QueryClientProvider client={client}>
      <PerpRowTpslAmendDialog
        position={row.position}
        exchange='okx'
        tick='0.1'
        targets={row.targets as never}
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  const settled = () =>
    waitFor(() => {
      expect(
        client
          .getMutationCache()
          .getAll()
          .every((m) => m.state.status !== 'pending'),
      ).toBe(true);
      expect(client.isFetching()).toBe(0);
    });
  return {
    q: within(r.baseElement as HTMLElement),
    onClose,
    unmount: r.unmount,
    settled,
  };
}

const inputWith = (q: ReturnType<typeof within>, value: string) =>
  q
    .getAllByRole('textbox')
    .find(
      (i: HTMLElement) =>
        (i as HTMLInputElement).value === value && !i.hasAttribute('readonly'),
    ) as HTMLInputElement;
const confirm = (q: ReturnType<typeof within>) =>
  q
    .getAllByRole('button')
    .find(
      (b: HTMLElement) => b.textContent === t('tpsl-amend'),
    ) as HTMLButtonElement;

describe('PerpRowTpslAmendDialog', () => {
  test('size is coin-only: no "by percent" switch on any carrier', () => {
    for (const row of [
      exchangeRowAmend(position, exchangeLegs),
      planRowAmend([position], planOrders),
      platformRowAmend([position], [platformItem]),
    ]) {
      const { q, unmount } = mount(row);
      expect(q.queryAllByText(t('tpsl-size'))).toEqual([]);
      expect(q.queryAllByText(t('tpsl-percent'))).toEqual([]);
      unmount();
    }
  });

  test('nothing changed: the confirm button is gray', () => {
    const { q, unmount } = mount(planRowAmend([position], planOrders));
    const btn = q
      .getAllByRole('button')
      .find((b) => b.textContent === t('perp-nothing-changed'));
    expect((btn as HTMLButtonElement).disabled).toBe(true);
    unmount();
  });

  const setBody = (i = 0) => {
    const req = sent[i];
    if (!req) throw new Error(`no request #${i}`);
    const { idempotencyKey, ...rest } = req.body as { idempotencyKey: string };
    expect(idempotencyKey).toMatch(/^ps-/);
    return rest;
  };

  test('plan pair: one protection-set request naming only the changed order, breakeven off', async () => {
    sent.length = 0;
    nextReceipt = undefined;
    const { q, onClose, unmount, settled } = mount(
      planRowAmend([position], planOrders),
    );
    typeInto(inputWith(q, '71000'), '71500');
    await waitFor(() => expect(confirm(q).disabled).toBe(false));
    fireEvent.click(confirm(q));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await settled();
    expect(sent.map((s) => [s.method, s.url.replace(/^.*\/api/, '')])).toEqual([
      ['PUT', '/perps/positions/protection'],
    ]);
    expect(setBody()).toEqual({
      exchange: 'okx',
      accountId: ACC,
      symbol: SYMBOL,
      positionSide: 'long',
      marginMode: 'cross',
      legs: [
        {
          ref: 'leg:0',
          side: 'tp',
          kind: 'fixed',
          trigger: '71500',
          qty: '0.005',
          exec: { type: 'market' },
          src: 'last',
          origin: {
            type: 'existing',
            carrier: 'plan',
            planOrderId: 'plan-tp',
            seen: { triggerPrice: '71000', quantity: '0.005', source: 'last' },
          },
        },
      ],
      remove: [],
      breakeven: false,
    });
    unmount();
  });

  test('exchange order: one protection-set request, only the changed leg', async () => {
    sent.length = 0;
    nextReceipt = undefined;
    const { q, onClose, unmount, settled } = mount(
      exchangeRowAmend(position, exchangeLegs),
    );
    typeInto(inputWith(q, '60000'), '61000');
    await waitFor(() => expect(confirm(q).disabled).toBe(false));
    fireEvent.click(confirm(q));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toContain('/perps/positions/protection');
    expect(setBody()).toMatchObject({
      legs: [
        {
          ref: 'leg:1',
          side: 'sl',
          kind: 'fixed',
          trigger: '61000',
          qty: '0.01',
          exec: { type: 'market' },
          src: 'mark',
          origin: {
            type: 'existing',
            carrier: 'exchange',
            orderId: 'oco-1',
            seen: { triggerPrice: '60000', quantity: '0.01', source: 'mark' },
          },
        },
      ],
      remove: [],
      breakeven: false,
    });
    unmount();
  });

  test('breakeven on: the native row keeps its own amend (the set would migrate it)', async () => {
    sent.length = 0;
    const withBreakeven = {
      ...position,
      platformTpsl: [
        ...(position.platformTpsl ?? []),
        { leg: 'stopLoss', triggerPrice: '61000', conditionalId: COND_SL },
      ],
    } as PerpPanelPosition;
    const { q, onClose, unmount, settled } = mount(
      exchangeRowAmend(withBreakeven, exchangeLegs),
      [platformItem, breakevenSl],
    );
    typeInto(inputWith(q, '60000'), '60500');
    await waitFor(() => expect(confirm(q).disabled).toBe(false));
    fireEvent.click(confirm(q));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toContain('/perps/positions/tpsl/amend');
    expect(sent[0]?.body).toEqual({
      exchange: 'okx',
      accountId: ACC,
      symbol: SYMBOL,
      orderId: 'oco-1',
      stopLossTriggerPrice: '60500',
    });
    unmount();
  });

  test('outcome unknown: stays open with the "refreshed, check it" line, no retry', async () => {
    sent.length = 0;
    nextReceipt = {
      ok: false,
      targetCarrier: 'plan',
      items: [
        {
          ref: 'leg:0',
          action: 'amended',
          ok: false,
          ackUnknown: true,
          carrier: 'plan',
          error: 'exchange upstream error',
        },
      ],
    };
    const { q, onClose, unmount, settled } = mount(
      planRowAmend([position], planOrders),
    );
    typeInto(inputWith(q, '71000'), '71500');
    await waitFor(() => expect(confirm(q).disabled).toBe(false));
    fireEvent.click(confirm(q));
    const line = t('tpsl-legs-outcome-unknown-refreshed', { unknown: 1 });
    await waitFor(() => expect(q.getByText(line)).toBeTruthy());
    await settled();
    expect(onClose).not.toHaveBeenCalled();
    expect(
      q.queryAllByText(
        t('tpsl-failed-leg-not-updated-see-message', { failed: 1 }),
      ),
    ).toEqual([]);
    expect(sent).toHaveLength(1);
    nextReceipt = undefined;
    unmount();
  });

  test('a rejected leg: stays open with the count and its reason', async () => {
    sent.length = 0;
    nextReceipt = {
      ok: false,
      targetCarrier: 'plan',
      items: [
        {
          ref: 'leg:0',
          action: 'amended',
          ok: false,
          carrier: 'plan',
          error: 'order_gone',
        },
      ],
    };
    const { q, onClose, unmount, settled } = mount(
      planRowAmend([position], planOrders),
    );
    typeInto(inputWith(q, '71000'), '71500');
    await waitFor(() => expect(confirm(q).disabled).toBe(false));
    fireEvent.click(confirm(q));
    const line = t('tpsl-failed-leg-not-updated-see-message', { failed: 1 });
    await waitFor(() => expect(q.getByText(line)).toBeTruthy());
    await settled();
    expect(onClose).not.toHaveBeenCalled();
    expect(
      q.getByText(
        `${t('perp-take-profit')} · ${perpRejectText('order_gone', 'okx')}`,
      ),
    ).toBeTruthy();
    nextReceipt = undefined;
    unmount();
  });

  test('Hoko-monitored leg: CAS on the revision seen at open, only the trigger', async () => {
    sent.length = 0;
    const { q, onClose, unmount, settled } = mount(
      platformRowAmend([position], [platformItem]),
    );
    typeInto(inputWith(q, '72000'), '73000');
    await waitFor(() => expect(confirm(q).disabled).toBe(false));
    fireEvent.click(confirm(q));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    await settled();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.url).toContain(`/positions/trigger-orders/${COND}`);
    expect(sent[0]?.body).toEqual({
      expectedRevision: 7,
      triggerPrice: '73000',
    });
    unmount();
  });

  test('breakeven floor in effect: both numbers, and the hint only past the floor', () => {
    const lifted = {
      ...breakevenSl,
      positionSide: 'long',
      trigger: { source: 'mark', direction: 'fallsTo', price: '65100' },
      effectiveTriggerPrice: '65100',
      breakevenFloorPrice: '65100',
      userTriggerPrice: '61000',
    } as unknown as ConditionalOrderView;
    const held = {
      ...position,
      platformTpsl: [
        {
          leg: 'stopLoss',
          triggerPrice: '61000',
          effectiveTriggerPrice: '65100',
          breakevenFloorPrice: '65100',
          conditionalId: COND_SL,
        },
      ],
    } as unknown as PerpPanelPosition;
    const { q, unmount } = mount(platformRowAmend([held], [lifted]), [lifted]);
    expect(
      q.getByText(t('tpsl-breakeven-floor-v0-in-effect', { v0: '65,100.0' })),
    ).toBeTruthy();
    expect(q.queryByText(/61,000\.0/)).toBeNull();
    const hint = t('tpsl-breakeven-floor-holds-below', { floor: '65,100.0' });
    expect(q.queryByText(hint)).toBeNull();
    typeInto(inputWith(q, '65100'), '64000');
    expect(q.getByText(hint)).toBeTruthy();
    typeInto(inputWith(q, '64000'), '65500');
    expect(q.queryByText(hint)).toBeNull();
    unmount();
  });
});
