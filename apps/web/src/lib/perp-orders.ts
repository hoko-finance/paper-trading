import type {
  AccountModeBlocker,
  AdjustPerpMarginRequest,
  AmendPerpOrderRequest,
  AmendPerpOrderTpslRequest,
  AmendPerpPlanOrderRequest,
  AmendPerpPlanOrderTpslRequest,
  AmendPerpPositionTpslRequest,
  CancelPerpOrderRequest,
  CancelPerpPlanOrderRequest,
  CancelPerpPositionTpslRequest,
  ChasePerpOrderRequest,
  ChasePerpOrderResult,
  ClosePerpPositionRequest,
  ExchangeId,
  FillAttribution,
  PerpInflightProtectionSetReceipt,
  PerpInflightProtectionSetRequestInput,
  PerpMarginMode,
  PerpMaxOpenInfo,
  PerpMaxOpenRequest,
  PerpOrderRequest,
  PerpOrderResult,
  PerpPanelPosition,
  PerpPlanOrder,
  PerpPlanOrderRequest,
  PerpPlanOrderResult,
  PerpPlanTriggerSource,
  PerpProtectionSetReceipt,
  PerpProtectionSetRequestInput,
  PerpReverseResult,
  PerpRulesLowerReason,
  PerpTpslLeg,
  ReversePerpPositionRequest,
  SetPerpLeverageRequest,
  SwitchPerpAccountModeRequest,
  TpslTemplate,
} from '@hoko/schemas';
import { canAmendPlanAttachedTpsl, perpTpslCarrier } from '@hoko/schemas';
import {
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'react-toastify';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { t } from '@/i18n';
import {
  type ActivityFill,
  type ActivityOrder,
  invalidateActivity,
  useActivityFills,
  useActivityOpenOrders,
  useActivityOrderHistory,
  useActivityTriggerOrders,
} from '@/lib/activity';
import {
  invalidateActivityData,
  syncActivityAfterMutation,
} from '@/lib/activity-sync';
import { api, queryInit, requestTraceId } from '@/lib/api';
import {
  useExchangeAccounts,
  useExchangeSimulated,
} from '@/lib/exchange-accounts';
import {
  ackShowsFill,
  playFillSound,
  reverseShowsFill,
} from '@/lib/fill-sound';
import { snapToStep } from '@/lib/grid';
import { maxOpenAtPrice } from '@/lib/perp-max-open';
import { positionsBeat, positionsPoll } from '@/lib/perp-positions-poll';
import { decimalsOf } from '@/lib/price-format';
import {
  patchExchangeTpslCache,
  patchPlanOrderCache,
  type TpslLegCachePatch,
} from '@/lib/tpsl-cache-patch';
import { perpTemplateShape } from '@/lib/tpsl-templates';
import { type AccountScoped, useTradeAccountId } from '@/lib/trade-account';
import {
  pickTradeAccountId,
  useTradeAccountStore,
} from '@/lib/trade-account-store';
import { REPLAY_LEDGER_ENABLED } from '@/lib/vela/replay-history';

export const PERP_TRADE_EXCHANGES: ExchangeId[] = ['okx', 'bitget'];

interface PerpExchangeChoice {
  chosen: ExchangeId | null;
  setChosen: (e: ExchangeId | null) => void;
}

const usePerpExchangeStore = create<PerpExchangeChoice>()(
  persist(
    (set) => ({
      chosen: null,
      setChosen: (chosen) => set({ chosen }),
    }),
    { name: 'hoko-perp-exchange' },
  ),
);

export function usePerpExchange(): ExchangeId | undefined {
  const { data, isPending } = useExchangeAccounts();
  const chosen = usePerpExchangeStore((s) => s.chosen);
  if (isPending) return undefined;
  if (chosen && PERP_TRADE_EXCHANGES.includes(chosen)) return chosen;
  const bound = (data ?? []).find(
    (a) => a.status === 'active' && PERP_TRADE_EXCHANGES.includes(a.exchange),
  );
  return bound?.exchange ?? PERP_TRADE_EXCHANGES[0];
}

export function usePerpExchangeChoice(): (e: ExchangeId) => void {
  const setChosen = usePerpExchangeStore((s) => s.setChosen);
  return (e) => setChosen(e);
}

export function usePerpBoundExchanges(): ExchangeId[] {
  const { data } = useExchangeAccounts();
  const bound = new Set(
    (data ?? []).filter((a) => a.status === 'active').map((a) => a.exchange),
  );
  return PERP_TRADE_EXCHANGES.filter((e) => bound.has(e));
}

export function usePerpSimulated(exchange: ExchangeId | undefined) {
  return useExchangeSimulated(exchange ?? 'okx');
}

export function usePerpAccount(exchange: ExchangeId | undefined) {
  const accountId = useTradeAccountId(exchange);
  return useQuery({
    queryKey: ['perp-account', exchange, accountId],
    queryFn: async ({ signal }) => {
      const res = await api.perps.account.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('perp-failed-load-account-info'));
      return res.json();
    },
    enabled: exchange !== undefined,
    staleTime: 15_000,
    refetchInterval: 30_000,
    retry: false,
  });
}

const READ_QUERY = {
  staleTime: 5_000,
  refetchInterval: 10_000,
  retry: false,
} as const;

const _HISTORY_QUERY = {
  staleTime: 30_000,
  retry: false,
} as const;

export function usePerpPositionsAll(opts?: { fast?: boolean }) {
  return useQuery({
    queryKey: ['perp-positions'],
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      positionsBeat.markSent();
      try {
        const res = await api.perps.positions.$get({}, queryInit(signal));
        if (!res.ok) throw new Error(t('exchange-failed-load-positions'));
        return await res.json();
      } finally {
        positionsBeat.markSettled();
      }
    },
    ...READ_QUERY,
    ...positionsPoll(opts?.fast === true),
  });
}

export function usePerpPositions(exchange: ExchangeId | undefined) {
  const q = usePerpPositionsAll();
  const accountId = useTradeAccountId(exchange);
  const data = useMemo(
    () =>
      q.data
        ? {
            ...q.data,
            positions: q.data.positions.filter(
              (p) =>
                p.ref.exchange === exchange &&
                (!accountId || p.accountId === accountId),
            ),
          }
        : undefined,
    [q.data, exchange, accountId],
  );
  return { ...q, data };
}

export function usePerpOpenOrdersAll() {
  return useActivityOpenOrders('perp');
}

export function usePerpOpenOrders(exchange: ExchangeId | undefined) {
  const q = usePerpOpenOrdersAll();
  const accountId = useTradeAccountId(exchange);
  const data = useMemo(() => {
    const first = q.data?.pages[0];
    if (!first) return undefined;
    const orders = (q.data?.pages ?? [])
      .flatMap((p) => p.orders)
      .filter(
        (o) =>
          o.ref.exchange === exchange &&
          (!accountId || o.accountId === accountId),
      );
    return { ...first, orders };
  }, [q.data, exchange, accountId]);
  return { ...q, data };
}

const FILLS_WINDOW_MS = 24 * 60 * 60_000;

export function usePerpFills(
  exchange: ExchangeId | undefined,
  symbol: string,
  enabled = true,
) {
  const bucket = 5 * 60_000;
  const sinceTs = Math.floor((Date.now() - FILLS_WINDOW_MS) / bucket) * bucket;
  const accountId = useTradeAccountId(exchange);
  return useQuery({
    queryKey: ['perp-fills', exchange, accountId, symbol, sinceTs],
    queryFn: async ({ signal }) => {
      const res = await api.perps.fills.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
            symbol,
            sinceTs: String(sinceTs),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('perp-failed-load-fills'));
      return res.json();
    },
    enabled: enabled && exchange !== undefined,
    ...READ_QUERY,
  });
}

const REPLAY_QUERY = { staleTime: 5 * 60_000, retry: false } as const;
const REPLAY_SINCE_BUCKET = 24 * 60 * 60_000;

