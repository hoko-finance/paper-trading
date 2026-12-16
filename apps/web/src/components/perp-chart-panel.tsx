import { hasDistinctRth } from '@hoko/market-hours';
import {
  type AssetClass,
  type CandlePriceType,
  candlePriceType,
  type ExchangeId,
  type Position,
  supportsCandlePriceType,
} from '@hoko/schemas';
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { Keyboard, Maximize2, Minimize2, Zap } from 'lucide-react';
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { toast } from 'react-toastify';
import { ActionHint } from '@/components/hint';
import { useScopedState } from '@/hooks/use-scoped-state';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { useActivityTriggerOrders } from '@/lib/activity';
import { PerpTvChart, TV_AVAILABLE } from '@/lib/chart-edition';
import {
  BREAKEVEN_KEY_PREFIX,
  ofTradeAccount,
  priceLevels,
  protectionLevels,
} from '@/lib/chart-overlays';
import { useChartColors } from '@/lib/chart-theme';
import { needsConfirmNow, useNeedsConfirm } from '@/lib/confirm-prefs';
import {
  LADDER_NEXT_KEY_PREFIX,
  ladderPreviewText,
} from '@/lib/ladder-preview';
import { LoadErrorLine, useReportLoadError } from '@/lib/load-errors';
import { multiCellOf } from '@/lib/perp-chart-width';
import {
  fmtSignedUsd,
  fmtSize,
  parsePerpSymbol,
  pnlRatio,
} from '@/lib/perp-format';
import { lossLegsBlockText, lossPickPlan } from '@/lib/perp-loss-sizing';
import { usePerpTrackPrices } from '@/lib/perp-market';
import {
  usePerpAccount,
  usePerpFills,
  usePerpInstrument,
  usePerpOpenOrders,
  usePerpPositions,
  usePerpReplayHistory,
  usePerpTakerFeeRate,
} from '@/lib/perp-orders';
import { alertEnvOf } from '@/lib/price-alerts/chart';
import { decimalsOf, fmtPrice } from '@/lib/price-format';
import { legCancellable } from '@/lib/protection-cancel';
import { useTradeAccountId } from '@/lib/trade-account';
import { useDraftRisk, useLossFill, useSlippagePct } from '@/lib/trade-prefs';
import { tradFiSessionOf } from '@/lib/trading-sessions';
import { truncFixed } from '@/lib/truncate';
import { hasFillHistory } from '@/lib/vela/chart-body-menu-host';
import { publishChartBridges } from '@/lib/vela/chart-bridges';
import type { ChartGrid } from '@/lib/vela/chart-grids';
import { type LayoutSync, layoutSyncOf } from '@/lib/vela/chart-layout-sync';
import { ChartSessionMenu } from '@/lib/vela/chart-session-menu';
import { ChartShortcuts } from '@/lib/vela/chart-shortcuts';
import { ChartVisibility } from '@/lib/vela/chart-visibility';
import { compactTagsOf, useTouchTablet } from '@/lib/vela/compact-tags';
import {
  draftMargin,
  exceedsMaxOpen,
  lossUnitDraftLegs,
  marginShortText,
  marginText,
  riskSizedQty,
} from '@/lib/vela/draft-risk';
import { withDraftLeg } from '@/lib/vela/draft-tpsl';
import { isInflightButton } from '@/lib/vela/inflight-tpsl';
import { isLayerLevel, levelLineDraws } from '@/lib/vela/level-lines';
import { snapPriceToTick, truncPriceToTick } from '@/lib/vela/order-lines';
import type {
  LineActionCallbacks,
  ReplayHistoryData,
} from '@/lib/vela/perp-vela-chart';
import {
  DRAFT_CONFIRM,
  DRAFT_DISCARD,
  draftPickLine,
  isDraftKey,
  type PickOrder,
  type PickSizeText,
  pickOrderText,
  pickRefusalLive,
} from '@/lib/vela/pick-orders';
import {
  chartPlanOrders,
  planOfLineKey,
  planOfTpslLineKey,
  planTpslSideOfButton,
} from '@/lib/vela/plan-lines';
import { positionDefaultProps } from '@/lib/vela/position-defaults';
import { positionOfEntryKey, REVERSE_BUTTON } from '@/lib/vela/position-lines';
import type { PositionOneClickRisk } from '@/lib/vela/position-one-click';
import {
  marketRefusal,
  onTickPrice,
  type PositionTool,
  positionOrderKinds,
  positionPickOrder,
  positionTpsl,
} from '@/lib/vela/position-order';
import type { PositionOrderEntry } from '@/lib/vela/position-order-menu';
import { chartZone } from '@/lib/vela/provider';
import { useQuickTradeForm } from '@/lib/vela/quick-trade-bridge';
import { QuickTradeOverlay } from '@/lib/vela/quick-trade-overlay';
import { useQuickTradePrefsStore } from '@/lib/vela/quick-trade-prefs';
import {
  pickPopoverShown,
  quickQtyOfBase,
  quickQtyText,
  usePickLossAmount,
  usePickLossUnit,
  usePickQuickQty,
  useQuickTradeQtyStore,
} from '@/lib/vela/quick-trade-qty';
import { useQuickTradeSizing } from '@/lib/vela/quick-trade-sizing';
import { ChartReplay } from '@/lib/vela/replay';
import { REPLAY_LEDGER_ENABLED } from '@/lib/vela/replay-history';
import {
  type TapMenuItem,
  tapMenuItems,
  tapMenuOpens,
} from '@/lib/vela/tap-menu';
import type { ChartTimeframe } from '@/lib/vela/timeframes';
import { positionHasLeg } from '@/lib/vela/tpsl-drag';
import { DRAG_SPLIT_BUTTON } from '@/lib/vela/tpsl-split-drag';
import {
  type PerpChartMode,
  usePerpCandlePriceType,
  usePerpChartLayers,
  usePerpChartMode,
  usePerpChartSession,
  usePerpChartSessionStore,
  usePerpChartStyle,
  usePerpDefaultTimeframe,
  useUiStore,
  withTradingHidden,
} from '@/stores/ui';
import { CandlePriceSelect } from './perp-candle-price-select';
import { useChartDraftSlCost } from './perp-chart-draft-sl-cost';
import { useChartDraftTpsl } from './perp-chart-draft-tpsl';
import { useChartInflightTpsl } from './perp-chart-inflight-tpsl';
import { ChartLayoutSelect } from './perp-chart-layout-select';
import { useChartPlanInfo, useChartPositionInfo } from './perp-chart-line-info';
import { type ChartPick, ChartPickOrder } from './perp-chart-pick-order';
import { useChartPlanOrders } from './perp-chart-plan-orders';
import { useChartPositionActions } from './perp-chart-position-actions';
import { ChartPositionMarket } from './perp-chart-position-market';
import {
  PerpChartSettings,
  useChartLayersSync,
  useChartLayout,
  useChartPrefsSync,
  useQuickTradePrefsSync,
} from './perp-chart-settings';
import { ChartTapMenu } from './perp-chart-tap-menu';
import { useChartTpslAmend } from './perp-chart-tpsl-amend';
import { useChartTpslCancel } from './perp-chart-tpsl-cancel';
import { useChartTpslDrag } from './perp-chart-tpsl-drag';
import { useChartTpslPnl } from './perp-chart-tpsl-pnl';
import { useChartTpslSplit } from './perp-chart-tpsl-split';
import { useChartTrading } from './perp-chart-trading';
import { TimeframePicker } from './perp-timeframe-picker';
import { PriceAlertPanelButton } from './price-alert-panel';
import { PlaybookButton, PlaybookSheetHost } from './trade-playbook';

const PerpVelaChart = lazy(() =>
  Promise.all([
    import('@/lib/vela/perp-vela-chart'),
    import('@/lib/vela/locale').then((m) => m.loadVelaLocale()),
  ]).then(([m]) => ({
    default: m.PerpVelaChart,
  })),
);

const NO_ORDER_LINES: never[] = [];
const NO_FILLS: never[] = [];
const NO_LEVELS: never[] = [];
const NO_PLANS: never[] = [];
const NO_ORDERS: never[] = [];
const NO_WHOS: ReadonlySet<string> = new Set();

