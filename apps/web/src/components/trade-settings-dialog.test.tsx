import { afterEach, describe, expect, mock, test } from 'bun:test';
import { KeymapManager } from '@luxalgo/vela/ui';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, within } from '@testing-library/react';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { type MessageKey, t } from '@/i18n';
import {
  EMPTY_CONFIRM_PREFS,
  needsConfirmNow,
  updateConfirmPrefs,
} from '@/lib/confirm-prefs';
import { BRAND } from '@/lib/product-brand';
import {
  EMPTY_TRADE_PREFS,
  soundInSilentModeNow,
  updateTradePrefs,
} from '@/lib/trade-prefs';
import { bindShortcutPrefs, VELA_KEY } from '@/lib/vela/chart-keys';
import { ChartShortcuts } from '@/lib/vela/chart-shortcuts';
import { useUiStore } from '@/stores/ui';
import { setupDom } from '../test/dom';

Object.assign(globalThis, {
  __POSTHOG_TOKEN__: '',
  __POSTHOG_HOST__: '',
  __TELEMETRY_DISABLED__: '1',
});
const { PerpChartSettings } = await import('./perp-chart-settings');
const { PerpTradeSettingsButton } = await import('./perp-trade-settings');
const { TradeSettingsDialog, TRADE_SETTINGS_TABS } = await import(
  './trade-settings-dialog'
);

setupDom();

function wrap(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Number.POSITIVE_INFINITY } },
  });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>,
  );
}

const body = () => within(document.body);

const TAB_LABEL: Record<(typeof TRADE_SETTINGS_TABS)[number], MessageKey> = {
  chart: 'perp-trade-settings-tab-chart',
  orders: 'perp-trade-settings-tab-orders',
  shortcuts: 'perp-trade-settings-tab-shortcuts',
  presets: 'perp-trade-settings-tab-presets',
};

const selectedTab = () =>
  body()
    .getAllByRole('tab')
    .find((el) => el.getAttribute('aria-selected') === 'true')?.textContent;

function openTab(tab: (typeof TRADE_SETTINGS_TABS)[number]) {
  const trigger = body().getByRole('tab', { name: t(TAB_LABEL[tab]) });
  act(() => {
    fireEvent.mouseDown(trigger, { button: 0 });
  });
  expect(selectedTab()).toBe(t(TAB_LABEL[tab]));
}

const rowLabels = () =>
  [...document.body.querySelectorAll('label')].map((l) => l.textContent ?? '');

function allRowLabels(): string[] {
  const out: string[] = [];
  for (const tab of TRADE_SETTINGS_TABS) {
    openTab(tab);
    out.push(...rowLabels());
  }
  return out;
}

const CHART_ROWS: readonly MessageKey[] = [
  'perp-quick-trade',
  'confirm-chart-pick-line',
  'perp-chart-open-orders',
  'perp-chart-positions',
  'perp-chart-break-even-price',
  'perp-chart-tpsl',
  'perp-chart-fills',
  'perp-chart-high-low',
  'perp-chart-bid-ask-labels',
  'perp-chart-bid-ask-lines',
  'perp-chart-symbol-watermark',
  'perp-chart-favorites-bar',
  'perp-chart-indicators-above',
];

const ORDER_ROWS: readonly MessageKey[] = [
  'confirm-perp-order-panel',
  'confirm-quick-order',
  'confirm-drag-amend',
  'confirm-drag-tpsl',
  'confirm-protection-preview',
  'confirm-cancel-order',
  'confirm-cancel-all',
  'confirm-cancel-take-profit',
  'confirm-cancel-stop-loss',
  'confirm-close-all',
  'confirm-reverse',
  'perp-trade-settings-fill-sound',
  'perp-trade-settings-alert-sound',
  'perp-trade-settings-tpsl-sound',
];

const PRESET_ROWS: readonly MessageKey[] = [
  'perp-trade-settings-draft-risk-enabled',
  'perp-trade-settings-draft-risk-mode',
  'perp-trade-settings-draft-risk-loss-fill',
  'perp-trade-settings-draft-risk-mode-amount',
  'perp-trade-settings-draft-risk-actual-risk',
  'perp-trade-settings-draft-risk-include-fees',
  'perp-trade-settings-draft-risk-mode-stop-pct',
  'perp-trade-settings-draft-risk-reward-risk',
  'perp-chart-split-ratio',
  'perp-trade-settings-slippage',
];