export function usePerpReplayHistory(
  exchange: ExchangeId | undefined,
  symbol: string,
  sinceTs: number | undefined,
) {
  const accountId = useTradeAccountId(exchange);
  const since =
    sinceTs === undefined
      ? undefined
      : Math.floor(sinceTs / REPLAY_SINCE_BUCKET) * REPLAY_SINCE_BUCKET;
  const enabled = exchange !== undefined && since !== undefined;
  const fillsQ = useQuery({
    queryKey: ['perp-replay-fills', exchange, accountId, symbol, since],
    queryFn: async ({ signal }) => {
      const res = await api.perps.fills.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
            symbol,
            sinceTs: String(since),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('perp-failed-load-fills'));
      return res.json();
    },
    enabled,
    ...REPLAY_QUERY,
  });
  const lotsQ = useQuery({
    queryKey: ['perp-replay-lots', exchange, accountId, symbol, since],
    queryFn: async ({ signal }) => {
      const res = await api.perps.lots.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
            symbol,
            sinceTs: String(since),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('perp-failed-load-replay-lots'));
      return res.json();
    },
    enabled: enabled && REPLAY_LEDGER_ENABLED,
    ...REPLAY_QUERY,
  });
  return { fillsQ, lotsQ };
}

const MAX_INSTRUMENT_SYMBOLS = 20;

export function usePerpInstrument(
  exchange: ExchangeId | undefined,
  symbol: string,
) {
  const simulated = useExchangeSimulated(exchange ?? 'okx');
  return useQuery({
    queryKey: ['perp-instrument', exchange, symbol, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.perps.instrument.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            symbol,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: exchange !== undefined && simulated !== undefined,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function usePerpPriceGrid(
  exchange: ExchangeId | undefined,
  symbol: string,
  tick: string | undefined,
) {
  const instQ = usePerpInstrument(exchange, symbol);
  const tickSize = Number(instQ.data?.tickSize) || Number(tick) || 0;
  const priceDp = decimalsOf(instQ.data?.tickSize ?? tick);
  const lotSize = Number(instQ.data?.lotSize) || 0;
  const qtyDp = decimalsOf(instQ.data?.lotSize);
  return {
    tickSize,
    priceDp,
    lotSize,
    qtyDp,
    tickText: instQ.data?.tickSize ?? tick,
    snapPx: (v: string) => {
      const n = Number(v);
      return n > 0 && tickSize > 0 ? snapToStep(n, tickSize, priceDp) : n;
    },
    snapQty: (v: string) => {
      const n = Number(v);
      return n > 0 && lotSize > 0 ? snapToStep(n, lotSize, qtyDp) : n;
    },
  };
}

export function usePerpTickSizes(
  pairs: { exchange: ExchangeId; symbol: string }[],
): (exchange: ExchangeId | undefined, symbol: string) => string | undefined {
  const { data: accounts } = useExchangeAccounts();
  const chosenAccounts = useTradeAccountStore((st) => st.byExchange);

  const byExchange = new Map<ExchangeId, string[]>();
  for (const { exchange, symbol } of pairs) {
    const list = byExchange.get(exchange) ?? [];
    if (!list.includes(symbol)) list.push(symbol);
    byExchange.set(exchange, list);
  }
  const groups = [...byExchange].map(([exchange, symbols]) => ({
    exchange,
    symbols: [...symbols].sort().slice(0, MAX_INSTRUMENT_SYMBOLS),
    simulated:
      accounts === undefined
        ? undefined
        : (accounts.find(
            (a) =>
              a.id ===
              pickTradeAccountId(accounts, exchange, chosenAccounts[exchange]),
          )?.simulated ?? false),
  }));

  const queries = useQueries({
    queries: groups.map((g) => ({
      queryKey: [
        'perp-instruments',
        g.exchange,
        g.symbols.join(','),
        g.simulated,
      ],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        const res = await api.perps.instruments.$get(
          {
            query: {
              exchange: g.exchange,
              symbols: g.symbols.join(','),
              simulated: g.simulated ? 'true' : 'false',
            },
          },
          queryInit(signal),
        );
        if (!res.ok) throw new Error((await res.json()).error);
        return res.json();
      },
      enabled: g.simulated !== undefined && g.symbols.length > 0,
      staleTime: 5 * 60_000,
      retry: false,
    })),
  });

  const ticks = new Map<string, string>();
  groups.forEach((g, i) => {
    for (const inst of queries[i]?.data ?? []) {
      ticks.set(`${g.exchange}:${inst.ref.symbol}`, inst.tickSize);
    }
  });
  return (exchange, symbol) =>
    exchange === undefined ? undefined : ticks.get(`${exchange}:${symbol}`);
}

function usePerpPlanOrdersAll() {
  return useActivityTriggerOrders('perp');
}

export function usePerpOrderHistory() {
  return useActivityOrderHistory('perp');
}

export function usePerpFillHistory(attribution: FillAttribution = 'hoko') {
  return useActivityFills('perp', attribution);
}

export interface PerpActivitySlice<T> {
  rows: { exchange: ExchangeId; item: T }[];
  errors: { code: string }[];
  syncedAt?: number;
  stale: boolean;
  isPending: boolean;
  hasMore: boolean;
  loadMore: () => void;
  isLoadingMore: boolean;
}

const READ_FAILED = 'read_failed';

function readErrors(q: {
  isError?: boolean;
  data?: { error?: string };
}): { code: string }[] {
  if (q.isError) return [{ code: READ_FAILED }];
  const code = q.data?.error;
  return code && code !== 'no_exchange_account' ? [{ code }] : [];
}

const STALE_AFTER_MS = 60_000;

function isStale(meta: { syncedAt?: number; syncError?: string } | undefined) {
  if (!meta) return false;
  if (meta.syncError) return true;
  if (meta.syncedAt === undefined) return false;
  return Date.now() - meta.syncedAt > STALE_AFTER_MS;
}

interface InfiniteLike<P> {
  data?: { pages: P[] };
  isError?: boolean;
  isPending?: boolean;
  hasNextPage?: boolean;
  isFetchingNextPage?: boolean;
  fetchNextPage: () => void;
}

function toSlice<
  P extends { syncedAt?: number; syncError?: string; error?: string },
  T,
>(
  q: InfiniteLike<P>,
  rowsOf: (page: P) => T[],
  exchangeOf: (item: T) => ExchangeId,
): PerpActivitySlice<T> {
  const pages = q.data?.pages ?? [];
  const first = pages[0];
  return {
    rows: pages
      .flatMap(rowsOf)
      .map((item) => ({ exchange: exchangeOf(item), item })),
    errors: readErrors({ isError: q.isError, data: first }),
    ...(first?.syncedAt !== undefined ? { syncedAt: first.syncedAt } : {}),
    stale: isStale(first),
    isPending: q.isPending === true,
    hasMore: q.hasNextPage === true,
    loadMore: q.fetchNextPage,
    isLoadingMore: q.isFetchingNextPage === true,
  };
}

export function usePerpActivity(opts?: {
  fillAttribution?: FillAttribution;
  positionsFast?: boolean;
}): {
  positions: PerpActivitySlice<PerpPanelPosition>;
  orders: PerpActivitySlice<ActivityOrder>;
  planOrders: PerpActivitySlice<
    PerpPlanOrder & { simulated: boolean; accountId: string }
  >;
  orderHistory: PerpActivitySlice<ActivityOrder>;
  fillHistory: PerpActivitySlice<ActivityFill>;
} {
  const positionsQ = usePerpPositionsAll({
    fast: opts?.positionsFast === true,
  });
  const ordersQ = usePerpOpenOrdersAll();
  const planQ = usePerpPlanOrdersAll();
  const orderHistoryQ = usePerpOrderHistory();
  const fillHistoryQ = usePerpFillHistory(opts?.fillAttribution);

  return {
    positions: toSlice(
      {
        data: positionsQ.data ? { pages: [positionsQ.data] } : undefined,
        isError: positionsQ.isError,
        isPending: positionsQ.isPending,
        fetchNextPage: () => {},
      },
      (p) => p.positions,
      (p) => p.ref.exchange,
    ),
    orders: toSlice(
      ordersQ,
      (p) => p.orders,
      (o) => o.ref.exchange,
    ),
    planOrders: toSlice(
      {
        data: planQ.data ? { pages: [planQ.data] } : undefined,
        isError: planQ.isError,
        isPending: planQ.isPending,
        fetchNextPage: () => {},
      },
      (p) => p.exchangeSide,
      (o) => o.exchange,
    ),
    orderHistory: toSlice(
      orderHistoryQ,
      (p) => p.orders,
      (o) => o.ref.exchange,
    ),
    fillHistory: toSlice(
      fillHistoryQ,
      (p) => p.fills,
      (f) => f.ref.exchange,
    ),
  };
}

export function usePerpSync() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await api.perps.sync.$post();
      if (!res.ok) {
        const body = (await res.json().catch(() => undefined)) as
          | { error?: unknown }
          | undefined;
        throw new PerpRequestError(t('perp-sync-failed'), {
          status: res.status,
          ...(typeof body?.error === 'string' ? { code: body.error } : {}),
          ackUnknown: false,
          traceId: requestTraceId(res as unknown as Response),
        });
      }
      return res.json();
    },
    onSettled: () => {
      invalidateActivityData(queryClient, 'perp');
    },
  });
}

