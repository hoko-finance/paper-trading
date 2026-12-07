import type {
  OptionChain,
  OptionQuote,
  OptionSettle,
  OptionUnderlying,
  TpslRulesUpsert,
  TpslTemplate,
} from '@hoko/schemas';
import { isPremiumAxisSource } from '@hoko/schemas';
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
  DateTimePicker,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, Info } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ActionHint, Hint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import {
  OptionActivityPanel,
  scrollToOptionActivity,
  useOptionOpenOrders,
} from '@/components/option-activity-panel';
import {
  effectiveOptionPriceType,
  OptionCandlePriceSelect,
  OptionChartPanel,
  OptionChartTab,
} from '@/components/option-chart-panel';
import { OptionChartSheet } from '@/components/option-chart-sheet';
import {
  markLeverage,
  OptionMarketSummary,
} from '@/components/option-market-summary';
import {
  OptionStatScroller,
  OptionStatStrip,
} from '@/components/option-stat-strip';
import { breadcrumbState } from '@/components/page-breadcrumb';
import {
  ConfirmCostCaveat,
  ConfirmExecutionNote,
  ConfirmPriceValue,
  type ConfirmPricingForm,
} from '@/components/pro-order/confirm-pricing';
import { FieldLabel } from '@/components/pro-order/field-label';
import { OrderTypeTabs } from '@/components/pro-order/order-type-tabs';
import {
  PlanTriggerFields,
  planPriceLabel,
} from '@/components/pro-order/plan-trigger-fields';
import { PriceFields } from '@/components/pro-order/price-fields';
import { TifSelect } from '@/components/pro-order/tif-select';
import {
  PRICE_INPUT_RE,
  priceTakenAtTrigger,
  useProOrderForm,
  useSelfCrossOrders,
} from '@/components/pro-order/use-pro-order-form';
import { ScrollTopButton } from '@/components/scroll-top-button';
import { OptionAdhocTpslDialog } from '@/components/tpsl/option-adhoc-tpsl-dialog';
import { TemplateSelectBody } from '@/components/tpsl/template-select-body';
import { TpslTemplateDetailSheet } from '@/components/tpsl-template-detail';
import {
  TradeNoteOrderEntry,
  tradeNoteOneLine,
  useOrderNoteDraft,
} from '@/components/trade-note/order-entry';
import { useMarketChannel } from '@/hooks/use-market-ws';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useOption24hStats } from '@/hooks/use-option-market';
import { useStaleTick } from '@/hooks/use-stale-tick';
import { type MessageKey, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { api, queryInit } from '@/lib/api';
import {
  displayTzLabel,
  fmtDate,
  fmtHourMinute,
  fmtInputValue,
  fmtMonthDay,
  parseInputValue,
} from '@/lib/display-time';
import {
  useExchangeAccounts,
  useExchangeSimulated,
  useMarketEnvError,
  usePortfolio,
} from '@/lib/exchange-accounts';
import { EXCHANGE_SIGNUPS } from '@/lib/exchange-signup';
import { optionSignupCtaLabel } from '@/lib/exchange-signup-copy';
import { hostOptionSettles, hostOptionUnderlyings } from '@/lib/host-options';
import {
  LoadErrorLine,
  PageLoadAlert,
  useReportLoadError,
} from '@/lib/load-errors';
import {
  livePollInterval,
  marketEnvOf,
  optionChannel,
  optionQuotesLive,
  restInterval,
  shouldBlankLiveTable,
} from '@/lib/market-live';
import {
  OptionEligibilityGate,
  OrderConfirmShell,
  OrderErrorNotice,
  OrderPlacedView,
  OrderScheduledView,
  useOptionEligibility,
  useOptionMaxAvail,
  usePlaceProOrder,
  useProOrderIdempotencyKey,
} from '@/lib/option-orders';
import { settleCcyOf, usdSettleCcy } from '@/lib/option-settle-ccy';
import { fallbackPriceStep } from '@/lib/option-tick';
import { fmtPrice } from '@/lib/price-format';
import {
  premiumDecayWarning,
  TEMPLATE_ADHOC_ID,
  TEMPLATE_MANAGE_ID,
  TEMPLATE_NONE_ID,
  TEMPLATE_NONE_OPTION,
  type TpslPreviewCtx,
  toTemplateOptions,
  useTpslTemplates,
  withAdhocOption,
} from '@/lib/tpsl-templates';
import {
  decodeTradeTarget,
  encodeTradeTarget,
  useSetTradeAccount,
  useTradeAccount,
  useTradeTargetLabel,
  useTradeTargetOptions,
} from '@/lib/trade-account';
import type { TradePanelTab } from '@/lib/trade-page-carry';
import { entrySourceLabel } from '@/lib/trigger-source-labels';
import { truncFixed, truncTo } from '@/lib/truncate';
import { TTL_INPUT_RE } from '@/lib/ttl';
import {
  FRESH_MS,
  isFresh,
  type LiveEntry,
  liveKey,
  useMarketStore,
} from '@/stores/market';
import { tradeNoteDraftKey } from '@/stores/trade-note-drafts';
import { useUiStore } from '@/stores/ui';

const OPTION_EXCHANGES = [
  { id: 'okx', name: 'OKX' },
  { id: 'deribit', name: 'Deribit' },
] as const;
export type OptionExchangeId = (typeof OPTION_EXCHANGES)[number]['id'];

const UNDERLYING_NAMES: Record<OptionUnderlying, string> = {
  BTC: 'Bitcoin',
  ETH: 'Ethereum',
  SOL: 'Solana',
  XRP: 'XRP',
  HYPE: 'Hyperliquid',
};
interface UnderlyingMeta {
  symbol: OptionUnderlying;
  name: string;
  settles: readonly OptionSettle[];
}
const underlyingsOf = (exchange: OptionExchangeId): UnderlyingMeta[] =>
  hostOptionUnderlyings(exchange).map((symbol) => ({
    symbol,
    name: UNDERLYING_NAMES[symbol],
    settles: hostOptionSettles(exchange, symbol),
  }));

const settleLabel = (exchange: string, settle: OptionSettle): string =>
  settle === 'coin' ? t('option-settle-toggle-coin') : usdSettleCcy(exchange);

export interface ProCarryState {
  exchange?: OptionExchangeId;
  settle?: OptionSettle;
  expiryTs?: number;
  strike?: number;
  side?: Side;
  lots?: number;
  templateId?: string;
  adhoc?: { template: TpslTemplate; rules: TpslRulesUpsert };
  panel?: TradePanelTab;
}

const DAY_MS = 86_400_000;

function useExpiries(
  exchange: OptionExchangeId,
  underlying: OptionUnderlying,
  settle: OptionSettle,
) {
  const simulated = useExchangeSimulated(exchange);
  return useQuery({
    queryKey: ['opt-expiries', exchange, underlying, settle, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.options.expiries.$get(
        {
          query: {
            exchange,
            underlying,
            settle,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: simulated !== undefined,
    staleTime: 60_000,
  });
}

function useChain(
  exchange: OptionExchangeId,
  underlying: OptionUnderlying,
  settle: OptionSettle,
  expiryTs: number | undefined,
) {
  const simulated = useExchangeSimulated(exchange);
  const env = marketEnvOf(simulated);
  const wsChannel = optionChannel(exchange, env, underlying, expiryTs);
  useMarketChannel(wsChannel);

  const query = useQuery({
    queryKey: ['opt-chain', exchange, underlying, settle, expiryTs, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.options.chain.$get(
        {
          query: {
            exchange,
            underlying,
            settle,
            expiryTs: String(expiryTs),
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal, 15_000),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: expiryTs !== undefined && simulated !== undefined,
    refetchInterval: restInterval([wsChannel], FRESH_MS.option, 5_000),
    refetchIntervalInBackground: true,
    retry: false,
  });

  const liveQuotes = useMarketStore((s) => s.optionQuotes);
  const data = useMemo(
    () =>
      query.data
        ? {
            ...query.data,
            quotes: query.data.quotes.map((q) => {
              const entry = liveQuotes[liveKey(exchange, env, q.ref.symbol)];
              return quoteIsLive(entry, q) ? entry.data : q;
            }),
          }
        : undefined,
    [query.data, liveQuotes, exchange, env],
  );

  useStaleTick(query.isError, FRESH_MS.option);
  const liveCount = data
    ? data.quotes.reduce(
        (n, q) =>
          quoteIsLive(liveQuotes[liveKey(exchange, env, q.ref.symbol)], q)
            ? n + 1
            : n,
        0,
      )
    : 0;
  const quotesLive = optionQuotesLive(liveCount, data?.quotes.length ?? 0);
  return { ...query, data, quotesLive };
}

function quoteIsLive(
  entry: LiveEntry<OptionQuote> | undefined,
  q: { quoteTs: number },
): entry is LiveEntry<OptionQuote> {
  return (
    entry !== undefined &&
    isFresh(entry, FRESH_MS.option) &&
    entry.data.quoteTs >= q.quoteTs
  );
}

function useBook(exchange: OptionExchangeId, symbol: string | undefined) {
  const simulated = useExchangeSimulated(exchange);

  const query = useQuery({
    queryKey: ['opt-book', exchange, symbol, simulated],
    queryFn: async ({ signal }) => {
      const res = await api.options.book.$get(
        {
          query: {
            exchange,
            symbol: symbol!,
            simulated: simulated ? 'true' : 'false',
          },
        },
        queryInit(signal),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: symbol !== undefined && simulated !== undefined,
    refetchInterval: livePollInterval(2_000),
    refetchIntervalInBackground: true,
    retry: false,
  });

  return query;
}

type Side = 'call' | 'put';

interface StrikeRow {
  strike: number;
  call?: OptionQuote;
  put?: OptionQuote;
}

function toStrikeRows(chain: OptionChain): { rows: StrikeRow[]; spot: number } {
  const spot = Number(chain.quotes[0]?.underlyingPrice ?? 0);
  const byStrike = new Map<number, StrikeRow>();
  for (const q of chain.quotes) {
    const [, , strikeStr, cp] = q.ref.symbol.split('-');
    const strike = Number(strikeStr);
    if (!Number.isFinite(strike)) continue;
    const row =
      byStrike.get(strike) ?? byStrike.set(strike, { strike }).get(strike)!;
    if (cp === 'C') row.call = q;
    else row.put = q;
  }
  return {
    rows: [...byStrike.values()].sort((a, b) => a.strike - b.strike),
    spot,
  };
}

function forwardPrice(
  rows: StrikeRow[],
  spot: number,
  premiumToUsd: number,
): number | undefined {
  let best: { dist: number; f: number } | undefined;
  for (const r of rows) {
    if (!r.call || !r.put) continue;
    const dist = Math.abs(r.strike - spot);
    if (!best || dist < best.dist) {
      best = {
        dist,
        f:
          r.strike +
          (Number(r.call.markPrice) - Number(r.put.markPrice)) * premiumToUsd,
      };
    }
  }
  return best?.f ?? (spot > 0 ? spot : undefined);
}

type Moneyness = 'ITM' | 'ATM' | 'OTM';

const MONEYNESS_TIP = {
  ITM: 'option-moneyness-itm-tip',
  ATM: 'option-moneyness-atm-tip',
  OTM: 'option-moneyness-otm-tip',
} as const satisfies Record<Moneyness, MessageKey>;

function moneyness(
  strike: number,
  side: Side,
  fwd: number,
  atmStrikes: Set<number>,
): Moneyness {
  if (atmStrikes.has(strike)) return 'ATM';
  const callItm = strike < fwd;
  return (side === 'call' ? callItm : !callItm) ? 'ITM' : 'OTM';
}

const moneynessClass = (
  m: Moneyness | undefined,
  side: Side,
  otmClass = 'text-faint',
) =>
  m === 'ITM'
    ? side === 'call'
      ? 'text-up font-semibold'
      : 'text-down font-semibold'
    : m === 'ATM'
      ? 'text-primary'
      : otmClass;

const SWEET_DELTA = [25, 40] as const;
const isSweetDelta = (q: OptionQuote | undefined) => {
  const d = deltaPct(q);
  return d !== undefined && d >= SWEET_DELTA[0] && d <= SWEET_DELTA[1];
};

const fmtInt = (n: number) => n.toLocaleString('en-US');
const fmtUsd = (n: number, dp = 2) =>
  truncTo(n, dp).toLocaleString('en-US', {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  });
const fmtLots = (n: number) =>
  n >= 1000
    ? `${truncFixed(n / 1000, n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}K`
    : String(truncTo(n, 0));
const deltaPct = (q: OptionQuote | undefined) =>
  q?.greeks ? truncTo(Math.abs(Number(q.greeks.delta)) * 100, 0) : undefined;
const fmtDelta = (q: OptionQuote | undefined) => {
  const d = deltaPct(q);
  return d === undefined ? 'Δ—' : `Δ${d}`;
};
const fmtCoin = (n: number) =>
  Number.isFinite(n) ? String(truncTo(n, 6)) : '—';

const bjDate = (ts: number) =>
  new Date(ts).toLocaleDateString('en-CA', { timeZone: 'Asia/Shanghai' });
const daysAfter = (ts: number) =>
  Math.round(
    (new Date(bjDate(ts)).getTime() - new Date(bjDate(Date.now())).getTime()) /
      DAY_MS,
  );
const fmtDaysAfter = (ts: number) => {
  const d = daysAfter(ts);
  return d <= 0 ? t('option-today') : t('option-in-d-d', { d });
};

const fmtExpiryMoment = (ts: number) => {
  const time = `${fmtHourMinute(ts)} ${displayTzLabel(ts)}`;
  return fmtDate(ts) === bjDate(ts) ? time : `${fmtMonthDay(ts)} ${time}`;
};

const fmtCountdown = (ms: number | undefined) => {
  if (ms === undefined || !Number.isFinite(ms)) return '—';
  if (ms <= 0) return t('option-expired');
  const mins = Math.floor(ms / 60_000);
  const days = Math.floor(mins / 1440);
  const p = (n: number) => String(n).padStart(2, '0');
  return t('option-v0-v1-h-v2-m', {
    v0: days > 0 ? t('option-days-short', { days }) : '',
    v1: p(Math.floor(mins / 60) % 24),
    v2: p(mins % 60),
  });
};

const QUICK_EXPIRY_COUNT = 8;

const PREFIX_SELECT_CLS =
  'border-transparent bg-transparent hover:border-transparent focus-visible:border-transparent';

const FIELD_BOX_CLS =
  'flex h-12 items-center gap-2 rounded-md border border-input bg-card px-2 hover:border-primary focus-within:border-primary';

const QTY_INPUT_RE = /^\d*(\.\d{0,4})?$/;

function Skel({ className }: { className?: string }) {
  return (
    <span
      aria-hidden
      className={`inline-block animate-pulse rounded bg-secondary align-middle ${className ?? ''}`}
    />
  );
}

const BOOK_DEPTH = 10;
const NARROW_DEPTH = 5;
const deepRowClass = (i: number) => (i < NARROW_DEPTH ? '' : 'hidden lg:flex');

function BookSideSkeleton() {
  return (
    <div className='flex flex-col gap-0.5'>
      {Array.from({ length: BOOK_DEPTH }, (_, i) => i).map((i) => (
        <div
          key={i}
          className={`flex h-3.5 items-center justify-between gap-1.5 px-1 sm:h-4 ${deepRowClass(i)}`}
        >
          <Skel className='h-2.5 w-11' />
          <Skel className='h-2.5 w-5' />
        </div>
      ))}
    </div>
  );
}

function BookSide({
  levels,
  lotOf,
  side,
  onPick,
}: {
  levels: [string, string][];
  lotOf: (baseSize: string) => number;
  side: 'bid' | 'ask';
  onPick: (price: string, index: number) => void;
}) {
  const max = Math.max(...levels.map(([, sz]) => Number(sz)), 0);
  if (!levels.length)
    return <div className='py-1 font-mono text-faint text-xs'>—</div>;
  return (
    <div className='flex flex-col gap-0.5 font-mono text-[10px] sm:text-[11px]'>
      {levels.map(([px, sz], i) => (
        <ActionHint
          // biome-ignore lint/suspicious/noArrayIndexKey: book levels are located by index; there's no more stable identifier
          key={`${px}-${i}`}
          side='left'
          text={
            i === 0
              ? t('option-used-order-price-v0', {
                  v0:
                    side === 'bid' ? t('order-best-bid') : t('order-best-ask'),
                })
              : t('option-used-order-price-custom')
          }
        >
          <button
            type='button'
            onClick={() => onPick(px, i)}
            className={`relative flex justify-between gap-1.5 px-1 hover:bg-secondary/60 ${deepRowClass(i)}`}
          >
            <span
              className={`absolute inset-y-0 right-0 ${side === 'bid' ? 'bg-up-muted/40' : 'bg-down-muted/40'}`}
              style={{ width: max > 0 ? `${(Number(sz) / max) * 100}%` : 0 }}
              aria-hidden
            />
            <span
              className={`relative ${side === 'bid' ? 'text-up' : 'text-down'}`}
            >
              {px}
            </span>
            <span className='relative text-muted-foreground'>
              {fmtLots(lotOf(sz))}
            </span>
          </button>
        </ActionHint>
      ))}
    </div>
  );
}

const FALLBACK_QTY_INPUT = '0.01';

export function OptionsProPage() {
  const setOptionMode = useUiStore((s) => s.setOptionMode);
  useEffect(() => setOptionMode('pro'), [setOptionMode]);
  const navigate = useNavigate();
  const location = useLocation();
  const carry = (location.state ?? undefined) as ProCarryState | undefined;
  const { asset: storedAsset, setAsset } = useUiStore();
  const [exchangeChoice, setExchangeChoice] = useState<OptionExchangeId | null>(
    OPTION_EXCHANGES.some((e) => e.id === carry?.exchange)
      ? carry!.exchange!
      : null,
  );
  const [settleChoice, setSettleChoice] = useState<OptionSettle | null>(
    carry?.settle ?? null,
  );
  const [underlyingOpen, setUnderlyingOpen] = useState(false);
  const [expiryChoice, setExpiryChoice] = useState<number | null>(
    carry?.expiryTs ?? null,
  );
  const [expiryOpen, setExpiryOpen] = useState(false);
  const [strikeOpen, setStrikeOpen] = useState(false);
  const [selection, setSelection] = useState<{
    strike: number;
    side: Side;
  } | null>(
    carry?.strike !== undefined && carry.side
      ? { strike: carry.strike, side: carry.side }
      : null,
  );
  const [qtyInput, setQtyInput] = useState<string | null>(
    carry?.lots ? String(carry.lots) : null,
  );
  const [qtyUnit, setQtyUnit] = useState<'coin' | 'lot'>(
    carry?.lots ? 'lot' : 'coin',
  );
  const [templateChoice, setTemplateChoice] = useState<string | null>(
    carry?.templateId ?? null,
  );
  const [adhoc, setAdhoc] = useState<{
    template: TpslTemplate;
    rules: TpslRulesUpsert;
  } | null>(carry?.adhoc ?? null);
  const [adhocOpen, setAdhocOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [tpslDetailOpen, setTpslDetailOpen] = useState(false);
  const form = useProOrderForm({
    onSwitchTab: () => {
      setQtyInput(null);
      setQtyUnit('coin');
      setTemplateChoice(null);
      setAdhoc(null);
    },
  });
  const {
    priceMode,
    setPriceMode,
    customPrice,
    setCustomPrice,
    triggerPrice,
    closeAt,
    setCloseAt,
    ttlInput,
    setTtlInput,
    ttlUnit,
    setTtlUnit,
  } = form;

  const { data: accounts } = useExchangeAccounts();
  const boundIds = useMemo(
    () => new Set((accounts ?? []).map((a) => a.exchange)),
    [accounts],
  );
  const exchange: OptionExchangeId =
    exchangeChoice ??
    OPTION_EXCHANGES.find((e) => boundIds.has(e.id))?.id ??
    'okx';
  const exMeta = OPTION_EXCHANGES.find((e) => e.id === exchange)!;
  const isBound = boundIds.has(exchange);
  const targetLabel = useTradeTargetLabel();
  const tradeAccount = useTradeAccount(exchange);
  const accountId = tradeAccount?.id;
  const setTradeAccount = useSetTradeAccount();
  const tradeTargets = useTradeTargetOptions(OPTION_EXCHANGES);
  const simulated = useExchangeSimulated(exchange);
  const switchTarget = (value: string) => {
    const target = decodeTradeTarget(value);
    const id = target.exchange as OptionExchangeId;
    if (target.accountId) setTradeAccount(id, target.accountId);
    if (id === exchange) {
      if (target.accountId !== accountId) setSelection(null);
      return;
    }
    switchExchange(id);
  };
  const switchExchange = (id: OptionExchangeId) => {
    if (id === exchange) return;
    setExchangeChoice(id);
    setExpiryChoice(null);
    setSelection(null);
  };

  const underlyings = underlyingsOf(exchange);
  const underMeta =
    underlyings.find((u) => u.symbol === storedAsset) ?? underlyings[0]!;
  const asset = underMeta.symbol;
  const settle: OptionSettle =
    settleChoice && underMeta.settles.includes(settleChoice)
      ? settleChoice
      : underMeta.settles[0]!;
  const settleCcy = settleCcyOf(exchange, settle, asset);
  const switchSettle = (s: OptionSettle) => {
    if (s === settle) return;
    setSettleChoice(s);
    setExpiryChoice(null);
    setSelection(null);
  };
  const fmtSettleAmt = (n: number) =>
    settle === 'coin' ? fmtCoin(n) : fmtUsd(n);

  const expiriesQ = useExpiries(exchange, asset, settle);
  const envError = useMarketEnvError();
  const expiriesPending = envError === undefined && expiriesQ.isPending;
  const expiries = expiriesQ.data ?? [];
  const expiryTs =
    expiryChoice !== null && expiries.includes(expiryChoice)
      ? expiryChoice
      : expiries[0];
  const [nowMin, setNowMin] = useState(() => Math.floor(Date.now() / 60_000));
  useEffect(() => {
    const id = setInterval(
      () => setNowMin(Math.floor(Date.now() / 60_000)),
      1000,
    );
    return () => clearInterval(id);
  }, []);
  const toExpiryMs =
    expiryTs !== undefined ? expiryTs - nowMin * 60_000 : undefined;
  const pickExpiry = (ts: number) => {
    setExpiryChoice(ts);
    setSelection(null);
    setExpiryOpen(false);
    if (closeAt && closeAt > fmtInputValue(ts)) setCloseAt('');
  };

  const chainQ = useChain(exchange, asset, settle, expiryTs);
  const parsed = useMemo(
    () => (chainQ.data ? toStrikeRows(chainQ.data) : undefined),
    [chainQ.data],
  );
  const rows = parsed?.rows ?? [];
  const spot = parsed?.spot ?? 0;
  const quoteUsdFactor = settle === 'coin' ? spot : 1;
  const strikePending =
    envError === undefined &&
    (expiriesQ.isPending || (expiryTs !== undefined && chainQ.isPending));
  const chainBlank = shouldBlankLiveTable({
    failed: chainQ.isError,
    liveFromWs: chainQ.quotesLive,
    hasSnapshot: chainQ.data !== undefined,
  });
  const fwd = useMemo(
    () =>
      parsed
        ? forwardPrice(
            parsed.rows,
            parsed.spot,
            settle === 'coin' ? parsed.spot : 1,
          )
        : undefined,
    [parsed, settle],
  );
  const atmStrikes = useMemo(() => {
    const s = new Set<number>();
    if (fwd !== undefined && rows.length) {
      const below = rows.filter((r) => r.strike <= fwd).at(-1);
      const above = rows.find((r) => r.strike > fwd);
      if (below) s.add(below.strike);
      if (above) s.add(above.strike);
    }
    return s;
  }, [rows, fwd]);

  const selectedRow = selection
    ? rows.find((r) => r.strike === selection.strike)
    : undefined;
  if (selection && parsed && !selectedRow) setSelection(null);

  const strikeAnchor = selectedRow?.strike;
  const strikeCentered = useRef(false);
  const centerStrikeList = (list: HTMLDivElement | null) => {
    if (!list || strikeCentered.current) return;
    const el = list.querySelector<HTMLElement>('[data-strike-anchor]');
    if (!el) return;
    strikeCentered.current = true;
    const headH =
      list.querySelector<HTMLElement>('[data-strike-head]')?.offsetHeight ?? 0;
    list.scrollTop =
      el.offsetTop - headH - (list.clientHeight - headH - el.offsetHeight) / 2;
  };
  const quote = selection
    ? selection.side === 'call'
      ? selectedRow?.call
      : selectedRow?.put
    : undefined;
  const multiplier =
    Number(
      quote?.contractMultiplier ??
        chainQ.data?.quotes[0]?.contractMultiplier ??
        '0',
    ) || 0.01;
  const minTradeCoin =
    Number(
      quote?.minTradeSize ?? chainQ.data?.quotes[0]?.minTradeSize ?? '0',
    ) || 0;
  const selectedMoneyness =
    selection && fwd !== undefined
      ? moneyness(selection.strike, selection.side, fwd, atmStrikes)
      : undefined;

  const bookQ = useBook(exchange, quote?.ref.symbol);
  const bookTab = useUiStore((s) => s.optionBookTab);
  const narrow = useMediaQuery('(max-width: 767px)');
  const inlineTab = narrow ? 'book' : bookTab;
  const [chartSheet, setChartSheet] = useState(false);
  const orderFormRef = useRef<HTMLDivElement>(null);
  const tradeFromChart = () => {
    setChartSheet(false);
    let done = false;
    const go = () => {
      if (done) return;
      done = true;
      window.removeEventListener('popstate', onPop);
      requestAnimationFrame(() =>
        orderFormRef.current?.scrollIntoView({
          block: 'start',
          behavior: 'smooth',
        }),
      );
    };
    const onPop = () => go();
    window.addEventListener('popstate', onPop);
    setTimeout(go, 400);
  };
  const candleBasis = effectiveOptionPriceType(
    exchange,
    useUiStore((s) => s.optionCandlePriceType),
  );
  const setBookTab = useUiStore((s) => s.setOptionBookTab);
  const book = bookQ.data;
  const bids = (book?.bids ?? []).slice(0, BOOK_DEPTH) as [string, string][];
  const asks = (book?.asks ?? []).slice(0, BOOK_DEPTH) as [string, string][];
  const lotOf = (baseSize: string) => Number(baseSize) / multiplier;
  const askTopLots =
    asks[0] && Number(asks[0][1]) > 0 ? lotOf(asks[0][1]) : undefined;
  const bookPending = selection !== null && bookQ.isPending;
  const markPending = selection !== null && strikePending;

  const derivedPrice = !form.usesPriceOption
    ? quote?.ask?.price
    : priceMode === 'ask'
      ? quote?.ask?.price
      : priceMode === 'bid'
        ? quote?.bid?.price
        : priceMode === 'mark'
          ? quote && fmtCoin(Number(quote.markPrice))
          : undefined;
  const priceStr =
    form.usesPriceOption && priceMode === 'custom'
      ? customPrice
      : (derivedPrice ?? '');
  const priceNum = Number(priceStr) || 0;
  const pricingForm: ConfirmPricingForm = {
    isMarket: form.isMarket,
    isAdvanced: form.isAdvanced,
    isPlan: form.isPlan,
    usesPriceOption: form.usesPriceOption,
    priceMode,
    timeInForce: form.timeInForce,
    effectiveTtlForDisplay: form.effectiveTtlForDisplay,
  };
  const estPrice = priceNum;
  const perLotUsd = estPrice * quoteUsdFactor * multiplier;
  const perLotSettle = estPrice * multiplier;

  const pickBookPrice = (px: string, index: number, side: 'bid' | 'ask') => {
    if (index === 0 || form.isPlan) {
      setPriceMode(side === 'bid' ? 'bid' : 'ask');
      return;
    }
    setCustomPrice(px);
    setPriceMode('custom');
  };

  const qtyText =
    qtyInput ??
    (minTradeCoin > 0
      ? qtyUnit === 'lot'
        ? String(Math.round((minTradeCoin / multiplier) * 1e4) / 1e4)
        : String(minTradeCoin)
      : FALLBACK_QTY_INPUT);
  const qtyNum = Number(qtyText) || 0;
  const coinQty = qtyUnit === 'coin' ? qtyNum : qtyNum * multiplier;
  const lots = multiplier > 0 ? coinQty / multiplier : 0;
  const costSettle = coinQty * estPrice;
  const costUsd = costSettle * quoteUsdFactor;

  const { data: portfolio } = usePortfolio();
  const maxAvailQ = useOptionMaxAvail(exchange, quote?.ref.symbol);
  const { blocked: optionBlocked } = useOptionEligibility(exchange);
  const balanceAvailable = useMemo(() => {
    const accts = (portfolio?.accounts ?? []).filter(
      (a) =>
        a.exchange === exchange &&
        a.coinBalances &&
        (!accountId || a.accountId === accountId),
    );
    if (!accts.length) return undefined;
    return accts.reduce(
      (sum, a) =>
        sum +
        (a.coinBalances ?? [])
          .filter((b) => b.currency === settleCcy)
          .reduce((s, b) => s + Number(b.available), 0),
      0,
    );
  }, [portfolio, exchange, accountId, settleCcy]);
  const exchangeAvailable = maxAvailQ.data?.available;
  const available =
    exchangeAvailable !== undefined
      ? Number(exchangeAvailable)
      : balanceAvailable;
  const maxLots =
    available !== undefined && perLotSettle > 0
      ? Math.floor(available / perLotSettle)
      : 0;
  const setMax = () => {
    if (maxLots <= 0) return;
    setQtyInput(
      qtyUnit === 'lot'
        ? String(maxLots)
        : String(truncTo(maxLots * multiplier, 4)),
    );
  };
  const qtyOverMax =
    available !== undefined && perLotSettle > 0 && lots > 0 && lots > maxLots;
  const qtyBelowMin =
    minTradeCoin > 0 && coinQty > 0 && coinQty < minTradeCoin * (1 - 1e-9);
  const maxBuyText =
    available === undefined || perLotSettle <= 0
      ? '—'
      : qtyUnit === 'lot'
        ? t('option-maxlots-contract', { maxLots })
        : `${fmtCoin(maxLots * multiplier)} ${asset}`;

  const closeAtMin = fmtInputValue(Date.now());
  const closeAtMax =
    expiryTs !== undefined ? fmtInputValue(expiryTs) : undefined;

  const dirWord = selection?.side === 'put' ? t('order-put') : t('order-call');
  const templatesQ = useTpslTemplates();

  useReportLoadError('pro-account', t('option-account-info'), {
    isError: envError !== undefined,
    refetch: () => envError?.retry(),
  });
  useReportLoadError('pro-expiries', t('option-expiry'), expiriesQ);
  useReportLoadError('pro-chain', t('option-option-chain'), chainQ);
  useReportLoadError('pro-book', t('option-order-book'), bookQ);
  useReportLoadError('pro-tpsl', t('shell-tp-sl-strategies'), templatesQ);
  const baseTemplateOptions = useMemo(
    () => toTemplateOptions(templatesQ.data, 'option', 'pro'),
    [templatesQ.data],
  );
  const templateOptions = useMemo(
    () => withAdhocOption(baseTemplateOptions, adhoc?.template),
    [baseTemplateOptions, adhoc],
  );
  const templateId =
    templateChoice && templateOptions.some((o) => o.id === templateChoice)
      ? templateChoice
      : (templateOptions.find((o) => o.isDefault)?.id ?? TEMPLATE_NONE_ID);
  const activeTemplate =
    templateOptions.find((o) => o.id === templateId) ?? TEMPLATE_NONE_OPTION;
  const tpslPreviewCtx: TpslPreviewCtx = {
    anchorPremium: priceNum || undefined,
    optionType: selection?.side === 'put' ? 'put' : 'call',
    refPrices: { underlying: spot || undefined, spot: spot || undefined },
    fmtPremium: (n) =>
      settle === 'coin' ? `${fmtCoin(n)} ${asset}` : `$${fmtUsd(n)}`,
    fmtUsd: (n) => `$${fmtUsd(n)}`,
    ...(coinQty > 0 ? { premiumSize: coinQty } : {}),
    fmtPnl: (n) => {
      const sign = n >= 0 ? '+' : '-';
      const abs = Math.abs(n);
      return settle === 'coin'
        ? `${sign}${fmtCoin(abs)} ${asset}`
        : `${sign}$${fmtUsd(abs)}`;
    },
  };
  const decayWarn = premiumDecayWarning(expiryTs);
  const [decayAlert, setDecayAlert] = useState<string | null>(null);
  const decayAlerted = useRef(new Set<string>());
  const hasSelection = selection !== null;
  useEffect(() => {
    if (!decayWarn || !hasSelection) return;
    const key = String(expiryTs ?? '');
    if (decayAlerted.current.has(key)) return;
    decayAlerted.current.add(key);
    setDecayAlert(decayWarn);
  }, [decayWarn, hasSelection, expiryTs]);

  const ttlNum = Number(ttlInput) || 0;
  const ttlDesc =
    ttlNum > 0
      ? t('option-canceled-automatically-if-unfilled-after-ttlnum', {
          ttlNum,
          v1: ttlUnit === 'hour' ? t('option-hours') : t('option-minutes'),
        })
      : form.explicitNoTtl
        ? t('option-no-expiry-selected-remainder-rests-until')
        : form.effectiveTtlForDisplay !== undefined
          ? t(
              'option-leave-blank-default-effectivettlfordisplay-minutes-after',
              {
                effectiveTtlForDisplay: form.effectiveTtlForDisplay,
              },
            )
          : undefined;
  const iv = quote ? `${truncFixed(Number(quote.markIv) * 100, 1)}%` : '—';
  const deltaCell = quote?.greeks ? (
    <>
      <span className={isSweetDelta(quote) ? 'font-bold text-warning' : ''}>
        {truncFixed(Number(quote.greeks.delta), 2)}
      </span>
      {selectedMoneyness && selection && (
        <Hint
          text={t(MONEYNESS_TIP[selectedMoneyness])}
          className={`ml-1 text-[11px] underline decoration-dotted underline-offset-2 ${moneynessClass(
            selectedMoneyness,
            selection.side,
            'text-muted-foreground',
          )}`}
        >
          {selectedMoneyness}
        </Hint>
      )}
    </>
  ) : (
    '—'
  );
  const stats24h = useOption24hStats(
    exchange,
    quote?.ref.symbol ?? '',
    quote !== undefined,
  ).data;
  const fmtBaseQty = (v: string | undefined) => {
    const n = Number(v);
    return v !== undefined && Number.isFinite(n) ? truncFixed(n, 2) : '—';
  };
  const markNum = quote ? Number(quote.markPrice) : Number.NaN;
  const markLev = markLeverage(markNum, settle, spot);
  const change24h = stats24h?.change;
  const g = quote?.greeks;
  const phoneStats = [
    {
      key: 'index',
      label: t('option-summary-index'),
      value: spot > 0 ? fmtPrice(spot) : '—',
    },
    {
      key: 'mark',
      label: t('option-summary-mark-price'),
      value: Number.isFinite(markNum) ? fmtSettleAmt(markNum) : '—',
    },
    {
      key: 'change',
      label: t('option-stat-change-24h'),
      value:
        change24h === undefined ? (
          '—'
        ) : (
          <span className={change24h >= 0 ? 'text-up' : 'text-down'}>
            {change24h >= 0 ? '+' : ''}
            {truncFixed(change24h * 100, 2)}%
          </span>
        ),
    },
    { key: 'iv', label: t('option-stat-iv'), value: iv },
    {
      key: 'expiry',
      label: t('option-stat-expiry'),
      value: fmtCountdown(toExpiryMs),
    },
    {
      key: 'forward',
      label: t('option-stat-forward'),
      value: fwd !== undefined ? fmtPrice(fwd) : '—',
    },
    {
      key: 'oi',
      label: t('option-stat-oi', { ccy: asset }),
      value: fmtBaseQty(quote?.openInterest),
    },
    {
      key: 'vol',
      label: t('option-summary-volume-24h', { ccy: asset }),
      value: fmtBaseQty(quote?.volume24h),
    },
    { key: 'delta', label: 'Delta', value: deltaCell },
    {
      key: 'gamma',
      label: 'Gamma',
      value: g ? truncFixed(Number(g.gamma), 4) : '—',
    },
    {
      key: 'vega',
      label: 'Vega',
      value: g ? truncFixed(Number(g.vega), 1) : '—',
    },
    {
      key: 'theta',
      label: 'Theta',
      value: g ? truncFixed(Number(g.theta), 0) : '—',
    },
    {
      key: 'leverage',
      label: t('option-summary-leverage'),
      value: markLev !== undefined ? `${truncFixed(markLev, 2)}x` : '—',
    },
  ];
  const leverage =
    priceNum > 0
      ? settle === 'coin'
        ? 1 / priceNum
        : spot > 0
          ? spot / priceNum
          : undefined
      : undefined;

  const entryTriggerOn = form.isPlan && Number(triggerPrice) > 0;
  const planTriggerMissing = form.isPlan && !entryTriggerOn;
  const planReadback = entryTriggerOn
    ? t('option-when-source-reaches-v1-triggerprice-buy', {
        source: entrySourceLabel(form.triggerSource),
        v1: isPremiumAxisSource(form.triggerSource) ? '' : '$',
        triggerPrice,
        execPrice: planPriceLabel(priceMode === 'custom' ? 'ask' : priceMode),
        ttl:
          form.explicitTtl !== undefined && ttlUnit === 'hour'
            ? t('positions-hr-h', { hr: form.explicitTtl / 60 })
            : form.effectiveTtlForDisplay !== undefined
              ? t('positions-min-min', { min: form.effectiveTtlForDisplay })
              : t('tpsl-none'),
      })
    : undefined;
  const closeAtTs =
    form.usesCloseAt && closeAt ? parseInputValue(closeAt) : undefined;
  const ttlMinutes = form.explicitTtl;
  const maskedKey = tradeAccount?.apiKeyMasked;
  const lotsStr = String(Math.round(lots * 1e4) / 1e4);
  const orderM = usePlaceProOrder();
  const noteDraft = useOrderNoteDraft(
    tradeNoteDraftKey('option', accountId ?? exchange, asset),
  );
  const noteSent = form.isPlan ? undefined : noteDraft.doc;
  const idem = useProOrderIdempotencyKey();
  const openConfirm = () => {
    idem.renew();
    form.setCancelConflicts(false);
    setConfirmOpen(true);
  };
  const [highlightOrderId, setHighlightOrderId] = useState<string>();
  const closeConfirm = () => {
    if (orderM.isSuccess) {
      setQtyInput(null);
      setQtyUnit('coin');
    }
    setConfirmOpen(false);
    orderM.reset();
  };
  const openOrdersQ = useOptionOpenOrders();
  const crossingOrders = useSelfCrossOrders(
    openOrdersQ.data?.orders,
    quote?.ref.symbol,
    priceNum,
  );
  const viewPlacedOrder = () => {
    const data = orderM.data;
    setHighlightOrderId(
      data && !('scheduled' in data) ? data.exchangeOrderId : undefined,
    );
    closeConfirm();
    scrollToOptionActivity();
  };
  const submitOrder = () => {
    if (
      !quote ||
      expiryTs === undefined ||
      orderM.isPending ||
      planTriggerMissing
    )
      return;
    const note = form.isPlan ? undefined : noteDraft.take();
    orderM.mutate(
      {
        req: {
          ...form.buildRequest({
            exchange,
            underlying: asset,
            settle,
            expiryTs,
            symbol: quote.ref.symbol,
            quantity: lotsStr,
            ...(templateId !== TEMPLATE_NONE_ID ? { templateId } : {}),
            ...(closeAtTs !== undefined ? { closeAtTs } : {}),
          }),
          accountId,
          ...note?.fields,
        },
        idempotencyKey: idem.key,
      },
      {
        onError: idem.onSubmitError,
        ...(note ? { onSuccess: note.accepted } : {}),
      },
    );
  };

  const switchAsset = (a: OptionUnderlying) => {
    if (a === asset) return;
    setAsset(a);
    setExpiryChoice(null);
    setSelection(null);
    setQtyInput(null);
  };

  const sideCell = (r: StrikeRow, side: Side) => {
    const q = side === 'call' ? r.call : r.put;
    const m =
      fwd !== undefined
        ? moneyness(r.strike, side, fwd, atmStrikes)
        : undefined;
    const mClass = moneynessClass(m, side);
    const sweet = isSweetDelta(q);
    const deltaClass = sweet
      ? 'text-warning font-semibold'
      : 'text-muted-foreground';
    const active = selection?.strike === r.strike && selection.side === side;
    return (
      <button
        type='button'
        disabled={!q}
        onClick={() => {
          setSelection({ strike: r.strike, side });
          setStrikeOpen(false);
        }}
        className={`flex items-center gap-2 px-3 py-2 disabled:opacity-30 ${
          side === 'call' ? 'justify-end' : 'justify-start'
        } ${
          active
            ? 'bg-border'
            : m === 'ITM'
              ? side === 'call'
                ? 'bg-up-muted/20 hover:bg-secondary/50'
                : 'bg-down-muted/20 hover:bg-secondary/50'
              : 'hover:bg-secondary/50'
        }`}
      >
        {side === 'call' ? (
          <>
            <span className={deltaClass}>{fmtDelta(q)}</span>
            <span className={mClass}>{m ?? '—'}</span>
          </>
        ) : (
          <>
            <span className={mClass}>{m ?? '—'}</span>
            <span className={deltaClass}>{fmtDelta(q)}</span>
          </>
        )}
      </button>
    );
  };

  return (
    <div>
      <div className='border-input border-b'>
        <div className='mx-auto flex max-w-360 items-center gap-2 px-4 py-3 md:gap-4 md:px-6'>
          <div className='flex rounded-lg border border-input bg-card p-0.75'>
            <button
              type='button'
              onClick={() => navigate('/options')}
              className='tap-h whitespace-nowrap rounded-md px-3.5 py-1.75 text-[13px] text-muted-foreground hover:text-foreground md:px-4.5'
            >
              {t('option-quick')}
            </button>
            <button
              type='button'
              className='tap-h whitespace-nowrap rounded-md bg-primary px-3.5 py-1.75 font-bold text-[13px] text-primary-foreground md:px-4.5'
            >
              {t('option-pro')}
            </button>
          </div>
          <div className='ml-auto flex shrink-0 items-center gap-1.5 text-xs md:gap-2'>
            <span className='hidden text-muted-foreground md:inline'>
              {t('perp-trading-venue')}
            </span>
            <Select
              value={encodeTradeTarget(exchange, accountId)}
              onValueChange={switchTarget}
            >
              <SelectTrigger className='gap-1 px-2 py-1 font-semibold text-[11px] md:gap-2 md:px-3 md:py-1.5 md:text-[13px]'>
                <span className='md:hidden'>{exMeta.name}</span>
                <span className='hidden md:inline'>
                  {targetLabel(exMeta.id, exMeta.name)}
                </span>
              </SelectTrigger>
              <SelectContent align='end'>
                {tradeTargets.map((o) => (
                  <SelectItem key={o.value} value={o.value}>
                    {o.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {simulated ? (
              <span className='shrink-0 rounded-md border border-warning/40 px-1.5 py-0.75 font-semibold text-[10px] text-warning md:px-2'>
                {t('shell-demo')}
              </span>
            ) : null}
          </div>
        </div>
      </div>

      <div className='mx-auto max-w-360 px-4 py-4 md:px-6 md:py-5'>
        <PageLoadAlert className='mb-3 md:mb-4' />
        <div className='lg:grid lg:grid-cols-6 lg:items-start lg:gap-6'>
          <div className='lg:col-span-4'>
            <div className='mb-4 flex flex-wrap items-end gap-x-4 gap-y-3'>
              <div>
                <FieldLabel>{t('option-underlying')}</FieldLabel>
                <Popover open={underlyingOpen} onOpenChange={setUnderlyingOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type='button'
                      className='flex h-9 w-44 items-center justify-between rounded-md border border-input bg-card px-3.5 text-left hover:border-primary'
                    >
                      <span className='font-bold font-mono text-[13px]'>
                        {asset}
                      </span>
                      <span className='flex items-center gap-2 text-[11px] text-muted-foreground'>
                        {underMeta.name}
                        <ChevronDown size={14} className='text-faint' />
                      </span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align='start'
                    className='w-(--radix-popover-trigger-width) p-0'
                  >
                    <Command>
                      <CommandInput
                        placeholder={t('option-search-underlyings')}
                      />
                      <CommandList>
                        <CommandEmpty>
                          {t('option-no-matching-underlying')}
                        </CommandEmpty>
                        {underlyings.map((u) => (
                          <CommandItem
                            key={u.symbol}
                            value={`${u.symbol} ${u.name}`}
                            onSelect={() => {
                              switchAsset(u.symbol);
                              setUnderlyingOpen(false);
                            }}
                            className={`justify-between font-mono ${
                              u.symbol === asset
                                ? 'font-semibold text-primary'
                                : ''
                            }`}
                          >
                            <span>{u.symbol}</span>
                            <span className='font-sans text-[11px] text-muted-foreground'>
                              {u.name}
                            </span>
                          </CommandItem>
                        ))}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
              </div>
              <div>
                <FieldLabel
                  tip={
                    <>
                      {t(
                        'option-same-underlying-expiry-two-separate-contract',
                        { v0: usdSettleCcy(exchange) },
                      )}
                      {!underMeta.settles.includes('coin') && (
                        <span className='mt-1.5 block'>
                          {t(
                            'option-asset-options-exchange-usd-margined-usdccy',
                            {
                              asset,
                              exchange: exMeta.name,
                              usdCcy: usdSettleCcy(exchange),
                            },
                          )}
                        </span>
                      )}
                    </>
                  }
                >
                  {t('option-margin-basis')}
                </FieldLabel>
                <div className='flex h-9 w-fit rounded-lg border border-input bg-card p-0.75'>
                  {(['coin', 'usd'] as const).map((s) => {
                    const listed = underMeta.settles.includes(s);
                    return (
                      <button
                        key={s}
                        type='button'
                        disabled={!listed}
                        onClick={() => switchSettle(s)}
                        className={`flex items-center rounded-md px-4 text-[13px] disabled:cursor-not-allowed disabled:opacity-40 ${
                          settle === s
                            ? 'bg-accent font-bold text-primary'
                            : 'text-muted-foreground enabled:hover:text-foreground'
                        }`}
                      >
                        {settleLabel(exchange, s)}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className='grid gap-4 md:grid-cols-2'>
              <div>
                <div className='flex items-center justify-between'>
                  <FieldLabel
                    required
                    tip={t('option-options-expire-08-00-utc')}
                  >
                    {t('option-expiry')}
                  </FieldLabel>
                  <span className='mb-1.5 text-muted-foreground text-xs'>
                    {tNodes('option-v0-until-exercise', {
                      v0: expiriesPending ? (
                        <Skel className='h-3 w-24' />
                      ) : (
                        <span className='font-mono font-semibold'>
                          {fmtCountdown(toExpiryMs)}
                        </span>
                      ),
                    })}
                  </span>
                </div>
                <Popover open={expiryOpen} onOpenChange={setExpiryOpen}>
                  <PopoverTrigger asChild>
                    <button
                      type='button'
                      className='flex w-full items-center justify-between rounded-md border border-input bg-card px-3.5 py-2.75 text-left hover:border-primary'
                    >
                      {expiriesPending ? (
                        <Skel className='h-4 w-24' />
                      ) : (
                        <span className='font-mono font-semibold text-sm'>
                          {expiryTs !== undefined
                            ? bjDate(expiryTs)
                            : t('option-pick-expiry')}
                        </span>
                      )}
                      <span className='flex items-center gap-2 text-[11px] text-muted-foreground'>
                        {expiriesPending ? (
                          <Skel className='h-3 w-10' />
                        ) : (
                          expiryTs !== undefined &&
                          `${fmtDaysAfter(expiryTs)} · ${fmtExpiryMoment(expiryTs)}`
                        )}
                        <ChevronDown size={14} className='text-faint' />
                      </span>
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align='start'
                    className='w-(--radix-popover-trigger-width) p-0'
                  >
                    <Command>
                      <CommandInput placeholder={t('option-search-expiries')} />
                      <CommandList>
                        <CommandEmpty>
                          {envError || expiriesQ.isError
                            ? t('shell-unavailable-right-now')
                            : expiriesQ.isPending
                              ? t('option-loading-expiries')
                              : t('option-no-matching-expiry')}
                        </CommandEmpty>
                        {expiries.map((ts) => {
                          const dLabel = fmtDaysAfter(ts);
                          return (
                            <CommandItem
                              key={ts}
                              value={`${bjDate(ts)} ${dLabel}`}
                              onSelect={() => pickExpiry(ts)}
                              className={`justify-between font-mono ${
                                ts === expiryTs
                                  ? 'font-semibold text-primary'
                                  : ''
                              }`}
                            >
                              <span>{bjDate(ts)}</span>
                              <span className='text-[11px] text-muted-foreground'>
                                {dLabel}
                              </span>
                            </CommandItem>
                          );
                        })}
                      </CommandList>
                    </Command>
                  </PopoverContent>
                </Popover>
                <div className='mt-2 flex flex-wrap gap-1.5 font-mono text-xs'>
                  {envError && (
                    <LoadErrorLine className='py-1' onRetry={envError.retry} />
                  )}
                  {!envError && expiriesQ.isError && (
                    <LoadErrorLine
                      className='py-1'
                      onRetry={() => void expiriesQ.refetch()}
                    />
                  )}
                  {expiriesPending &&
                    Array.from({ length: QUICK_EXPIRY_COUNT }, (_, i) => (
                      <Skel
                        // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length skeleton placeholders, replaced wholesale by the real list once rendered
                        key={i}
                        className='h-6.5 w-12'
                      />
                    ))}
                  {expiries.slice(0, QUICK_EXPIRY_COUNT).map((ts) => {
                    const d = daysAfter(ts);
                    return (
                      <button
                        key={ts}
                        type='button'
                        onClick={() => pickExpiry(ts)}
                        className={`tap-h rounded-[5px] border px-2.5 py-1 ${
                          ts === expiryTs
                            ? 'border-primary bg-accent text-primary'
                            : 'border-input text-muted-foreground hover:border-primary'
                        }`}
                      >
                        {d <= 0 ? t('option-today') : t('option-d-d', { d })}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div>
                <div className='flex items-center justify-between'>
                  <FieldLabel
                    required
                    tip={t('option-v0-v1-sweet-spot-highlighted-premium', {
                      v0: SWEET_DELTA[0],
                      v1: SWEET_DELTA[1],
                    })}
                  >
                    {t('option-strike-side')}
                  </FieldLabel>
                  <span className='mb-1.5 text-muted-foreground text-xs'>
                    {tNodes('option-forward-v0', {
                      v0: strikePending ? (
                        <Skel className='h-3 w-16' />
                      ) : (
                        <span className='font-mono font-semibold text-down'>
                          {fwd !== undefined ? fmtPrice(fwd) : '—'}
                        </span>
                      ),
                    })}
                  </span>
                </div>
                <Popover
                  open={strikeOpen}
                  modal
                  onOpenChange={(open) => {
                    if (open) strikeCentered.current = false;
                    setStrikeOpen(open);
                  }}
                >
                  <PopoverTrigger asChild>
                    <button
                      type='button'
                      className='flex w-full items-center justify-between rounded-md border border-input bg-card px-3.5 py-2.75 text-left hover:border-primary'
                    >
                      {strikePending ? (
                        <Skel className='h-4 w-40' />
                      ) : selection ? (
                        <span className='font-mono font-semibold text-sm'>
                          {fmtInt(selection.strike)}
                          <span
                            className={`ml-2 ${selection.side === 'call' ? 'text-up' : 'text-down'}`}
                          >
                            {tNodes('option-buy-v0', {
                              v0: selection.side === 'call' ? 'Call' : 'Put',
                            })}
                          </span>
                          <span
                            className={`ml-2 font-normal text-[11px] ${
                              isSweetDelta(quote)
                                ? 'font-semibold text-warning'
                                : 'text-muted-foreground'
                            }`}
                          >
                            {fmtDelta(quote)}
                          </span>
                          <span
                            className={`ml-1.5 text-[11px] ${moneynessClass(
                              selectedMoneyness,
                              selection.side,
                              'text-muted-foreground',
                            )}`}
                          >
                            {selectedMoneyness ?? '—'}
                          </span>
                        </span>
                      ) : (
                        <span className='text-faint text-sm'>
                          {t('option-pick-strike-side')}
                        </span>
                      )}
                      <ChevronDown size={14} className='text-faint' />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    align='start'
                    className='w-(--radix-popover-trigger-width) p-0'
                  >
                    <div
                      ref={centerStrikeList}
                      className='relative max-h-80 overflow-y-auto font-mono text-xs'
                    >
                      <div
                        data-strike-head
                        className='sticky top-0 z-10 grid grid-cols-[1fr_110px_1fr] border-border border-b bg-popover py-2 font-sans text-xs'
                      >
                        <span className='px-3 text-right font-semibold text-up'>
                          {t('option-buy-call-arrow')}
                        </span>
                        <span className='text-center text-muted-foreground'>
                          {t('option-strike')}
                        </span>
                        <span className='px-3 text-left font-semibold text-down'>
                          {t('option-buy-put-arrow')}
                        </span>
                      </div>
                      {chainQ.isError && !chainBlank ? (
                        <div className='border-border/50 border-b py-1.5 text-center'>
                          <LoadErrorLine
                            label={t(
                              'option-option-chain-unavailable-right-now',
                            )}
                            onRetry={() => void chainQ.refetch()}
                          />
                        </div>
                      ) : null}
                      {chainBlank ? (
                        <div className='py-6 text-center'>
                          <LoadErrorLine
                            label={t(
                              'option-option-chain-unavailable-right-now',
                            )}
                            onRetry={() => void chainQ.refetch()}
                          />
                        </div>
                      ) : strikePending ? (
                        Array.from({ length: 8 }, (_, i) => (
                          <div
                            // biome-ignore lint/suspicious/noArrayIndexKey: fixed-length skeleton placeholders, replaced wholesale by the real list once rendered
                            key={i}
                            className='grid grid-cols-[1fr_110px_1fr] items-center border-border/50 border-b px-3 py-2.5 last:border-b-0'
                          >
                            <Skel className='h-3 w-14 justify-self-end' />
                            <Skel className='h-3 w-12 justify-self-center' />
                            <Skel className='h-3 w-14 justify-self-start' />
                          </div>
                        ))
                      ) : rows.length === 0 ? (
                        <div className='py-6 text-center font-sans text-muted-foreground text-xs'>
                          {t('option-no-tradable-strike-expiry')}
                        </div>
                      ) : (
                        rows.map((r, i) => {
                          const showFwd =
                            fwd !== undefined &&
                            r.strike > fwd &&
                            (i === 0 || rows[i - 1]!.strike <= fwd);
                          return (
                            <div
                              key={r.strike}
                              data-strike-anchor={
                                (
                                  strikeAnchor !== undefined
                                    ? r.strike === strikeAnchor
                                    : showFwd
                                )
                                  ? ''
                                  : undefined
                              }
                            >
                              {showFwd && (
                                <div className='flex items-center gap-2 px-3 py-1 text-[11px] text-muted-foreground'>
                                  {tNodes('option-v0-forward-v1-v2', {
                                    v0: (
                                      <span className='h-px flex-1 bg-border' />
                                    ),
                                    v1: fmtPrice(fwd),
                                    v2: (
                                      <span className='h-px flex-1 bg-border' />
                                    ),
                                  })}
                                </div>
                              )}
                              <div className='grid grid-cols-[1fr_110px_1fr] border-border/50 border-b last:border-b-0'>
                                {sideCell(r, 'call')}
                                <span
                                  className={`self-center text-center font-semibold ${
                                    atmStrikes.has(r.strike)
                                      ? 'text-primary'
                                      : 'text-foreground'
                                  }`}
                                >
                                  {fmtInt(r.strike)}
                                </span>
                                {sideCell(r, 'put')}
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </PopoverContent>
                </Popover>
                <div className='mt-2 text-muted-foreground text-xs'>
                  {tNodes('option-leverage-v0-v1-selected-v2', {
                    v0: strikePending ? (
                      <Skel className='h-3 w-10' />
                    ) : (
                      <span className='font-mono'>
                        {leverage !== undefined && quote
                          ? `~${truncTo(leverage, 0)}x`
                          : '—'}
                      </span>
                    ),
                    v1: <span className='mx-1.5 text-faint'>·</span>,
                    v2: strikePending ? (
                      <Skel className='h-3 w-36' />
                    ) : (
                      <span className='font-mono'>
                        {quote ? quote.ref.symbol : '—'}
                      </span>
                    ),
                  })}
                </div>
              </div>
            </div>

            {selection && (
              <div className='mt-4 overflow-hidden rounded-lg border border-input bg-card'>
                {narrow && chartSheet && quote && (
                  <OptionChartSheet
                    title={quote.ref.symbol}
                    onClose={() => setChartSheet(false)}
                    onTrade={tradeFromChart}
                  >
                    <OptionMarketSummary
                      exchange={exchange}
                      quote={quote}
                      asset={asset}
                      settle={settle}
                      spot={spot}
                      iv={iv}
                      delta={deltaCell}
                      fmtSettle={fmtSettleAmt}
                      basis={candleBasis}
                      priceSelect={
                        <OptionCandlePriceSelect
                          exchange={exchange}
                          className='-ml-1 h-auto border-0 bg-transparent px-1 py-0.5 text-[11px] [&_svg]:size-3'
                        />
                      }
                    />
                    <OptionChartPanel
                      priceSelectOutside
                      exchange={exchange}
                      simulated={simulated}
                      symbol={quote.ref.symbol}
                      fallbackTick={fallbackPriceStep(
                        settle === 'usd' ? 'USD' : 'coin',
                      )}
                      className='flex min-h-0 flex-1 flex-col'
                      heightClass='min-h-[300px] flex-1'
                    />
                  </OptionChartSheet>
                )}
                {narrow ? (
                  <OptionStatStrip
                    stats={phoneStats}
                    onOpenChart={() => setChartSheet(true)}
                  />
                ) : (
                  <div className='flex items-center border-border border-b pr-1.5'>
                    <div
                      role='tablist'
                      aria-label={t('option-book-chart-tabs')}
                      className='flex shrink-0 items-center gap-1 px-1.5'
                    >
                      {(
                        [
                          ['book', t('option-order-book')],
                          ['chart', t('option-basic-chart')],
                        ] as const
                      ).map(([id, label]) => (
                        <button
                          key={id}
                          type='button'
                          role='tab'
                          aria-selected={inlineTab === id}
                          onClick={() =>
                            narrow && id === 'chart'
                              ? setChartSheet(true)
                              : setBookTab(id)
                          }
                          className={`-mb-px border-b-2 px-3 py-2 text-[13px] transition-colors ${
                            inlineTab === id
                              ? 'border-primary font-semibold text-primary'
                              : 'border-transparent text-muted-foreground hover:text-foreground'
                          }`}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                    <OptionStatScroller
                      stats={phoneStats}
                      className='ml-6 flex-1'
                    />
                  </div>
                )}
                <OptionChartTab active={inlineTab === 'chart'}>
                  <OptionChartPanel
                    exchange={exchange}
                    simulated={simulated}
                    symbol={quote?.ref.symbol}
                    fallbackTick={fallbackPriceStep(
                      settle === 'usd' ? 'USD' : 'coin',
                    )}
                  />
                </OptionChartTab>
                {inlineTab !== 'chart' && (
                  <div className='grid grid-cols-[1fr_auto_1fr] gap-3 px-3.5 py-3 md:gap-6 md:px-5'>
                    <div className='border-up border-l-2 pl-2.5'>
                      <div className='mb-1 whitespace-nowrap text-[11px] text-muted-foreground'>
                        {tNodes('option-bids-v0', {
                          v0: (
                            <span className='hidden sm:inline'>
                              {t('option-price-size-contracts')}
                            </span>
                          ),
                        })}
                      </div>
                      {bookPending ? (
                        <BookSideSkeleton />
                      ) : quote ? (
                        <BookSide
                          levels={bids}
                          lotOf={lotOf}
                          side='bid'
                          onPick={(px, i) => pickBookPrice(px, i, 'bid')}
                        />
                      ) : (
                        <div className='font-mono text-faint text-xs'>—</div>
                      )}
                    </div>
                    <div className='border-border border-l-2 pl-2.5 text-center'>
                      <div className='mb-1 text-[11px] text-muted-foreground'>
                        {tNodes('option-mark-price-settleccy', { settleCcy })}
                      </div>
                      <ActionHint text={t('option-used-order-price-mark')}>
                        <button
                          type='button'
                          disabled={!quote}
                          onClick={() => setPriceMode('mark')}
                          className='tap-h w-full rounded-sm px-1 py-0.5 enabled:hover:bg-secondary/60'
                        >
                          <div className='font-mono font-semibold text-sm'>
                            {markPending ? (
                              <Skel className='h-4 w-16' />
                            ) : quote ? (
                              fmtCoin(Number(quote.markPrice))
                            ) : (
                              '—'
                            )}
                          </div>
                          <div className='font-mono text-[11px] text-faint'>
                            {markPending ? (
                              <Skel className='h-3 w-14' />
                            ) : quote && settle === 'coin' && spot > 0 ? (
                              `≈ $${fmtUsd(Number(quote.markPrice) * spot)}`
                            ) : (
                              ''
                            )}
                          </div>
                        </button>
                      </ActionHint>
                      {bookQ.isError && (
                        <LoadErrorLine
                          className='mt-1 text-[10px]'
                          onRetry={() => void bookQ.refetch()}
                        />
                      )}
                    </div>
                    <div className='border-down border-l-2 pl-2.5'>
                      <div className='mb-1 whitespace-nowrap text-[11px] text-muted-foreground'>
                        {tNodes('option-asks-v0', {
                          v0: (
                            <span className='hidden sm:inline'>
                              {t('option-price-size-contracts')}
                            </span>
                          ),
                        })}
                      </div>
                      {bookPending ? (
                        <BookSideSkeleton />
                      ) : quote ? (
                        <BookSide
                          levels={asks}
                          lotOf={lotOf}
                          side='ask'
                          onPick={(px, i) => pickBookPrice(px, i, 'ask')}
                        />
                      ) : (
                        <div className='font-mono text-faint text-xs'>—</div>
                      )}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          <div ref={orderFormRef} className='mt-4 lg:col-span-2 lg:mt-0'>
            <OrderTypeTabs value={form.tab} onChange={form.switchTab} />

            {form.isPlan && (
              <div className='mt-4'>
                <PlanTriggerFields
                  source={form.triggerSource}
                  onSourceChange={form.setTriggerSource}
                  price={triggerPrice}
                  onPriceChange={(v) => {
                    if (PRICE_INPUT_RE.test(v) || QTY_INPUT_RE.test(v))
                      form.setTriggerPrice(v);
                  }}
                  priceMode={priceMode === 'custom' ? 'ask' : priceMode}
                  onPriceModeChange={setPriceMode}
                  priceUnitLabel={
                    isPremiumAxisSource(form.triggerSource) ? settleCcy : 'USD'
                  }
                  placeholder={
                    isPremiumAxisSource(form.triggerSource)
                      ? t('option-buy-when-premium-reaches-price')
                      : t('option-buy-when-asset-reaches-price', { asset })
                  }
                  boxClassName={FIELD_BOX_CLS}
                  selectClassName={PREFIX_SELECT_CLS}
                  inputClassName='w-full bg-transparent font-mono text-sm outline-none placeholder:font-sans placeholder:text-xs placeholder:text-faint'
                />
              </div>
            )}

            <div
              className={`mt-4 grid gap-4 lg:grid-cols-1 ${
                form.usesPriceOption && !form.isPlan ? 'md:grid-cols-2' : ''
              }`}
            >
              {!form.isPlan && (
                <PriceFields
                  usesPriceOption={form.usesPriceOption}
                  settleCcy={settleCcy}
                  priceMode={priceMode}
                  onPriceModeChange={setPriceMode}
                  priceStr={priceStr}
                  onCustomPriceChange={setCustomPrice}
                  placeholder={quote ? '' : t('option-pick-strike-first')}
                  perLotUsdText={`$${perLotUsd > 0 ? fmtUsd(perLotUsd) : '—'}`}
                  ivText={iv}
                  marketTtlMinutes={form.effectiveTtlForDisplay}
                  askDepth={
                    form.isMarket && askTopLots !== undefined
                      ? {
                          availableLots: fmtLots(askTopLots),
                          orderLots: lotsStr,
                          short: askTopLots < lots,
                        }
                      : undefined
                  }
                  takenAtTrigger={priceTakenAtTrigger(pricingForm)}
                  selectClassName={PREFIX_SELECT_CLS}
                />
              )}

              <div>
                <div className='flex items-center justify-between'>
                  <FieldLabel
                    required
                    tip={t('option-1-contract-multiplier-asset-name', {
                      multiplier,
                      asset,
                      name: exMeta.name,
                    })}
                  >
                    {t('perp-order-size-col')}
                  </FieldLabel>
                  <span className='mb-1.5 text-muted-foreground text-xs'>
                    {tNodes('option-available-v0-settleccy', {
                      v0: (
                        <span className='font-mono font-semibold'>
                          {available !== undefined
                            ? fmtSettleAmt(available)
                            : '—'}
                        </span>
                      ),
                      settleCcy,
                    })}
                  </span>
                </div>
                <div
                  className={`flex items-center gap-2 rounded-md border bg-card px-2 py-1.5 ${
                    qtyOverMax || qtyBelowMin
                      ? 'border-destructive'
                      : 'border-input focus-within:border-primary hover:border-primary'
                  }`}
                >
                  <Select
                    value={qtyUnit}
                    onValueChange={(v) => {
                      const unit = v as 'coin' | 'lot';
                      if (unit === qtyUnit) return;
                      setQtyUnit(unit);
                      if (qtyInput !== null && qtyNum > 0) {
                        setQtyInput(
                          unit === 'lot'
                            ? String(
                                Math.round((qtyNum / multiplier) * 100) / 100,
                              )
                            : String(
                                Math.round(qtyNum * multiplier * 1e4) / 1e4,
                              ),
                        );
                      }
                    }}
                  >
                    <SelectTrigger
                      className={`${PREFIX_SELECT_CLS} font-mono font-semibold text-primary`}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='coin'>{asset}</SelectItem>
                      <SelectItem value='lot'>
                        {t('order-contracts-unit')}
                      </SelectItem>
                    </SelectContent>
                  </Select>
                  <input
                    type='text'
                    inputMode='decimal'
                    value={qtyText}
                    onChange={(e) => {
                      if (QTY_INPUT_RE.test(e.target.value))
                        setQtyInput(e.target.value);
                    }}
                    className='w-full bg-transparent text-right font-mono font-semibold text-sm outline-none'
                  />
                  <button
                    type='button'
                    onClick={setMax}
                    className='tap-h rounded border border-input px-2 py-1 font-bold text-[10px] text-muted-foreground hover:border-primary hover:text-primary'
                  >
                    MAX
                  </button>
                </div>
                <div
                  className={`mt-1.5 flex flex-col gap-0.5 font-mono text-[11px] sm:flex-row sm:items-center sm:justify-between sm:gap-3 ${
                    qtyOverMax || qtyBelowMin
                      ? 'text-destructive'
                      : 'text-faint'
                  }`}
                >
                  <span>
                    {qtyBelowMin ? (
                      t('option-below-minimum-order-size-min-asset', {
                        min: fmtCoin(minTradeCoin),
                        asset,
                      })
                    ) : qtyOverMax ? (
                      t('option-above-maximum-can-buy')
                    ) : (
                      <>
                        {t('option-premium-needed-amount-settleccy', {
                          amount:
                            costSettle > 0 ? fmtSettleAmt(costSettle) : '0',
                          settleCcy,
                        })}
                        {settle === 'coin' &&
                          ` ≈ $${costUsd > 0 ? fmtUsd(costUsd) : '0'}`}
                        {form.isPlan && (
                          <span className='ml-1 font-sans'>
                            {t('option-estimated-from-current-market')}
                          </span>
                        )}
                      </>
                    )}
                  </span>
                  <span>
                    {tNodes('option-can-buy-maxbuytext', { maxBuyText })}
                  </span>
                </div>
              </div>
            </div>

            <div className='mt-4 grid items-start gap-4 md:grid-cols-2 lg:grid-cols-1'>
              {form.isAdvanced && (
                <div>
                  <FieldLabel
                    tip={t('option-three-behave-very-differently-failure-post')}
                  >
                    {t('option-time-force')}
                  </FieldLabel>
                  <TifSelect
                    value={form.timeInForce}
                    onChange={form.setTimeInForce}
                  />
                </div>
              )}

              {form.usesTtl && (
                <div>
                  <FieldLabel
                    tip={
                      form.isPlan
                        ? t('option-how-long-buy-order-placed-trigger')
                        : t('option-how-long-order-may-rest-book', {
                            v0:
                              ttlDesc === undefined
                                ? t('option-leave-blank-no-expiry-rests-until')
                                : '',
                          })
                    }
                  >
                    {t('option-order-lifetime-label')}
                  </FieldLabel>
                  <label className={`${FIELD_BOX_CLS} text-xs`}>
                    <input
                      type='text'
                      inputMode='numeric'
                      value={ttlInput}
                      placeholder={
                        form.defaultTtlMinutes !== undefined && !form.noTtl
                          ? t('option-default-defaultttlminutes', {
                              defaultTtlMinutes: form.defaultTtlMinutes,
                            })
                          : t('option-unlimited')
                      }
                      onChange={(e) => {
                        if (!TTL_INPUT_RE.test(e.target.value)) return;
                        setTtlInput(e.target.value);
                        if (e.target.value) form.setNoTtl(false);
                      }}
                      className='min-w-0 flex-1 bg-transparent text-right font-mono font-semibold text-sm outline-none placeholder:font-normal placeholder:font-sans placeholder:text-faint placeholder:text-xs'
                    />
                    <Select
                      value={ttlUnit}
                      onValueChange={(v) => setTtlUnit(v as 'min' | 'hour')}
                    >
                      <SelectTrigger
                        className={`${PREFIX_SELECT_CLS} px-1 py-0.5 font-medium text-primary text-xs hover:brightness-108`}
                      >
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent align='end'>
                        <SelectItem value='min'>
                          {t('option-minutes')}
                        </SelectItem>
                        <SelectItem value='hour'>
                          {t('option-hours')}
                        </SelectItem>
                      </SelectContent>
                    </Select>
                  </label>
                  {form.defaultTtlMinutes !== undefined && (
                    <label className='mt-1.5 flex items-center gap-1.5 px-1 text-[11px] text-muted-foreground'>
                      <input
                        type='checkbox'
                        checked={form.noTtl}
                        onChange={(e) => {
                          form.setNoTtl(e.target.checked);
                          if (e.target.checked) setTtlInput('');
                        }}
                      />
                      <span>
                        {form.isPlan
                          ? t('option-no-expiry-rests-until-fills-cancel')
                          : t('option-no-expiry-remainder-rests-indefinitely')}
                      </span>
                    </label>
                  )}
                  {ttlDesc && (
                    <div className='mt-1.5 px-1 text-[11px] text-faint'>
                      {ttlDesc}
                    </div>
                  )}
                </div>
              )}

              {form.usesCloseAt && (
                <div
                  className={form.isAdvanced && form.usesTtl ? 'order-1' : ''}
                >
                  <div className='flex items-center justify-between'>
                    <FieldLabel
                      tip={t(
                        'option-closes-automatically-time-local-time-zone',
                        { v0: displayTzLabel() },
                      )}
                    >
                      {t('option-scheduled-close-optional')}
                    </FieldLabel>
                    {closeAt && (
                      <button
                        type='button'
                        onClick={() => setCloseAt('')}
                        className='mb-1.5 text-[11px] text-muted-foreground hover:text-foreground'
                      >
                        {t('option-clear')}
                      </button>
                    )}
                  </div>
                  <DateTimePicker
                    value={closeAt}
                    onChange={setCloseAt}
                    min={closeAtMin}
                    max={closeAtMax}
                    placeholder={t('option-pick-close-time')}
                    className='h-12'
                  />
                </div>
              )}

              <div>
                <FieldLabel
                  tip={t('option-tp-sl-placed-automatically-under-selected')}
                >
                  {t('tpsl-tp-sl')}
                </FieldLabel>
                {templatesQ.isPending ? (
                  <div className={`${FIELD_BOX_CLS} text-faint text-xs`}>
                    {t('option-loading-strategies')}
                  </div>
                ) : (
                  <Select
                    value={templateId}
                    onValueChange={(v) => {
                      if (v === TEMPLATE_MANAGE_ID)
                        void navigate('/sl-tp-templates', {
                          state: breadcrumbState({
                            label: t('option-options-pro'),
                            to: '/options/pro',
                          }),
                        });
                      else if (v === TEMPLATE_ADHOC_ID) setAdhocOpen(true);
                      else setTemplateChoice(v);
                    }}
                  >
                    <SelectTrigger className='h-12 w-full font-medium text-primary'>
                      <span className='flex min-w-0 items-center gap-2'>
                        <SelectValue />
                        {activeTemplate.template ? (
                          // biome-ignore lint/a11y/useSemanticElements: the outside is already a <button> (the Radix trigger); a second one can't be nested
                          // biome-ignore lint/a11y/useKeyWithClickEvents: an extra entry; keyboard users needn't go through it
                          <span
                            role='button'
                            tabIndex={-1}
                            aria-label={t('tpsl-tp-sl-details')}
                            onPointerDown={(e) => {
                              e.stopPropagation();
                              e.preventDefault();
                            }}
                            onClick={(e) => {
                              e.stopPropagation();
                              setTpslDetailOpen(true);
                            }}
                            className='shrink-0 cursor-pointer px-1 py-1.5 text-faint hover:text-foreground'
                          >
                            <Info size={14} />
                          </span>
                        ) : null}
                      </span>
                    </SelectTrigger>
                    <SelectContent>
                      <TemplateSelectBody
                        head={
                          <SelectItem value={TEMPLATE_NONE_ID}>
                            {TEMPLATE_NONE_OPTION.name}
                          </SelectItem>
                        }
                        adhocId={adhoc?.template.id}
                        adhocDisabledReason={
                          quote ? undefined : t('tpsl-pick-contract-first')
                        }
                      >
                        {baseTemplateOptions
                          .filter((tpl) => tpl.id !== TEMPLATE_NONE_ID)
                          .map((tpl) => (
                            <SelectItem key={tpl.id} value={tpl.id}>
                              {tpl.isDefault
                                ? t('option-name-default', { name: tpl.name })
                                : tpl.name}
                            </SelectItem>
                          ))}
                      </TemplateSelectBody>
                    </SelectContent>
                  </Select>
                )}
                <div className='mt-1.5 px-1'>
                  {templatesQ.isError ? (
                    <LoadErrorLine
                      label={t(
                        'option-strategies-unavailable-right-now-so-order',
                      )}
                      className='whitespace-normal text-[11px]'
                      onRetry={() => void templatesQ.refetch()}
                    />
                  ) : templatesQ.isSuccess &&
                    baseTemplateOptions.length === 1 ? (
                    <div className='text-[11px] text-faint'>
                      {t('option-no-applicable-strategy-yet-create-one')}
                    </div>
                  ) : null}
                </div>
                {adhocOpen ? (
                  <OptionAdhocTpslDialog
                    exchange={exchange}
                    symbol={quote?.ref.symbol ?? ''}
                    anchor={
                      priceNum > 0 && lots > 0
                        ? { entry: String(priceNum), qty: lotsStr }
                        : undefined
                    }
                    initial={adhoc?.rules}
                    onConfirm={(tpl, rules) => {
                      setAdhoc({ template: tpl, rules });
                      setTemplateChoice(tpl.id);
                      setAdhocOpen(false);
                    }}
                    onClose={() => setAdhocOpen(false)}
                  />
                ) : null}
                {tpslDetailOpen && activeTemplate.template ? (
                  <TpslTemplateDetailSheet
                    option={activeTemplate}
                    ctx={tpslPreviewCtx}
                    {...(expiryTs !== undefined ? { expiryTs } : {})}
                    onClose={() => setTpslDetailOpen(false)}
                  />
                ) : null}
              </div>
            </div>

            {decayAlert !== null && (
              <ModalSheet
                onClose={() => setDecayAlert(null)}
                className='md:w-100'
              >
                <div className='flex flex-col gap-3 p-4 pb-[max(1rem,env(safe-area-inset-bottom))] md:pb-4'>
                  <div className='font-semibold text-sm'>
                    {t('option-near-expiry-stop-may-fire-early')}
                  </div>
                  <div className='text-[11px] text-muted-foreground leading-relaxed'>
                    {decayAlert}
                  </div>
                  <button
                    type='button'
                    onClick={() => setDecayAlert(null)}
                    className='rounded-md bg-primary py-2.5 font-bold text-[13px] text-primary-foreground transition-[filter] hover:brightness-110'
                  >
                    {t('exchange-got')}
                  </button>
                </div>
              </ModalSheet>
            )}

            {isBound ? (
              <>
                <button
                  type='button'
                  onClick={openConfirm}
                  disabled={
                    !quote ||
                    lots <= 0 ||
                    priceNum <= 0 ||
                    qtyOverMax ||
                    qtyBelowMin ||
                    planTriggerMissing ||
                    optionBlocked
                  }
                  className={`mt-5 w-full rounded-lg py-3.5 text-center font-bold text-sm hover:brightness-108 disabled:cursor-not-allowed disabled:opacity-50 ${
                    selection?.side === 'put'
                      ? 'bg-down text-down-foreground'
                      : 'bg-up text-up-foreground'
                  }`}
                >
                  {selection
                    ? form.isPlan
                      ? tNodes('option-v0-place-trigger-order-buy-v2', {
                          v0: selection.side === 'put' ? '▼' : '▲',
                          v2: lots > 0 ? truncTo(lots, 2) : 0,
                          asset,
                          dirWord,
                        })
                      : tNodes('option-v0-buy-v2-asset-dirword-option', {
                          v0: selection.side === 'put' ? '▼' : '▲',
                          v1: exMeta.name,
                          v2: lots > 0 ? truncTo(lots, 2) : 0,
                          asset,
                          dirWord,
                        })
                    : t('option-pick-strike-side-prompt')}
                </button>
                <TradeNoteOrderEntry
                  doc={noteDraft.doc}
                  onChange={noteDraft.set}
                  subtitle={asset}
                  className='mt-2'
                  {...(form.isPlan
                    ? { unavailable: t('trade-note-order-plan-later') }
                    : {})}
                />
                {optionBlocked && <OptionEligibilityGate />}
                {planTriggerMissing && (
                  <div className='mt-2 text-center text-[11px] text-warning'>
                    {t('option-enter-trigger-price-first-what-tells')}
                  </div>
                )}
                {planReadback && (
                  <div className='mt-2 text-center text-[11px] text-muted-foreground'>
                    {planReadback}
                  </div>
                )}
              </>
            ) : (
              <div className='mt-5 flex flex-col gap-2 md:flex-row lg:flex-col'>
                <button
                  type='button'
                  onClick={() =>
                    navigate(`/api-binding?exchange=${exMeta.name}`)
                  }
                  className='flex-1 rounded-lg bg-primary py-3.5 font-bold text-primary-foreground text-sm hover:brightness-108'
                >
                  {tNodes('option-connect-v0-api-key-order', {
                    v0: exMeta.name,
                  })}
                </button>
                <a
                  href={`/register/${exMeta.id}`}
                  target='_blank'
                  rel='noreferrer'
                  className='flex-1 rounded-lg border border-input py-3.5 text-center text-[13px] text-muted-foreground hover:border-primary'
                >
                  {optionSignupCtaLabel(
                    exMeta.name,
                    EXCHANGE_SIGNUPS[exMeta.id].benefit,
                  )}
                </a>
              </div>
            )}
          </div>
        </div>

        <OptionActivityPanel
          highlightOrderId={highlightOrderId}
          initialTab={carry?.panel}
        />
      </div>

      {confirmOpen && selection && quote && (
        <OrderConfirmShell onClose={closeConfirm} closable={!orderM.isPending}>
          {orderM.isSuccess ? (
            'scheduled' in orderM.data ? (
              <OrderScheduledView
                scheduled={orderM.data}
                onClose={closeConfirm}
                onViewConditionals={viewPlacedOrder}
              />
            ) : (
              <OrderPlacedView
                placed={orderM.data}
                asset={asset}
                settle={settle}
                coinPrice={spot}
                onClose={closeConfirm}
                onViewOrders={viewPlacedOrder}
              />
            )
          ) : (
            <>
              <div className='mb-1 font-bold text-base'>
                {form.isPlan
                  ? tNodes('option-confirm-trigger-order-buy-v0', {
                      v0: selection.side === 'put' ? 'Put' : 'Call',
                      dirWord,
                    })
                  : tNodes('option-confirm-buy-v0', {
                      v0: selection.side === 'put' ? 'Put' : 'Call',
                      dirWord,
                    })}
              </div>
              <div className='mb-3.5 text-[11px] text-warning'>
                {t('option-option-can-expire-worthless-maximum-loss')}
              </div>
              <div className='flex flex-col gap-2 rounded-[10px] border border-input bg-background p-3.5 text-[13px]'>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('perp-exchange')}
                  </span>
                  <span className='font-semibold'>
                    {exMeta.name}
                    {maskedKey && (
                      <span className='font-mono text-xs'> ({maskedKey})</span>
                    )}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('order-contract')}
                  </span>
                  <span className='font-mono font-semibold text-xs'>
                    {quote.ref.symbol}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('order-order-price')}
                  </span>
                  <span className='font-mono text-xs'>
                    <ConfirmPriceValue
                      form={pricingForm}
                      priceStr={priceStr}
                      settleCcy={settleCcy}
                      perLotUsdText={
                        perLotUsd > 0 ? fmtUsd(perLotUsd) : undefined
                      }
                    />
                  </span>
                </div>
                <ConfirmExecutionNote
                  form={pricingForm}
                  priceStr={priceStr}
                  settleCcy={settleCcy}
                />
                {form.isMarket &&
                  askTopLots !== undefined &&
                  askTopLots < lots && (
                    <div className='flex justify-between'>
                      <span className='text-muted-foreground'>
                        {t('order-size-best-ask')}
                      </span>
                      <span className='font-mono text-xs'>
                        {tNodes('option-v0-lotsstr-contract-ordered-v2', {
                          v0: fmtLots(askTopLots),
                          lotsStr,
                          v2: (
                            <span className='ml-1 text-warning'>
                              {t('order-partially-fill-remainder-rests')}
                            </span>
                          ),
                        })}
                      </span>
                    </div>
                  )}
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('order-quantity')}
                  </span>
                  <span className='font-mono'>
                    {tNodes('option-lotsstr-contract-v1-asset', {
                      lotsStr,
                      v1: fmtCoin(coinQty),
                      asset,
                    })}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('option-premium-needed-max-loss')}
                  </span>
                  {costSettle > 0 ? (
                    <span className='font-mono font-semibold text-[13px] text-down'>
                      {fmtSettleAmt(costSettle)} {settleCcy}
                      {settle === 'coin' && ` ≈ $${fmtUsd(costUsd)}`}
                      <ConfirmCostCaveat form={pricingForm} />
                    </span>
                  ) : (
                    <span className='text-right text-muted-foreground text-xs'>
                      {t('option-settled-ask-when-fires')}
                    </span>
                  )}
                </div>
                {entryTriggerOn && (
                  <div className='flex justify-between'>
                    <span className='text-muted-foreground'>
                      {t('positions-entry-trigger')}
                    </span>
                    <span className='font-mono text-primary text-xs'>
                      {tNodes('option-buys-only-once-v0-v1-triggerprice', {
                        v0: entrySourceLabel(form.triggerSource),
                        v1: isPremiumAxisSource(form.triggerSource) ? '' : '$',
                        triggerPrice,
                        v3: planPriceLabel(
                          priceMode === 'custom' ? 'ask' : priceMode,
                        ),
                      })}
                    </span>
                  </div>
                )}
                {form.usesCloseAt && closeAt && (
                  <div className='flex justify-between'>
                    <span className='text-muted-foreground'>
                      {t('positions-scheduled-close')}
                    </span>
                    <span className='font-mono text-xs'>
                      {tNodes('option-closes-automatically-v0', {
                        v0: closeAt.replace('T', ' '),
                      })}
                    </span>
                  </div>
                )}
                {form.usesTtl && (
                  <div className='flex justify-between'>
                    <span className='text-muted-foreground'>
                      {t('option-order-lifetime-label')}
                    </span>
                    <span className='text-right'>
                      {ttlMinutes !== undefined
                        ? t(
                            'option-canceled-automatically-if-unfilled-after-ttlnum-v1',
                            {
                              ttlNum,
                              v1:
                                ttlUnit === 'hour'
                                  ? t('option-hours')
                                  : t('option-minutes'),
                            },
                          )
                        : form.effectiveTtlForDisplay !== undefined
                          ? t(
                              'option-default-effectivettlfordisplay-minutes-then-canceled-automatically',
                              {
                                effectiveTtlForDisplay:
                                  form.effectiveTtlForDisplay,
                              },
                            )
                          : form.explicitNoTtl
                            ? t(
                                'option-no-expiry-remainder-rests-indefinitely-cancel',
                              )
                            : t('option-no-expiry-until-fill-or-cancel')}
                    </span>
                  </div>
                )}
                {form.isMarketLimitPath && (
                  <div className='text-[11px] text-faint leading-relaxed'>
                    {form.effectiveTtlForDisplay !== undefined
                      ? t('option-whatever-does-not-fill-immediately-rests', {
                          effectiveTtlForDisplay: form.effectiveTtlForDisplay,
                        })
                      : t(
                          'option-whatever-does-not-fill-immediately-rests-ask',
                        )}
                  </div>
                )}
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('tpsl-tp-sl')}
                  </span>
                  <span
                    className={
                      activeTemplate.id === TEMPLATE_NONE_ID
                        ? 'text-muted-foreground'
                        : 'text-primary'
                    }
                  >
                    {activeTemplate.id === TEMPLATE_NONE_ID
                      ? t('tpsl-not-set')
                      : t('option-strategy-name-applied', {
                          name: activeTemplate.name,
                        })}
                  </span>
                </div>
                {noteSent && (
                  <div className='flex justify-between gap-3'>
                    <span className='shrink-0 text-muted-foreground'>
                      {t('trade-note-title')}
                    </span>
                    <span className='truncate'>
                      {tradeNoteOneLine(noteSent)}
                    </span>
                  </div>
                )}
              </div>
              {crossingOrders.length > 0 && (
                <div className='mt-3 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-[11px] leading-relaxed'>
                  <div className='font-semibold text-warning'>
                    {tNodes('option-v0-sell-order-same-contract-may', {
                      v0: crossingOrders.length,
                    })}
                  </div>
                  <div className='mt-1 text-muted-foreground'>
                    {t('option-check-uses-orders-hoko-knows-about')}
                  </div>
                  <div className='mt-2 flex flex-col gap-1.5'>
                    <label className='flex items-center gap-2'>
                      <input
                        type='radio'
                        name='stp'
                        checked={!form.cancelConflicts}
                        onChange={() => form.setCancelConflicts(false)}
                      />
                      <span>{t('option-keep-those-orders-one-may-fill')}</span>
                    </label>
                    <label className='flex items-center gap-2'>
                      <input
                        type='radio'
                        name='stp'
                        checked={form.cancelConflicts}
                        onChange={() => form.setCancelConflicts(true)}
                      />
                      <span>
                        {t('option-cancel-sell-orders-would-fill-against')}
                      </span>
                    </label>
                  </div>
                  {form.isMarket && form.cancelConflicts && (
                    <div className='mt-1.5 text-faint'>
                      {t('option-price-read-after-canceling-final-order')}
                    </div>
                  )}
                </div>
              )}
              {orderM.isError && <OrderErrorNotice error={orderM.error} />}
              <div className='mt-3.5 flex gap-2.5'>
                <button
                  type='button'
                  onClick={closeConfirm}
                  disabled={orderM.isPending}
                  className='basis-24 rounded-lg border border-input py-3 text-muted-foreground text-sm hover:border-primary disabled:cursor-not-allowed disabled:opacity-60'
                >
                  {t('order-cancel')}
                </button>
                <button
                  type='button'
                  onClick={submitOrder}
                  disabled={
                    orderM.isPending || priceNum <= 0 || planTriggerMissing
                  }
                  className={`flex-1 rounded-lg py-3 font-bold text-[15px] hover:brightness-108 disabled:cursor-not-allowed disabled:opacity-60 ${
                    selection.side === 'put'
                      ? 'bg-down text-down-foreground'
                      : 'bg-up text-up-foreground'
                  }`}
                >
                  {orderM.isPending
                    ? t('auth-submitting')
                    : t('option-place-order')}
                </button>
              </div>
            </>
          )}
        </OrderConfirmShell>
      )}

      <ScrollTopButton />
    </div>
  );
}