function PositionCard({
  position,
  base,
  tick,
}: {
  position: Position;
  base: string;
  tick: string | undefined;
}) {
  const long = position.side === 'long';
  const pnl = Number(position.unrealizedPnlUsd ?? position.unrealizedPnl);
  const ratio = pnlRatio(position);
  return (
    <div className='flex min-w-0 items-center gap-3 overflow-hidden whitespace-nowrap text-[11px]'>
      <div className='flex shrink-0 items-center gap-2'>
        <span
          className={cn(
            'rounded px-1 py-0.25 font-semibold text-[10px]',
            long ? 'bg-up/15 text-up' : 'bg-down/15 text-down',
          )}
        >
          {long ? t('positions-long') : t('positions-short')}
        </span>
        <span className='font-mono'>
          {fmtSize(position.quantity)} {base}
        </span>
        {position.leverage ? (
          <span className='text-muted-foreground'>{position.leverage}x</span>
        ) : null}
      </div>
      <div className='flex items-center gap-3 font-mono text-[10px]'>
        <span className='text-muted-foreground'>
          {tNodes('perp-entry-v0', { v0: fmtPrice(position.entryPrice, tick) })}
        </span>
        {position.liquidationPrice ? (
          <span className='text-warning'>
            {tNodes('perp-liquidation-v0', {
              v0: fmtPrice(position.liquidationPrice, tick),
            })}
          </span>
        ) : null}
        <span className={pnl >= 0 ? 'text-up' : 'text-down'}>
          {fmtSignedUsd(pnl)}
          {ratio !== undefined
            ? ` (${ratio >= 0 ? '+' : '-'}${truncFixed(Math.abs(ratio * 100), 2)}%)`
            : ''}
        </span>
      </div>
    </div>
  );
}

export function fmtHistoryEdge(ts: number, timeframe: ChartTimeframe): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: chartZone(timeframe),
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(ts);
}

export function useChartOverlayData(
  exchange: ExchangeId | undefined,
  symbol: string,
  tick?: string,
) {
  const positionsQ = usePerpPositions(exchange);
  const ordersQ = usePerpOpenOrders(exchange);
  const fillsQ = usePerpFills(exchange, symbol);
  const triggersQ = useActivityTriggerOrders('perp');
  const feeRate = usePerpTakerFeeRate(exchange, symbol);
  const accountId = useTradeAccountId(exchange);
  const positions = useMemo(
    () =>
      ofTradeAccount(positionsQ.data?.positions ?? [], accountId).filter(
        (p) => p.ref.symbol === symbol,
      ),
    [positionsQ.data, accountId, symbol],
  );
  const position = positions[0];
  const openOrders = useMemo(
    () =>
      ofTradeAccount(ordersQ.data?.orders ?? [], accountId).filter(
        (o) => o.ref.symbol === symbol && o.price !== undefined,
      ),
    [ordersQ.data, accountId, symbol],
  );
  const fills = useMemo(() => fillsQ.data?.fills ?? [], [fillsQ.data]);
  const planOrders = useMemo(
    () =>
      chartPlanOrders(
        ofTradeAccount(triggersQ.data?.exchangeSide ?? [], accountId).filter(
          (o) => o.exchange === exchange,
        ),
        symbol,
      ),
    [triggersQ.data, exchange, accountId, symbol],
  );
  const levels = useMemo(
    () => priceLevels(positions, openOrders),
    [positions, openOrders],
  );
  const protection = useMemo(
    () =>
      protectionLevels(positions, {
        exchangeSide: triggersQ.data?.exchangeSide,
        platformSide: triggersQ.data?.platformSide,
        feeRate,
        tick,
      }),
    [positions, triggersQ.data, feeRate, tick],
  );
  return {
    feeRate,
    position,
    positions,
    positionsStale: positionsQ.isRefetchError,
    ordersStale: ordersQ.isRefetchError,
    openOrders,
    planOrders,
    fills,
    hasFills: hasFillHistory(fillsQ),
    levels,
    protection,
  };
}

interface PanelProps {
  exchange: ExchangeId | undefined;
  simulated: boolean | undefined;
  symbol: string;
  base: string;
  assetClass?: AssetClass;
  tick: string | undefined;
  expanded: boolean;
  onToggleExpanded: (auto?: boolean) => void;
  limitOrders?: boolean;
  variant?: 'sheet';
  rotated?: boolean;
  onMultiCellChange?: (multi: boolean) => void;
  toolbarLead?: React.ReactNode;
  demoWatermark?: boolean;
  tall?: { on: boolean; onToggle: () => void };
}