const AUTO_SYNC_COOLDOWN_MS = 15_000;
const AUTO_SYNC_MAX_ATTEMPTS = 2;

export function usePerpAutoSync(stale: boolean): {
  sync: ReturnType<typeof usePerpSync>;
  exhausted: boolean;
} {
  const sync = usePerpSync();
  const { mutate, isPending } = sync;
  const lastAttemptAt = useRef(0);
  const [attempts, setAttempts] = useState(0);

  useEffect(() => {
    if (!stale) {
      setAttempts((n) => (n === 0 ? n : 0));
      return;
    }
    if (isPending || attempts >= AUTO_SYNC_MAX_ATTEMPTS) return;
    const wait = Math.max(
      0,
      AUTO_SYNC_COOLDOWN_MS - (Date.now() - lastAttemptAt.current),
    );
    const timer = setTimeout(() => {
      lastAttemptAt.current = Date.now();
      setAttempts((n) => n + 1);
      mutate();
    }, wait);
    return () => clearTimeout(timer);
  }, [stale, isPending, attempts, mutate]);

  return { sync, exhausted: stale && attempts >= AUTO_SYNC_MAX_ATTEMPTS };
}

export const PERP_ACCOUNT_MODE_TEXT = t(
  'perp-okx-account-spot-mode-which-does',
);

export const PERP_BITGET_ACCOUNT_MODE_TEXT = t(
  'perp-bitget-classic-accounts-not-supported-yet',
);

export function accountModeGateText(
  exchange: ExchangeId | undefined,
  mode: string | undefined,
): { hint: string; guide?: string } {
  if (exchange === 'okx') {
    return {
      hint: PERP_ACCOUNT_MODE_TEXT,
      guide: t('perp-okx-app-website-account-settings-account'),
    };
  }
  if (exchange === 'bitget') return { hint: PERP_BITGET_ACCOUNT_MODE_TEXT };
  return {
    hint: t('perp-current-account-mode-v0-does-not', {
      v0: mode ? t('perp-mode', { mode }) : '',
    }),
    guide: t('perp-switch-account-mode-exchange-apps-account'),
  };
}

const ACCOUNT_MODE_BLOCKER_TEXT: Partial<Record<AccountModeBlocker, string>> = {
  open_orders: t('perp-cancel-all-open-orders-account-including'),
  option_positions: t('perp-close-option-positions'),
  positions: t('perp-close-all-positions-account'),
  borrowings: t('perp-repay-all-borrowings'),
  copy_trading: t('perp-stop-lead-trading-copy-trading'),
  not_eligible: t('perp-complete-exchanges-requirements-futures-mode-app'),
};

export function accountModeBlockerLines(
  codes: readonly AccountModeBlocker[] | undefined,
): { actions: string[]; compliance: boolean } {
  const actions: string[] = [];
  for (const c of codes ?? []) {
    const text = ACCOUNT_MODE_BLOCKER_TEXT[c];
    if (text) actions.push(text);
  }
  return { actions, compliance: codes?.includes('compliance') ?? false };
}

