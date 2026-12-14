import {
  displaySymbol,
  type ExchangeId,
  isCandleInterval,
} from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import type { DataProvider } from '@luxalgo/vela';
import { registerIcon } from '@luxalgo/vela';
import { registerWidgetAction } from '@luxalgo/vela/plugin';
import {
  type CellSeed,
  type ChartCell,
  decodeState,
  VelaWorkspace,
} from '@luxalgo/vela/workspace';
import { ArrowDownUp } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ActionHint } from '@/components/hint';
import { ChartLayoutSelect } from '@/components/perp-chart-layout-select';
import { PerpSymbolPicker } from '@/components/perp-symbol-picker';
import { TimeframePicker } from '@/components/perp-timeframe-picker';
import {
  type AlertDialogRequest,
  PriceAlertDialog,
} from '@/components/price-alert-dialog';
import { subscribeCandles } from '@/hooks/use-market-ws';
import { HOST } from '@/host-edition';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { CandlesHttpError } from '@/lib/candle-retry';
import {
  commitChartColorEdit,
  type ThemeColors,
  useChartColors,
} from '@/lib/chart-theme';
import { coinIconUrl, perpBaseOf } from '@/lib/coin-icon';
import { displayTimeZone } from '@/lib/display-time';
import { exchangeName } from '@/lib/exchanges';
import { candleChannel, restInterval } from '@/lib/market-live';
import { openMarketsState } from '@/lib/markets/state';
import { EXTRA_VENUES } from '@/lib/markets/venues';
import { PERP_TRADE_EXCHANGES } from '@/lib/perp-orders';
import { alertEnvOf, alertPriceAt } from '@/lib/price-alerts/chart';
import {
  applyCandleColorsAll,
  bindVelaCandleColors,
  type VelaCandleColorSync,
} from '@/lib/vela/candle-colors';
import { attachCellControlTips } from '@/lib/vela/cell-control-tips';
import { ChartBodyMenu } from '@/lib/vela/chart-body-menu-host';
import { type ChartGrid, isChartGrid } from '@/lib/vela/chart-grids';
import { bindShortcutPrefs, installOptionKeyFix } from '@/lib/vela/chart-keys';
import type { LayoutSync } from '@/lib/vela/chart-layout-sync';
import { ensureChartStudies } from '@/lib/vela/chart-studies';
import { ChartVisibility } from '@/lib/vela/chart-visibility';
import { ensureContinuousDashes } from '@/lib/vela/dash-continuity';
import { liftDialogHintTips } from '@/lib/vela/dialog-hint-tips';
import { enhanceDrawingSettings } from '@/lib/vela/drawing-settings-size';
import { HistoryPaging } from '@/lib/vela/history-paging';
import {
  foldIndicatorPicker,
  hiddenLibraryTitles,
} from '@/lib/vela/indicator-picker-fold';
import { velaFormatters, velaLocale, velaMessages } from '@/lib/vela/locale';
import { ensureMaLineStyles } from '@/lib/vela/ma-line-style';
import {
  ensureChartTradeActions,
  setHlineHandler,
} from '@/lib/vela/order-interaction';
import { truncPriceToTick } from '@/lib/vela/order-lines';
import { ensurePositionRewardRisk } from '@/lib/vela/position-rr';
import {
  ensureAlertMenuAction,
  retainAlertMenuHost,
} from '@/lib/vela/price-alert-chart';
import {
  createHokoVelaProvider,
  type HokoVelaProvider,
  toVelaTimeframe,
  VELA_TIMEFRAMES,
  velaProviderName,
} from '@/lib/vela/provider';
import { ensureServerClock } from '@/lib/vela/server-clock';
import {
  applyLayoutSync,
  registerChartLayouts,
  velaLayout,
  velaLayoutId,
} from '@/lib/vela/split-layout';
import { installStrokeHeal } from '@/lib/vela/stroke-heal';
import { velaTheme } from '@/lib/vela/theme';
import {
  approxTimeframeMs,
  type ChartTimeframe,
  fromVelaTf,
  loadDepth,
  TIMEFRAME_REJECTION_MESSAGE,
  timeframeSpec,
} from '@/lib/vela/timeframes';
import { mountTopbarSlot, mountTopbarSyncSlot } from '@/lib/vela/topbar-slot';
import { mountWatermarkBrand } from '@/lib/vela/watermark';
import { useDisplayTimeZoneChoice } from '@/stores/display-prefs';
import { FRESH_MS } from '@/stores/market';
import { VenueSymbolPicker, venueBase } from './venue-picker';

