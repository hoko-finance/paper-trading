import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  spyOn,
  test,
} from 'bun:test';
import type { PerpPanelPosition } from '@hoko/schemas';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, within } from '@testing-library/react';
import { toast } from 'react-toastify';
import { setupDom } from '../test/dom';

mock.module('../lib/privy-token', () => ({
  getAccessToken: async () => 'tok',
  providePrivyTokenSource: () => {},
}));

Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});

const { EMPTY_CONFIRM_PREFS, updateConfirmPrefs, withConfirm } = await import(
  '@/lib/confirm-prefs'
);
const { useChartPositionActions } = await import(
  './perp-chart-position-actions'
);
const { t } = await import('@/i18n');

const realFetch = globalThis.fetch;

setupDom();

const ACC = '11111111-1111-4111-8111-111111111111';
const SYMBOL = 'BTC-USDT-PERP';

let closes: {
  body: unknown;
  settle: (status: number, body: unknown) => void;
}[] = [];
beforeAll(() => {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (
        !url.includes('/positions/close') &&
        !url.includes('/positions/reverse')
      ) {
        return new Response('{}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return await new Promise<Response>((resolve) => {
        closes.push({
          body: typeof init?.body === 'string' ? JSON.parse(init.body) : null,
          settle: (status, body) =>
            resolve(
              new Response(JSON.stringify(body), {
                status,
                headers: { 'content-type': 'application/json' },
              }),
            ),
        });
      });
    },
    { preconnect: realFetch.preconnect },
  ) as unknown as typeof globalThis.fetch;
});
afterAll(() => {
  globalThis.fetch = realFetch;
  updateConfirmPrefs(() => EMPTY_CONFIRM_PREFS);
});
beforeEach(() => {
  closes = [];
  updateConfirmPrefs((d) => withConfirm(d, 'close-all', false));
});

const position = (
  quantity: string,
  side: 'long' | 'short' = 'long',
  breakEvenPrice?: string,
) =>
  ({
    ...(breakEvenPrice ? { breakEvenPrice } : {}),
    ref: { exchange: 'okx', marketType: 'perp', symbol: SYMBOL },
    side,
    quantity,
    entryPrice: '65000',
    markPrice: '66000',
    unrealizedPnl: '0',
    marginMode: 'cross',
    leverage: 10,
    simulated: true,
    accountId: ACC,
    tpsl: [],
    planTpsl: [],
    platformTpsl: [],
  }) as unknown as PerpPanelPosition;

const ENTRY_KEY = 'entry:65000:long:cross';
const FILLED = {
  orderId: 'o-1',
  quantity: '0.01',
  filledQuantity: '0.01',
  status: 'filled',
};

function mount(initial: readonly PerpPanelPosition[]) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  let actions: ReturnType<typeof useChartPositionActions> | undefined;
  function Harness({ positions }: { positions: readonly PerpPanelPosition[] }) {
    actions = useChartPositionActions({
      exchange: 'okx',
      simulated: true,
      tick: '0.1',
      positions,
      stale: false,
      readOnly: false,
    });
    return <>{actions.dialogs}</>;
  }
  const view = render(
    <QueryClientProvider client={client}>
      <Harness positions={initial} />
    </QueryClientProvider>,
  );
  return {
    clickClose: () => act(() => actions?.lineActions.close?.(ENTRY_KEY)),
    clickReverse: () =>
      act(() => actions?.lineActions.button?.(ENTRY_KEY, 'reverse')),
    confirmButton: (label: string) =>
      within(document.body).queryByRole('button', { name: label }),
    setPositions: (positions: readonly PerpPanelPosition[]) =>
      act(() =>
        view.rerender(
          <QueryClientProvider client={client}>
            <Harness positions={positions} />
          </QueryClientProvider>,
        ),
      ),
    unmount: view.unmount,
  };
}

const flush = () => act(() => new Promise((r) => setTimeout(r, 0)));