const PERP_ERROR_TEXT: Record<string, string> = {
  no_exchange_account: t('perp-connect-exchange-api-key-continue'),
  trade_permission_missing: t('perp-connected-api-key-lacks-trade-permission'),
  invalid_key: t('perp-api-key-no-longer-valid-connect'),
  ip_rejected: t('option-exchange-rejected-hokos-server-ip-add'),
  exchange_not_supported: t('perp-perp-orders-not-supported-exchange-yet'),
  ACCOUNT_MODE_UNSUPPORTED: t(
    'perp-current-exchange-account-mode-does-not-support',
  ),
  account_mode_switch_blocked: t(
    'perp-exchange-does-not-allow-switching-account',
  ),
  ACCOUNT_MODE_SWITCH_REQUIRES_CLEANUP: t(
    'perp-exchange-requires-clear-positions-new-mode',
  ),
  ACCOUNT_MODE_SWITCH_NOT_ELIGIBLE: t(
    'perp-account-does-not-meet-switch-requirements',
  ),
  account_mode_switch_not_supported: t(
    'perp-exchange-does-not-support-switching-account',
  ),
  trigger_price_required: t('perp-trigger-order-needs-trigger-price'),
  trigger_price_at_market: t('perp-trigger-price-equals-current-price-so'),
  trigger_ref_price_unavailable: t(
    'perp-contracts-current-price-unavailable-so-trigger',
  ),
  trigger_source_not_supported: t(
    'perp-exchange-does-not-support-selected-trigger',
  ),
  plan_tpsl_not_supported: t('perp-trigger-orders-exchange-cannot-carry-tp'),
  exchange_unavailable: t(
    'perp-exchange-temporarily-unreachable-please-try-again',
  ),
  exchange_market_unavailable: t(
    'perp-exchange-market-data-connection-unhealthy-so',
  ),
  contract_not_found: t('perp-contract-has-delisted-not-tradable-pick'),
  inverse_contract_not_supported: t(
    'perp-coin-margined-inverse-contracts-not-supported',
  ),
  margin_adjust_not_supported: t(
    'perp-exchange-has-no-isolated-margin-balance',
  ),
  POSITION_NOT_FOUND: t('perp-no-matching-position-found-may-already'),
  MARGIN_ADJUST_EXCEEDED: t(
    'perp-exceeds-maximum-adjustable-amount-allowed-exchange',
  ),
  MARGIN_ADJUST_BLOCKED_BY_ORDERS: t(
    'perp-position-has-open-closing-orders-exchange',
  ),
  per_side_leverage_unsupported: t(
    'perp-margin-mode-account-shares-one-multiplier',
  ),
  leverage_partially_applied: t(
    'perp-long-leverage-already-applied-exchange-but',
  ),
  INVERSE_NOT_SUPPORTED: t(
    'perp-coin-margined-inverse-contracts-not-supported',
  ),
  invalid_quantity: t('perp-invalid-order-size-please-enter'),
  limit_price_required: t('perp-limit-order-needs-price'),
  read_failed: t('perp-data-unavailable-so-state-cannot-confirmed'),
  no_position: t('perp-no-matching-position-found-may-already'),
  position_side_required: t('perp-contract-holds-both-long-short-say'),
  margin_mode_required: t('perp-contract-holds-both-cross-isolated-position'),
  close_in_progress: t('perp-previous-close-contract-still-processing-wait'),
  order_gone: t('perp-order-already-filled-canceled-list-has'),
  order_not_local: t('perp-order-not-placed-hoko-so-cannot'),
  order_not_chaseable: t('perp-only-open-limit-orders-can-chased'),
  book_unavailable: t('perp-order-book-price-unavailable-right-now'),
  order_not_found: t('tpsl-order-not-placed-through-hoko-so'),
  cancel_not_supported: t('perp-exchange-cannot-cancel-protective-order-own'),
  not_cancelable: t('order-conditional-order-has-already-triggered-has'),
  amend_attached_not_supported: t(
    'tpsl-exchange-does-not-support-editing-attached',
  ),
  tpsl_carrier_platform: t('tpsl-orders-tp-sl-monitored-hoko-edit'),
  amend_not_supported: t('perp-exchange-does-not-support-amending-cancel'),
  amend_in_progress: t('perp-orders-tp-sl-being-amended-right'),
  lock_unavailable: t('tpsl-service-busy-lock-service-unavailable-please'),
  no_changes: t('perp-new-values-match-current-order-prices'),
  plan_execution_not_amendable: t('perp-market-executed-trigger-order-has-no'),
  plan_limit_price_required: t(
    'perp-switching-limit-execution-needs-order-price',
  ),
  tp_order_price_required: t(
    'perp-switching-take-profit-limit-execution-needs',
  ),
  sl_order_price_required: t('perp-switching-stop-loss-limit-execution-needs'),
  tp_execution_not_amendable: t('perp-market-executed-take-profit-has-no'),
  sl_execution_not_amendable: t('perp-market-executed-stop-loss-has-no'),
  tpsl_leg_not_found: t('perp-there-no-protective-leg-side-right'),
  tp_trigger_side_invalid: t('perp-take-profit-trigger-sits-side-would'),
  sl_trigger_side_invalid: t('perp-stop-loss-trigger-sits-side-would'),
  trigger_price_crossed: t('perp-tp-sl-levels-derived-from-lots'),
  sl_beyond_liquidation: t('perp-stop-sits-beyond-liquidation-price-so'),
  callback_abs_too_large: t('perp-trailing-offset-cannot-greater-than-equal'),
  hard_stop_crossed: t('tpsl-hard-stop-side-would-trigger-immediately'),
  tpsl_already_active: t('perp-position-already-has-tp-sl-so'),
  limit_offset_abs_too_large: t('perp-limit-offset-cannot-greater-than-equal'),
  TRIGGER_PRICE_INVALID: t('perp-trigger-price-sits-side-would-fire'),
  leverage_not_applied: t('perp-leverage-change-did-not-take-effect'),
  tpsl_anchor_unavailable: t('perp-mark-price-unavailable-so-tp-sl'),
  instrument_meta_unavailable: t('perp-contracts-tick-size-unavailable-so-tp'),
  tpsl_reduce_only_unsupported: t('perp-reduce-only-order-cannot-carry-tp'),
  order_persist_failed: t('perp-order-could-not-persisted-please-try'),
  internal_error: t('perp-service-error-please-try-again-shortly'),
  protection_stale: t('perp-protection-changed-elsewhere-reloaded'),
  breakeven_without_tp: t('perp-breakeven-needs-take-profit'),
  breakeven_tp_closes_all: t('perp-breakeven-tp-closes-all'),
  breakeven_ladder_tp_not_fixed: t('perp-breakeven-ladder-tp-not-fixed'),
  breakeven_ladder_too_few_rungs: t('perp-breakeven-ladder-too-few-rungs'),
  qty_exceeds_position: t('perp-leg-size-exceeds-position'),
  exchange_leg_qty_not_amendable: t('perp-exchange-leg-size-not-amendable'),
  qty_off_grid: t('perp-leg-size-off-lot-grid'),
  qty_below_min_size: t('perp-leg-size-below-min-size'),
  duplicate_leg_price: t('perp-leg-duplicate-price'),
  attached_pair_split_unsupported: t('perp-attached-pair-split-unsupported'),
  limit_price_beyond_trigger: t('perp-limit-price-beyond-trigger'),
  limit_offset_beyond_zero: t('perp-limit-offset-beyond-activation'),
  migrate_failed: t('perp-migrate-failed-original-kept'),
  migrate_failed_replacement_live: t('perp-migrate-failed-replacement-live'),
  migrate_unknown: t('perp-migrate-unknown-replacement-kept'),
  source_partially_filled: t('perp-inflight-source-partially-filled'),
  source_triggered: t('perp-inflight-source-triggered'),
  plan_order_unverifiable: t('perp-inflight-plan-unverifiable'),
  plan_tpsl_amend_not_supported: t('perp-inflight-plan-tpsl-not-supported'),
  skipped_after_failure: t('perp-skipped-after-failure'),
  platform_write_rolled_back: t('perp-platform-write-rolled-back'),
  protection_read_unavailable: t('perp-protection-read-unavailable'),
  breakeven_line_crossed: t('perp-breakeven-line-crossed'),
  breakeven_floor_crossed: t('perp-breakeven-floor-crossed'),
  carrier_conflict_native: t(
    'perp-contract-already-has-exchange-side-protection',
  ),
  carrier_conflict_platform: t(
    'perp-contract-already-has-hoko-monitored-protection',
  ),
  carrier_check_unavailable: t(
    'perp-exchange-side-protection-flight-cannot-read',
  ),
  tpsl_carrier_conflict: t('perp-conflicting-tp-sl-carriers-so-order'),
  tpsl_carrier_mismatch: t('perp-trigger-orders-tp-sl-carried-hoko'),
  plan_amend_with_platform_tpsl: t('perp-trigger-order-carries-hoko-side-tp'),
  platform_create_failed: t('perp-hoko-side-protective-leg-could-not'),
  invalid_callback: t('perp-trailing-offset-must-greater-than-0'),
  invalid_idempotency_key: t(
    'perp-invalid-request-identifier-refresh-page-try',
  ),
  idempotency_conflict: t('perp-order-contents-changed-within-same-submission'),
  plan_order_ack_unknown: t(
    'perp-previous-submission-had-unknown-outcome-trigger',
  ),
  order_rejected: t('perp-exchange-rejected-order-adjust-parameters-try'),
  UNKNOWN: t('perp-exchange-rejected-order-unknown-reason-adjust'),
  template_not_found: t('perp-tp-sl-strategy-no-longer-exists'),
  template_scope_mismatch: t(
    'perp-selected-strategy-does-not-apply-perpetuals',
  ),
  template_invalid: t('perp-selected-strategys-rules-unavailable-pick-another'),
  template_rules_unsupported: t('tpsl-rule-list-strategies-cannot-used-orders'),
  tpsl_leverage_unavailable: t('perp-leverage-unavailable-roi-tpsl'),
  template_mode_mismatch: t('perp-selected-strategy-does-not-apply-pro'),
  position_ledger_unavailable: t('perp-accounts-entry-lot-ledger-still-being'),
  position_lots_ambiguous: t('perp-entry-lots-hoko-recorded-do-not'),
  position_lots_pending: t('perp-just-filled-entry-lot-still-being'),
  position_gone: t('tpsl-there-no-position-contract-any-more'),
  lot_below_min_size: t('tpsl-lots-remaining-size-below-contracts-minimum'),
  position_changed: t('tpsl-position-contract-just-changed-part-may'),
  position_check_unavailable: t('tpsl-exchange-side-position-could-not-read'),
  position_partially_foreign: t('perp-part-position-not-opened-through-hoko'),
  lock_lost: t('tpsl-operation-took-too-long-lock-released'),
  staged_execution: t('perp-staged-tp-sl-cannot-placed-exchange'),
  trailing_execution: t('perp-trailing-tp-sl-cannot-placed-exchange'),
  breakeven_requires_platform: t(
    'perp-break-even-stops-cannot-placed-exchange',
  ),
  sl_beyond_max_loss: t('perp-stop-distance-must-under-100-adjust'),
  INSUFFICIENT_BALANCE: t('perp-insufficient-available-margin'),
  MIN_SIZE_NOT_MET: t('perp-size-below-contracts-minimum-order-size-minimum'),
  MAX_SIZE_EXCEEDED: t('perp-size-exceeds-contracts-per-order-cap'),
  QTY_NOT_REPRESENTABLE: t('perp-size-does-not-match-contracts-step'),
  PRICE_OUT_OF_RANGE: t('perp-order-price-outside-exchanges-price-band'),
  LEVERAGE_EXCEEDED: t('perp-leverage-exceeds-contracts-cap'),
  REDUCE_ONLY_CONFLICT: t('perp-close-size-exceeds-what-closable-cancel'),
  REDUCE_ONLY_UNSUPPORTED: t('perp-account-uses-one-way-net-position'),
  INSTRUMENT_SUSPENDED: t('perp-contract-halted'),
  INSTRUMENT_NOT_FOUND: t(
    'perp-contract-doesnt-exist-current-trading-environment',
  ),
  AMEND_NO_CHANGE: t('perp-new-price-size-matches-current-order'),
  DUPLICATE_CLIENT_ORDER_ID: t('perp-order-may-already-have-submitted-do'),
  pre_write_timeout: t('tpsl-exchange-timed-out-nothing-sent-safe'),
};