const STORAGE_KEY = 'hoko-markets:v1';

const OWN_VENUES: readonly ExchangeId[] = PERP_TRADE_EXCHANGES;

const EXTRA_BY_ID = new Map(EXTRA_VENUES.map((v) => [v.id, v]));

export const MARKETS_EXCHANGES: readonly ExchangeId[] = [
  ...OWN_VENUES,
  ...EXTRA_VENUES.map((v) => v.id),
];
export type MarketsExchange = ExchangeId;

const isMarketsExchange = (v: string): v is MarketsExchange =>
  (MARKETS_EXCHANGES as readonly string[]).includes(v);

export const isOwnVenue = (ex: string): boolean =>
  (OWN_VENUES as readonly string[]).includes(ex);

const venueName = (ex: ExchangeId) =>
  EXTRA_BY_ID.get(ex)?.name ?? exchangeName(ex);

export function baseOfMarket(m: { exchange: string; symbol: string }): string {
  return isOwnVenue(m.exchange)
    ? (m.symbol.split('-')[0] ?? m.symbol)
    : venueBase(m.symbol);
}

export function venueSymbolFor(ex: ExchangeId, base: string): string {
  return EXTRA_BY_ID.get(ex)?.symbolFor(base) ?? `${base}-USDT-PERP`;
}

export function perpsTradeUrl(m: { exchange: string; symbol: string }): string {
  const q = new URLSearchParams({ ex: m.exchange, symbol: m.symbol });
  return `/perps?${q.toString()}`;
}

const TRADE_MENU_ID = 'hoko-markets-trade';
const TRADE_ICON_ID = 'hoko-markets-trade';
const TRADE_ICON_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m3 16 4 4 4-4"/><path d="M7 20V4"/><path d="m21 8-4-4-4 4"/><path d="M17 4v16"/></svg>';

const tradeHosts = new Map<unknown, (m: ActiveMarket) => void>();
let tradeMenuRegistered = false;

function ensureTradeMenuAction(): void {
  if (tradeMenuRegistered) return;
  tradeMenuRegistered = true;
  registerIcon(TRADE_ICON_ID, TRADE_ICON_SVG);
  let text: string | undefined;
  registerWidgetAction({
    id: TRADE_MENU_ID,
    target: 'context:body',
    order: -100,
    icon: TRADE_ICON_ID,
    get label() {
      return text ?? t('markets-trade');
    },
    when: (ctx) => {
      text = undefined;
      if (!tradeHosts.has(ctx.chart)) return false;
      const m = parseMarketsSymbol(
        (ctx.chart as { market?: { symbol?: string } }).market?.symbol,
      );
      if (!m || !isOwnVenue(m.exchange)) return false;
      text = t('markets-trade-symbol', { symbol: displaySymbol(m.symbol) });
      return true;
    },
    run: (ctx) => {
      const m = parseMarketsSymbol(
        (ctx.chart as { market?: { symbol?: string } }).market?.symbol,
      );
      if (m) tradeHosts.get(ctx.chart)?.(m);
    },
  });
}

const providerOf = (ex: MarketsExchange) => velaProviderName(ex, false);

