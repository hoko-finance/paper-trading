import {
  type CandlePriceType,
  type ChartInterval,
  chartInterval,
  type OptionCandlePriceType,
  type OptionUnderlying,
} from '@hoko/schemas';
import { useMemo } from 'react';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { TV_AVAILABLE } from '@/lib/chart-edition';
import { DEFAULT_PAGE_SIZE, isPageSize } from '@/lib/page-size';
import {
  resolveSessionMode,
  type SessionMode,
  type StoredSession,
  storedSessionOf,
} from '@/lib/vela/chart-session';
import {
  type DrawingTemplates,
  resolveDrawingTemplates,
  sameDrawingTemplates,
} from '@/lib/vela/drawing-templates';
import {
  type IndicatorPresets,
  resolveIndicatorPresets,
  sameIndicatorPresets,
} from '@/lib/vela/indicator-presets';
import type {
  SessionShadeKey,
  SessionShades,
} from '@/lib/vela/session-shading';
import {
  resolveShortcutOverrides,
  type ShortcutOverrides,
  sameShortcutOverrides,
} from '@/lib/vela/shortcut-overrides';
import {
  approxTimeframeMs,
  type ChartTimeframe,
  NATIVE_TIMEFRAMES,
  timeframeSpec,
} from '@/lib/vela/timeframes';

interface UiState {
  theme: 'dark' | 'light';
  asset: OptionUnderlying;
  pageSize: number;
  perpChartMode: PerpChartMode;
  perpPinnedTimeframes: ChartTimeframe[];
  perpChartStyle: string;
  perpDefaultTimeframe: ChartTimeframe;
  perpCandlePriceType: CandlePriceType;
  perpChartSession: SessionMode;
  perpChartLayers: Partial<PerpChartLayers>;
  perpDrawingFavorites: string[];
  perpIndicatorFavorites: string[];
  perpShortcutOverrides: ShortcutOverrides;
  perpDrawingTemplates: DrawingTemplates;
  perpIndicatorPresets: IndicatorPresets;
  perpTpSplitPct: TpSplitPct;
  perpDrawingFavoritesBarPos: { x: number; y: number } | null;
  perpDrawingFavoritesBarPosTouch: { x: number; y: number } | null;
  perpDrawingFavoritesBarShown: boolean;
  perpDrawingFavoritesBarCollapsed: boolean;
  perpDrawingFavoritesBarCollapsedTouch: boolean;
  perpRemoveLockedDrawings: boolean;
  perpSessionShades: SessionShades;
  setPerpSessionShade: (key: SessionShadeKey, color: string) => void;
  perpIndicatorsAboveCandles: boolean;
  perpHideOption: PerpHideOption;
  topBarHidden: boolean;
  optionBookTab: 'book' | 'chart';
  optionMode: 'novice' | 'pro';
  setOptionMode: (m: UiState['optionMode']) => void;
  optionChartTimeframe: ChartInterval;
  optionCandlePriceType: OptionCandlePriceType;
  optionPinnedTimeframes: ChartInterval[];
  setTheme: (t: UiState['theme']) => void;
  setAsset: (a: UiState['asset']) => void;
  setPageSize: (n: number) => void;
  setPerpChartMode: (m: PerpChartMode) => void;
  togglePinnedTimeframe: (tf: ChartTimeframe, on?: boolean) => void;
  setPerpChartStyle: (style: string) => void;
  setPerpDefaultTimeframe: (tf: ChartTimeframe) => void;
  setPerpCandlePriceType: (v: CandlePriceType) => void;
  setPerpChartSession: (v: SessionMode) => void;
  setPerpChartLayer: (layer: keyof PerpChartLayers, on: boolean) => void;
  setPerpDrawingFavorites: (types: readonly string[]) => void;
  togglePerpIndicatorFavorite: (type: string, on?: boolean) => void;
  setPerpShortcutOverrides: (overrides: ShortcutOverrides) => void;
  setPerpDrawingTemplates: (templates: unknown) => void;
  setPerpIndicatorPresets: (presets: unknown) => void;
  setPerpTpSplitPct: (pct: TpSplitPct) => void;
  setPerpDrawingFavoritesBarPos: (
    pos: UiState['perpDrawingFavoritesBarPos'],
  ) => void;
  setPerpDrawingFavoritesBarPosTouch: (
    pos: UiState['perpDrawingFavoritesBarPosTouch'],
  ) => void;
  setPerpDrawingFavoritesBarShown: (shown: boolean) => void;
  setPerpDrawingFavoritesBarCollapsed: (collapsed: boolean) => void;
  setPerpDrawingFavoritesBarCollapsedTouch: (collapsed: boolean) => void;
  setTopBarHidden: (hidden: boolean) => void;
  setPerpRemoveLockedDrawings: (on: boolean) => void;
  setPerpIndicatorsAboveCandles: (on: boolean) => void;
  setPerpHideOption: (option: PerpHideOption) => void;
  setOptionBookTab: (tab: UiState['optionBookTab']) => void;
  setOptionChartTimeframe: (tf: ChartInterval) => void;
  setOptionCandlePriceType: (v: OptionCandlePriceType) => void;
  setOptionPinnedTimeframes: (tfs: ChartInterval[]) => void;
}