describe('entry points', () => {
  test('the order panel gear opens the dialog on Orders', () => {
    const view = wrap(<PerpTradeSettingsButton />);
    fireEvent.click(
      within(view.container).getByRole('button', {
        name: t('perp-trade-settings'),
      }),
    );
    expect(body().getByText(t('perp-trade-settings'))).toBeTruthy();
    expect(selectedTab()).toBe(t('perp-trade-settings-tab-orders'));
    expect(
      body().getByRole('switch', { name: t('confirm-cancel-order') }),
    ).toBeTruthy();
  });

  test('the chart toolbar gear opens the same dialog on Chart', () => {
    const view = wrap(<PerpChartSettings />);
    fireEvent.click(
      within(view.container).getByRole('button', {
        name: t('perp-chart-settings'),
      }),
    );
    expect(body().getByText(t('perp-trade-settings'))).toBeTruthy();
    expect(selectedTab()).toBe(t('perp-trade-settings-tab-chart'));
    expect(
      body().getByRole('switch', { name: t('perp-quick-trade') }),
    ).toBeTruthy();
  });

  test('the small-screen chart gear opens it on Chart too', () => {
    const view = wrap(<PerpChartSettings sheet />);
    fireEvent.click(
      within(view.container).getByRole('button', {
        name: t('perp-chart-settings'),
      }),
    );
    expect(selectedTab()).toBe(t('perp-trade-settings-tab-chart'));
  });
});

describe('every setting appears exactly once', () => {
  test('desktop: chart rows + order rows, no duplicates across tabs', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    const labels = allRowLabels();
    const expected = [
      ...CHART_ROWS,
      'perp-chart-entry-buttons' as const,
      ...ORDER_ROWS,
      ...PRESET_ROWS,
      ...(BRAND.paper ? (['paper-chart-watermark-toggle'] as const) : []),
    ].map((k) => t(k));
    expect([...labels].sort()).toEqual([...expected].sort());
  });

  test('small screen: the sheet-only lines row instead of the entry buttons', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: true }}
        onClose={() => {}}
      />,
    );
    const labels = rowLabels();
    expect(labels).toContain(t('perp-chart-sheet-lines'));
    expect(labels).not.toContain(t('perp-chart-entry-buttons'));
    expect(labels).not.toContain(t('confirm-chart-pick-line'));
  });

  test('the draft-line switch (#1839) sits in Chart › trade from chart and flips confirm:v1 directly', () => {
    updateConfirmPrefs(() => EMPTY_CONFIRM_PREFS);
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    const sw = body().getByRole('switch', {
      name: t('confirm-chart-pick-line'),
    });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    act(() => {
      fireEvent.click(sw);
    });
    expect(needsConfirmNow('chart-pick-line')).toBe(true);
    act(() => {
      fireEvent.click(sw);
    });
    expect(needsConfirmNow('chart-pick-line')).toBe(false);
    expect(body().queryByRole('alertdialog')).toBeNull();
  });

  test('the old chart-settings confirm mirror is gone', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    expect(rowLabels()).not.toContain(t('confirm-quick-order'));
  });
});

describe('confirmations grouped by action', () => {
  test('three groups: place / amend & cancel / close', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='orders'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    for (const g of [
      'confirm-group-orders',
      'confirm-group-amend-cancel',
      'confirm-group-close',
    ] as const)
      expect(body().getByText(t(g))).toBeTruthy();
  });
});

function chartKeymap(shortcuts: ChartShortcuts) {
  const km = new KeymapManager({ platform: 'other' });
  const reg = (id: string, keys: string, label: string) =>
    km.register({ id, keys, label, category: 'Drawings', run() {} });
  reg(VELA_KEY.trendline, 'alt+t', 'Trend line');
  reg(VELA_KEY.hline, 'alt+h', 'Horizontal line');
  let standalone = 0;
  km.register({
    id: VELA_KEY.help,
    keys: '?',
    label: 'Show shortcuts',
    category: 'Help',
    run: () => {
      if (!shortcuts.openInSettings()) standalone += 1;
    },
  });
  const off = bindShortcutPrefs({ keymap: km });
  return { km, off, standalone: () => standalone };
}