describe('confirm-free close-all on the chart (#1080)', () => {
  test('position disappears before the response: a new same-side position appearing later does not trigger another close-all', async () => {
    const ui = mount([position('0.01')]);
    await ui.clickClose();
    await flush();
    expect(closes.length).toBe(1);

    await ui.setPositions([]);
    closes[0]?.settle(200, FILLED);
    await flush();

    await ui.setPositions([position('0.02')]);
    await flush();
    expect(closes.length).toBe(1);
    ui.unmount();
  });

  test('after a rejection the line is not stuck at "Closing": the component has unmounted, × can still be clicked to retry', async () => {
    const ui = mount([position('0.01')]);
    await ui.clickClose();
    await flush();
    expect(closes.length).toBe(1);
    closes[0]?.settle(400, { error: 'exchange_rejected' });
    await flush();

    await ui.clickClose();
    await flush();
    expect(closes.length).toBe(2);
    ui.unmount();
  });
});

describe('close-all / reverse after confirmation on the chart (#1084)', () => {
  let info: ReturnType<typeof spyOn<typeof toast, 'info'>>;
  beforeEach(() => {
    updateConfirmPrefs(() => EMPTY_CONFIRM_PREFS);
    info = spyOn(toast, 'info');
  });
  afterEach(() => {
    info.mockRestore();
  });

  const confirmAndRace = async (
    mode: 'closeAll' | 'reverse',
    after: readonly PerpPanelPosition[],
  ) => {
    const label = t(
      mode === 'reverse' ? 'perp-reverse-confirm' : 'perp-close-all-market',
    );
    const ui = mount([position('0.01')]);
    await (mode === 'reverse' ? ui.clickReverse() : ui.clickClose());
    const button = ui.confirmButton(label);
    expect(button).not.toBeNull();
    await act(() => {
      if (button) fireEvent.click(button);
    });
    await flush();
    expect(closes.length).toBe(1);

    await ui.setPositions(after);
    await flush();
    expect(info).not.toHaveBeenCalled();
    expect(ui.confirmButton(label)).toBeNull();

    closes[0]?.settle(200, FILLED);
    await flush();
    await ui.setPositions([position('0.02')]);
    await flush();
    expect(ui.confirmButton(label)).toBeNull();
    expect(info).not.toHaveBeenCalled();
    ui.unmount();
  };

  test('close-all: position disappears before the response, just closes the dialog without a toast', () =>
    confirmAndRace('closeAll', []));

  test('reverse: side flips before the response, just closes the dialog without a toast', () =>
    confirmAndRace('reverse', [position('0.01', 'short')]));

  test('position gone before confirming: closes the dialog and shows a toast as before', async () => {
    const ui = mount([position('0.01')]);
    await ui.clickClose();
    expect(ui.confirmButton(t('perp-close-all-market'))).not.toBeNull();
    await ui.setPositions([]);
    await flush();
    expect(ui.confirmButton(t('perp-close-all-market'))).toBeNull();
    expect(info).toHaveBeenCalledTimes(1);
    expect(closes.length).toBe(0);
    ui.unmount();
  });
});

describe('break-even close-all from the chart confirm dialog', () => {
  beforeEach(() => {
    updateConfirmPrefs((d) => withConfirm(d, 'close-all', true));
  });

  test('sends a limit at the break-even rounded up, whole position', async () => {
    const ui = mount([position('0.01', 'long', '65500.43')]);
    await ui.clickClose();
    expect(ui.confirmButton(t('perp-close-all-market'))).not.toBeNull();
    const be = ui.confirmButton(t('perp-close-all-break-even'));
    expect(be).not.toBeNull();
    await act(() => {
      if (be) fireEvent.click(be);
    });
    await flush();
    expect(closes.length).toBe(1);
    const body = closes[0]?.body as Record<string, unknown>;
    expect(body.execution).toBe('limit');
    expect(body.price).toBe('65500.5');
    expect(body.positionSide).toBe('long');
    expect(body.quantity).toBeUndefined();
    closes[0]?.settle(200, FILLED);
    await flush();
    ui.unmount();
  });

  test('no break-even from the exchange: the button is there but disabled', async () => {
    const ui = mount([position('0.01')]);
    await ui.clickClose();
    const be = ui.confirmButton(t('perp-close-all-break-even'));
    expect((be as HTMLButtonElement | null)?.disabled).toBe(true);
    ui.unmount();
  });
});