export interface PerpChartLayers {
  orders: boolean;
  positions: boolean;
  breakeven: boolean;
  tpsl: boolean;
  fills: boolean;
  highLow: boolean;
  symbolWatermark: boolean;
  paperWatermark: boolean;
  entryButtons: boolean;
  sheetLines: boolean;
  bidAskLabels: boolean;
  bidAskLines: boolean;
}

export const DEFAULT_PERP_CHART_LAYERS: PerpChartLayers = {
  orders: true,
  positions: true,
  breakeven: true,
  tpsl: true,
  fills: true,
  highLow: true,
  symbolWatermark: true,
  paperWatermark: true,
  entryButtons: false,
  sheetLines: true,
  bidAskLabels: false,
  bidAskLines: false,
};

export const DEFAULT_PERP_TIMEFRAME: ChartTimeframe = '15m';

export type PerpChartMode = 'basic' | 'tv';

export const DEFAULT_OPTION_PINNED_TIMEFRAMES = [
  '15m',
  '1H',
  '4H',
  '1D',
] as const satisfies readonly ChartInterval[];

export const TP_SPLIT_PCTS = [25, 33, 50, 75] as const;
export type TpSplitPct = (typeof TP_SPLIT_PCTS)[number];
export const DEFAULT_TP_SPLIT_PCT: TpSplitPct = 50;

export function resolveTpSplitPct(stored: unknown): TpSplitPct {
  return TP_SPLIT_PCTS.find((p) => p === stored) ?? DEFAULT_TP_SPLIT_PCT;
}

export const PERP_HIDE_OPTIONS = [
  'drawings',
  'indicators',
  'trading',
  'all',
] as const;
export type PerpHideOption = (typeof PERP_HIDE_OPTIONS)[number];
export const DEFAULT_PERP_HIDE_OPTION: PerpHideOption = 'drawings';

export function resolvePerpHideOption(stored: unknown): PerpHideOption {
  return (
    PERP_HIDE_OPTIONS.find((o) => o === stored) ?? DEFAULT_PERP_HIDE_OPTION
  );
}