const PERP_ERROR_TEXT_BY_EXCHANGE: Partial<
  Record<ExchangeId, Record<string, string>>
> = {
  okx: {
    ACCOUNT_MODE_UNSUPPORTED: PERP_ACCOUNT_MODE_TEXT,
  },
  bitget: {
    ACCOUNT_MODE_UNSUPPORTED: PERP_BITGET_ACCOUNT_MODE_TEXT,
  },
};

export function perpReadErrorText(
  code: string | undefined,
): string | undefined {
  if (!code) return undefined;
  return PERP_ERROR_TEXT[code] ?? t('perp-failed-fetch-data-code', { code });
}

export function perpErrorTextOf(code: string): string | undefined {
  return PERP_ERROR_TEXT[code];
}

function perpErrorMessage(
  status: number,
  code: string | undefined,
  exchange: ExchangeId | undefined,
  detail?: string,
): string {
  if (code === 'validation_failed') {
    return detail
      ? t('option-invalid-request-v0', { v0: detail })
      : t('option-invalid-request-check-form-try-again');
  }
  const byExchange =
    exchange && code
      ? PERP_ERROR_TEXT_BY_EXCHANGE[exchange]?.[code]
      : undefined;
  if (byExchange) return byExchange;
  if (code && PERP_ERROR_TEXT[code]) return PERP_ERROR_TEXT[code];
  if (status === 429) return t('perp-too-many-requests-please-try-again');
  if (status === 422) return t('perp-rejected-v0', { v0: code ?? 'unknown' });
  return t('perp-exchange-temporarily-unavailable-v0-please-try', {
    v0: code ? t('option-code', { code }) : '',
  });
}

export function perpRejectText(
  code: string | undefined,
  exchange?: ExchangeId,
): string {
  return perpErrorMessage(422, code, exchange);
}

type PerpResponse = {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
};

export class PerpRequestError extends Error {
  readonly status: number;
  readonly code?: string;
  readonly ackUnknown: boolean;
  readonly traceId?: string;
  constructor(
    message: string,
    opts: {
      status: number;
      code?: string;
      ackUnknown: boolean;
      traceId?: string;
    },
  ) {
    super(message);
    this.name = 'PerpRequestError';
    this.status = opts.status;
    this.code = opts.code;
    this.ackUnknown = opts.ackUnknown;
    this.traceId = opts.traceId;
  }
}

export function isDeterministicPerpReject(e: unknown): boolean {
  return (
    e instanceof PerpRequestError &&
    !e.ackUnknown &&
    e.code !== undefined &&
    e.status < 500
  );
}

async function unwrap<T>(res: PerpResponse, exchange?: ExchangeId): Promise<T> {
  const body = (await res.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!res.ok || !body || 'error' in body) {
    const code = typeof body?.error === 'string' ? body.error : undefined;
    const ackUnknown = body?.ackUnknown === true;
    const message = ackUnknown
      ? t('perp-submitted-unknown-outcome-network-exchange-timeout')
      : perpErrorMessage(
          res.status,
          code,
          exchange,
          typeof body?.message === 'string' ? body.message : undefined,
        );
    const foreign =
      typeof body?.foreignBaseQty === 'string'
        ? body.foreignBaseQty
        : undefined;
    throw new PerpRequestError(
      foreign
        ? t('perp-message-about-foreign-unknown-origin', { message, foreign })
        : message,
      {
        status: res.status,
        code,
        ackUnknown,
        traceId: requestTraceId(res as unknown as Response),
      },
    );
  }
  return body as T;
}

function usePerpInvalidate() {
  const queryClient = useQueryClient();
  return () => syncActivityAfterMutation(queryClient, ['perp']);
}

type WithIdem<T> = T & { idempotencyKey?: string };

function splitIdem<T extends object>(
  v: WithIdem<T>,
): [{ json: T }, { headers: Record<string, string> }?] {
  const { idempotencyKey, ...json } = v;
  return [
    { json: json as T },
    idempotencyKey
      ? { headers: { 'Idempotency-Key': idempotencyKey } }
      : undefined,
  ];
}

export function usePerpIdempotencyKey(payload: unknown): {
  key: string;
  reset: () => void;
} {
  const signature = JSON.stringify(payload ?? null);
  const ref = useRef<{ signature: string; key: string } | null>(null);
  if (!ref.current || ref.current.signature !== signature) {
    ref.current = { signature, key: crypto.randomUUID().replace(/-/g, '') };
  }
  const reset = useCallback(() => {
    ref.current = null;
  }, []);
  return { key: ref.current.key, reset };
}

type WithNoteAck<T> = T & { noteSaved?: boolean };

export function usePlacePerpOrder() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_order'],
    mutationFn: async (req: AccountScoped<WithIdem<PerpOrderRequest>>) =>
      unwrap<WithNoteAck<PerpOrderResult>>(
        await api.perps.orders.$post(...splitIdem(req)),
        req.exchange,
      ),
    onSuccess: (r) => {
      invalidate();
      if (ackShowsFill(r)) playFillSound();
    },
  });
}

export function useCancelPerpOrder() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_order_cancel'],
    mutationFn: async (req: AccountScoped<CancelPerpOrderRequest>) =>
      unwrap<{ canceled: true }>(
        await api.perps.orders.cancel.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: () => {
      invalidate();
      toast.success(t('perp-order-canceled'));
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function useAmendPerpOrder() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_order_amend'],
    mutationFn: async (req: AccountScoped<AmendPerpOrderRequest>) =>
      unwrap<{ amended: true }>(
        await api.perps.orders.amend.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: () => {
      invalidate();
      toast.success(t('perp-amendment-submitted'));
    },
    onError: (e: Error) => {
      invalidate();
      toastAmendError(e, e.message);
    },
  });
}