const FALLBACK_SYMBOL = 'BTC-USDT-PERP';
const DEFAULT_GRID: ChartGrid = '1';
const DEFAULT_INTERVAL: ChartTimeframe = '5m';
const DEFAULT_TIMEFRAME = toVelaTimeframe(DEFAULT_INTERVAL);
const INITIAL_BARS = 300;
const PAGE_BARS = 300;

const DEFAULT_CELLS: Record<string, CellSeed> = Object.fromEntries(
  ['BTC', 'ETH', 'SOL', 'DOGE', 'XRP', 'BNB'].map((base, i) => [
    `m${i + 1}`,
    {
      symbol: `${providerOf('okx')}:${base}-USDT-PERP`,
      timeframe: DEFAULT_TIMEFRAME,
    },
  ]),
);

export function parseMarketsSymbol(
  s: string | undefined,
): { exchange: MarketsExchange; symbol: string } | null {
  const m = /^([A-Za-z0-9_.]+):(.+)$/.exec(s ?? '');
  if (!m?.[1] || !m[2] || !isMarketsExchange(m[1])) return null;
  return { exchange: m[1], symbol: m[2] };
}

export function savedSymbols(raw: string | null): string[] {
  if (!raw) return [];
  return (decodeState(raw)?.charts ?? []).flatMap((c) =>
    c.symbol ? [c.symbol] : [],
  );
}

interface ActiveMarket {
  exchange: MarketsExchange;
  symbol: string;
}

async function fetchTicks(
  exchange: MarketsExchange,
  symbols: readonly string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (symbols.length === 0) return out;
  try {
    const res = await api.perps.instruments.$get(
      {
        query: {
          exchange,
          symbols: [...new Set(symbols)].join(','),
          simulated: 'false',
        },
      },
      queryInit(undefined),
    );
    if (!res.ok) return out;
    for (const row of await res.json()) out.set(row.ref.symbol, row.tickSize);
  } catch {}
  return out;
}

function switchInterval(
  chart: {
    market: { timeframe?: string };
    setMarket(m: { timeframe?: string; bars?: number }): Promise<unknown>;
  },
  tf: ChartTimeframe,
): void {
  const vtf = toVelaTimeframe(tf);
  if (chart.market.timeframe === vtf) return;
  const spec = timeframeSpec(tf);
  void chart.setMarket({
    timeframe: vtf,
    bars: spec ? loadDepth(spec, INITIAL_BARS) : INITIAL_BARS,
  });
}

const NO_INTERNAL: ReadonlySet<string> = new Set();
const noTrade = () => false;
const noFills = () => false;

function createMarketsProvider(
  exchange: MarketsExchange,
  hooks: {
    onInitialError: (symbol: string) => void;
    onBackfillError: () => void;
  },
): HokoVelaProvider {
  const channelOf = (s: string, iv: string) =>
    isCandleInterval(iv) ? candleChannel(exchange, 'live', s, iv) : undefined;
  return createHokoVelaProvider({
    name: providerOf(exchange),
    displayName: exchangeName(exchange),
    fetchCandles: async ({ symbol, interval, limit, before }) => {
      if (!isCandleInterval(interval))
        throw new Error(`markets candles: unexpected interval ${interval}`);
      const res = await api.perps.candles.$get(
        {
          query: {
            exchange,
            symbol,
            interval,
            limit: String(limit),
            simulated: 'false',
            ...(before === undefined ? {} : { before: String(before) }),
          },
        },
        queryInit(undefined),
      );
      if (!res.ok) {
        throw new CandlesHttpError((await res.json()).error, res.status);
      }
      return res.json();
    },
    pollMs: (s, iv) =>
      restInterval([channelOf(s, iv)], FRESH_MS.candle, 5_000)(),
    subscribeLive: (s, iv, onCandle) => {
      const ch = channelOf(s, iv);
      return ch ? subscribeCandles(ch, onCandle) : () => {};
    },
    onError: (_e, { symbol, initial }) => {
      if (initial) hooks.onInitialError(symbol);
      else hooks.onBackfillError();
    },
    symbolIcon: (ticker) => coinIconUrl(perpBaseOf(ticker)),
  });
}