export const useUiStore = create<UiState>()(
  persist(
    (set) => ({
      theme: 'dark',
      asset: 'BTC',
      pageSize: DEFAULT_PAGE_SIZE,
      perpChartMode: 'basic',
      perpPinnedTimeframes: [...NATIVE_TIMEFRAMES],
      perpChartStyle: 'candles',
      perpDefaultTimeframe: DEFAULT_PERP_TIMEFRAME,
      perpCandlePriceType: 'last',
      perpChartSession: 'none',
      perpChartLayers: {},
      perpDrawingFavorites: [],
      perpIndicatorFavorites: [],
      perpShortcutOverrides: {},
      perpDrawingTemplates: {},
      perpIndicatorPresets: {},
      perpTpSplitPct: DEFAULT_TP_SPLIT_PCT,
      perpDrawingFavoritesBarPos: null,
      perpDrawingFavoritesBarPosTouch: null,
      perpDrawingFavoritesBarShown: true,
      perpDrawingFavoritesBarCollapsed: false,
      perpDrawingFavoritesBarCollapsedTouch: false,
      topBarHidden: false,
      perpRemoveLockedDrawings: false,
      perpSessionShades: {},
      perpIndicatorsAboveCandles: false,
      perpHideOption: DEFAULT_PERP_HIDE_OPTION,
      optionBookTab: 'book',
      optionMode: 'novice',
      optionChartTimeframe: '1H',
      optionCandlePriceType: 'mark',
      optionPinnedTimeframes: [...DEFAULT_OPTION_PINNED_TIMEFRAMES],
      setTheme: (theme) => set({ theme }),
      setAsset: (asset) => set({ asset }),
      setPageSize: (pageSize) => set({ pageSize }),
      setPerpChartMode: (perpChartMode) => set({ perpChartMode }),
      togglePinnedTimeframe: (tf, on) =>
        set((st) => {
          const cur = resolvePinnedTimeframes(st.perpPinnedTimeframes);
          const has = cur.includes(tf);
          const want = on ?? !has;
          if (want === has) return {};
          return {
            perpPinnedTimeframes: want
              ? resolvePinnedTimeframes([...cur, tf])
              : cur.filter((x) => x !== tf),
          };
        }),
      setPerpChartStyle: (perpChartStyle) => set({ perpChartStyle }),
      setPerpDefaultTimeframe: (tf) =>
        set({ perpDefaultTimeframe: resolvePerpDefaultTimeframe(tf) }),
      setPerpCandlePriceType: (v) =>
        set({ perpCandlePriceType: resolveCandlePriceType(v) }),
      setPerpChartSession: (v) =>
        set({ perpChartSession: resolveSessionMode(storedSessionOf(v)) }),
      setPerpChartLayer: (layer, on) =>
        set((st) => ({
          perpChartLayers: {
            ...resolvePerpChartLayers(st.perpChartLayers),
            [layer]: on,
          },
        })),
      setPerpDrawingFavorites: (types) =>
        set({ perpDrawingFavorites: resolveDrawingFavorites(types) }),
      togglePerpIndicatorFavorite: (type, on) =>
        set((st) => {
          const cur = resolveIndicatorFavorites(st.perpIndicatorFavorites);
          const has = cur.includes(type);
          const want = on ?? !has;
          if (want === has || !type) return {};
          return {
            perpIndicatorFavorites: want
              ? [...cur, type]
              : cur.filter((v) => v !== type),
          };
        }),
      setPerpShortcutOverrides: (overrides) =>
        set((st) => {
          const next = resolveShortcutOverrides(overrides);
          const cur = resolveShortcutOverrides(st.perpShortcutOverrides);
          return sameShortcutOverrides(cur, next)
            ? {}
            : { perpShortcutOverrides: next };
        }),
      setPerpDrawingTemplates: (templates) =>
        set((s) => {
          const next = resolveDrawingTemplates(templates);
          return sameDrawingTemplates(next, s.perpDrawingTemplates)
            ? s
            : { perpDrawingTemplates: next };
        }),
      setPerpIndicatorPresets: (presets) =>
        set((s) => {
          const next = resolveIndicatorPresets(presets);
          return sameIndicatorPresets(next, s.perpIndicatorPresets)
            ? s
            : { perpIndicatorPresets: next };
        }),
      setPerpTpSplitPct: (pct) =>
        set({ perpTpSplitPct: resolveTpSplitPct(pct) }),
      setPerpDrawingFavoritesBarPos: (perpDrawingFavoritesBarPos) =>
        set({ perpDrawingFavoritesBarPos }),
      setPerpDrawingFavoritesBarPosTouch: (perpDrawingFavoritesBarPosTouch) =>
        set({ perpDrawingFavoritesBarPosTouch }),
      setPerpDrawingFavoritesBarShown: (perpDrawingFavoritesBarShown) =>
        set({ perpDrawingFavoritesBarShown }),
      setPerpDrawingFavoritesBarCollapsed: (perpDrawingFavoritesBarCollapsed) =>
        set({ perpDrawingFavoritesBarCollapsed }),
      setPerpDrawingFavoritesBarCollapsedTouch: (
        perpDrawingFavoritesBarCollapsedTouch,
      ) => set({ perpDrawingFavoritesBarCollapsedTouch }),
      setTopBarHidden: (topBarHidden) => set({ topBarHidden }),
      setPerpRemoveLockedDrawings: (perpRemoveLockedDrawings) =>
        set({ perpRemoveLockedDrawings }),
      setPerpSessionShade: (key, color) =>
        set((s) => ({
          perpSessionShades: { ...s.perpSessionShades, [key]: color },
        })),
      setPerpIndicatorsAboveCandles: (perpIndicatorsAboveCandles) =>
        set({ perpIndicatorsAboveCandles }),
      setPerpHideOption: (option) =>
        set({ perpHideOption: resolvePerpHideOption(option) }),
      setOptionBookTab: (optionBookTab) => set({ optionBookTab }),
      setOptionMode: (optionMode) => set({ optionMode }),
      setOptionChartTimeframe: (optionChartTimeframe) =>
        set({ optionChartTimeframe }),
      setOptionCandlePriceType: (optionCandlePriceType) =>
        set({ optionCandlePriceType }),
      setOptionPinnedTimeframes: (optionPinnedTimeframes) =>
        set({ optionPinnedTimeframes }),
    }),
    { name: 'hoko-ui' },
  ),
);