function PerpBasicChart({
  exchange,
  simulated,
  symbol,
  base,
  assetClass,
  tick,
  expanded,
  onToggleExpanded,
  timeframe,
  onTimeframeChange,
  modeSwitch,
  limitOrders = false,
  variant,
  rotated,
  onMultiCellChange,
  toolbarLead,
  demoWatermark,
  tall,
}: PanelProps & {
  timeframe: ChartTimeframe;
  onTimeframeChange: (v: ChartTimeframe) => void;
  modeSwitch: React.ReactNode;
}) {
  const colors = useChartColors();
  const priceStyle = usePerpChartStyle();
  const sheet = variant === 'sheet';
  const tradFiSession = tradFiSessionOf({ assetClass, base });
  const chartSession = usePerpChartSession();
  const setChartSession = useUiStore((s) => s.setPerpChartSession);
  const sessionMenu =
    sheet && !rotated && tradFiSession && hasDistinctRth(tradFiSession) ? (
      <ChartSessionMenu
        variant='toolbar'
        futures={tradFiSession.futures === true}
        value={chartSession}
        onChange={setChartSession}
      />
    ) : null;
  const touchTablet = useTouchTablet();
  const [mainNarrow, setMainNarrow] = useState(false);
  const compact = compactTagsOf({ sheet, touchTablet, mainNarrow });
  const setPriceStyle = useUiStore((s) => s.setPerpChartStyle);
  const storedPriceType = usePerpCandlePriceType();
  const setPriceType = useUiStore((s) => s.setPerpCandlePriceType);
  const priceOptions = useMemo(
    () =>
      exchange === undefined
        ? (['last'] as CandlePriceType[])
        : candlePriceType.options.filter((v) =>
            supportsCandlePriceType(exchange, v),
          ),
    [exchange],
  );
  const priceType = priceOptions.includes(storedPriceType)
    ? storedPriceType
    : 'last';
  const priceSelect =
    priceOptions.length > 1 && !(sheet && rotated) ? (
      <CandlePriceSelect
        value={priceType}
        options={priceOptions}
        onChange={setPriceType}
      />
    ) : null;
  const {
    feeRate,
    position,
    positions,
    positionsStale,
    ordersStale,
    fills,
    hasFills,
    levels,
    protection,
    openOrders,
    planOrders,
  } = useChartOverlayData(exchange, symbol, tick);
  const allLayers = usePerpChartLayers();
  const tradingHidden = usePerpChartSessionStore(
    (s) => !sheet && s.tradingHidden,
  );
  const layers = useMemo(
    () =>
      withTradingHidden(
        sheet && !allLayers.sheetLines
          ? { ...allLayers, positions: false, breakeven: false, tpsl: false }
          : allLayers,
        tradingHidden,
      ),
    [sheet, allLayers, tradingHidden],
  );
  const setLayer = useUiStore((s) => s.setPerpChartLayer);
  useChartLayersSync();
  useQuickTradePrefsSync();
  const quickTrade = useQuickTradePrefsStore((s) => s.prefs.enabled);
  const [replay] = useState(() => new ChartReplay());
  const replayLocked = useSyncExternalStore(
    replay.subscribe,
    () => !sheet && replay.tradingLocked(),
  );
  const replayFirst = useSyncExternalStore(replay.subscribe, () => {
    const s = replay.snapshot();
    return !sheet && s.active && s.main ? s.first : null;
  });
  const { fillsQ: replayFillsQ, lotsQ: replayLotsQ } = usePerpReplayHistory(
    exchange,
    symbol,
    replayFirst ?? undefined,
  );
  const replayHistory = useMemo((): ReplayHistoryData | undefined => {
    if (replayFirst === null) return undefined;
    const f = replayFillsQ.data;
    const l = replayLotsQ.data;
    const errors: string[] = [];
    if (layers.fills && (replayFillsQ.isError || f?.error)) {
      errors.push(t('perp-failed-load-fills'));
    }
    const ledger = layers.positions && REPLAY_LEDGER_ENABLED;
    if (ledger && (replayLotsQ.isError || l?.error)) {
      errors.push(t('perp-failed-load-replay-lots'));
    }
    return {
      fills: layers.fills && f && !f.error ? f.fills : undefined,
      fillsTruncated: f?.truncated ?? false,
      lots: ledger && l && !l.error ? l.lots : undefined,
      lotsTruncated: l?.truncated ?? false,
      ledgerStartTs: l?.ledgerStartTs,
      errors,
    };
  }, [
    replayFirst,
    replayFillsQ.data,
    replayFillsQ.isError,
    replayLotsQ.data,
    replayLotsQ.isError,
    layers.fills,
    layers.positions,
  ]);
  const quickTradeHere =
    quickTrade &&
    exchange !== undefined &&
    (!sheet || !expanded) &&
    !replayLocked;
  const quickMinimized = useQuickTradePrefsStore((s) => s.prefs.minimized);
  const pickShown = pickPopoverShown(quickTradeHere, {
    enabled: quickTrade,
    minimized: quickMinimized,
  });
  const tradeAccountId = useTradeAccountId(exchange);
  const pickScope = `${exchange}|${simulated}|${tradeAccountId ?? ''}|${symbol}`;
  const [chartPick, setChartPick] = useScopedState<ChartPick>(pickScope);
  const [draft, setDraft] = useScopedState<ChartPick>(pickScope);
  const [draftDrag, setDraftDrag] = useState<number>();
  const pickQty = usePickQuickQty(symbol, pickShown);
  const draftShown = draft?.popoverShown ?? pickShown;
  const draftPickQty = usePickQuickQty(symbol, draftShown);
  const draftSizing = useQuickTradeSizing({
    exchange,
    symbol,
    qty: draftPickQty,
    order:
      draft?.order.kind === 'limit'
        ? { kind: 'limit', price: Number(draft.price) }
        : draft
          ? { kind: 'stop', trigger: Number(draft.price) }
          : { kind: 'market' },
    minFallback: true,
    enabled: draft !== undefined && !draft.confirmed,
  });
  const draftQty = draft
    ? draftSizing.qtyFor(draft.order.side) || undefined
    : undefined;
  const draftTpsl = useChartDraftTpsl({
    draft,
    setDraft,
    dragPrice: draftDrag,
    tick,
    qty: draftQty,
    grid: draftSizing.inst
      ? {
          lotSize: draftSizing.lotSize,
          qtyDp: draftSizing.qtyDp,
          minSize: draftSizing.minSize,
        }
      : undefined,
    always: allLayers.entryButtons,
    compact,
    risk: {
      leverage:
        draft?.order.side === 'sell'
          ? draftSizing.leverage.short
          : draftSizing.leverage.long,
      marginMode: draftSizing.marginMode,
      maxQty: draft ? draftSizing.maxFor(draft.order.side) : 0,
      available: draftSizing.available,
      base: draftSizing.base,
      quote: draftSizing.quote,
      feeRate: draftSizing.lossFeeRate,
    },
  });
  const draftRiskPrefs = useDraftRisk();
  const lossFill = useLossFill();
  const perpAccount = usePerpAccount(exchange).data;
  const liveEquity =
    perpAccount && perpAccount.error === undefined && perpAccount.equityUsd
      ? Number(perpAccount.equityUsd)
      : undefined;
  const positionDefaults = positionDefaultProps(
    lossFill,
    draftRiskPrefs.lossAmount,
    liveEquity,
  );
  const { enabled: draftRiskOn, mode: draftRiskMode } = draftRiskPrefs;
  useEffect(() => {
    if (draftRiskOn && draftRiskMode === 'amount') return;
    setDraft((d) => {
      if (!d?.risk || d.confirmed || d.risk.lossUnit) return d;
      const { risk: _gone, ...rest } = d;
      return rest;
    });
  }, [draftRiskOn, draftRiskMode, setDraft]);
  const draftConfirm = useNeedsConfirm('chart-pick-line');
  useEffect(() => {
    if (!draftConfirm) setDraft((d) => (d?.confirmed ? d : undefined));
  }, [draftConfirm, setDraft]);
  useEffect(() => {
    if (replayLocked) setDraft((d) => (d?.confirmed ? d : undefined));
  }, [replayLocked, setDraft]);
  const quickForm = useQuickTradeForm();
  const liveLast = () =>
    quickForm?.exchange === exchange && quickForm?.symbol === symbol
      ? quickForm.lastPrice
      : undefined;
  const draftRiskQty = draftTpsl.riskQty;
  const draftAnchor = draft ? Number(draft.price) : 0;
  const draftSide = draft?.order.side;
  const draftLeverage =
    draftSide === 'sell'
      ? draftSizing.leverage.short
      : draftSizing.leverage.long;
  const formUnit =
    quickForm?.exchange === exchange && quickForm?.symbol === symbol
      ? quickForm.qtyUnit
      : undefined;
  const { contractMultiplier: draftMultiplier, lotSize: draftLot } =
    draftSizing;
  const draftLegBusy = draftTpsl.dragging || draftDrag !== undefined;
  useEffect(() => {
    if (draftLegBusy || !formUnit || !draftSide) return;
    const next = quickQtyOfBase(
      Number(draftRiskQty),
      formUnit,
      {
        price: draftAnchor,
        contractMultiplier: draftMultiplier,
        leverage: draftLeverage,
      },
      draftLot,
    );
    if (next?.kind !== 'input') return;
    const cur = useQuickTradeQtyStore.getState();
    if (
      cur.symbol === symbol &&
      cur.unit === formUnit &&
      cur.qty.kind === 'input' &&
      cur.qty.value === next.value
    )
      return;
    cur.set(symbol, next, formUnit);
  }, [
    draftLegBusy,
    formUnit,
    draftSide,
    draftRiskQty,
    draftAnchor,
    draftMultiplier,
    draftLeverage,
    draftLot,
    symbol,
  ]);
  const pickInst = usePerpInstrument(exchange, symbol).data;
  const slippagePct = useSlippagePct();
  const band = pickInst?.perp?.priceBand;
  const draftSlCost = useChartDraftSlCost({
    draft,
    qty:
      draftTpsl.riskQty !== undefined
        ? Number(draftTpsl.riskQty) || undefined
        : draftQty,
    exchange,
    feeRate,
    tick,
    slippagePct,
    band,
    busy: draftTpsl.dragging || draftDrag !== undefined,
  });
  const plainSizeText = quickQtyText(
    pickQty,
    quickForm?.qtyUnit ?? 'base',
    { base, quote: parsePerpSymbol(symbol).quote },
    pickInst?.minTradeSize,
  );
  const draftPlainText = quickQtyText(
    draftPickQty,
    quickForm?.qtyUnit ?? 'base',
    { base, quote: parsePerpSymbol(symbol).quote },
    pickInst?.minTradeSize,
  );
  const pickLoss = usePickLossAmount(symbol, pickShown);
  const pickLossUnit = usePickLossUnit(pickShown);
  const formHere =
    quickForm?.exchange === exchange && quickForm?.symbol === symbol
      ? quickForm
      : undefined;
  const positionOneClick: PositionOneClickRisk = {
    stopPct: draftRiskPrefs.costPct,
    rewardRisk: draftRiskPrefs.rewardRisk,
    leverage:
      formHere?.leverageSynced === true
        ? formHere.leverage
        : { long: 0, short: 0 },
  };
  const pickLot = Number(pickInst?.lotSize) > 0 ? Number(pickInst?.lotSize) : 0;
  const pickLotDp = decimalsOf(pickInst?.lotSize);
  const pickQuote = parsePerpSymbol(symbol).quote;
  const pickSizeText: PickSizeText =
    pickLoss === undefined
      ? plainSizeText
      : (order, price, limit) => {
          const lev =
            formHere?.leverage[order.side === 'buy' ? 'long' : 'short'];
          const plan = lossPickPlan({
            side: order.side,
            kind: order.kind,
            price,
            ...(limit !== undefined ? { limitPrice: limit } : {}),
            ...(formHere?.markPrice ? { markPrice: formHere.markPrice } : {}),
            loss: pickLoss,
            leverage: lev ?? 0,
            stopPct: draftRiskPrefs.costPct,
            rewardRisk: draftRiskPrefs.rewardRisk,
            lotSize: pickLot,
            qtyDp: pickLotDp,
            feeRate: draftSizing.lossFeeRate,
          });
          const amount = `${pickLoss} ${pickQuote}`;
          return plan && plan.quantity > 0
            ? t('perp-chart-pick-loss-size-v0-v1', {
                v0: `${fmtSize(plan.quantity)} ${base}`,
                v1: amount,
              })
            : t('perp-chart-pick-loss-v0', { v0: amount });
        };
  const lossDraftOf = (order: PickOrder, price: string): ChartPick => {
    const stamp = { popoverShown: pickShown };
    if (!pickLossUnit) return { order, price, ...stamp };
    const lev = formHere?.leverage[order.side === 'buy' ? 'long' : 'short'];
    const risk = {
      side: order.side,
      leverage: lev ?? 0,
      stopPct: draftRiskPrefs.costPct,
      rewardRisk: draftRiskPrefs.rewardRisk,
    };
    const legs = lossUnitDraftLegs({ ...risk, anchor: Number(price), tick });
    if (!legs) {
      const why = lossLegsBlockText(risk);
      if (why) toast.info(t('perp-chart-draft-loss-plain-v0', { v0: why }));
      return { order, price, ...stamp };
    }
    const fmt = (px: number) => px.toFixed(decimalsOf(tick));
    const tpsl = withDraftLeg(
      withDraftLeg(undefined, { leg: 'sl' }, fmt(legs.sl)),
      { leg: 'tp' },
      fmt(legs.tp),
    );
    return {
      order,
      price,
      ...stamp,
      ...(tpsl ? { tpsl } : {}),
      ...(pickLoss !== undefined
        ? { risk: { lossAmount: pickLoss, lossUnit: true } }
        : {}),
    };
  };
  const [positionMarket, setPositionMarket] =
    useScopedState<PositionTool>(pickScope);
  const positionSizeText = (
    tool: PositionTool,
    anchor: number | undefined,
  ): string => {
    const amount = `${Number(tool.lossAmount.toFixed(2))} ${pickQuote}`;
    const q =
      anchor !== undefined && pickLot > 0
        ? riskSizedQty({
            side: tool.side,
            lossAmount: tool.lossAmount,
            anchor,
            sl: tool.stop,
            grid: { lotSize: pickLot, qtyDp: pickLotDp },
            feeRate: draftSizing.lossFeeRate,
          })
        : '';
    return Number(q) > 0
      ? t('perp-chart-pick-loss-size-v0-v1', {
          v0: `${fmtSize(q)} ${base}`,
          v1: amount,
        })
      : t('perp-chart-pick-loss-v0', { v0: amount });
  };
  const positionOrder: PositionOrderEntry = {
    items: (tool, ref) =>
      positionOrderKinds(tool, ref, tick, slippagePct).map((kind) => {
        if (kind === 'market') {
          const label = t(
            tool.side === 'buy'
              ? 'perp-chart-position-order-buy-market'
              : 'perp-chart-position-order-sell-market',
          );
          return { kind, label: `${label} ${positionSizeText(tool, ref)}` };
        }
        const entry = onTickPrice(tool.entry, tick);
        return {
          kind,
          label: pickOrderText(
            positionPickOrder(tool, kind),
            entry,
            tick,
            positionSizeText(tool, entry),
            slippagePct,
            band,
          ),
        };
      }),
    pick: (tool, kind, touch, ref) => {
      if (kind === 'market') {
        const why = marketRefusal(tool, liveLast() ?? ref, slippagePct);
        if (why) {
          toast.info(why);
          return;
        }
        setPositionMarket(tool);
        return;
      }
      const order = positionPickOrder(tool, kind);
      const price = truncPriceToTick(tool.entry, tick);
      const tpsl = positionTpsl(tool, tick);
      if (!price || !tpsl) {
        toast.info(t('perp-chart-position-order-invalid'));
        return;
      }
      const why = pickRefusalLive(
        order,
        Number(price),
        { chart: ref, last: liveLast() },
        Number(tick) || 0,
      );
      if (why) {
        toast.info(why);
        return;
      }
      const pick: ChartPick = {
        order,
        price,
        popoverShown: pickShown,
        tpsl,
        risk: { lossAmount: tool.lossAmount, lossUnit: true },
        source: 'position',
      };
      if (!touch && needsConfirmNow('chart-pick-line')) {
        if (!chartPick) setDraft(pick);
        return;
      }
      setChartPick({ ...pick, touch });
    },
  };
  const trading = useChartTrading({
    exchange,
    feeRate,
    simulated,
    base,
    tick,
    openOrders,
    readOnly: sheet,
    compact,
    positions,
    alwaysButtons: layers.entryButtons,
    showTpsl: layers.tpsl,
    ordersStale,
  });
  const staticLevels = useMemo(
    () =>
      levels.filter((lv) =>
        lv.kind === 'order' || isLayerLevel(lv)
          ? false
          : lv.kind === 'breakeven'
            ? layers.breakeven
            : layers.positions,
      ),
    [levels, layers.breakeven, layers.positions],
  );
  const levelLines = useMemo(
    () =>
      levelLineDraws(
        [
          ...levels.filter((lv) =>
            lv.kind === 'breakeven' ? layers.breakeven : layers.positions,
          ),
          ...(layers.tpsl
            ? protection.filter(
                (lv) => lv.kind !== 'ladderNext' || layers.breakeven,
              )
            : NO_LEVELS),
        ],
        tick,
        base,
        { compact },
      ),
    [
      compact,
      levels,
      protection,
      layers.positions,
      layers.breakeven,
      layers.tpsl,
      tick,
      base,
    ],
  );
  const positionActions = useChartPositionActions({
    exchange,
    simulated,
    tick,
    positions,
    stale: positionsStale,
    readOnly: sheet,
    alwaysButtons: layers.entryButtons,
  });
  const tpslPnl = useChartTpslPnl(layers.tpsl ? protection : NO_LEVELS, tick);
  const ladderLineText = (key: string) => {
    const next = protection.find((l) => l.key === key)?.ladderNext;
    return next ? ladderPreviewText(next, tick) : undefined;
  };
  const positionInfo = useChartPositionInfo({
    positions,
    protection,
    tick,
    base,
  });
  const tpslCancel = useChartTpslCancel({
    exchange,
    tick,
    positions,
    protection: layers.tpsl ? protection : NO_LEVELS,
    stale: positionsStale,
    readOnly: sheet,
  });
  const tracks = usePerpTrackPrices({ exchange, simulated, symbol });
  const trackPositions = useMemo(
    () =>
      positions.map((p) => ({
        ...p,
        ...(tracks.last > 0 ? { lastPrice: String(tracks.last) } : {}),
        ...(tracks.index > 0 ? { indexPrice: String(tracks.index) } : {}),
      })),
    [positions, tracks.last, tracks.index],
  );
  const tpslDrag = useChartTpslDrag({
    exchange,
    feeRate,
    tick,
    positions: trackPositions,
    protection,
    stale: positionsStale,
    readOnly: sheet,
    always: layers.entryButtons,
  });
  const splitBusyRef = useRef<ReadonlySet<string>>(NO_WHOS);
  const tpslAmend = useChartTpslAmend({
    exchange,
    symbol,
    tick,
    positions: trackPositions,
    protection: layers.tpsl ? protection : NO_LEVELS,
    stale: positionsStale,
    readOnly: sheet,
    othersBusy: (who) => splitBusyRef.current.has(who),
  });
  const tpslSplit = useChartTpslSplit({
    exchange,
    symbol,
    tick,
    positions: trackPositions,
    protection: layers.tpsl ? protection : NO_LEVELS,
    stale: positionsStale,
    readOnly: sheet,
    always: layers.entryButtons,
    othersBusy: tpslAmend.busyWhos,
  });
  splitBusyRef.current = tpslSplit.busyWhos;
  const plans = useChartPlanOrders({
    exchange,
    base,
    tick,
    plans: layers.orders ? planOrders : NO_PLANS,
    readOnly: sheet,
    compact,
    showTpsl: layers.tpsl,
    alwaysButtons: layers.entryButtons,
  });
  const inflight = useChartInflightTpsl({
    exchange,
    symbol,
    tick,
    openOrders: layers.tpsl ? openOrders : NO_ORDERS,
    plans: layers.orders ? planOrders : NO_PLANS,
    positions,
    readOnly: sheet,
    ordersStale,
    always: layers.entryButtons,
  });
  const inflightLine = inflight.lineActions;
  const planInfo = useChartPlanInfo({
    plans: layers.orders ? planOrders : NO_PLANS,
    positions,
    exchange,
    feeRate,
    tick,
    base,
  });
  const [tapKey, setTapKey] = useState<string | null>(null);
  const lineActions: LineActionCallbacks = {
    ...positionActions.lineActions,
    buttonDrag: {
      can: (key, id) =>
        isInflightButton(id)
          ? inflightLine.buttonDrag.can(key, id)
          : id === DRAG_SPLIT_BUTTON
            ? tpslSplit.lineActions.buttonDrag?.can(key, id) === true
            : planTpslSideOfButton(id)
              ? plans.buttonDrag.can(key, id)
              : isDraftKey(key)
                ? draftTpsl.buttonDrag.can(key, id)
                : tpslDrag.lineActions.buttonDrag?.can(key, id) === true,
      move: (key, id, price, perPx) =>
        isInflightButton(id)
          ? inflightLine.buttonDrag.move(key, id, price, perPx)
          : id === DRAG_SPLIT_BUTTON
            ? tpslSplit.lineActions.buttonDrag?.move(key, id, price, perPx)
            : planTpslSideOfButton(id)
              ? plans.buttonDrag.move(key, id, price)
              : isDraftKey(key)
                ? draftTpsl.buttonDrag.move(key, id, price, perPx)
                : tpslDrag.lineActions.buttonDrag?.move(key, id, price),
      end: (key, id, price, perPx) =>
        isInflightButton(id)
          ? inflightLine.buttonDrag.end(key, id, price, perPx)
          : id === DRAG_SPLIT_BUTTON
            ? tpslSplit.lineActions.buttonDrag?.end(key, id, price, perPx)
            : planTpslSideOfButton(id)
              ? plans.buttonDrag.end(key, id, price)
              : isDraftKey(key)
                ? draftTpsl.buttonDrag.end(key, id, price, perPx)
                : tpslDrag.lineActions.buttonDrag?.end(key, id, price),
      cancel: (key, id) =>
        isInflightButton(id)
          ? inflightLine.buttonDrag.cancel()
          : id === DRAG_SPLIT_BUTTON
            ? tpslSplit.lineActions.buttonDrag?.cancel?.(key, id)
            : planTpslSideOfButton(id)
              ? plans.buttonDrag.cancel(key, id)
              : isDraftKey(key)
                ? draftTpsl.buttonDrag.cancel(key, id)
                : tpslDrag.lineActions.buttonDrag?.cancel?.(key, id),
    },
    buttonTitle: (key, id) =>
      isInflightButton(id)
        ? inflightLine.buttonTitle(key, id)
        : id === DRAG_SPLIT_BUTTON
          ? tpslSplit.lineActions.buttonTitle?.(key, id)
          : planTpslSideOfButton(id)
            ? plans.buttonTitle(key, id)
            : isDraftKey(key)
              ? draftTpsl.buttonTitle(id)
              : tpslDrag.lineActions.buttonTitle?.(key, id),
    buttonHover: (key, id) => {
      draftTpsl.buttonHover(
        key,
        key !== undefined && isDraftKey(key) ? id : undefined,
      );
      tpslDrag.lineActions.buttonHover?.(key, id);
      tpslSplit.lineActions.buttonHover?.(key, id);
      plans.buttonHover(key, id);
      inflightLine.buttonHover(key, id);
    },
    drag: {
      start: (key) => {
        if (inflightLine.owns(key)) inflightLine.drag.start(key);
        else if (planOfLineKey(key) !== undefined) plans.drag.start(key);
        else if (planOfTpslLineKey(key) !== undefined) plans.legDrag.start(key);
        else if (!isDraftKey(key)) tpslAmend.drag.start(key);
        else if (draftTpsl.drag.start(key)) return;
        else if (draft && !draft.confirmed) setDraftDrag(Number(draft.price));
      },
      move: (key, raw, perPx) => {
        if (inflightLine.owns(key)) {
          inflightLine.drag.move(key, raw, perPx);
          return;
        }
        if (planOfLineKey(key) !== undefined) {
          plans.drag.move(key, raw);
          return;
        }
        if (planOfTpslLineKey(key) !== undefined) {
          plans.legDrag.move(key, raw);
          return;
        }
        if (!isDraftKey(key)) {
          tpslAmend.drag.move(key, raw, perPx);
          return;
        }
        if (draftTpsl.drag.move(key, raw, perPx)) return;
        const px = snapPriceToTick(raw, tick);
        if (px !== undefined && draft && !draft.confirmed) setDraftDrag(px);
      },
      end: (key, raw, ref, perPx) => {
        if (inflightLine.owns(key)) {
          inflightLine.drag.end(key, raw, perPx);
          return;
        }
        if (planOfLineKey(key) !== undefined) {
          plans.drag.end(key, raw, ref);
          return;
        }
        if (planOfTpslLineKey(key) !== undefined) {
          plans.legDrag.end(key, raw);
          return;
        }
        if (!isDraftKey(key)) {
          tpslAmend.drag.end(key, raw, perPx);
          return;
        }
        if (draftTpsl.drag.end(key, raw, perPx)) return;
        setDraftDrag(undefined);
        if (!draft || draft.confirmed) return;
        const px = Number.isFinite(raw)
          ? snapPriceToTick(raw, tick)
          : undefined;
        const price = px === undefined ? undefined : truncPriceToTick(px, tick);
        if (!price || price === draft.price) return;
        const why = pickRefusalLive(
          draft.order,
          Number(price),
          { chart: ref, last: liveLast() },
          Number(tick) || 0,
        );
        if (why) toast.info(why);
        else if (draftTpsl.priceRefused(draft, price)) return;
        else setDraft(draftTpsl.withPrice(draft, price));
      },
    },
    lineTitle: (key: string) =>
      key.startsWith(BREAKEVEN_KEY_PREFIX)
        ? t('perp-chart-break-even-exchange-tip')
        : key.startsWith(LADDER_NEXT_KEY_PREFIX)
          ? ladderLineText(key)
          : inflightLine.owns(key)
            ? inflightLine.lineTitle(key)
            : planOfTpslLineKey(key) !== undefined ||
                planOfLineKey(key) !== undefined
              ? plans.lineTitle(key)
              : tpslAmend.lineTitle(key),
    ...(sheet
      ? {}
      : {
          openEditor: {
            can: (key: string) =>
              planOfLineKey(key) !== undefined
                ? plans.amend.can(key) && !inflightLine.busy(key)
                : planOfTpslLineKey(key) !== undefined
                  ? plans.amendTpsl.can(key)
                  : tpslAmend.openEditor.can(key),
            open: (key: string) => {
              if (planOfLineKey(key) !== undefined) plans.amend.open(key);
              else if (planOfTpslLineKey(key) !== undefined)
                plans.amendTpsl.open(key);
              else tpslAmend.openEditor.open(key);
            },
          },
        }),
    close: (key) => {
      if (inflightLine.owns(key)) {
        inflightLine.close(key);
        return;
      }
      if (draftTpsl.close(key) || tpslCancel.close(key) || plans.close(key))
        return;
      positionActions.lineActions.close(key);
    },
    button: (key, id, ref) => {
      if (!isDraftKey(key)) {
        positionActions.lineActions.button(key, id, ref);
        return;
      }
      if (!draft || draft.confirmed) return;
      if (id === DRAFT_DISCARD) setDraft(undefined);
      else if (id === DRAFT_CONFIRM) {
        const why = pickRefusalLive(
          draft.order,
          Number(draft.price),
          { chart: ref, last: liveLast() },
          Number(tick) || 0,
        );
        if (why) {
          toast.info(why);
          return;
        }
        if (draftTpsl.confirmBlock) {
          toast.error(draftTpsl.confirmBlock);
          return;
        }
        const confirmed = { ...draft, confirmed: true };
        setDraft(confirmed);
        setChartPick(confirmed);
      }
    },
    hover: (key, anchor) => {
      draftTpsl.hover(key);
      positionActions.lineActions.hover(key, anchor);
      tpslDrag.lineActions.hover(key, anchor);
      tpslSplit.lineActions.hover(key, anchor);
      tpslPnl.hover(key, anchor);
      draftSlCost.hover(key, anchor);
      plans.hover(key);
      inflightLine.hover(key);
    },
    labelHover: (key, anchor, ref) => {
      const plan = key !== undefined && planOfLineKey(key) !== undefined;
      positionInfo.labelHover(plan ? undefined : key, anchor, ref);
      planInfo.labelHover(plan ? key : undefined, anchor, ref);
    },
    tap: (key) => setTapKey(key),
  };
  const draftSendQty =
    draftTpsl.riskQty !== undefined ? Number(draftTpsl.riskQty) : draftQty;
  const draftQuote = draftSizing.quote;
  const draftBase = draftSizing.base;
  const draftMax = draft ? draftSizing.maxFor(draft.order.side) : 0;
  const draftAvailable = draftSizing.available;
  const draftLine = useMemo(() => {
    if (!draft) return undefined;
    const px = draftDrag ?? Number(draft.price);
    const margin = draftMargin(draftSendQty, px, draftLeverage);
    const marginNote =
      draftSendQty !== undefined && exceedsMaxOpen(draftSendQty, draftMax)
        ? marginShortText({
            margin,
            available: draftAvailable,
            maxQty: draftMax,
            names: { base: draftBase, quote: draftQuote },
          })
        : margin === undefined
          ? ''
          : marginText(margin, draftQuote);
    return draftPickLine(
      draft.order,
      px,
      `${pickOrderText(
        draft.order,
        px,
        tick,
        draftTpsl.sizeText ?? draftPlainText,
        slippagePct,
        band,
      )}${marginNote ? `  ${marginNote}` : ''}`,
      draft.confirmed === true
        ? 'placing'
        : draftDrag !== undefined
          ? 'dragging'
          : 'idle',
      draftTpsl.buttons,
      draftTpsl.zone,
    );
  }, [
    draft,
    draftDrag,
    tick,
    draftPlainText,
    draftTpsl.sizeText,
    slippagePct,
    band,
    draftTpsl.buttons,
    draftTpsl.zone,
    draftSendQty,
    draftLeverage,
    draftQuote,
    draftBase,
    draftMax,
    draftAvailable,
  ]);
  const { decorate } = positionActions;
  const { decorate: decorateTpsl } = tpslCancel;
  const { decorate: decorateDrag } = tpslDrag;
  const { decorate: decorateAmend } = tpslAmend;
  const { decorate: decorateSplit } = tpslSplit;
  const { decorate: decorateInflight } = inflight;
  const layerLines = useMemo(
    () => [
      ...decorateSplit(
        decorateDrag(decorateAmend(decorateTpsl(decorate(levelLines)))),
      ),
      ...decorateInflight([
        ...(layers.orders ? trading.orderLines : NO_ORDER_LINES),
        ...plans.lines,
      ]),
      ...(draftLine ? [draftLine] : []),
      ...draftTpsl.lines,
    ],
    [
      draftLine,
      draftTpsl.lines,
      decorate,
      decorateTpsl,
      decorateDrag,
      decorateAmend,
      decorateSplit,
      levelLines,
      layers.orders,
      trading.orderLines,
      plans.lines,
      decorateInflight,
    ],
  );
  const tapLine = tapKey ? layerLines.find((l) => l.key === tapKey) : undefined;
  const tapLevel = tapKey
    ? protection.find((l) => l.key === tapKey)
    : undefined;
  const tapWho = tapKey ? positionOfEntryKey(tapKey) : undefined;
  const tapItems = tapLine
    ? tapMenuItems(tapLine.kind, {
        phase: tapLine.phase,
        stale: positionsStale,
        cancellable:
          exchange !== undefined &&
          tapLevel?.leg !== undefined &&
          legCancellable(tapLevel.leg, exchange),
        ...(tapWho
          ? {
              hasLeg: {
                tp: positionHasLeg(protection, tapWho, 'tp'),
                sl: positionHasLeg(protection, tapWho, 'sl'),
              },
            }
          : {}),
        splittable:
          tapLine.kind === 'tp' && tapKey
            ? tpslSplit.tapSplit.can(tapKey)
            : false,
        editable:
          (tapLine.kind === 'tp' || tapLine.kind === 'sl') && tapKey
            ? planOfTpslLineKey(tapKey) !== undefined
              ? plans.amendTpsl.can(tapKey)
              : tpslAmend.tapEdit.can(tapKey)
            : false,
      })
    : [];
  useEffect(() => {
    if (tapKey && !tapLine) setTapKey(null);
  }, [tapKey, tapLine]);
  const pickTap = (item: TapMenuItem) => {
    const key = tapKey;
    setTapKey(null);
    if (!key) return;
    const who = positionOfEntryKey(key);
    if (item === 'close-all') positionActions.lineActions.close(key);
    else if (item === 'reverse')
      positionActions.lineActions.button(key, REVERSE_BUTTON);
    else if ((item === 'add-tp' || item === 'add-sl') && who)
      tpslDrag.openEditor(who, item === 'add-tp' ? 'tp' : 'sl');
    else if (item === 'split-tp') tpslSplit.tapSplit.open(key);
    else if (item === 'edit-tpsl' && planOfTpslLineKey(key) !== undefined)
      plans.amendTpsl.open(key);
    else if (item === 'edit-tpsl') tpslAmend.tapEdit.open(key);
    else if (item === 'cancel-tpsl') tpslCancel.close(key);
    else if (item === 'amend-plan') plans.amend.open(key);
    else if (item === 'cancel-plan') plans.close(key);
  };
  const tapInfo =
    tapKey && tapLine?.kind === 'entry'
      ? positionInfo.rowsFor(tapKey)
      : tapKey && tapLine?.kind === 'plan'
        ? planInfo.rowsFor(tapKey)
        : tapLine?.kind === 'breakeven'
          ? t('perp-chart-break-even-exchange-tip')
          : tapKey && tapLine?.kind === 'ladderNext'
            ? ladderLineText(tapKey)
            : undefined;
  const tapMenu =
    tapLine &&
    tapMenuOpens(
      tapItems,
      tapLevel?.est !== undefined || tapInfo !== undefined,
    ) ? (
      <ChartTapMenu
        title={
          tapLine.phase === 'idle'
            ? (tapLine.menuLabel ?? tapLine.label)
            : tapLine.label
        }
        items={tapItems}
        level={tapLevel}
        info={tapInfo}
        tick={tick}
        onPick={pickTap}
        onClose={() => setTapKey(null)}
      />
    ) : null;
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>(
    'loading',
  );
  const [reloadKey, setReloadKey] = useState(0);
  const [visibility] = useState(() => new ChartVisibility());
  const [shortcuts] = useState(() => new ChartShortcuts());
  useEffect(
    () => publishChartBridges({ visibility, shortcuts }),
    [visibility, shortcuts],
  );
  const retry = useCallback(() => setReloadKey((k) => k + 1), []);
  useReportLoadError('perps-candles', t('perp-chart'), {
    isError: status === 'error',
    refetch: retry,
  });
  const [historyEdge, setHistoryEdge] = useState<number | null>(null);
  const [layoutDoc, setLayoutDoc] = useChartLayout(sheet);
  const [grid, setGrid] = useState<ChartGrid>(() => layoutDoc.layout);
  const [layoutSync, setLayoutSync] = useState<LayoutSync>(() =>
    layoutSyncOf(layoutDoc),
  );
  const saved = layoutSyncOf(layoutDoc);
  const savedCrosshair = saved.crosshair;
  const savedDateRange = saved.dateRange;
  useEffect(() => {
    setLayoutSync((cur) =>
      cur.crosshair === savedCrosshair && cur.dateRange === savedDateRange
        ? cur
        : { crosshair: savedCrosshair, dateRange: savedDateRange },
    );
  }, [savedCrosshair, savedDateRange]);
  const autoExpanded = useRef(false);
  const changeGrid = (next: ChartGrid) => {
    setGrid(next);
    if (sheet) return;
    if (next !== '1') {
      if (!expanded) {
        autoExpanded.current = true;
        onToggleExpanded(true);
      }
    } else if (autoExpanded.current) {
      autoExpanded.current = false;
      if (expanded) onToggleExpanded(true);
    }
  };
  const toggleExpandedByHand = () => {
    autoExpanded.current = false;
    onToggleExpanded();
  };
  const savedGrid = layoutDoc.layout;
  const restoredGrid = useRef<ChartGrid>('1');
  const multiCell = multiCellOf(grid, sheet);
  useEffect(() => {
    onMultiCellChange?.(multiCell);
  }, [multiCell, onMultiCellChange]);
  useEffect(() => () => onMultiCellChange?.(false), [onMultiCellChange]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: changeGrid is recreated each render; only a new saved grid matters
  useEffect(() => {
    if (restoredGrid.current === savedGrid) return;
    restoredGrid.current = savedGrid;
    if (savedGrid !== grid || (savedGrid !== '1' && !expanded)) {
      changeGrid(savedGrid);
    }
  }, [savedGrid]);
  const renderPicker = (
    value: ChartTimeframe,
    onChange: (tf: ChartTimeframe) => void,
  ) => (
    <TimeframePicker
      value={value}
      onChange={onChange}
      dropdown={!(sheet && rotated)}
    />
  );
  const alertBell = (
    <PriceAlertPanelButton
      sheet={sheet}
      current={
        exchange !== undefined && simulated !== undefined
          ? { exchange, env: alertEnvOf(simulated), symbol }
          : undefined
      }
      tick={tick}
      timeframe={timeframe}
    />
  );
  return (
    <div
      className={cn(
        'hoko-no-touch-select flex h-full flex-col overflow-hidden bg-card',
        !sheet && 'rounded-lg border border-input',
      )}
    >
      <div className='flex items-center gap-2 border-border border-b px-3 py-1.5'>
        {sheet ? renderPicker(timeframe, onTimeframeChange) : null}
        {sheet ? priceSelect : null}
        {sessionMenu}

        {sheet ? null : toolbarLead}
        {position && !sheet ? (
          <PositionCard position={position} base={base} tick={tick} />
        ) : null}

        {sheet ? (
          expanded ? (
            rotated ? null : (
              <div className='ml-auto flex shrink-0 items-center gap-3 text-muted-foreground'>
                {alertBell}
                <PerpChartSettings
                  sheet
                  visibility={visibility}
                  shortcuts={shortcuts}
                />
              </div>
            )
          ) : (
            <div className='ml-auto flex shrink-0 items-center gap-3 text-muted-foreground'>
              <PlaybookButton size={14} />
              {quickTradeHere ? <QuickTradeToggleButton size={14} /> : null}
              {alertBell}
              <PerpChartSettings
                sheet
                visibility={visibility}
                shortcuts={shortcuts}
              />
              <ExpandButton
                expanded={expanded}
                onToggle={() => onToggleExpanded()}
              />
            </div>
          )
        ) : (
          <div className='ml-auto flex shrink-0 items-center gap-3 text-[10px] text-faint'>
            <PlaybookButton size={12} />
            <Tooltip>
              <TooltipTrigger asChild>
                <button
                  type='button'
                  aria-label={t('perp-keyboard-shortcuts')}
                  className='tap-area hover:text-foreground'
                  onClick={() => shortcuts.open()}
                >
                  <Keyboard size={12} />
                </button>
              </TooltipTrigger>
              <TooltipContent side='left'>
                {t('perp-keyboard-shortcuts')}
              </TooltipContent>
            </Tooltip>
            {quickTradeHere ? <QuickTradeToggleButton size={12} /> : null}
            {alertBell}
            <PerpChartSettings visibility={visibility} shortcuts={shortcuts} />
            <ChartLayoutSelect
              value={grid}
              onChange={changeGrid}
              sync={layoutSync}
              onSyncChange={setLayoutSync}
            />
            <ExpandButton expanded={expanded} onToggle={toggleExpandedByHand} />
            {priceSelect}
            {modeSwitch}
          </div>
        )}
      </div>

      {sheet ? <PlaybookSheetHost /> : null}

      <div className={cn('relative flex-1', !sheet && 'min-h-70')}>
        {exchange !== undefined && simulated !== undefined ? (
          <Suspense fallback={null}>
            <PerpVelaChart
              key={reloadKey}
              positionDefaults={positionDefaults}
              positionOneClick={positionOneClick}
              exchange={exchange}
              simulated={simulated}
              priceType={priceType}
              symbol={symbol}
              tick={tick}
              tradFiSession={tradFiSession}
              session={chartSession}
              onSessionChange={setChartSession}
              timeframe={timeframe}
              onTimeframeChange={onTimeframeChange}
              priceStyle={priceStyle}
              onPriceStyleChange={setPriceStyle}
              fills={layers.fills ? fills : NO_FILLS}
              hasFills={hasFills}
              levels={staticLevels}
              highLow={layers.highLow}
              visibility={visibility}
              shortcuts={shortcuts}
              replay={replay}
              replayHistory={replayHistory}
              symbolWatermark={layers.symbolWatermark}
              onSymbolWatermarkChange={(on) => setLayer('symbolWatermark', on)}
              bidAskLabels={layers.bidAskLabels}
              bidAskLines={layers.bidAskLines}
              onBidAskChange={(shown) => {
                setLayer('bidAskLabels', shown.labels);
                setLayer('bidAskLines', shown.lines);
              }}
              demoWatermark={demoWatermark}
              paperWatermark={layers.paperWatermark}
              colors={colors}
              onStatus={setStatus}
              onNeedsReload={retry}
              onHistoryEdge={setHistoryEdge}
              {...(sheet
                ? {}
                : {
                    topbarStart: renderPicker,
                    onMainNarrowChange: setMainNarrow,
                    layout: grid,
                    layoutDoc,
                    onLayoutDocChange: setLayoutDoc,
                    layoutSync,
                  })}
              orderLines={layerLines}
              compactTags={compact}
              orderDrag={inflight.wrapOrderDrag(trading.orderDrag)}
              lineActions={lineActions}
              {...(sheet
                ? {
                    touchLayout: true,
                    rotatedFrame: rotated === true,
                    touchBarHidden: expanded,
                    ...(tall && !expanded
                      ? {
                          axisCorner: {
                            tall: tall.on,
                            onToggle: tall.onToggle,
                          },
                        }
                      : {}),
                  }
                : {})}
              {...(limitOrders && exchange !== undefined
                ? {
                    pickSizeText,
                    ...(band ? { pickPriceBand: band } : {}),
                    positionOrder,
                    onPickPrice: (
                      order: PickOrder,
                      raw: number,
                      touch: boolean,
                      ref: number | undefined,
                    ) => {
                      const price = truncPriceToTick(raw, tick);
                      if (!price) return;
                      const why = pickRefusalLive(
                        order,
                        Number(price),
                        { chart: ref, last: liveLast() },
                        Number(tick) || 0,
                      );
                      if (why) {
                        toast.info(why);
                        return;
                      }
                      if (!touch && needsConfirmNow('chart-pick-line')) {
                        if (!chartPick) setDraft(lossDraftOf(order, price));
                        return;
                      }
                      setChartPick({
                        order,
                        price,
                        touch,
                        popoverShown: pickShown,
                      });
                    },
                  }
                : {})}
            />
          </Suspense>
        ) : null}
        {!sheet && quickTradeHere ? (
          <QuickTradeOverlay exchange={exchange} symbol={symbol} />
        ) : null}
        {chartPick && exchange !== undefined ? (
          <ChartPickOrder
            key={`${chartPick.order.side}-${chartPick.order.kind}-${chartPick.price}`}
            exchange={exchange}
            symbol={symbol}
            pick={chartPick}
            priceType={priceType}
            popoverShown={pickShown}
            onClose={() => {
              const done = chartPick;
              setChartPick((cur) => (cur === done ? undefined : cur));
              setDraft((cur) => (cur === done ? undefined : cur));
            }}
          />
        ) : null}
        {positionMarket && exchange !== undefined ? (
          <ChartPositionMarket
            exchange={exchange}
            symbol={symbol}
            tool={positionMarket}
            onClose={() => setPositionMarket(undefined)}
          />
        ) : null}
        {status === 'error' ? (
          <div className='absolute inset-0 z-10 flex items-center justify-center bg-card/80 px-4 text-center'>
            <LoadErrorLine
              label={t('perp-chart-unavailable-right-now')}
              onRetry={retry}
            />
          </div>
        ) : status === 'loading' ? (
          <div className='pointer-events-none absolute inset-0 z-10 flex items-center justify-center text-muted-foreground text-xs'>
            {t('perp-loading-chart')}
          </div>
        ) : historyEdge !== null ? (
          <div className='pointer-events-none absolute bottom-8 left-1/2 z-10 -translate-x-1/2 whitespace-nowrap rounded bg-card/90 px-2 py-0.5 text-[10px] text-muted-foreground'>
            {t('perp-chart-history-starts-v0', {
              v0: fmtHistoryEdge(historyEdge, timeframe),
            })}
          </div>
        ) : null}
      </div>
      {sheet && quickTradeHere ? (
        <QuickTradeOverlay exchange={exchange} symbol={symbol} docked />
      ) : null}
      {trading.dialogs}
      {positionActions.dialogs}
      {tpslPnl.popover}
      {draftSlCost.popover}
      {tpslCancel.dialogs}
      {tpslDrag.dialogs}
      {plans.dialogs}
      {inflight.dialogs}
      {tpslAmend.dialogs}
      {tpslSplit.dialogs}
      {tapMenu}
      {positionInfo.card}
      {planInfo.card}
    </div>
  );
}

export function TvChartFallback() {
  return (
    <div className='relative min-h-70 flex-1'>
      <div className='pointer-events-none absolute inset-0 flex items-center justify-center text-muted-foreground text-xs'>
        {t('perp-loading-chart')}
      </div>
    </div>
  );
}

function QuickTradeToggleButton({ size }: { size: number }) {
  const minimized = useQuickTradePrefsStore((s) => s.prefs.minimized);
  const setMinimized = useQuickTradePrefsStore((s) => s.setMinimized);
  const label = minimized ? t('perp-quick-expand') : t('perp-quick-collapse');
  return (
    <ActionHint text={label}>
      <button
        type='button'
        onClick={() => setMinimized(!minimized)}
        aria-label={label}
        aria-pressed={!minimized}
        className={cn(
          'tap-area hover:text-foreground',
          !minimized && 'text-primary',
        )}
      >
        <Zap size={size} />
      </button>
    </ActionHint>
  );
}

function ExpandButton({
  expanded,
  onToggle,
}: {
  expanded: boolean;
  onToggle: () => void;
}) {
  const label = expanded
    ? t('perp-restore-layout-esc')
    : t('perp-expand-chart');
  return (
    <ActionHint text={label}>
      <button
        type='button'
        onClick={onToggle}
        aria-label={label}
        className='tap-area hover:text-foreground'
      >
        {expanded ? <Minimize2 size={12} /> : <Maximize2 size={12} />}
      </button>
    </ActionHint>
  );
}

function ChartModeSwitch({
  mode,
  onChange,
}: {
  mode: PerpChartMode;
  onChange: (m: PerpChartMode) => void;
}) {
  const items: { value: PerpChartMode; label: string }[] = [
    { value: 'basic', label: t('perp-basic-chart') },
    { value: 'tv', label: 'TradingView' },
  ];
  return (
    <fieldset
      aria-label={t('perp-chart-style')}
      className='flex shrink-0 items-center gap-0.5 rounded border border-border p-0.5'
    >
      {items.map((it) => (
        <button
          key={it.value}
          type='button'
          aria-pressed={mode === it.value}
          onClick={() => onChange(it.value)}
          className={cn(
            'rounded px-1.5 py-0.25 text-[10px]',
            mode === it.value
              ? 'bg-secondary font-semibold text-foreground'
              : 'text-muted-foreground hover:text-foreground',
          )}
        >
          {it.label}
        </button>
      ))}
    </fieldset>
  );
}

function useDefaultTimeframe(): [ChartTimeframe, (tf: ChartTimeframe) => void] {
  const fallback = usePerpDefaultTimeframe();
  const [timeframe, setTimeframe] = useState<ChartTimeframe>(fallback);
  const touched = useRef(false);
  const current = useRef(timeframe);
  current.current = timeframe;
  useEffect(() => {
    if (!touched.current) setTimeframe(fallback);
  }, [fallback]);
  const change = useCallback((tf: ChartTimeframe) => {
    if (tf === current.current) return;
    touched.current = true;
    setTimeframe(tf);
  }, []);
  return [timeframe, change];
}

export function PerpChartPanel(props: PanelProps) {
  useChartPrefsSync();
  const mode = usePerpChartMode();
  const setMode = useUiStore((s) => s.setPerpChartMode);
  const [timeframe, setTimeframe] = useDefaultTimeframe();
  const { symbolWatermark, paperWatermark } = usePerpChartLayers();
  const setLayer = useUiStore((s) => s.setPerpChartLayer);
  const modeSwitch = TV_AVAILABLE ? (
    <ChartModeSwitch mode={mode} onChange={setMode} />
  ) : null;
  const { exchange, simulated } = props;
  const overlay = useChartOverlayData(
    mode === 'tv' && props.variant !== 'sheet' ? exchange : undefined,
    props.symbol,
    props.tick,
  );

  if (mode === 'tv' && PerpTvChart && props.variant !== 'sheet') {
    return (
      <div className='flex h-full flex-col overflow-hidden rounded-lg border border-input bg-card'>
        <div className='flex items-center gap-2 border-border border-b px-3 py-1.5'>
          {props.toolbarLead}
          {overlay.position ? (
            <PositionCard
              position={overlay.position}
              base={props.base}
              tick={props.tick}
            />
          ) : null}
          <div className='ml-auto flex shrink-0 items-center gap-3 text-[10px] text-faint'>
            <PlaybookButton size={12} />
            {modeSwitch}
          </div>
        </div>
        {exchange !== undefined && simulated !== undefined ? (
          <Suspense fallback={<TvChartFallback />}>
            <PerpTvChart
              exchange={exchange}
              simulated={simulated}
              symbol={props.symbol}
              tick={props.tick}
              interval={timeframe}
              onIntervalChange={setTimeframe}
              onFallback={() => setMode('basic')}
              expanded={props.expanded}
              onToggleExpanded={props.onToggleExpanded}
              fills={overlay.fills}
              levels={overlay.levels}
              protection={overlay.protection}
              orders={overlay.openOrders}
              planOrders={overlay.planOrders}
              base={props.base}
              symbolWatermark={symbolWatermark}
              paperWatermark={paperWatermark}
              onSymbolWatermarkChange={(on) => setLayer('symbolWatermark', on)}
            />
          </Suspense>
        ) : (
          <div className='flex min-h-70 flex-1 items-center justify-center text-muted-foreground text-xs'>
            {t('perp-loading-chart')}
          </div>
        )}
      </div>
    );
  }
  return (
    <PerpBasicChart
      {...props}
      timeframe={timeframe}
      onTimeframeChange={setTimeframe}
      modeSwitch={modeSwitch}
    />
  );
}