export function MarketsChart() {
  const colors = useChartColors();
  const navigate = useNavigate();
  const goTrade = (m: ActiveMarket) => void navigate(perpsTradeUrl(m));
  const goTradeRef = useRef(goTrade);
  goTradeRef.current = goTrade;
  const boxRef = useRef<HTMLDivElement | null>(null);
  const wsRef = useRef<VelaWorkspace | null>(null);
  const providersRef = useRef<Map<MarketsExchange, HokoVelaProvider>>(
    new Map(),
  );
  const velaProvidersRef = useRef<Map<ExchangeId, DataProvider>>(new Map());
  const tickedRef = useRef<Map<MarketsExchange, Map<string, string>>>(
    new Map(),
  );
  const visibilitiesRef = useRef<Map<unknown, ChartVisibility>>(new Map());
  const [wsState, setWsState] = useState<VelaWorkspace | null>(null);
  const [alertRequest, setAlertRequest] = useState<{
    request: AlertDialogRequest;
    tick: string | undefined;
    timeframe: string | undefined;
  } | null>(null);
  const colorSyncsRef = useRef<Map<string, VelaCandleColorSync>>(new Map());
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [endSlot, setEndSlot] = useState<HTMLElement | null>(null);
  const [active, setActive] = useState<ActiveMarket>({
    exchange: 'okx',
    symbol: FALLBACK_SYMBOL,
  });
  const [grid, setGrid] = useState<ChartGrid>(DEFAULT_GRID);
  const [interval, setInterval_] = useState<ChartTimeframe>(DEFAULT_INTERVAL);
  const [sync, setSync] = useState<LayoutSync>({
    crosshair: true,
    dateRange: false,
  });
  const latestColors = useRef<ThemeColors>(colors);
  latestColors.current = colors;

  const ensureTicks = async (
    exchange: MarketsExchange,
    symbols: readonly string[],
  ) => {
    if (!isOwnVenue(exchange)) return new Map<string, string>();
    let known = tickedRef.current.get(exchange);
    if (!known) {
      known = new Map();
      tickedRef.current.set(exchange, known);
    }
    const missing = symbols.filter((s) => !known.has(s));
    const ticks = await fetchTicks(exchange, missing);
    const provider = providersRef.current.get(exchange);
    for (const [s, tick] of ticks) {
      provider?.setTick(s, tick);
      known.set(s, tick);
    }
    return ticks;
  };

  const scope = useAuth().did ?? 'local';

  // biome-ignore lint/correctness/useExhaustiveDependencies: built once per account; later changes go through the effects below
  useEffect(() => {
    const box = boxRef.current;
    if (!box) return;
    let ws: VelaWorkspace | null = null;
    let disposed = false;
    let disposeState: (() => void) | null = null;
    let toldRejected = false;
    let rejectedEarly = false;
    const offs: (() => void)[] = [];
    let backfillFailedAt = 0;

    const velaProviders = new Map<ExchangeId, DataProvider>(
      EXTRA_VENUES.map((v) => [v.id, v.create()]),
    );
    velaProvidersRef.current = velaProviders;
    for (const ex of OWN_VENUES) {
      providersRef.current.set(
        ex,
        createMarketsProvider(ex, {
          onInitialError: (symbol) =>
            ws?.toast(t('markets-load-failed', { symbol }), 'info'),
          onBackfillError: () => {
            backfillFailedAt = Date.now();
          },
        }),
      );
    }

    const readActive = () => {
      if (!ws) return;
      const parsed = parseMarketsSymbol(ws.active.symbol);
      if (parsed) {
        setActive((cur) =>
          cur.exchange === parsed.exchange && cur.symbol === parsed.symbol
            ? cur
            : parsed,
        );
      }
      const tf = fromVelaTf(ws.active.chart.market.timeframe ?? '');
      if (tf.ok) setInterval_(tf.spec.tf);
    };

    const goodTf = new Map<string, ChartTimeframe>();

    const marketOfChart = (chart: unknown) =>
      parseMarketsSymbol(
        (chart as { market?: { symbol?: string } }).market?.symbol,
      );
    const tickOfChart = (chart: unknown) => {
      const m = marketOfChart(chart);
      return m ? tickedRef.current.get(m.exchange)?.get(m.symbol) : undefined;
    };

    const cellOffs = new Map<string, (() => void)[]>();
    const attachCell = (cell: ChartCell) => {
      const c = cell.chart;
      const own: (() => void)[] = [];
      tradeHosts.set(c, (m) => goTradeRef.current(m));
      own.push(() => tradeHosts.delete(c));
      setHlineHandler(c, {
        tick: () => tickOfChart(c),
        draw: (raw, at) => {
          const price = Number(truncPriceToTick(raw, tickOfChart(c)) ?? raw);
          const time = at ?? c.getVisibleRange()?.to;
          if (time === undefined || !(price > 0)) return;
          c.drawings.add('hline', { anchors: [{ time, price }] });
        },
      });
      own.push(() => setHlineHandler(c, null));
      const vis = new ChartVisibility();
      own.push(
        vis.attach(
          () => [cell],
          NO_INTERNAL,
          (onChange) => {
            const subs = [
              ws?.on('state:changed', onChange),
              c.on('market:changed', onChange),
            ];
            return () => {
              for (const off of subs) off?.();
            };
          },
        ),
      );
      visibilitiesRef.current.set(c, vis);
      own.push(() => visibilitiesRef.current.delete(c));
      ensureContinuousDashes(c);
      const colorSync = bindVelaCandleColors(c.renderer, commitChartColorEdit);
      colorSync.apply(latestColors.current);
      colorSyncsRef.current.set(cell.id, colorSync);
      own.push(() => {
        colorSync.dispose();
        if (colorSyncsRef.current.get(cell.id) === colorSync)
          colorSyncsRef.current.delete(cell.id);
      });
      mountWatermarkBrand(cell.host, () =>
        (cell as unknown as { watermark?: { fit(): void } }).watermark?.fit(),
      );

      const paging = new HistoryPaging();
      const marketKey = () =>
        `${c.market.symbol ?? ''}|${c.market.timeframe ?? ''}`;
      const maybeLoadOlder = (from: number) => {
        const parsed = fromVelaTf(c.market.timeframe ?? '');
        if (!parsed.ok) return;
        if (!paging.begin(from, approxTimeframeMs(parsed.spec), Date.now()))
          return;
        void c.setMarket({ bars: paging.loaded + PAGE_BARS });
      };
      own.push(
        c.on('history:complete', (e) => {
          const more = paging.complete(
            e,
            marketKey(),
            Date.now(),
            backfillFailedAt,
          );
          if (!more) return;
          setTimeout(() => {
            const r = c.getVisibleRange();
            if (r) maybeLoadOlder(r.from);
          }, 0);
        }),
        c.on('viewport:changed', ({ from }) => maybeLoadOlder(from)),
        c.on('market:changed', () => {
          const vtf = c.market.timeframe;
          const tf = vtf === undefined ? undefined : fromVelaTf(vtf);
          if (tf && !tf.ok) {
            const back = goodTf.get(cell.id) ?? DEFAULT_INTERVAL;
            switchInterval(c, back);
            ws?.toast(t(TIMEFRAME_REJECTION_MESSAGE[tf.reason]), 'info');
            return;
          }
          if (tf?.ok) goodTf.set(cell.id, tf.spec.tf);
          paging.marketChanged(marketKey());
          if (ws?.active.id === cell.id) readActive();
        }),
      );
      cellOffs.set(cell.id, own);
    };
    const detachCell = (id: string) => {
      for (const off of cellOffs.get(id) ?? []) off();
      cellOffs.delete(id);
    };

    const build = (state: Awaited<ReturnType<typeof openMarketsState>>) => {
      ensureChartStudies();
      registerChartLayouts();
      ensureTradeMenuAction();
      ensureChartTradeActions();
      ensureAlertMenuAction();
      ws = new VelaWorkspace(box, {
        layout: velaLayoutId(DEFAULT_GRID),
        cells: DEFAULT_CELLS,
        providers: Object.fromEntries([
          ...[...providersRef.current].map(
            ([ex, p]) => [providerOf(ex), () => p] as const,
          ),
          ...[...velaProviders].map(
            ([ex, p]) => [providerOf(ex), () => p] as const,
          ),
        ]),
        symbol: `${providerOf('okx')}:${FALLBACK_SYMBOL}`,
        timeframe: DEFAULT_TIMEFRAME,
        timeframes: [...VELA_TIMEFRAMES],
        bars: INITIAL_BARS,
        live: true,
        theme: velaTheme(latestColors.current),
        locale: velaLocale(),
        messages: velaMessages(),
        formatters: velaFormatters(),
        timezone: displayTimeZone(),
        topbar: {
          left: ['style', 'indicators'],
          right: ['undo-redo', 'screenshot', 'fullscreen'],
        },
        bottombar: false,
        watermark: true,
        persist: STORAGE_KEY,
        storage: state.storage,
        autofocus: false,
        symbolMenuFromKey: false,
        animations: { intro: false },
      });
      wsRef.current = ws;
      if (import.meta.env.DEV) Object.assign(window, { __hokoMarketsVela: ws });
      const w = ws;
      ensureMaLineStyles();
      ensurePositionRewardRisk();
      ensureServerClock();

      for (const cell of w.cells()) attachCell(cell);
      offs.push(
        retainAlertMenuHost({
          owns: (chart) => w.cells().some((cell) => cell.chart === chart),
          canAlert: (chart) => {
            const m = marketOfChart(chart);
            return !!m && isOwnVenue(m.exchange);
          },
          tick: tickOfChart,
          openAtPrice: (raw, chart) => {
            const m = marketOfChart(chart);
            if (!m || !isOwnVenue(m.exchange)) return;
            const tick = tickOfChart(chart);
            const price = alertPriceAt(raw, tick);
            if (price === undefined) return;
            const tf = fromVelaTf(
              (chart as { market?: { timeframe?: string } }).market
                ?.timeframe ?? '',
            );
            setAlertRequest({
              request: {
                mode: 'create',
                scope: {
                  exchange: m.exchange,
                  env: alertEnvOf(false),
                  symbol: m.symbol,
                },
                target: { kind: 'price', price },
              },
              tick,
              timeframe: tf.ok ? tf.spec.tf : undefined,
            });
          },
          openForDrawing: () => {},
        }),
      );
      setWsState(w);
      offs.push(
        w.on('cell:created', ({ id }) => {
          const cell = w.cell(id);
          if (cell) attachCell(cell);
        }),
        w.on('cell:destroyed', ({ id }) => detachCell(id)),
        w.on('cell:active', () => readActive()),
        w.on('layout:changed', ({ layout }) => {
          const id = layout.replace(/^hoko-/, '');
          if (isChartGrid(id)) setGrid(id);
        }),
        installOptionKeyFix(w.keymap, w.root),
        installStrokeHeal(w.root),
        bindShortcutPrefs(w),
        attachCellControlTips(box),
        enhanceDrawingSettings(box),
        liftDialogHintTips(box),
        foldIndicatorPicker(
          box,
          hiddenLibraryTitles({
            locale: velaLocale(),
            messages: velaMessages(),
          }),
        ),
      );

      const restored = w.layout.id.replace(/^hoko-/, '');
      if (isChartGrid(restored)) setGrid(restored);
      setSync({
        crosshair: (w.sync.get('crosshair') ?? false) !== false,
        dateRange: (w.sync.get('viewport') ?? false) !== false,
      });
      readActive();
      setSlot(mountTopbarSlot(box));
      setEndSlot(mountTopbarSyncSlot(box));
      if (rejectedEarly && !toldRejected) {
        toldRejected = true;
        w.toast(t('markets-save-rejected'), 'info');
      }
    };

    void (async () => {
      const state = await openMarketsState({
        scope,
        onFailure: (f) => {
          if (f !== 'rejected' || toldRejected) return;
          if (!ws) {
            rejectedEarly = true;
            return;
          }
          toldRejected = true;
          ws.toast(t('markets-save-rejected'), 'info');
        },
      });
      if (disposed) {
        state.dispose();
        return;
      }
      disposeState = state.dispose;
      const saved = savedSymbols(state.initial);
      const byExchange = new Map<MarketsExchange, string[]>();
      for (const s of [
        ...saved,
        ...Object.values(DEFAULT_CELLS).flatMap((c) =>
          c.symbol ? [c.symbol] : [],
        ),
      ]) {
        const p = parseMarketsSymbol(s);
        if (p)
          byExchange.set(p.exchange, [
            ...(byExchange.get(p.exchange) ?? []),
            p.symbol,
          ]);
      }
      await Promise.all(
        [...byExchange].map(([ex, syms]) => ensureTicks(ex, syms)),
      );
      if (!disposed) build(state);
    })();

    return () => {
      disposed = true;
      for (const off of offs) off();
      for (const id of [...cellOffs.keys()]) detachCell(id);
      setWsState(null);
      ws?.destroy();
      disposeState?.();
      wsRef.current = null;
      setSlot(null);
      setEndSlot(null);
      providersRef.current.clear();
      velaProvidersRef.current.clear();
      tickedRef.current.clear();
    };
  }, [scope]);

  useEffect(() => {
    const ws = wsRef.current;
    if (!ws) return;
    applyCandleColorsAll([...colorSyncsRef.current.values()], colors, () =>
      ws.setTheme(velaTheme(colors)),
    );
  }, [colors]);

  const zoneChoice = useDisplayTimeZoneChoice();
  useEffect(() => {
    void zoneChoice;
    wsRef.current?.setTimezone(displayTimeZone());
  }, [zoneChoice]);

  const showOnActive = async (exchange: MarketsExchange, symbol: string) => {
    const ws = wsRef.current;
    if (!ws) return;
    const cell = ws.active;
    await ensureTicks(exchange, [symbol]);
    if (wsRef.current !== ws) return;
    const next = `${providerOf(exchange)}:${symbol}`;
    if (cell.symbol !== next) cell.setSymbol(next);
    setActive({ exchange, symbol });
  };

  const changeExchange = async (exchange: MarketsExchange) => {
    if (exchange === active.exchange) return;
    const want = venueSymbolFor(exchange, baseOfMarket(active));
    const fallback = venueSymbolFor(exchange, 'BTC');
    let listed = false;
    if (isOwnVenue(exchange)) {
      const ticks = await ensureTicks(exchange, [want]);
      listed =
        ticks.has(want) ||
        (tickedRef.current.get(exchange)?.has(want) ?? false);
    } else if (EXTRA_BY_ID.has(exchange)) {
      try {
        const rows =
          (await velaProvidersRef.current.get(exchange)?.listSymbols?.()) ?? [];
        listed = rows.some((r) => r.ticker === want);
      } catch {
        listed = true;
      }
    }
    await showOnActive(exchange, listed ? want : fallback);
  };

  const refocus = useCallback(() => {
    wsRef.current?.root.focus({ preventScroll: true });
  }, []);

  const changeInterval = (tf: ChartTimeframe) => {
    const ws = wsRef.current;
    if (!ws) return;
    switchInterval(ws.active.chart, tf);
    setInterval_(tf);
  };

  const changeGrid = (g: ChartGrid) => {
    const ws = wsRef.current;
    if (!ws) return;
    ws.setLayout(velaLayout(g));
    applyLayoutSync(ws, sync, null);
    setGrid(g);
  };

  const changeSync = (v: LayoutSync) => {
    const ws = wsRef.current;
    if (ws) applyLayoutSync(ws, v, null);
    setSync(v);
  };

  return (
    <>
      <div
        ref={boxRef}
        className={cn(
          'absolute inset-0',
          '[&_.hoko-vela-topbar-sync]:mr-1 [&_.hoko-vela-topbar-sync]:flex [&_.hoko-vela-topbar-sync]:items-center',
          '[&_.hoko-vela-topbar-start]:mr-1 [&_.hoko-vela-topbar-start]:flex [&_.hoko-vela-topbar-start]:min-w-0 [&_.hoko-vela-topbar-start]:shrink [&_.hoko-vela-topbar-start]:items-center [&_.hoko-vela-topbar-start]:gap-2',
          '[&_[data-part=positioner]]:z-(--z-index)',
          '[&_.vela-sl-avatar:not(:has(img))]:hidden!',
        )}
      />
      {wsState ? (
        <ChartBodyMenu
          ws={wsState}
          visibility={(chart) => visibilitiesRef.current.get(chart)}
          refocus={refocus}
          quickTrade={noTrade}
          hasFills={noFills}
        />
      ) : null}
      {alertRequest ? (
        <PriceAlertDialog
          request={alertRequest.request}
          tick={alertRequest.tick}
          timeframe={alertRequest.timeframe}
          onClose={() => setAlertRequest(null)}
          pushChannels={HOST.pushChannels}
        />
      ) : null}
      {slot
        ? createPortal(
            <>
              <ActionHint text={t('markets-active-window-hint')}>
                <span className='flex items-center'>
                  <Select
                    value={active.exchange}
                    onValueChange={(v) => {
                      if (isMarketsExchange(v)) void changeExchange(v);
                    }}
                  >
                    <SelectTrigger
                      aria-label={t('markets-exchange')}
                      className='h-7 w-auto gap-1 px-2 text-xs'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MARKETS_EXCHANGES.map((ex) => (
                        <SelectItem key={ex} value={ex} className='text-xs'>
                          {venueName(ex)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </span>
              </ActionHint>
              <span className='[&_button]:text-[13px]!'>
                {isOwnVenue(active.exchange) ? (
                  <PerpSymbolPicker
                    exchange={active.exchange}
                    simulated={false}
                    symbol={active.symbol}
                    onSelect={(s) => void showOnActive(active.exchange, s)}
                  />
                ) : (
                  <VenueSymbolPicker
                    venue={active.exchange}
                    source={velaProvidersRef.current.get(active.exchange)}
                    ticker={active.symbol}
                    onSelect={(s) => void showOnActive(active.exchange, s)}
                  />
                )}
              </span>
              <TimeframePicker
                value={interval}
                onChange={changeInterval}
                defaultControl={false}
              />
              <ChartLayoutSelect
                value={grid}
                onChange={changeGrid}
                sync={sync}
                onSyncChange={changeSync}
              />
            </>,
            slot,
          )
        : null}
      {endSlot && isOwnVenue(active.exchange)
        ? createPortal(
            <ActionHint
              text={t('markets-trade-hint', {
                exchange: exchangeName(active.exchange),
                symbol: displaySymbol(active.symbol),
              })}
            >
              <button
                type='button'
                onClick={() => goTrade(active)}
                className='flex h-7 shrink-0 items-center gap-1 rounded-md border border-border px-2 text-foreground text-xs hover:bg-accent'
              >
                <ArrowDownUp className='size-3.5' />
                {t('markets-trade')}
              </button>
            </ActionHint>,
            endSlot,
          )
        : null}
    </>
  );
}