export function usePageSize(): number {
  const n = useUiStore((s) => s.pageSize);
  return isPageSize(n) ? n : DEFAULT_PAGE_SIZE;
}

export function usePerpChartMode(): PerpChartMode {
  const m = useUiStore((s) => s.perpChartMode);
  return resolvePerpChartMode(m, TV_AVAILABLE);
}

export function resolvePerpChartMode(
  stored: unknown,
  tvAvailable: boolean,
): PerpChartMode {
  return tvAvailable && stored === 'tv' ? 'tv' : 'basic';
}

export function resolvePinnedTimeframes(stored: unknown): ChartTimeframe[] {
  if (!Array.isArray(stored)) return [...NATIVE_TIMEFRAMES];
  const specs = new Map<string, number>();
  for (const v of stored) {
    if (typeof v !== 'string') continue;
    const spec = timeframeSpec(v);
    if (spec) specs.set(spec.tf, approxTimeframeMs(spec));
  }
  return [...specs.entries()].sort((a, b) => a[1] - b[1]).map(([tf]) => tf);
}

export function resolveOptionPinnedTimeframes(
  stored: unknown,
): ChartInterval[] {
  const picked = Array.isArray(stored)
    ? chartInterval.options.filter((tf) => stored.includes(tf))
    : [];
  return picked.length ? picked : [...DEFAULT_OPTION_PINNED_TIMEFRAMES];
}

export function useOptionsNavPath(): string {
  return useUiStore((s) => s.optionMode) === 'pro'
    ? '/options/pro'
    : '/options';
}

export function useOptionPinnedTimeframes(): ChartInterval[] {
  const stored = useUiStore((s) => s.optionPinnedTimeframes);
  return useMemo(() => resolveOptionPinnedTimeframes(stored), [stored]);
}

export function usePinnedTimeframes(): ChartTimeframe[] {
  const stored = useUiStore((s) => s.perpPinnedTimeframes);
  return useMemo(() => resolvePinnedTimeframes(stored), [stored]);
}

export const PRICE_STYLES: ReadonlySet<string> = new Set([
  'candles',
  'bars',
  'line',
  'linemarkers',
  'stepline',
  'area',
  'baseline',
  'columns',
  'heikinashi',
]);
export function resolvePerpChartStyle(stored: unknown): string {
  return typeof stored === 'string' && PRICE_STYLES.has(stored)
    ? stored
    : 'candles';
}

export function usePerpChartStyle(): string {
  return resolvePerpChartStyle(useUiStore((s) => s.perpChartStyle));
}

export function resolvePerpDefaultTimeframe(stored: unknown): ChartTimeframe {
  return typeof stored === 'string' && timeframeSpec(stored)
    ? stored
    : DEFAULT_PERP_TIMEFRAME;
}

export function usePerpDefaultTimeframe(): ChartTimeframe {
  return resolvePerpDefaultTimeframe(useUiStore((s) => s.perpDefaultTimeframe));
}

export function resolveCandlePriceType(stored: unknown): CandlePriceType {
  return stored === 'mark' || stored === 'index' ? stored : 'last';
}

export function usePerpCandlePriceType(): CandlePriceType {
  return resolveCandlePriceType(useUiStore((s) => s.perpCandlePriceType));
}

export function usePerpChartSession(): SessionMode {
  return resolveSessionMode(
    storedSessionOf(useUiStore((s) => s.perpChartSession)),
  );
}

export function resolveDrawingFavorites(stored: unknown): string[] {
  if (!Array.isArray(stored)) return [];
  return [...new Set(stored.filter((v) => typeof v === 'string' && v))];
}

export function usePerpDrawingFavorites(): string[] {
  const stored = useUiStore((s) => s.perpDrawingFavorites);
  return useMemo(() => resolveDrawingFavorites(stored), [stored]);
}

export function resolveIndicatorFavorites(stored: unknown): string[] {
  return resolveDrawingFavorites(stored);
}

export function usePerpIndicatorFavorites(): string[] {
  const stored = useUiStore((s) => s.perpIndicatorFavorites);
  return useMemo(() => resolveIndicatorFavorites(stored), [stored]);
}

export function usePerpShortcutOverrides(): ShortcutOverrides {
  const stored = useUiStore((s) => s.perpShortcutOverrides);
  return useMemo(() => resolveShortcutOverrides(stored), [stored]);
}