async function findSearch(): Promise<void> {
  await body().findByRole('textbox', { name: t('perp-keys-search') });
  await act(async () => {});
}

function rowOf(label: string): HTMLElement {
  const el = body()
    .getAllByText(label)
    .map((x) => x.closest('div.py-1'))
    .find((x) => x !== null);
  if (!el) throw new Error(`no row ${label}`);
  return el as HTMLElement;
}

const record = (label: string) =>
  fireEvent.click(
    within(rowOf(label)).getByLabelText(t('perp-keys-edit', { name: label })),
  );

const press = (init: KeyboardEventInit) =>
  act(() => {
    fireEvent.keyDown(window, init);
  });

describe('shortcuts tab (#1820)', () => {
  afterEach(() => {
    act(() => {
      useUiStore.setState({ perpShortcutOverrides: {} });
    });
  });

  test('no chart attached: the reason, no list', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='shortcuts'
        chart={{ sheet: false, shortcuts: new ChartShortcuts() }}
        onClose={() => {}}
      />,
    );
    expect(
      body().getByText(t('perp-trade-settings-shortcuts-no-chart')),
    ).toBeTruthy();
    expect(body().queryByRole('textbox')).toBeNull();
  });

  test('chart attached (after mount too): the list itself, labels from the keymap', async () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    wrap(
      <TradeSettingsDialog
        initialTab='shortcuts'
        chart={{ sheet: false, shortcuts }}
        onClose={() => {}}
      />,
    );
    act(() => {
      shortcuts.attach(m.km, { i18n: undefined });
    });
    await findSearch();
    expect(within(rowOf('Trend line')).getByText('Alt+T')).toBeTruthy();
    expect(
      body().queryByText(t('perp-trade-settings-shortcuts-no-chart')),
    ).toBeNull();
    m.off();
  });

  test('rebinding here goes through the same overrides as the chart dialog', async () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    shortcuts.attach(m.km, { i18n: undefined });
    wrap(
      <TradeSettingsDialog
        initialTab='shortcuts'
        chart={{ sheet: false, shortcuts }}
        onClose={() => {}}
      />,
    );
    await findSearch();
    record('Trend line');
    press({ key: 'y', code: 'KeyY', altKey: true });
    expect(useUiStore.getState().perpShortcutOverrides).toEqual({
      [VELA_KEY.trendline]: ['alt+y'],
    });
    expect(
      m.km.bindings().find((b) => b.id === VELA_KEY.trendline)?.keys,
    ).toEqual(['alt+y']);
    press({ key: 'h', code: 'KeyH', altKey: true });
    expect(
      body().getByText(
        t('perp-keys-taken', { keys: 'Alt+H', name: 'Horizontal line' }),
      ),
    ).toBeTruthy();
    m.off();
  });

  test('Esc while recording ends the recording, not the settings dialog', async () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    shortcuts.attach(m.km, { i18n: undefined });
    let closed = 0;
    wrap(
      <TradeSettingsDialog
        initialTab='shortcuts'
        chart={{ sheet: false, shortcuts }}
        onClose={() => closed++}
      />,
    );
    await findSearch();
    record('Trend line');
    press({ key: 'Escape', code: 'Escape' });
    expect(closed).toBe(0);
    expect(within(rowOf('Trend line')).getByText('Alt+T')).toBeTruthy();
    expect(useUiStore.getState().perpShortcutOverrides).toEqual({});
    press({ key: 'Escape', code: 'Escape' });
    expect(closed).toBe(1);
    m.off();
  });

  test('Esc in key search leaves the mode, not the settings dialog', async () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    shortcuts.attach(m.km, { i18n: undefined });
    let closed = 0;
    wrap(
      <TradeSettingsDialog
        initialTab='shortcuts'
        chart={{ sheet: false, shortcuts }}
        onClose={() => closed++}
      />,
    );
    await findSearch();
    fireEvent.click(body().getByLabelText(t('perp-keys-by-key')));
    press({ key: 'Escape', code: 'Escape' });
    expect(closed).toBe(0);
    press({ key: 'Escape', code: 'Escape' });
    expect(closed).toBe(1);
    m.off();
  });

  test('switching tabs mid-record lets Esc close the dialog again', async () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    shortcuts.attach(m.km, { i18n: undefined });
    let closed = 0;
    wrap(
      <TradeSettingsDialog
        initialTab='shortcuts'
        chart={{ sheet: false, shortcuts }}
        onClose={() => closed++}
      />,
    );
    await findSearch();
    record('Trend line');
    openTab('orders');
    press({ key: 'Escape', code: 'Escape' });
    expect(closed).toBe(1);
    m.off();
  });
});

