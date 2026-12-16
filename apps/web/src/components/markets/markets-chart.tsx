import {
  hasDistinctRth,
  isRthDaily,
  rthSpecFor,
  type TradFiSession,
} from '@hoko/market-hours';
import {
  type AssetClass,
  type ExchangeId,
  isCandleInterval,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import type { DataProvider } from '@luxalgo/vela';
import { registerIcon } from '@luxalgo/vela';
import { msg, registerWidgetAction } from '@luxalgo/vela/plugin';
import {
  type CellSeed,
  type ChartCell,
  decodeState,
  VelaWorkspace,
} from '@luxalgo/vela/workspace';
import { Settings2 } from 'lucide-react';
import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useNavigate } from 'react-router-dom';
import { ActionHint } from '@/components/hint';
import { MarketsTradeButton } from '@/components/markets/markets-topbar-controls';
import { ChartLayoutSelect } from '@/components/perp-chart-layout-select';
import {
  useChartLayersSync,
  useChartPrefsSync,
} from '@/components/perp-chart-settings';
import { TimeframePicker } from '@/components/perp-timeframe-picker';
import {
  type AlertDialogRequest,
  PriceAlertDialog,
} from '@/components/price-alert-dialog';
import { TradeSettingsDialog } from '@/components/trade-settings-dialog';
import { subscribeCandles } from '@/hooks/use-market-ws';
import { HOST } from '@/host-edition';
import { type MessageKey, t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { CandlesHttpError } from '@/lib/candle-retry';
import {
  commitChartColorEdit,
  type ThemeColors,
  useChartColors,
} from '@/lib/chart-theme';
import { cellViewKey } from '@/lib/chart-view-state';
import { perpBaseOf } from '@/lib/coin-icon';
import { displayTimeZone } from '@/lib/display-time';
import { exchangeName } from '@/lib/exchanges';
import { candleChannel, restInterval } from '@/lib/market-live';
import { dataLogoUrl } from '@/lib/markets/data-logos';
import {
  classOfDataVenue,
  DATA_VENUES,
  type DataVenue,
  dailyAtSessionOpen,
  dataVenuePollMs,
  dataVenueServes,
  dataVenueSession,
  dataVenueTick,
  isDataVenue,
  MARKET_DATA_MAX_BARS,
} from '@/lib/markets/data-venues';
import { openMarketsState } from '@/lib/markets/state';
import { marketsTicker } from '@/lib/markets/ticker';
import { EXTRA_VENUES } from '@/lib/markets/venues';
import { PERP_TRADE_EXCHANGES } from '@/lib/perp-orders';
import { alertEnvOf, alertPriceAt } from '@/lib/price-alerts/chart';
import { baseLogoUrl } from '@/lib/symbol-logo';
import { useDraftRisk, useLossFill } from '@/lib/trade-prefs';
import { tradFiSessionOf } from '@/lib/trading-sessions';
import { AxisPlusButton } from '@/lib/vela/axis-plus-button';
import {
  applyCandleColorsAll,
  bindVelaCandleColors,
  type VelaCandleColorSync,
} from '@/lib/vela/candle-colors';
import { attachCellControlTips } from '@/lib/vela/cell-control-tips';
import {
  cellControlsOf,
  createCellControlsReveal,
} from '@/lib/vela/cell-controls-touch';
import { ChartBodyMenu } from '@/lib/vela/chart-body-menu-host';
import { type ChartGrid, isChartGrid } from '@/lib/vela/chart-grids';
import {
  bindShortcutPrefs,
  bindTemplateActions,
  installOptionKeyFix,
  registerTvKeys,
  registerUnboundActions,
  VELA_KEY,
  watchStyleMenuRemovals,
} from '@/lib/vela/chart-keys';
import type { LayoutSync } from '@/lib/vela/chart-layout-sync';
import {
  cellModeOf,
  hookCellSession,
  isSessionSymbol,
  type SessionMode,
  sessionSource,
  switchCellMode,
  tickerOfSymbol,
  velaSessionOf,
} from '@/lib/vela/chart-session';
import { ChartSessionMenu } from '@/lib/vela/chart-session-menu';
import { ChartShortcuts } from '@/lib/vela/chart-shortcuts';
import { ensureChartStudies } from '@/lib/vela/chart-studies';
import { ChartVisibility } from '@/lib/vela/chart-visibility';
import { ensureContinuousDashes } from '@/lib/vela/dash-continuity';
import { liftDialogHintTips } from '@/lib/vela/dialog-hint-tips';
import { attachDpopTouchTips } from '@/lib/vela/dpop-touch-tips';
import { DrawingContextMenu } from '@/lib/vela/drawing-context-menu';
import {
  favoritesBarCollapsed,
  favoritesBarShown,
  mergeFavoriteOrder,
} from '@/lib/vela/drawing-favorites';
import {
  DrawingFavoritesBar,
  knownDrawingTypes,
} from '@/lib/vela/drawing-favorites-bar';
import { enhanceDrawingSettings } from '@/lib/vela/drawing-settings-size';
import { attachDefaultShowOn } from '@/lib/vela/drawing-show-on';
import {
  DrawingTemplateMenu,
  inVelaOrder,
} from '@/lib/vela/drawing-template-menu';
import { DrawingToolbarExtras } from '@/lib/vela/drawing-toolbar-extras';
import {
  HIDE_KEY_ID,
  registerHideKey,
  runLastHide,
} from '@/lib/vela/hide-menu';
import {
  deepenDepth,
  HistoryPaging,
  PAGE_RETRY_MS,
} from '@/lib/vela/history-paging';
import { ensureIndicatorCopyAction } from '@/lib/vela/indicator-copy';
import { IndicatorCopyMenu } from '@/lib/vela/indicator-copy-menu';
import { IndicatorDialog } from '@/lib/vela/indicator-dialog';
import {
  onIndicatorOverride,
  retainIndicatorOverride,
} from '@/lib/vela/indicator-override';
import {
  foldIndicatorPicker,
  hiddenLibraryTitles,
} from '@/lib/vela/indicator-picker-fold';
import { stackIndicators } from '@/lib/vela/indicator-stacking';
import { foldIndicatorLegend } from '@/lib/vela/legend-fold';
import { velaFormatters, velaLocale, velaMessages } from '@/lib/vela/locale';
import {
  ensureMaLineStyles,
  primeMaLineStyles,
} from '@/lib/vela/ma-line-style';
import { attachMarketBadge } from '@/lib/vela/market-badge';
import {
  rememberMaximizedCell,
  rememberMaximizedPane,
} from '@/lib/vela/maximize-memory';
import {
  ensureChartTradeActions,
  setHlineHandler,
} from '@/lib/vela/order-interaction';
import { truncPriceToTick } from '@/lib/vela/order-lines';
import {
  ensurePlotGeometryLayer,
  PLOT_GEOMETRY_ATTR,
  plotGeometryIn,
} from '@/lib/vela/plot-geometry';
import {
  bindPositionDefaults,
  positionDefaultProps,
} from '@/lib/vela/position-defaults';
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
import { attachRthChrome } from '@/lib/vela/rth-chrome';
import { ensureServerClock } from '@/lib/vela/server-clock';
import { sessionLoadDepth } from '@/lib/vela/session-depth';
import {
  attachSessionShading,
  type SessionShadingHandle,
} from '@/lib/vela/session-shading';
import { attachShiftMeasure } from '@/lib/vela/shift-measure';
import { ShortcutsDialog } from '@/lib/vela/shortcuts-dialog';
import {
  applyLayoutSync,
  registerChartLayouts,
  velaLayout,
  velaLayoutId,
} from '@/lib/vela/split-layout';
import {
  attachStatuslineTicker,
  attachStatuslineVenue,
} from '@/lib/vela/statusline-ticker';
import { installStrokeHeal } from '@/lib/vela/stroke-heal';
import { requestSymbolSearch } from '@/lib/vela/symbol-search-request';
import { velaTheme } from '@/lib/vela/theme';
import {
  approxTimeframeMs,
  type ChartTimeframe,
  fromVelaTf,
  loadDepth,
  NATIVE_TIMEFRAMES,
  TIMEFRAME_REJECTION_MESSAGE,
  timeframeSpec,
} from '@/lib/vela/timeframes';
import { mountToolbarSlot, type ToolbarSlot } from '@/lib/vela/toolbar-slot';
import { mountTopbarSlot, mountTopbarSyncSlot } from '@/lib/vela/topbar-slot';
import { attachTouchDblclickGuard } from '@/lib/vela/touch-dblclick-guard';
import { attachTouchEditGuard } from '@/lib/vela/touch-edit-guard';
import { barsToFill, shortOfView } from '@/lib/vela/view-bars';
import { bindSymbolWatermark, mountWatermarkBrand } from '@/lib/vela/watermark';
import { useDisplayTimeZoneChoice } from '@/stores/display-prefs';
import { FRESH_MS } from '@/stores/market';
import {
  resolveDrawingFavorites,
  resolvePerpChartLayers,
  usePerpChartLayers,
  usePerpDrawingFavorites,
  useUiStore,
} from '@/stores/ui';
import { MarketsSymbolSearch } from './markets-symbol-search';
import { venueBase } from './venue-picker';

const STORAGE_KEY = 'hoko-markets:v1';

const OWN_VENUES: readonly ExchangeId[] = PERP_TRADE_EXCHANGES;

const EXTRA_BY_ID = new Map(EXTRA_VENUES.map((v) => [v.id, v]));
const EXTRA_IDS: readonly ExchangeId[] = EXTRA_VENUES.map((v) => v.id);

export const MARKETS_EXCHANGES: readonly MarketsExchange[] = [
  ...OWN_VENUES,
  ...EXTRA_VENUES.map((v) => v.id),
  ...DATA_VENUES,
];
export type MarketsExchange = ExchangeId | DataVenue;

const isMarketsExchange = (v: string): v is MarketsExchange =>
  (MARKETS_EXCHANGES as readonly string[]).includes(v);

export const isOwnVenue = (ex: string): ex is ExchangeId =>
  (OWN_VENUES as readonly string[]).includes(ex);

const DATA_VENUE_LABEL = {
  stock: 'market-data-class-stock',
  etf: 'market-data-class-etf',
  forex: 'market-data-class-forex',
  futures: 'market-data-class-futures',
  index: 'market-data-class-index',
} as const satisfies Record<ReturnType<typeof classOfDataVenue>, MessageKey>;

const venueName = (ex: MarketsExchange) =>
  isDataVenue(ex)
    ? t(DATA_VENUE_LABEL[classOfDataVenue(ex)])
    : (EXTRA_BY_ID.get(ex)?.name ?? exchangeName(ex));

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
      text = t('markets-trade-symbol', {
        symbol: marketsTicker(m.exchange, m.symbol),
      });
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

const providerOf = (ex: MarketsExchange) =>
  isDataVenue(ex) ? ex : velaProviderName(ex, false);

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

const SESSION_SUFFIX = sessionSource('');

export function parseMarketsSymbol(
  s: string | undefined,
): { exchange: MarketsExchange; symbol: string } | null {
  const m = /^([A-Za-z0-9_.]+):(.+)$/.exec(s ?? '');
  if (!m?.[1] || !m[2]) return null;
  const venue = m[1].endsWith(SESSION_SUFFIX)
    ? m[1].slice(0, -SESSION_SUFFIX.length)
    : m[1];
  if (!isMarketsExchange(venue)) return null;
  return { exchange: venue, symbol: m[2] };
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

interface ContractFacts {
  tick: string;
  session: TradFiSession | null;
}

async function fetchTicks(
  exchange: ExchangeId,
  symbols: readonly string[],
): Promise<Map<string, ContractFacts>> {
  const out = new Map<string, ContractFacts>();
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
    for (const row of await res.json()) {
      out.set(row.ref.symbol, {
        tick: row.tickSize,
        session: tradFiSessionOf({
          assetClass: row.assetClass as AssetClass | undefined,
          base: row.base,
        }),
      });
    }
  } catch {}
  return out;
}

function switchInterval(
  chart: {
    market: { timeframe?: string };
    setMarket(m: { timeframe?: string; bars?: number }): Promise<unknown>;
  },
  tf: ChartTimeframe,
  depthOf: (spec: NonNullable<ReturnType<typeof timeframeSpec>>) => number = (
    spec,
  ) => loadDepth(spec, INITIAL_BARS),
): void {
  const vtf = toVelaTimeframe(tf);
  if (chart.market.timeframe === vtf) return;
  const spec = timeframeSpec(tf);
  void chart.setMarket({
    timeframe: vtf,
    bars: spec ? depthOf(spec) : INITIAL_BARS,
  });
}

const NO_INTERNAL: ReadonlySet<string> = new Set();
const noTrade = () => false;
const noFills = () => false;

function createMarketsProvider(
  exchange: ExchangeId,
  hooks: {
    onInitialError: (symbol: string) => void;
    onBackfillError: () => void;
  },
  name = providerOf(exchange),
): HokoVelaProvider {
  const channelOf = (s: string, iv: string) =>
    isCandleInterval(iv) ? candleChannel(exchange, 'live', s, iv) : undefined;
  return createHokoVelaProvider({
    name,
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
    fetchRthDaily: async ({ symbol, limit, before }) => {
      const res = await api.perps.candles['rth-daily'].$get(
        {
          query: {
            exchange,
            symbol,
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
    symbolIcon: (ticker) => baseLogoUrl(perpBaseOf(ticker)),
  });
}

function createDataVenueProvider(
  venue: DataVenue,
  hooks: {
    onInitialError: (symbol: string, keyNeeded: boolean) => void;
    onBackfillError: () => void;
  },
  hours?: TradFiSession,
): HokoVelaProvider {
  const cls = classOfDataVenue(venue);
  const fetchBars = async ({
    symbol,
    interval,
    limit,
    before,
  }: {
    symbol: string;
    interval: string;
    limit: number;
    before?: number;
  }) => {
    if (!isCandleInterval(interval))
      throw new Error(`markets candles: unexpected interval ${interval}`);
    const res = await api['market-data'].bars.$get(
      {
        query: {
          class: cls,
          ticker: symbol,
          interval,
          limit: String(limit),
          ...(before === undefined ? {} : { before: String(before) }),
        },
      },
      queryInit(undefined),
    );
    if (!res.ok) {
      throw new CandlesHttpError((await res.json()).error, res.status);
    }
    return res.json();
  };
  const provider = createHokoVelaProvider({
    name: hours ? sessionSource(venue) : venue,
    displayName: t(DATA_VENUE_LABEL[cls]),
    fetchCandles: fetchBars,
    ...(hours
      ? {
          fetchRthDaily: async ({
            symbol,
            limit,
            before,
          }: {
            symbol: string;
            limit: number;
            before?: number;
          }) => {
            const ask = Math.min(limit, MARKET_DATA_MAX_BARS);
            const rows = await fetchBars({
              symbol,
              interval: '1D',
              limit: ask,
              ...(before === undefined ? {} : { before }),
            });
            const now = Date.now();
            return {
              bars: dailyAtSessionOpen(rows, hours).filter((b) => b.ts <= now),
              backfilling: false,
              genesis: rows.length < ask,
            };
          },
        }
      : {}),
    pollMs: () => dataVenuePollMs(venue),
    onError: (e, { symbol, initial }) => {
      const keyNeeded =
        e instanceof CandlesHttpError && (e.status === 409 || e.status === 422);
      if (initial) hooks.onInitialError(symbol, keyNeeded);
      else hooks.onBackfillError();
    },
    symbolIcon: (ticker) => dataLogoUrl(cls, ticker),
  });
  const sessionOf = provider.sessionOf.bind(provider);
  const known = (ticker: string) => {
    provider.setTick(ticker, dataVenueTick(venue, ticker));
    if (hours && sessionOf(ticker) === null) provider.setSession(ticker, hours);
  };
  const info = provider.getSymbolInfo?.bind(provider);
  provider.getSymbolInfo = async (ticker) => {
    known(ticker);
    const out = await info?.(ticker);
    return out ? { ...out, type: cls } : out;
  };
  if (hours) {
    const bars = provider.getBars.bind(provider);
    provider.getBars = (ticker, tf, range) => {
      known(ticker);
      return bars(ticker, tf, range);
    };
    const calendar = provider.getCalendar?.bind(provider);
    if (calendar)
      provider.getCalendar = (ticker, range) => {
        known(ticker);
        return calendar(ticker, range);
      };
    provider.sessionOf = (ticker) => {
      known(ticker);
      return sessionOf(ticker);
    };
  }
  return provider;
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
  const sessionProvidersRef = useRef<Map<MarketsExchange, HokoVelaProvider>>(
    new Map(),
  );
  const shadingRef = useRef<Map<string, SessionShadingHandle>>(new Map());
  const [, bumpSession] = useReducer((n: number) => n + 1, 0);
  const cellHosts = useRef(new Map<string, () => HTMLElement | null>());
  const cellHostOf = (id: string) => {
    let get = cellHosts.current.get(id);
    if (!get) {
      get = () => wsRef.current?.cell(id)?.host ?? null;
      cellHosts.current.set(id, get);
    }
    return get;
  };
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
  const [activeId, setActiveId] = useState<string | null>(null);
  const [cellIds, setCellIds] = useState<readonly string[]>([]);
  const [toolbarSlot, setToolbarSlot] = useState<ToolbarSlot | null>(null);
  const [indicatorCell, setIndicatorCell] = useState<ChartCell | null>(null);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [hideShortcut, setHideShortcut] = useState<string | undefined>();
  const drawingFavorites = usePerpDrawingFavorites();
  const drawingTemplates = useUiStore((s) => s.perpDrawingTemplates);
  const indicatorPresets = useUiStore((s) => s.perpIndicatorPresets);
  const favoritesBarPos = useUiStore((s) => s.perpDrawingFavoritesBarPos);
  const setFavoritesBarPos = useUiStore((s) => s.setPerpDrawingFavoritesBarPos);
  const favoritesBarOn = useUiStore((s) =>
    favoritesBarShown(s.perpDrawingFavoritesBarShown),
  );
  const favoritesBarFolded = useUiStore((s) =>
    favoritesBarCollapsed(s.perpDrawingFavoritesBarCollapsed),
  );
  const setFavoritesBarFolded = useUiStore(
    (s) => s.setPerpDrawingFavoritesBarCollapsed,
  );
  useChartPrefsSync();
  useChartLayersSync();
  const symbolWatermark = usePerpChartLayers().symbolWatermark;
  const symbolWatermarkRef = useRef(new Map<string, (on: boolean) => void>());
  const shortcuts = useRef(new ChartShortcuts()).current;
  const [settingsOpen, setSettingsOpen] = useState<'gear' | 'shortcuts' | null>(
    null,
  );
  useEffect(
    () => shortcuts.setOpener(() => setSettingsOpen('shortcuts')),
    [shortcuts],
  );
  const indicatorsAbove = useUiStore(
    (s) => s.perpIndicatorsAboveCandles === true,
  );
  const lossFill = useLossFill();
  const draftRisk = useDraftRisk();
  const positionDefaults = positionDefaultProps(
    lossFill,
    draftRisk.lossAmount,
    undefined,
  );
  const positionDefaultsRef = useRef(positionDefaults);
  positionDefaultsRef.current = positionDefaults;
  const positionBindRef = useRef<ReturnType<
    typeof bindPositionDefaults
  > | null>(null);
  const posBalance = positionDefaults?.accountBalance;
  const posRisk = positionDefaults?.riskPercent;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the two numbers are the change signal; the binding reads the ref
  useEffect(() => {
    positionBindRef.current?.refresh();
  }, [posBalance, posRisk]);
  const openAlertRef = useRef<(raw: number, chart: unknown) => void>(() => {});
  const changeIntervalRef = useRef<(tf: ChartTimeframe) => void>(() => {});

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
    const facts = await fetchTicks(exchange, missing);
    const provider = providersRef.current.get(exchange);
    const twin = sessionProvidersRef.current.get(exchange);
    const ticks = new Map<string, string>();
    for (const [s, f] of facts) {
      provider?.setTick(s, f.tick);
      twin?.setTick(s, f.tick);
      twin?.setSession(s, f.session);
      known.set(s, f.tick);
      ticks.set(s, f.tick);
    }
    if (facts.size > 0) {
      for (const h of shadingRef.current.values()) h.refresh();
      bumpSession();
    }
    return ticks;
  };

  const twinOfSymbol = (sym: string | undefined) => {
    const m = parseMarketsSymbol(sym);
    return m ? sessionProvidersRef.current.get(m.exchange) : undefined;
  };
  const clockOfSymbol = (sym: string): TradFiSession | null =>
    twinOfSymbol(sym)?.sessionOf(tickerOfSymbol(sym)) ?? null;
  const specOfSymbol = (sym: string): TradFiSession | null =>
    isSessionSymbol(sym) ? clockOfSymbol(sym) : null;
  const depthOfChart =
    (
      c: Parameters<typeof barsToFill>[0] & {
        market: { symbol?: string; session?: string };
      },
    ) =>
    (spec: NonNullable<ReturnType<typeof timeframeSpec>>) => {
      const mode = cellModeOf({ chart: c } as Parameters<typeof cellModeOf>[0]);
      return sessionLoadDepth(
        spec,
        mode === 'none' ? null : specOfSymbol(c.market.symbol ?? ''),
        velaSessionOf(mode),
        INITIAL_BARS,
        barsToFill(c),
      );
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
    let cellReveal: ReturnType<typeof createCellControlsReveal> | undefined;
    let crosshair: { chart: unknown; price: number } | undefined;

    const velaProviders = new Map<ExchangeId, DataProvider>(
      EXTRA_VENUES.map((v) => [v.id, v.create()]),
    );
    velaProvidersRef.current = velaProviders;
    const providerHooks = {
      onInitialError: (symbol: string) =>
        ws?.toast(t('markets-load-failed', { symbol }), 'info'),
      onBackfillError: () => {
        backfillFailedAt = Date.now();
      },
    };
    const dataVenueHooks = {
      onInitialError: (symbol: string, keyNeeded: boolean) =>
        ws?.toast(
          t(keyNeeded ? 'markets-data-key-needed' : 'markets-load-failed', {
            symbol,
          }),
          'info',
        ),
      onBackfillError: providerHooks.onBackfillError,
    };
    const dataProviders = new Map(
      DATA_VENUES.map((v) => [v, createDataVenueProvider(v, dataVenueHooks)]),
    );
    for (const v of DATA_VENUES) {
      const hours = dataVenueSession(v);
      if (!hours) continue;
      sessionProvidersRef.current.set(
        v,
        createDataVenueProvider(v, dataVenueHooks, hours),
      );
    }
    for (const ex of OWN_VENUES) {
      providersRef.current.set(ex, createMarketsProvider(ex, providerHooks));
      sessionProvidersRef.current.set(
        ex,
        createMarketsProvider(ex, providerHooks, sessionSource(providerOf(ex))),
      );
    }

    const readActive = () => {
      if (!ws) return;
      setActiveId(ws.active.id);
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
      mountWatermarkBrand(
        cell.host,
        () =>
          (cell as unknown as { watermark?: { fit(): void } }).watermark?.fit(),
        undefined,
        undefined,
        (text) => {
          const m = parseMarketsSymbol(c.market.symbol);
          if (!m) return text;
          const i = text.indexOf(' · ');
          return (
            marketsTicker(m.exchange, m.symbol) + (i < 0 ? '' : text.slice(i))
          );
        },
      );
      const setSymbolWatermark = bindSymbolWatermark(cell, box, (on) =>
        useUiStore.getState().setPerpChartLayer('symbolWatermark', on),
      );
      setSymbolWatermark(
        resolvePerpChartLayers(useUiStore.getState().perpChartLayers)
          .symbolWatermark,
      );
      symbolWatermarkRef.current.set(cell.id, setSymbolWatermark);
      own.push(() => {
        if (symbolWatermarkRef.current.get(cell.id) === setSymbolWatermark)
          symbolWatermarkRef.current.delete(cell.id);
      });

      const paging = new HistoryPaging();
      const marketKey = () =>
        `${c.market.symbol ?? ''}|${c.market.timeframe ?? ''}|${c.market.session ?? ''}`;
      const maybeLoadOlder = (from: number) => {
        const parsed = fromVelaTf(c.market.timeframe ?? '');
        if (!parsed.ok) return;
        if (!paging.begin(from, approxTimeframeMs(parsed.spec), Date.now()))
          return;
        const page = sessionLoadDepth(
          parsed.spec,
          specOfSymbol(c.market.symbol ?? ''),
          c.market.session,
          PAGE_BARS,
          barsToFill(c),
        );
        void c.setMarket({
          bars: deepenDepth(paging.loaded, page, c.market.bars),
        });
      };
      let retryTimer: ReturnType<typeof setTimeout> | undefined;
      own.push(() => clearTimeout(retryTimer));
      let screenKey = '';
      let framing = false;
      const frameShortScreen = (
        e: { reason: string; barsLoaded: number },
        key: string,
      ): boolean => {
        if (key === screenKey) return false;
        screenKey = key;
        if (e.reason === 'aborted') return false;
        if (Date.now() - backfillFailedAt < PAGE_RETRY_MS) return false;
        const parsed = fromVelaTf(c.market.timeframe ?? '');
        if (!parsed.ok || isRthDaily(parsed.spec)) return false;
        if (
          !rthSpecFor(
            specOfSymbol(c.market.symbol ?? ''),
            c.market.session,
            parsed.spec,
          )
        )
          return false;
        if (!shortOfView(c, e.barsLoaded)) return false;
        framing = true;
        try {
          c.setVisibleRangePreset('ALL');
        } finally {
          framing = false;
        }
        return true;
      };
      own.push(
        c.on('history:complete', (e) => {
          const key = marketKey();
          const more = paging.complete(e, key, Date.now(), backfillFailedAt);
          const framed = frameShortScreen(e, key);
          if (!more) {
            const wait = paging.retryIn(Date.now());
            if (wait === null) return;
            clearTimeout(retryTimer);
            retryTimer = setTimeout(() => {
              const now = c.getVisibleRange();
              if (now) maybeLoadOlder(now.from);
            }, wait);
            return;
          }
          if (framed) return;
          setTimeout(() => {
            const r = c.getVisibleRange();
            if (r) maybeLoadOlder(r.from);
          }, 0);
        }),
        c.on('viewport:changed', ({ from }) => {
          if (!framing) maybeLoadOlder(from);
        }),
        c.on('market:changed', () => {
          const vtf = c.market.timeframe;
          const tf = vtf === undefined ? undefined : fromVelaTf(vtf);
          if (tf && !tf.ok) {
            const back = goodTf.get(cell.id) ?? DEFAULT_INTERVAL;
            switchInterval(c, back, depthOfChart(c));
            ws?.toast(t(TIMEFRAME_REJECTION_MESSAGE[tf.reason]), 'info');
            return;
          }
          const m = parseMarketsSymbol(c.market.symbol);
          if (
            tf?.ok &&
            m &&
            isDataVenue(m.exchange) &&
            !dataVenueServes(m.exchange, tf.spec.base)
          ) {
            const back = goodTf.get(cell.id) ?? '1D';
            switchInterval(c, back, depthOfChart(c));
            ws?.toast(t('markets-data-interval-not-served'), 'info');
            return;
          }
          if (tf?.ok) goodTf.set(cell.id, tf.spec.tf);
          paging.marketChanged(marketKey());
          if (ws?.active.id === cell.id) readActive();
          bumpSession();
        }),
      );
      own.push(
        hookCellSession(cell, {
          source: (cl) => {
            const m = parseMarketsSymbol(cl.chart.market.symbol);
            return m ? providerOf(m.exchange) : '';
          },
          depthOf: (_cl, mode) => {
            const parsed = fromVelaTf(c.market.timeframe ?? '');
            return parsed.ok
              ? sessionLoadDepth(
                  parsed.spec,
                  mode === 'none' ? null : clockOfSymbol(c.market.symbol ?? ''),
                  velaSessionOf(mode),
                  INITIAL_BARS,
                  barsToFill(c),
                )
              : undefined;
          },
          onSwitched: () => bumpSession(),
          locked: (cl) => {
            const m = parseMarketsSymbol(cl.chart.market.symbol);
            return !m || !sessionProvidersRef.current.has(m.exchange);
          },
        }),
        attachMarketBadge(cell, { clockOf: clockOfSymbol }),
        attachStatuslineTicker(cell, (sym) => {
          const m = parseMarketsSymbol(sym);
          return m ? marketsTicker(m.exchange, m.symbol) : undefined;
        }),
        attachStatuslineVenue(cell, (provider) => {
          const v = provider.endsWith(SESSION_SUFFIX)
            ? provider.slice(0, -SESSION_SUFFIX.length)
            : provider;
          return isDataVenue(v) ? venueName(v) : undefined;
        }),
      );
      {
        let gone = false;
        let detach: (() => void) | undefined;
        void c.ready().then(() => {
          if (gone) return;
          detach = attachRthChrome(cell, {
            specOf: specOfSymbol,
            clockOf: clockOfSymbol,
            latestOf: (ticker) =>
              twinOfSymbol(c.market.symbol)?.latestTick(ticker),
            onLatest: (fn) => {
              const unsubs = [...sessionProvidersRef.current.values()].map(
                (p) => p.onLatestTick(fn),
              );
              return () => {
                for (const off of unsubs) off();
              };
            },
            tick: () => tickOfChart(c),
          });
        });
        own.push(() => {
          gone = true;
          detach?.();
        });
      }
      const shading = attachSessionShading(cell, {
        specOf: specOfSymbol,
        shades: () => useUiStore.getState().perpSessionShades,
        onShadeChange: (key, color) =>
          useUiStore.getState().setPerpSessionShade(key, color),
      });
      shadingRef.current.set(cell.id, shading);
      own.push(() => {
        shading.dispose();
        if (shadingRef.current.get(cell.id) === shading)
          shadingRef.current.delete(cell.id);
      });

      foldIndicatorLegend(cell, { key: cellViewKey('markets', cell.id) });
      own.push(rememberMaximizedPane(c, cellViewKey('markets', cell.id)));
      c.drawings.setFavorites(
        knownDrawingTypes(useUiStore.getState().perpDrawingFavorites),
      );
      c.drawings.setToolTemplates(
        inVelaOrder(useUiStore.getState().perpDrawingTemplates),
      );
      {
        const saved = useUiStore.getState().perpIndicatorPresets;
        const here = c.indicatorPresets.get();
        if (Object.keys(saved).length === 0 && Object.keys(here).length > 0)
          useUiStore.getState().setPerpIndicatorPresets(here);
        else c.indicatorPresets.set(saved);
      }
      own.push(
        c.on('indicator:presets', () =>
          useUiStore
            .getState()
            .setPerpIndicatorPresets(c.indicatorPresets.get()),
        ),
        c.on('drawing:favorites', ({ favorites }) => {
          const st = useUiStore.getState();
          st.setPerpDrawingFavorites(
            mergeFavoriteOrder(
              resolveDrawingFavorites(st.perpDrawingFavorites),
              favorites,
            ),
          );
        }),
        c.on('drawing:templates', () =>
          useUiStore
            .getState()
            .setPerpDrawingTemplates(c.drawings.toolTemplates()),
        ),
        c.on('drawing:created', () => {
          const tool = c.drawings.getTool();
          if (
            (tool === 'freehand' || tool === 'highlighter') &&
            !c.drawings.getStayMode()
          ) {
            queueMicrotask(() => {
              if (c.drawings.getTool() === tool) c.drawings.setTool(null);
            });
          }
        }),
        attachDefaultShowOn(c, { syncBusy: () => false, peers: () => [] }),
        attachShiftMeasure(cell.host, c.drawings, c.renderer, (cb) =>
          c.on('drawing:mode', ({ mode }) => cb(mode)),
        ),
        c.on('indicator:added', () => {
          if (useUiStore.getState().perpIndicatorsAboveCandles === true) {
            stackIndicators(c, true, NO_INTERNAL);
          }
        }),
        c.renderer.onCrosshairMove((e) => {
          if (e.paneKind === 'price' && e.price != null && e.price > 0)
            crosshair = { chart: c, price: e.price };
          else if (crosshair?.chart === c) crosshair = undefined;
        }),
        () => {
          if (crosshair?.chart === c) crosshair = undefined;
        },
      );
      const controls = cellControlsOf(cell);
      if (cellReveal && controls)
        own.push(cellReveal.attachCell(cell.host, controls));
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
      ensureIndicatorCopyAction();
      offs.push(retainIndicatorOverride());
      ensurePlotGeometryLayer();
      primeMaLineStyles();
      ws = new VelaWorkspace(box, {
        layout: velaLayoutId(DEFAULT_GRID),
        cells: DEFAULT_CELLS,
        providers: Object.fromEntries([
          ...[...providersRef.current].map(
            ([ex, p]) => [providerOf(ex), () => p] as const,
          ),
          ...[...sessionProvidersRef.current].map(
            ([ex, p]) => [sessionSource(providerOf(ex)), () => p] as const,
          ),
          ...[...velaProviders].map(
            ([ex, p]) => [providerOf(ex), () => p] as const,
          ),
          ...[...dataProviders].map(([v, p]) => [v, () => p] as const),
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

      cellReveal = createCellControlsReveal(window, {
        enabled: () => w.layout.cells.length > 1,
      });
      offs.push(() => cellReveal?.dispose());
      for (const cell of w.cells()) attachCell(cell);
      setCellIds(w.cells().map((c) => c.id));
      const openAlertAt = (raw: number, chart: unknown) => {
        const m = marketOfChart(chart);
        if (!m || !isOwnVenue(m.exchange)) return;
        const tick = tickOfChart(chart);
        const price = alertPriceAt(raw, tick);
        if (price === undefined) return;
        const tf = fromVelaTf(
          (chart as { market?: { timeframe?: string } }).market?.timeframe ??
            '',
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
      };
      openAlertRef.current = openAlertAt;
      offs.push(
        retainAlertMenuHost({
          owns: (chart) => w.cells().some((cell) => cell.chart === chart),
          canAlert: (chart) => {
            const m = marketOfChart(chart);
            return !!m && isOwnVenue(m.exchange);
          },
          tick: tickOfChart,
          openAtPrice: openAlertAt,
          openForDrawing: () => {},
        }),
      );
      setWsState(w);
      offs.push(
        onIndicatorOverride({
          owns: (c) => w.cells().some((cell) => cell.chart === c),
          open: (c) => {
            const cell = w.cells().find((x) => x.chart === c);
            if (!cell) return;
            for (const x of w.cells()) x.chart.renderer.closeDialogs();
            setIndicatorCell(cell);
          },
        }),
        () => setIndicatorCell(null),
      );
      setToolbarSlot(mountToolbarSlot(box));
      const cellMaximize = rememberMaximizedCell(w, undefined, 'markets');
      offs.push(cellMaximize.dispose);
      cellMaximize.restore();
      const posDefaults = bindPositionDefaults(
        w as unknown as Parameters<typeof bindPositionDefaults>[0],
        () => positionDefaultsRef.current,
      );
      positionBindRef.current = posDefaults;
      offs.push(() => {
        posDefaults.dispose();
        if (positionBindRef.current === posDefaults)
          positionBindRef.current = null;
      });
      const addAlertByKey = () => {
        const chart = crosshair?.chart ?? w.active.chart;
        const m = marketOfChart(chart);
        if (!m || !isOwnVenue(m.exchange)) {
          w.toast(t('markets-alert-venue-unsupported'), 'info');
          return;
        }
        if (!crosshair) {
          w.toast(t('price-alert-key-no-price'), 'info');
          return;
        }
        openAlertAt(crosshair.price, chart);
      };
      offs.push(
        registerHideKey(w.keymap, () => {
          const v = visibilitiesRef.current.get(w.active.chart);
          if (v) runLastHide(v, false);
        }),
        registerTvKeys(w, {
          onSymbolSearch: requestSymbolSearch,
          onAddAlert: addAlertByKey,
        }),
        registerUnboundActions(w, {
          timeframes: NATIVE_TIMEFRAMES,
          onTimeframe: (tf) => changeIntervalRef.current(tf as ChartTimeframe),
        }),
        bindTemplateActions(w, w.i18n),
        watchStyleMenuRemovals(),
        w.keymap.register({
          id: VELA_KEY.help,
          keys: '?',
          label: msg(
            'workspace.keys.showShortcuts',
            'Show this shortcuts panel',
          ),
          category: msg('workspace.keys.category.help', 'Help'),
          run: () => {
            if (!shortcuts.openInSettings()) setShortcutsOpen(true);
          },
        }),
        shortcuts.attach(w.keymap, {
          i18n: w.i18n,
          refocus: () => w.root.focus({ preventScroll: true }),
        }),
      );
      offs.push(
        w.on('cell:created', ({ id }) => {
          const cell = w.cell(id);
          if (cell) attachCell(cell);
          setCellIds(w.cells().map((c) => c.id));
        }),
        w.on('cell:destroyed', ({ id }) => {
          detachCell(id);
          setCellIds(w.cells().map((c) => c.id));
        }),
        w.on('cell:active', () => readActive()),
        w.on('layout:changed', ({ layout }) => {
          const id = layout.replace(/^hoko-/, '');
          if (isChartGrid(id)) setGrid(id);
        }),
        installOptionKeyFix(w.keymap, w.root),
        installStrokeHeal(w.root),
        bindShortcutPrefs(w, () =>
          setHideShortcut(
            w.keymap.bindings().find((b) => b.id === HIDE_KEY_ID)?.display[0],
          ),
        ),
        attachCellControlTips(box),
        attachTouchDblclickGuard(box),
        attachTouchEditGuard(box),
        attachDpopTouchTips(box),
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
      setToolbarSlot(null);
      setCellIds([]);
      setActiveId(null);
      providersRef.current.clear();
      sessionProvidersRef.current.clear();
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

  // biome-ignore lint/correctness/useExhaustiveDependencies: cellIds is the "a window (re)appeared" signal; every window is set from wsRef
  useEffect(() => {
    for (const cell of wsRef.current?.cells() ?? [])
      cell.chart.drawings.setFavorites(knownDrawingTypes(drawingFavorites));
  }, [cellIds, drawingFavorites]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as above
  useEffect(() => {
    for (const cell of wsRef.current?.cells() ?? [])
      cell.chart.drawings.setToolTemplates(inVelaOrder(drawingTemplates));
  }, [cellIds, drawingTemplates]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as above
  useEffect(() => {
    for (const cell of wsRef.current?.cells() ?? [])
      cell.chart.indicatorPresets.set(indicatorPresets);
  }, [cellIds, indicatorPresets]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: as above
  useEffect(() => {
    for (const cell of wsRef.current?.cells() ?? [])
      stackIndicators(cell.chart, indicatorsAbove, NO_INTERNAL);
  }, [cellIds, indicatorsAbove]);

  useEffect(() => {
    for (const set of symbolWatermarkRef.current.values()) set(symbolWatermark);
  }, [symbolWatermark]);

  const zoneChoice = useDisplayTimeZoneChoice();
  useEffect(() => {
    void zoneChoice;
    wsRef.current?.setTimezone(displayTimeZone());
  }, [zoneChoice]);

  const showOnActive = async (exchange: MarketsExchange, symbol: string) => {
    const ws = wsRef.current;
    if (!ws) return;
    const cell = ws.active;
    const mode: SessionMode = cellModeOf(cell);
    await ensureTicks(exchange, [symbol]);
    if (wsRef.current !== ws) return;
    const own = providerOf(exchange);
    const hours =
      sessionProvidersRef.current.get(exchange)?.sessionOf(symbol) ?? null;
    const keep = mode !== 'none' && hours !== null && hasDistinctRth(hours);
    const next = `${keep ? sessionSource(own) : own}:${symbol}`;
    if (cell.symbol !== next) cell.setSymbol(next);
    setActive({ exchange, symbol });
  };

  const refocus = useCallback(() => {
    wsRef.current?.root.focus({ preventScroll: true });
  }, []);

  const changeInterval = (tf: ChartTimeframe) => {
    const ws = wsRef.current;
    if (!ws) return;
    switchInterval(ws.active.chart, tf, depthOfChart(ws.active.chart));
    setInterval_(tf);
  };
  changeIntervalRef.current = changeInterval;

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

  const activeCell = wsState && activeId ? wsState.cell(activeId) : undefined;
  const activeVisibility = activeCell
    ? visibilitiesRef.current.get(activeCell.chart)
    : undefined;
  const box = boxRef.current;

  return (
    <>
      <div
        ref={boxRef}
        {...{ [PLOT_GEOMETRY_ATTR]: '' }}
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
      {toolbarSlot && activeVisibility
        ? createPortal(
            <DrawingToolbarExtras
              key={activeId}
              visibility={activeVisibility}
              refocus={refocus}
              hideShortcut={hideShortcut}
              trading={false}
            />,
            toolbarSlot.el,
          )
        : null}
      {activeCell && favoritesBarOn ? (
        <DrawingFavoritesBar
          key={activeId}
          chart={activeCell.chart}
          favorites={drawingFavorites}
          pos={favoritesBarPos}
          onMove={setFavoritesBarPos}
          onReorder={(order) =>
            useUiStore.getState().setPerpDrawingFavorites(order)
          }
          collapsed={favoritesBarFolded}
          onCollapsedChange={setFavoritesBarFolded}
        />
      ) : null}
      {wsState && box ? <IndicatorCopyMenu ws={wsState} box={box} /> : null}
      {wsState && box
        ? cellIds.map((id) => {
            const cell = wsState.cell(id);
            return cell ? (
              <DrawingTemplateMenu
                key={id}
                chart={cell.chart}
                box={box}
                templates={drawingTemplates}
                i18n={wsState.i18n}
                keymap={wsState.keymap}
              />
            ) : null;
          })
        : null}
      {wsState && box ? (
        <DrawingContextMenu
          ws={wsState}
          box={box}
          templates={drawingTemplates}
          keymap={wsState.keymap}
          i18n={wsState.i18n}
          refocus={refocus}
        />
      ) : null}
      {wsState
        ? cellIds.map((id) => {
            const cell = wsState.cell(id);
            if (!cell) return null;
            const sym = cell.chart.market.symbol ?? '';
            const m = parseMarketsSymbol(sym);
            const hours =
              m && sessionProvidersRef.current.has(m.exchange)
                ? clockOfSymbol(sym)
                : null;
            if (!hours || !hasDistinctRth(hours)) return null;
            return (
              <ChartSessionMenu
                key={id}
                variant='corner'
                futures={hours.futures === true}
                value={cellModeOf(cell)}
                cellHost={cellHostOf(id)}
                onChange={(v) => {
                  const c = wsRef.current?.cell(id);
                  if (c) switchCellMode(c, v);
                  refocus();
                }}
              />
            );
          })
        : null}
      {wsState
        ? cellIds.map((id) => {
            const cell = wsState.cell(id);
            if (!cell) return null;
            const m = parseMarketsSymbol(cell.chart.market.symbol);
            const tick = m
              ? tickedRef.current.get(m.exchange)?.get(m.symbol)
              : undefined;
            return (
              <AxisPlusButton
                key={id}
                chartKey={id}
                geometryOf={(key) => plotGeometryIn(cellHostOf(key)())}
                orders={false}
                refPrice={() => undefined}
                tick={tick}
                touchSource={cell.chart.renderer}
                onPick={() => {}}
                onDrawHline={(price) => {
                  const c = wsRef.current?.cell(id)?.chart;
                  const time = c?.getVisibleRange()?.to;
                  if (!c || time === undefined || !(price > 0)) return;
                  c.drawings.add('hline', {
                    anchors: [
                      {
                        time,
                        price: Number(truncPriceToTick(price, tick) ?? price),
                      },
                    ],
                  });
                }}
                {...(m && isOwnVenue(m.exchange)
                  ? {
                      onAddAlert: (price: number) => {
                        const c = wsRef.current?.cell(id)?.chart;
                        if (c) openAlertRef.current(price, c);
                      },
                    }
                  : {})}
              />
            );
          })
        : null}
      {shortcutsOpen && wsState ? (
        <ShortcutsDialog
          keymap={wsState.keymap}
          i18n={wsState.i18n}
          onClose={() => {
            setShortcutsOpen(false);
            refocus();
          }}
        />
      ) : null}
      {indicatorCell ? (
        <IndicatorDialog
          cell={indicatorCell}
          onClose={() => setIndicatorCell(null)}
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
              <MarketsSymbolSearch
                active={active}
                ownVenues={OWN_VENUES}
                extraVenues={EXTRA_IDS}
                venueName={(v) => (isMarketsExchange(v) ? venueName(v) : v)}
                sourceOf={(ex) => velaProvidersRef.current.get(ex)}
                onPick={(ex, symbol) => {
                  if (isMarketsExchange(ex)) void showOnActive(ex, symbol);
                }}
                onClosed={refocus}
              />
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
      {endSlot
        ? createPortal(
            <>
              {isOwnVenue(active.exchange) ? (
                <ActionHint
                  text={t('markets-trade-hint', {
                    exchange: exchangeName(active.exchange),
                    symbol: marketsTicker(active.exchange, active.symbol),
                  })}
                >
                  <MarketsTradeButton
                    label={t('markets-trade')}
                    onClick={() => goTrade(active)}
                  />
                </ActionHint>
              ) : null}
              <ActionHint text={t('perp-chart-settings')}>
                <button
                  type='button'
                  aria-label={t('perp-chart-settings')}
                  onClick={() => setSettingsOpen('gear')}
                  className='ml-1 flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground'
                >
                  <Settings2 className='size-4' />
                </button>
              </ActionHint>
            </>,
            endSlot,
          )
        : null}
      {settingsOpen ? (
        <TradeSettingsDialog
          initialTab={settingsOpen === 'shortcuts' ? 'shortcuts' : 'chart'}
          chart={{
            sheet: false,
            visibility: activeVisibility,
            shortcuts,
            trading: false,
          }}
          onClose={() => {
            const from = settingsOpen;
            setSettingsOpen(null);
            if (from === 'shortcuts') shortcuts.refocus();
          }}
        />
      ) : null}
    </>
  );
}