export function usePerpTpSplitPct(): TpSplitPct {
  return resolveTpSplitPct(useUiStore((s) => s.perpTpSplitPct));
}

export interface PerpChartPrefs {
  defaultTimeframe: ChartTimeframe;
  chartStyle: string;
  pinnedTimeframes: ChartTimeframe[];
  candlePriceType: CandlePriceType;
  chartSession: StoredSession;
  drawingFavorites: string[];
  indicatorFavorites: string[];
  shortcutOverrides: ShortcutOverrides;
  drawingTemplates: DrawingTemplates;
  indicatorPresets: IndicatorPresets;
  tpSplitPct: TpSplitPct;
}

export function resolvePerpChartPrefs(stored: unknown): PerpChartPrefs {
  const o =
    stored && typeof stored === 'object'
      ? (stored as Record<string, unknown>)
      : {};
  return {
    defaultTimeframe: resolvePerpDefaultTimeframe(o.defaultTimeframe),
    chartStyle: resolvePerpChartStyle(o.chartStyle),
    pinnedTimeframes: resolvePinnedTimeframes(o.pinnedTimeframes),
    candlePriceType: resolveCandlePriceType(o.candlePriceType),
    chartSession: storedSessionOf(resolveSessionMode(o.chartSession)),
    drawingFavorites: resolveDrawingFavorites(o.drawingFavorites),
    indicatorFavorites: resolveIndicatorFavorites(o.indicatorFavorites),
    shortcutOverrides: resolveShortcutOverrides(o.shortcutOverrides),
    drawingTemplates: resolveDrawingTemplates(o.drawingTemplates),
    indicatorPresets: resolveIndicatorPresets(o.indicatorPresets),
    tpSplitPct: resolveTpSplitPct(o.tpSplitPct),
  };
}

export function perpChartPrefsOf(
  st: Pick<
    UiState,
    | 'perpDefaultTimeframe'
    | 'perpChartStyle'
    | 'perpPinnedTimeframes'
    | 'perpCandlePriceType'
    | 'perpChartSession'
    | 'perpDrawingFavorites'
    | 'perpIndicatorFavorites'
    | 'perpShortcutOverrides'
    | 'perpDrawingTemplates'
    | 'perpIndicatorPresets'
    | 'perpTpSplitPct'
  >,
): PerpChartPrefs {
  return resolvePerpChartPrefs({
    defaultTimeframe: st.perpDefaultTimeframe,
    chartStyle: st.perpChartStyle,
    pinnedTimeframes: st.perpPinnedTimeframes,
    candlePriceType: st.perpCandlePriceType,
    chartSession: storedSessionOf(st.perpChartSession),
    drawingFavorites: st.perpDrawingFavorites,
    indicatorFavorites: st.perpIndicatorFavorites,
    shortcutOverrides: st.perpShortcutOverrides,
    drawingTemplates: st.perpDrawingTemplates,
    indicatorPresets: st.perpIndicatorPresets,
    tpSplitPct: st.perpTpSplitPct,
  });
}

export const DEFAULT_PERP_CHART_PREFS: PerpChartPrefs =
  resolvePerpChartPrefs(undefined);

export function resolvePerpChartLayers(stored: unknown): PerpChartLayers {
  const out = { ...DEFAULT_PERP_CHART_LAYERS };
  if (!stored || typeof stored !== 'object') return out;
  for (const k of Object.keys(out) as (keyof PerpChartLayers)[]) {
    const v = (stored as Record<string, unknown>)[k];
    if (typeof v === 'boolean') out[k] = v;
  }
  return out;
}

export function usePerpChartLayers(): PerpChartLayers {
  const stored = useUiStore((s) => s.perpChartLayers);
  return useMemo(() => resolvePerpChartLayers(stored), [stored]);
}

export const TRADING_LAYERS = [
  'orders',
  'positions',
  'breakeven',
  'tpsl',
  'fills',
] as const satisfies readonly (keyof PerpChartLayers)[];

export function withTradingHidden(
  layers: PerpChartLayers,
  hidden: boolean,
): PerpChartLayers {
  if (!hidden) return layers;
  const out = { ...layers };
  for (const k of TRADING_LAYERS) out[k] = false;
  return out;
}

export const usePerpChartSessionStore = create<{
  tradingHidden: boolean;
  setTradingHidden: (hidden: boolean) => void;
}>()((set) => ({
  tradingHidden: false,
  setTradingHidden: (tradingHidden) => set({ tradingHidden }),
}));