describe('`?` and the panel ⌨ open 交易设置 › 快捷键 (#1820)', () => {
  test('with the chart gear mounted: the dialog on Shortcuts; closing refocuses the chart', async () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    const refocus = mock(() => {});
    shortcuts.attach(m.km, { i18n: undefined, refocus });
    wrap(<PerpChartSettings shortcuts={shortcuts} />);
    act(() => {
      expect(shortcuts.open()).toBe(true);
    });
    expect(selectedTab()).toBe(t('perp-trade-settings-tab-shortcuts'));
    await findSearch();
    expect(m.standalone()).toBe(0);
    fireEvent.click(body().getByRole('button', { name: t('order-close') }));
    expect(body().queryByText(t('perp-trade-settings'))).toBeNull();
    expect(refocus).toHaveBeenCalledTimes(1);
    m.off();
  });

  test('the gear itself lands on Chart and leaves focus alone', () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    const refocus = mock(() => {});
    shortcuts.attach(m.km, { i18n: undefined, refocus });
    const view = wrap(<PerpChartSettings shortcuts={shortcuts} />);
    fireEvent.click(
      within(view.container).getByRole('button', {
        name: t('perp-chart-settings'),
      }),
    );
    expect(selectedTab()).toBe(t('perp-trade-settings-tab-chart'));
    fireEvent.click(body().getByRole('button', { name: t('order-close') }));
    expect(refocus).toHaveBeenCalledTimes(0);
    m.off();
  });

  test('no gear mounted (fake landscape): the chart keeps its own dialog', () => {
    const shortcuts = new ChartShortcuts();
    const m = chartKeymap(shortcuts);
    shortcuts.attach(m.km, { i18n: undefined });
    const view = wrap(<PerpChartSettings shortcuts={shortcuts} />);
    view.unmount();
    expect(shortcuts.open()).toBe(true);
    expect(m.standalone()).toBe(1);
    m.off();
  });
});

const groupTitles = () =>
  [...document.body.querySelectorAll('section > h3')].map(
    (h) => h.textContent ?? '',
  );

describe('presets tab (#1828)', () => {
  test('three groups in order: draft stop-loss & size, split share, slippage', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='presets'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    expect(groupTitles()).toEqual([
      t('perp-trade-settings-draft-risk'),
      t('perp-trade-settings-drag-tp'),
      t('perp-trade-settings-execution'),
    ]);
    expect(body().queryByRole('link')).toBeNull();
  });

  test('split share left Chart, slippage left Orders', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    expect(rowLabels()).not.toContain(t('perp-chart-split-ratio'));
    expect(groupTitles()).not.toContain(t('perp-trade-settings-drag-tp'));
    openTab('orders');
    expect(rowLabels()).not.toContain(t('perp-trade-settings-slippage'));
    expect(groupTitles()).not.toContain(t('perp-trade-settings-execution'));
    openTab('presets');
    expect(rowLabels()).toContain(t('perp-chart-split-ratio'));
    expect(rowLabels()).toContain(t('perp-trade-settings-slippage'));
  });

  test('every group is a card under its title, chart and orders too', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    for (const tab of ['chart', 'orders', 'presets'] as const) {
      openTab(tab);
      const sections = [...document.body.querySelectorAll('section')].filter(
        (s) => s.querySelector(':scope > h3'),
      );
      expect(sections.length).toBeGreaterThan(0);
      for (const s of sections) {
        const card = s.lastElementChild as HTMLElement;
        expect(card.className).toContain('rounded-lg');
        expect(card.className).toContain('divide-y');
        expect(card.querySelector('label')).toBeTruthy();
      }
    }
  });
});