export function useChasePerpOrder() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_order_chase'],
    mutationFn: async (req: AccountScoped<ChasePerpOrderRequest>) =>
      unwrap<ChasePerpOrderResult>(
        await api.perps.orders.chase.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (r) => {
      invalidate();
      toast.success(
        t('perp-chasing-started-order-price-set-v0', { v0: r.price }),
      );
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function useStopChasePerpOrder() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_order_chase_stop'],
    mutationFn: async (req: AccountScoped<ChasePerpOrderRequest>) =>
      unwrap<{ chasing: false }>(
        await api.perps.orders.chase.stop.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: () => {
      invalidate();
      toast.success(t('perp-chasing-stopped-order-stays-current-price'));
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function useAmendPerpOrderTpsl() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['perp_order_tpsl_amend'],
    mutationFn: async (req: AccountScoped<AmendPerpOrderTpslRequest>) =>
      unwrap<{ amended: true; legs: PerpTpslLeg[] }>(
        await api.perps.orders.tpsl.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (r) => {
      invalidateActivity(queryClient);
      const missing = r.legs.filter((l) => l.registered === false);
      if (missing.length) {
        toast.warning(
          t('tpsl-exchange-accepted-amend-but-v0-could', {
            v0: missing
              .map((l) =>
                l.leg === 'takeProfit'
                  ? t('perp-take-profit')
                  : t('perp-stop-loss'),
              )
              .join(' / '),
          }),
        );
      } else {
        toast.success(t('tpsl-order-tp-sl-updated'));
      }
    },
    onError: (e: Error) => {
      invalidateActivity(queryClient);
      toastAmendError(e, e.message);
    },
  });
}

export function useClosePerpPosition() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_position_close'],
    mutationFn: async (
      req: AccountScoped<WithIdem<ClosePerpPositionRequest>>,
    ) =>
      unwrap<PerpOrderResult>(
        await api.perps.positions.close.$post(...splitIdem(req)),
        req.exchange,
      ),
    onSuccess: (r, req) => {
      invalidate();
      if (ackShowsFill(r)) playFillSound();
      if (req.execution !== 'market') {
        toast.success(t('perp-limit-close-order-placed'));
        return;
      }
      const filled = r.filledQuantity;
      if (filled === undefined) {
        toast.success(t('perp-close-submitted-confirm-fill-positions-list'));
      } else if (!(Number(filled) > 0)) {
        toast.warning(CLOSE_NOT_FILLED_TEXT);
      } else if (Number(filled) < Number(r.quantity) * (1 - 1e-9)) {
        toast.warning(
          t('perp-partially-filled-closed-filled-quantity-rest', {
            filled,
            quantity: r.quantity,
          }),
        );
      } else {
        toast.success(t('perp-position-closed'));
      }
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function useReversePerpPosition() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_position_reverse'],
    mutationFn: async (req: AccountScoped<ReversePerpPositionRequest>) =>
      unwrap<PerpReverseResult>(
        await api.perps.positions.reverse.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (r) => {
      invalidate();
      if (reverseShowsFill(r)) playFillSound();
      if (r.open) {
        toast.success(t('perp-reversed'));
        return;
      }
      toast.warning(reverseSkipText(r));
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

const CLOSE_NOT_FILLED_TEXT = t('perp-close-order-did-not-fill-all');

function reverseSkipText(r: PerpReverseResult): string {
  switch (r.skipped) {
    case 'close_not_filled':
      return t('perp-reverse-not-executed-close-not-filled', {
        CLOSE_NOT_FILLED_TEXT,
      });
    case 'close_partially_filled':
      return t('perp-reverse-incomplete-only-v0-quantity-closed', {
        v0: r.close.filledQuantity ?? t('perp-part'),
        quantity: r.close.quantity,
      });
    case 'close_outcome_unknown':
      return t('perp-close-submitted-unknown-outcome-no-opposite');
    case 'open_failed':
      return r.openAckUnknown
        ? t('perp-position-closed-opposite-entry-submitted-unknown')
        : t('perp-position-closed-currently-flat-opposite-entry', {
            v0:
              (r.openError && PERP_ERROR_TEXT[r.openError]) ??
              r.openError ??
              t('perp-unknown-reason'),
          });
    default:
      return t('perp-reverse-incomplete-check-current-position-positions');
  }
}

export function usePlacePerpPlanOrder() {
  const invalidate = usePerpInvalidate();
  const _queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['perp_plan_order'],
    mutationFn: async (req: AccountScoped<WithIdem<PerpPlanOrderRequest>>) =>
      unwrap<WithNoteAck<PerpPlanOrderResult>>(
        await api.perps['plan-orders'].$post(...splitIdem(req)),
        req.exchange,
      ),
    onSuccess: invalidate,
  });
}

export function useCancelPerpPlanOrder() {
  const queryClient = useQueryClient();
  const invalidate = () => invalidateActivity(queryClient);
  return useMutation({
    mutationKey: ['perp_plan_order_cancel'],
    mutationFn: async (req: AccountScoped<CancelPerpPlanOrderRequest>) =>
      unwrap<{ canceled: true; ocoSiblingsKept?: number }>(
        await api.perps['plan-orders'].cancel.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (r) => {
      invalidate();
      toast.success(
        r.ocoSiblingsKept
          ? t('perp-trigger-order-canceled-ocosiblingskept-other-protective', {
              ocoSiblingsKept: r.ocoSiblingsKept,
            })
          : t('perp-trigger-order-canceled'),
      );
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function useCancelPerpPlanOrderGroup() {
  const queryClient = useQueryClient();
  const invalidate = () => invalidateActivity(queryClient);
  return useMutation({
    mutationKey: ['perp_plan_order_cancel_group'],
    mutationFn: async (reqs: AccountScoped<CancelPerpPlanOrderRequest>[]) => {
      let done = 0;
      const failures: string[] = [];
      for (const req of reqs) {
        try {
          await unwrap<{ canceled: true }>(
            await api.perps['plan-orders'].cancel.$post({ json: req }),
            req.exchange,
          );
          done++;
        } catch (e) {
          failures.push(e instanceof Error ? e.message : String(e));
        }
      }
      return { done, failures };
    },
    onSuccess: ({ done, failures }) => {
      invalidate();
      if (failures.length === 0) {
        toast.success(t('tpsl-done-protective-leg-canceled', { done }));
        return;
      }
      toast.error(
        t('tpsl-done-canceled-failed-could-not-canceled', {
          done,
          failed: failures.length,
        }),
      );
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function perpPlanTriggerSourceLabel(src: PerpPlanTriggerSource): string {
  switch (src) {
    case 'mark':
      return t('order-mark-price');
    case 'last':
      return t('perp-last-price');
    case 'index':
      return t('perp-index-price');
  }
}

export function planPlaceErrorText(e: unknown): string {
  if (e instanceof PerpRequestError && e.code === 'trigger_price_crossed') {
    return t('perp-chart-stop-price-crossed');
  }
  return e instanceof Error ? e.message : String(e);
}

function planAmendErrorText(e: unknown): string {
  if (e instanceof PerpRequestError && e.code === 'trigger_price_crossed') {
    return t('perp-new-trigger-price-other-side-market');
  }
  return e instanceof Error ? e.message : String(e);
}

export function isAmendOutcomeUnknown(e: unknown): boolean {
  return e instanceof PerpRequestError && e.ackUnknown;
}

export function amendGroupOutcomeLine(
  failed: number,
  unknown: number,
): string | undefined {
  if (failed > 0 && unknown > 0) {
    return t('tpsl-legs-not-updated-and-unknown', { failed, unknown });
  }
  if (unknown > 0) return t('tpsl-legs-outcome-unknown-refreshed', { unknown });
  if (failed > 0)
    return t('tpsl-failed-leg-not-updated-see-message', { failed });
  return undefined;
}

function toastAmendError(e: unknown, text: string): void {
  if (isAmendOutcomeUnknown(e)) {
    toast.warning(t('perp-amend-outcome-unknown-refreshed'));
  } else {
    toast.error(text);
  }
}

export function useAmendPerpPlanOrderGroup() {
  const queryClient = useQueryClient();
  const invalidate = () => invalidateActivity(queryClient);
  return useMutation({
    mutationKey: ['perp_plan_order_amend_group'],
    mutationFn: async (reqs: AccountScoped<AmendPerpPlanOrderRequest>[]) => {
      let done = 0;
      const failed: string[] = [];
      const unknown: string[] = [];
      for (const req of reqs) {
        try {
          await unwrap<{ amended: true }>(
            await api.perps['plan-orders'].amend.$post({ json: req }),
            req.exchange,
          );
          done++;
        } catch (e) {
          if (isAmendOutcomeUnknown(e)) {
            unknown.push(req.planOrderId);
          } else {
            failed.push(req.planOrderId);
            toast.error(planAmendErrorText(e));
          }
        }
      }
      return { done, failed, unknown };
    },
    onSuccess: ({ done, failed, unknown }) => {
      invalidate();
      if (unknown.length > 0) {
        toast.warning(
          t('tpsl-legs-outcome-unknown-refreshed', { unknown: unknown.length }),
        );
      }
      if (failed.length === 0 && unknown.length === 0) {
        toast.success(
          done > 1
            ? t('tpsl-done-protective-leg-amended', { done })
            : t('perp-trigger-order-amended'),
        );
      }
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function perpTemplateUnusableReason(
  tpl: TpslTemplate,
): string | undefined {
  const shape = perpTemplateShape(tpl);
  if (!shape.ok) return PERP_RULES_LOWER_REASON_TEXT[shape.reason];
  return undefined;
}

export function perpPlanTemplateCarrier(
  tpl: TpslTemplate,
  exchange: ExchangeId | undefined,
): 'native' | 'platform' | undefined {
  const shape = perpTemplateShape(tpl);
  if (!shape.ok) return undefined;
  if (exchange === undefined) return undefined;
  return perpTpslCarrier({
    nativeAvailable: canAmendPlanAttachedTpsl(exchange),
    breakeven: shape.breakeven,
    shape,
  });
}

export function perpPlanLossLegsCarrier(
  exchange: ExchangeId | undefined,
): 'native' | 'platform' | undefined {
  if (exchange === undefined) return undefined;
  return perpTpslCarrier({
    nativeAvailable: canAmendPlanAttachedTpsl(exchange),
    breakeven: false,
  });
}

export const PERP_PLAN_PLATFORM_TPSL_HINT = t(
  'perp-tp-sl-carried-hoko-placed-once',
);

export const PERP_RULES_LOWER_REASON_TEXT: Record<
  PerpRulesLowerReason,
  string
> = {
  basis_unsupported: t('tpsl-basis-cannot-used-orders-yet'),
  spread_callback_unsupported: t(
    'tpsl-spread-retracement-cannot-used-orders-yet',
  ),
  multiple_trailing: t('tpsl-several-trailing-rules-one-side-cannot'),
  partial_ratio: t('tpsl-lone-trailing-rule-must-close-100'),
  staged_limit_unsupported: t('tpsl-staged-stop-loss-rules-must-execute'),
  too_many_stages: t('tpsl-staged-exits-allow-most-6-fixed'),
  duplicate_trigger: t('tpsl-staged-rules-must-have-distinct-trigger'),
  sizing_required: t('tpsl-roi-pnl-needs-order-sizing'),
};

export function useAmendPerpPlanOrder() {
  const queryClient = useQueryClient();
  const invalidate = () => invalidateActivity(queryClient);
  return useMutation({
    mutationKey: ['perp_plan_order_amend'],
    mutationFn: async (req: AccountScoped<AmendPerpPlanOrderRequest>) =>
      unwrap<{ amended: true; triggerPrice?: string }>(
        await api.perps['plan-orders'].amend.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (r, req) => {
      const triggerPrice = r.triggerPrice ?? req.triggerPrice;
      void patchPlanOrderCache(queryClient, {
        planOrderId: req.planOrderId,
        ...(triggerPrice !== undefined ? { triggerPrice } : {}),
        ...(req.triggerSource !== undefined
          ? { triggerSource: req.triggerSource }
          : {}),
        ...(req.execution !== undefined ? { execution: req.execution } : {}),
        ...(req.execution === 'market'
          ? { price: null }
          : req.price !== undefined
            ? { price: req.price }
            : {}),
        ...(req.quantity !== undefined ? { quantity: req.quantity } : {}),
      });
      invalidate();
      toast.success(t('perp-trigger-order-amended'));
    },
    onError: (e: Error) => {
      invalidate();
      toastAmendError(e, planAmendErrorText(e));
    },
  });
}

export function useAmendPerpPlanOrderTpsl() {
  const queryClient = useQueryClient();
  const invalidate = () => invalidateActivity(queryClient);
  return useMutation({
    mutationKey: ['perp_plan_order_tpsl_amend'],
    mutationFn: async (req: AccountScoped<AmendPerpPlanOrderTpslRequest>) =>
      unwrap<{ amended: true }>(
        await api.perps['plan-orders'].tpsl.amend.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: () => {
      invalidate();
      toast.success(t('perp-tp-sl-amended'));
    },
    onError: (e: Error) => {
      invalidate();
      toastAmendError(e, e.message);
    },
  });
}

function legCachePatch(
  leg: 'takeProfit' | 'stopLoss',
  v: {
    triggerPrice?: string;
    source?: 'last' | 'mark' | 'index';
    execution?: 'market' | 'limit';
    orderPrice?: string;
  },
): Partial<Record<'takeProfit' | 'stopLoss', TpslLegCachePatch>> {
  const patch: TpslLegCachePatch = {
    ...(v.triggerPrice !== undefined ? { triggerPrice: v.triggerPrice } : {}),
    ...(v.source !== undefined ? { source: v.source } : {}),
    ...(v.execution !== undefined ? { execution: v.execution } : {}),
    ...(v.execution === 'market'
      ? { orderPrice: null }
      : v.orderPrice !== undefined
        ? { orderPrice: v.orderPrice }
        : {}),
  };
  return Object.keys(patch).length > 0 ? { [leg]: patch } : {};
}

export function useAmendPerpPositionTpsl() {
  const queryClient = useQueryClient();
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_position_tpsl_amend'],
    mutationFn: async (req: AccountScoped<AmendPerpPositionTpslRequest>) =>
      unwrap<{ amended: true }>(
        await api.perps.positions.tpsl.amend.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (_r, req) => {
      void patchExchangeTpslCache(queryClient, {
        orderId: req.orderId,
        legs: {
          ...legCachePatch('takeProfit', {
            triggerPrice: req.takeProfitTriggerPrice,
            source: req.takeProfitTriggerSource,
            execution: req.takeProfitExecution,
            orderPrice: req.takeProfitOrderPrice,
          }),
          ...legCachePatch('stopLoss', {
            triggerPrice: req.stopLossTriggerPrice,
            source: req.stopLossTriggerSource,
            execution: req.stopLossExecution,
            orderPrice: req.stopLossOrderPrice,
          }),
        },
      });
      invalidate();
      toast.success(t('perp-tp-sl-amended'));
    },
    onError: (e: Error) => {
      invalidate();
      toastAmendError(e, e.message);
    },
  });
}

export function useCancelPerpPositionTpsl() {
  const invalidate = usePerpInvalidate();
  return useMutation({
    mutationKey: ['perp_position_tpsl_cancel'],
    mutationFn: async (req: AccountScoped<CancelPerpPositionTpslRequest>) =>
      unwrap<{ canceled: true; canceledLegs: ('takeProfit' | 'stopLoss')[] }>(
        await api.perps.positions.tpsl.cancel.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: (res) => {
      invalidate();
      const labels = res.canceledLegs.map((l) =>
        l === 'takeProfit' ? t('perp-take-profit') : t('perp-stop-loss'),
      );
      toast.success(
        labels.length > 1
          ? t('perp-canceled-v0-they-shared-one-order', {
              v0: labels.join(' + '),
            })
          : t('perp-v0-canceled', {
              v0: labels[0] ?? t('perp-protection-order'),
            }),
      );
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export function useSetPerpProtection(
  opts: { successText?: () => string | undefined } = {},
) {
  const invalidate = usePerpInvalidate();
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['perp_position_protection'],
    mutationFn: async (req: AccountScoped<PerpProtectionSetRequestInput>) =>
      unwrap<PerpProtectionSetReceipt>(
        await api.perps.positions.protection.$put({ json: req }),
        req.exchange,
      ),
    onSuccess: (r) => {
      invalidate();
      invalidateActivity(queryClient);
      if (r.ok)
        toast.success(opts.successText?.() ?? t('perp-protection-updated'));
      else {
        const missed = r.items.filter((i) => !i.ok);
        const unknownAmends = missed.every(
          (i) => i.action === 'amended' && i.ackUnknown === true,
        );
        toast.warning(
          unknownAmends
            ? t('tpsl-legs-outcome-unknown-refreshed', {
                unknown: missed.length,
              })
            : t('perp-protection-partly-updated'),
        );
      }
    },
    onError: (e: Error) => {
      invalidate();
      invalidateActivity(queryClient);
      if (e instanceof PerpRequestError && e.code === 'protection_stale')
        return;
      toast.error(e.message);
    },
  });
}

export function useSetPerpInflightProtection(
  opts: { onOutcomeUnknown?: (req: InflightProtectionSubmit) => void } = {},
) {
  const invalidate = usePerpInvalidate();
  const queryClient = useQueryClient();
  const refresh = () => {
    invalidate();
    invalidateActivity(queryClient);
  };
  const onUnknown = useRef(opts.onOutcomeUnknown);
  onUnknown.current = opts.onOutcomeUnknown;
  return useMutation({
    mutationKey: ['perp_inflight_protection'],
    mutationFn: async (req: InflightProtectionSubmit) =>
      unwrap<PerpInflightProtectionSetReceipt>(
        await api.perps.orders.protection.$put({ json: req }),
        req.exchange,
      ),
    onSuccess: (r, req) => {
      unknownKeys.delete(req.idempotencyKey);
      refresh();
      if (r.ok) {
        toast.success(t('perp-inflight-updated'));
        return;
      }
      const missed = r.items.filter((i) => !i.ok);
      if (missed.some((i) => i.error === 'migrate_unknown')) {
        toast.warning(t('perp-inflight-migrate-unknown'));
      } else if (missed.some((i) => i.error === 'migrate_failed')) {
        toast.error(t('perp-migrate-failed-original-kept'));
      } else {
        toast.warning(t('perp-inflight-partly-updated'));
      }
    },
    onError: (e: Error, req) => {
      refresh();
      if (inflightOutcomeUnknown(e, unknownKeys.has(req.idempotencyKey))) {
        unknownKeys.add(req.idempotencyKey);
        const handler = onUnknown.current;
        if (handler) handler(req);
        else toast.warning(t('perp-inflight-outcome-unknown'));
        return;
      }
      unknownKeys.delete(req.idempotencyKey);
      const code = e instanceof PerpRequestError ? e.code : undefined;
      if (code === 'protection_stale') {
        toast.warning(t('perp-inflight-stale'));
        return;
      }
      if (code === 'idempotency_conflict') {
        toast.warning(t('perp-inflight-idempotency-conflict'));
        return;
      }
      if (code === 'source_partially_filled' || code === 'source_triggered')
        return;
      toast.error(e.message);
    },
  });
}

export type InflightProtectionSubmit =
  AccountScoped<PerpInflightProtectionSetRequestInput> & {
    idempotencyKey: string;
  };

const unknownKeys = new Set<string>();

export function newInflightIdempotencyKey(): string {
  return `ip-${crypto.randomUUID().replace(/-/g, '')}`;
}

export function inflightOutcomeUnknown(
  e: unknown,
  previousUnknown = false,
): boolean {
  if (!(e instanceof PerpRequestError)) return true;
  if (previousUnknown && e.code === 'amend_in_progress') return true;
  return e.status >= 500 && e.status !== 501;
}

export function useSwitchPerpAccountMode() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['perp_account_mode'],
    mutationFn: async (req: AccountScoped<SwitchPerpAccountModeRequest>) =>
      unwrap<{ ok: true }>(
        await api.perps.account.mode.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['perp-account'] });
      toast.success(t('perp-account-mode-switched-can-trade-now'));
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function usePerpTakerFeeRate(
  exchange: ExchangeId | undefined,
  symbol: string,
): number | undefined {
  const accountId = useTradeAccountId(exchange);
  const q = useQuery({
    queryKey: ['perp-fee-rate', exchange, accountId, symbol],
    queryFn: async ({ signal }) => {
      const res = await api.perps['fee-rate'].$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
            symbol,
          },
        },
        queryInit(signal),
      );
      if (!res.ok) return {};
      return res.json();
    },
    enabled: exchange !== undefined && symbol !== '',
    staleTime: 60 * 60_000,
    retry: false,
  });
  return q.data?.takerFeeRate;
}

export function usePerpLeverageInfo(
  exchange: ExchangeId | undefined,
  symbol: string,
  marginMode: PerpMarginMode,
  accountOverride?: string,
) {
  const selected = useTradeAccountId(exchange);
  const accountId = accountOverride ?? selected;
  return useQuery({
    queryKey: ['perp-leverage', exchange, accountId, symbol, marginMode],
    queryFn: async ({ signal }) => {
      const res = await api.perps.leverage.$get(
        {
          query: {
            exchange: exchange as ExchangeId,
            ...(accountId ? { accountId } : {}),
            symbol,
            marginMode,
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error(t('perp-failed-load-leverage-settings'));
      return res.json();
    },
    enabled: exchange !== undefined && symbol !== '',
    staleTime: 60_000,
    retry: false,
  });
}

export function useNativePlanUnavailable(
  exchange: ExchangeId,
  symbol: string,
  marginMode: PerpMarginMode | undefined,
  accountId?: string,
): boolean {
  const q = usePerpLeverageInfo(
    exchange,
    symbol,
    marginMode ?? 'cross',
    accountId,
  );
  return q.data?.planReduceOnlySupported === false;
}

export function usePerpMaxOpen(
  req: PerpMaxOpenRequest | undefined,
  livePrice?: string,
) {
  return useQuery({
    queryKey: ['perp-max-open', req],
    queryFn: async ({ signal }): Promise<PerpMaxOpenInfo> => {
      const q = req as PerpMaxOpenRequest;
      const res = await api.perps['max-open'].$get(
        {
          query: {
            ...q,
            longLeverage: String(q.longLeverage),
            shortLeverage: String(q.shortLeverage),
          },
        },
        queryInit(signal),
      );
      if (!res.ok) return {};
      return res.json();
    },
    enabled: req !== undefined,
    staleTime: 5_000,
    refetchInterval: 30_000,
    placeholderData: (prev, prevQuery) => {
      const p = prevQuery?.queryKey[1] as PerpMaxOpenRequest | undefined;
      if (prev === undefined || p === undefined || req === undefined) {
        return undefined;
      }
      const { price: _a, ...prevRest } = p;
      const { price: _b, ...rest } = req;
      return JSON.stringify(prevRest) === JSON.stringify(rest)
        ? maxOpenAtPrice(prev, p.price, req.price)
        : undefined;
    },
    select: (data) =>
      livePrice === undefined || req === undefined
        ? data
        : maxOpenAtPrice(data, req.price, livePrice),
    retry: false,
  });
}

export function useAdjustPerpMargin() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['perp_margin'],
    mutationFn: async (req: AccountScoped<AdjustPerpMarginRequest>) =>
      unwrap<{ ok: true }>(
        await api.perps.margin.$post({ json: req }),
        req.exchange,
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['perp-positions'] });
      void queryClient.invalidateQueries({ queryKey: ['perp-account'] });
    },
    onError: (e) => {
      if (e instanceof PerpRequestError && e.code === 'POSITION_NOT_FOUND') {
        void queryClient.invalidateQueries({ queryKey: ['perp-positions'] });
      }
    },
  });
}

export function useSetPerpLeverage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['perp_leverage'],
    mutationFn: async (req: AccountScoped<SetPerpLeverageRequest>) =>
      unwrap<{ ok: true }>(
        await api.perps.leverage.$post({ json: req }),
        req.exchange,
      ),
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['perp-positions'] });
      void queryClient.invalidateQueries({ queryKey: ['perp-account'] });
      void queryClient.invalidateQueries({ queryKey: ['perp-leverage'] });
    },
  });
}