describe('tab focus indicator', () => {
  const tabList = () => body().getByRole('tablist');

  test('pointer press marks the row; a key or focus leaving clears it', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    expect(tabList().hasAttribute('data-pointer')).toBe(false);
    const orders = body().getByRole('tab', {
      name: t('perp-trade-settings-tab-orders'),
    });
    act(() => {
      fireEvent.pointerDown(orders, { button: 0 });
      fireEvent.mouseDown(orders, { button: 0 });
    });
    expect(selectedTab()).toBe(t('perp-trade-settings-tab-orders'));
    expect(tabList().hasAttribute('data-pointer')).toBe(true);
    act(() => {
      fireEvent.keyDown(orders, { key: 'ArrowRight' });
    });
    expect(tabList().hasAttribute('data-pointer')).toBe(false);
    act(() => {
      fireEvent.pointerDown(orders, { button: 0 });
    });
    expect(tabList().hasAttribute('data-pointer')).toBe(true);
    const chartTab = body().getByRole('tab', {
      name: t('perp-trade-settings-tab-chart'),
    });
    act(() => {
      fireEvent.blur(orders, { relatedTarget: chartTab });
    });
    expect(tabList().hasAttribute('data-pointer')).toBe(true);
    act(() => {
      fireEvent.blur(orders, { relatedTarget: document.body });
    });
    expect(tabList().hasAttribute('data-pointer')).toBe(false);
  });

  test('triggers drop the ring only under a pointer-marked row', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='chart'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    for (const tab of body().getAllByRole('tab')) {
      const cls = tab.className.split(/\s+/);
      expect(cls).toContain(
        'group-data-[pointer]/tabs-list:focus-visible:ring-0',
      );
      expect(cls).not.toContain('focus-visible:border-ring');
      expect(cls).not.toContain('focus-visible:ring-[3px]');
      expect(cls).toContain('focus-visible:ring-2');
      expect(cls).toContain('focus-visible:outline-none');
    }
  });
});

describe('play in silent mode (iPhone / iPad)', () => {
  const nav = () => globalThis.navigator as unknown as Record<string, unknown>;
  afterEach(() => {
    Reflect.deleteProperty(nav(), 'audioSession');
    Reflect.deleteProperty(nav(), 'maxTouchPoints');
    act(() => updateTradePrefs(() => EMPTY_TRADE_PREFS));
  });

  function onTouchDevice() {
    Object.defineProperty(nav(), 'audioSession', {
      configurable: true,
      value: { type: 'auto' },
    });
    Object.defineProperty(nav(), 'maxTouchPoints', {
      configurable: true,
      value: 5,
    });
  }

  const row = () =>
    body().getByRole('switch', {
      name: t('perp-trade-settings-silent-mode-sound'),
    });

  test('under the sounds in Orders › feedback, off by default; flips the setting', () => {
    onTouchDevice();
    wrap(
      <TradeSettingsDialog
        initialTab='orders'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    const labels = rowLabels();
    expect(labels.slice(-4)).toEqual([
      t('perp-trade-settings-fill-sound'),
      t('perp-trade-settings-alert-sound'),
      t('perp-trade-settings-tpsl-sound'),
      t('perp-trade-settings-silent-mode-sound'),
    ]);
    expect(row().getAttribute('aria-checked')).toBe('false');
    act(() => {
      fireEvent.click(row());
    });
    expect(soundInSilentModeNow()).toBe(true);
    expect(row().getAttribute('aria-checked')).toBe('true');
  });

  test('greyed out with every sound off', () => {
    onTouchDevice();
    updateTradePrefs((d) => ({
      ...d,
      fillSound: false,
      alertSound: false,
      tpslSound: false,
    }));
    wrap(
      <TradeSettingsDialog
        initialTab='orders'
        chart={{ sheet: false }}
        onClose={() => {}}
      />,
    );
    expect(row().hasAttribute('disabled')).toBe(true);
  });
});

describe('watch-only chart (the Markets page, #2273)', () => {
  test('only 图表 and 快捷键; the chart tab keeps display rows, no trading ones', () => {
    wrap(
      <TradeSettingsDialog
        initialTab='orders'
        chart={{ sheet: false, trading: false }}
        onClose={() => {}}
      />,
    );
    expect(
      body()
        .getAllByRole('tab')
        .map((el) => el.textContent),
    ).toEqual([t(TAB_LABEL.chart), t(TAB_LABEL.shortcuts)]);
    expect(selectedTab()).toBe(t(TAB_LABEL.chart));
    expect(rowLabels()).toEqual([
      t('perp-chart-symbol-watermark'),
      t('perp-chart-favorites-bar'),
      t('perp-chart-indicators-above'),
    ]);
  });
});
