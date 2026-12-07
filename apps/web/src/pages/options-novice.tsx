import {
  DEFAULT_TIER_BY_EXPIRY,
  DELTA_RANGE_BY_TIER,
  type ExpiryChoice,
  type MatchRejectionReason,
  type NoviceMatchRequest,
  type NoviceMatchResult,
  type OptionSettle,
  type OptionUnderlying,
  optionUnderlyingsOf,
  type StyleTier,
  type TpslRulesUpsert,
  type TpslTemplate,
} from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ChevronLeft, ChevronRight, Info } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  OptionActivityPanel,
  scrollToOptionActivity,
} from '@/components/option-activity-panel';
import { breadcrumbState } from '@/components/page-breadcrumb';
import { ScrollTopButton } from '@/components/scroll-top-button';
import { OptionAdhocTpslDialog } from '@/components/tpsl/option-adhoc-tpsl-dialog';
import { TemplateSelectBody } from '@/components/tpsl/template-select-body';
import { TpslTemplateDetailSheet } from '@/components/tpsl-template-detail';
import {
  TradeNoteOrderEntry,
  tradeNoteOneLine,
  useOrderNoteDraft,
} from '@/components/trade-note/order-entry';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { api, queryInit } from '@/lib/api';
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
import { livePollInterval } from '@/lib/market-live';
import { useTickers } from '@/lib/markets';
import {
  OptionEligibilityGate,
  OrderConfirmShell,
  OrderErrorNotice,
  OrderPlacedView,
  useOptionEligibility,
  usePlaceNoviceOrder,
} from '@/lib/option-orders';
import { settleCcyOf, usdSettleCcy } from '@/lib/option-settle-ccy';
import { fmtPrice } from '@/lib/price-format';
import { useScrollEdges } from '@/lib/scroll-edges';
import {
  premiumDecayWarning,
  rulesUsePremiumSource,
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
  type AccountScoped,
  decodeTradeTarget,
  encodeTradeTarget,
  useSetTradeAccount,
  useTradeAccount,
  useTradeTargetLabel,
  useTradeTargetOptions,
} from '@/lib/trade-account';
import { truncFixed, truncTo } from '@/lib/truncate';
import type { ProCarryState } from '@/pages/options-pro';
import { tradeNoteDraftKey } from '@/stores/trade-note-drafts';
import { useUiStore } from '@/stores/ui';

type Direction = 'call' | 'put';

export interface NoviceCarryState {
  direction?: Direction;
  asset?: OptionUnderlying;
}

const OPTION_EXCHANGES = [
  { id: 'okx', name: 'OKX' },
  { id: 'deribit', name: 'Deribit' },
] as const;
type OptionExchangeId = (typeof OPTION_EXCHANGES)[number]['id'];

const TIERS: {
  tier: StyleTier;
  name: string;
  desc: string;
  descClass: string;
}[] = [
  {
    tier: 'steady',
    name: t('option-steady'),
    desc: t('option-higher-win-rate'),
    descClass: 'text-muted-foreground',
  },
  {
    tier: 'balanced',
    name: t('option-balanced'),
    desc: t('option-even-trade-off'),
    descClass: 'text-faint',
  },
  {
    tier: 'aggressive',
    name: t('option-aggressive'),
    desc: t('option-high-leverage-high-risk'),
    descClass: 'text-destructive',
  },
];
const TIER_NAME: Record<StyleTier, string> = {
  steady: t('option-steady'),
  balanced: t('option-balanced'),
  aggressive: t('option-aggressive'),
};

type BudgetUnit = 'usdt' | 'coin' | 'usdc';
const SETTLE_BY_UNIT: Record<BudgetUnit, OptionSettle> = {
  usdt: 'coin',
  coin: 'coin',
  usdc: 'usd',
};
const STABLE_PRESETS = [10, 50, 100, 200, 500, 1000] as const;
const COIN_PRESETS: Record<
  OptionExchangeId,
  Partial<Record<OptionUnderlying, readonly number[]>>
> = {
  okx: {
    BTC: [0.0002, 0.0005, 0.001, 0.002, 0.005, 0.01],
    ETH: [0.002, 0.005, 0.01, 0.02, 0.05, 0.1],
  },
  deribit: {
    BTC: [0.001, 0.002, 0.005, 0.01, 0.02],
    ETH: [0.01, 0.02, 0.05, 0.1, 0.2],
  },
};
const coinPresetsOf = (exchange: OptionExchangeId, asset: OptionUnderlying) =>
  COIN_PRESETS[exchange][asset] ?? [];
const defaultBudget = (
  unit: BudgetUnit,
  exchange: OptionExchangeId,
  asset: OptionUnderlying,
) =>
  unit === 'coin' ? String(coinPresetsOf(exchange, asset)[0] ?? '200') : '200';
const unitsOf = (
  exchange: OptionExchangeId,
  asset: OptionUnderlying,
): readonly BudgetUnit[] =>
  !hostOptionSettles(exchange, asset).includes('coin')
    ? ['usdc']
    : hostOptionSettles(exchange, asset).includes('usd')
      ? ['usdt', 'coin', 'usdc']
      : ['usdt', 'coin'];
const assetOn = (
  exchange: OptionExchangeId,
  stored: OptionUnderlying,
): OptionUnderlying => {
  const underlyings = hostOptionUnderlyings(exchange);
  return underlyings.includes(stored) ? stored : (underlyings[0] ?? 'BTC');
};
const BUDGET_INPUT_RE = /^\d*(\.\d{0,4})?$/;
const usdToCoinInput = (usd: number, coinPrice: number) =>
  String(Math.floor((usd / coinPrice) * 1e4) / 1e4);

const ASSET_TICKER_SYMBOLS = optionUnderlyingsOf('deribit').map(
  (u) => `${u}-USDT-PERP`,
);

const QUICK_EXPIRY_COUNT = 8;
const TODAY_MIN_LEAD_MS = 4 * 3_600_000;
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

function useNoviceMatch(req: NoviceMatchRequest | undefined) {
  return useQuery({
    queryKey: ['novice-match', req],
    queryFn: async ({ signal }) => {
      const res = await api.options['novice-match'].$post(
        { json: req! },
        queryInit(signal, 15_000),
      );
      if (!res.ok) throw new Error((await res.json()).error);
      return res.json();
    },
    enabled: req !== undefined,
    refetchInterval: livePollInterval(5_000),
    refetchIntervalInBackground: true,
    retry: false,
    placeholderData: keepPreviousData,
  });
}

function useDebounced<T>(value: T, delayMs: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}

function normBudget(s: string): string {
  let v = s.replace(/\.$/, '');
  if (v.startsWith('.')) v = `0${v}`;
  return v === '' ? '0' : v;
}

interface Candidate {
  symbol: string;
  riskLabel: string;
  labelClass: string;
  delta: number;
  spreadPct: number;
  oi: number;
  qty: number;
  coinQty: number;
  askUsd: number;
  premium: number;
  leverage: number;
  lambda: number;
  fee: number;
  breakevenPrice: number;
  breakevenMovePct: number;
}

type NoMatchReason =
  | 'no_liquidity'
  | 'no_tier_match'
  | 'budget_low'
  | 'no_expiry';

const REASON_BY_REJECTION: Record<MatchRejectionReason, NoMatchReason> = {
  LIQUIDITY_FILTER_FAILED: 'no_liquidity',
  TIER_FILTER_FAILED: 'no_tier_match',
  BUDGET_BELOW_MIN_SIZE: 'budget_low',
  BREAKEVEN_CHECK_FAILED: 'no_liquidity',
  NO_EXPIRY_AVAILABLE: 'no_expiry',
};

interface MatchOutcome {
  spot: number;
  expectedMovePct?: number;
  cards: Candidate[];
  reason?: NoMatchReason;
  minBudget?: number;
  auditId: string;
}

function toCandidates(
  r: Extract<NoviceMatchResult, { matched: true }>,
): Candidate[] {
  const bestDelta = Number(r.cards[0]?.delta ?? 0);
  return r.cards.map((c, i) => {
    const delta = Number(c.delta);
    const tag =
      i === 0
        ? { riskLabel: t('misc-low-risk'), labelClass: 'text-primary' }
        : delta >= bestDelta
          ? {
              riskLabel: t('option-steadier'),
              labelClass: 'text-muted-foreground',
            }
          : {
              riskLabel: t('option-more-aggressive'),
              labelClass: 'text-warning',
            };
    return {
      symbol: c.ref.symbol,
      ...tag,
      delta,
      spreadPct: Number(c.spreadPct),
      oi: Number(c.openInterest),
      qty: Number(c.quantity),
      coinQty: Number(c.baseQty),
      askUsd: Number(c.unitPremium),
      premium: Number(c.estPremium),
      leverage: Number(c.leverage),
      lambda: Number(c.lambda),
      fee: Number(c.feeEst),
      breakevenPrice: Number(c.breakevenPrice),
      breakevenMovePct: Number(c.breakevenMovePct),
    };
  });
}

function toMatchOutcome(r: NoviceMatchResult): MatchOutcome {
  const shared = {
    spot: Number(r.spot ?? 0),
    expectedMovePct:
      r.impliedExpectedMovePct !== undefined
        ? Number(r.impliedExpectedMovePct)
        : undefined,
    auditId: r.auditId,
  };
  return r.matched
    ? { ...shared, cards: toCandidates(r) }
    : {
        ...shared,
        cards: [],
        reason: REASON_BY_REJECTION[r.reason],
        minBudget: r.minBudget !== undefined ? Number(r.minBudget) : undefined,
      };
}

const fmtUsd = (n: number, dp = 2) =>
  truncTo(n, dp).toLocaleString('en-US', {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  });
const fmtSignedPct = (pct: number) =>
  `${pct >= 0 ? '+' : '-'}${truncFixed(Math.abs(pct), 2)}%`;
const fmtLeverage = (x: number) =>
  x >= 10 ? `${truncTo(x, 0)}x` : `${truncFixed(x, 1)}x`;
const fmtLambdaPct = (x: number) =>
  x >= 10 ? `${truncTo(x, 0)}%` : `${truncFixed(x, 1)}%`;
const fmtUsdCompact = (n: number) =>
  n >= 1000
    ? `${truncFixed(n / 1000, 1).replace(/\.0$/, '')}k`
    : String(truncTo(n, 0));

const CANDIDATE_CARD_W = 'w-64';

function CandidateStrip({
  listRef,
  children,
}: {
  listRef: (node: HTMLDivElement | null) => void;
  children: ReactNode;
}) {
  const { setEl, edge, dragClass } = useScrollEdges({ drag: true });
  const [el, setNode] = useState<HTMLDivElement | null>(null);
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      setEl(node);
      setNode(node);
      listRef(node);
    },
    [setEl, listRef],
  );
  const step = (dir: 1 | -1) => {
    const [a, b] = el ? [...el.children] : [];
    if (!el || !(a instanceof HTMLElement)) return;
    const w =
      b instanceof HTMLElement ? b.offsetLeft - a.offsetLeft : a.offsetWidth;
    el.scrollBy({ left: dir * w, behavior: 'smooth' });
  };
  const arrow =
    'absolute top-2.5 bottom-0 z-10 hidden items-center text-muted-foreground transition-colors hover:text-foreground pointer-fine:flex';
  return (
    <div className='relative mb-3.5'>
      <div
        ref={ref}
        className={cn(
          'scroll-x-only scrollbar-none flex snap-x snap-mandatory gap-2.5 pt-2.5',
          dragClass,
        )}
      >
        {children}
      </div>
      {edge.left ? (
        <button
          type='button'
          aria-label={t('option-candidates-scroll-left')}
          onClick={() => step(-1)}
          className={`${arrow} left-0 bg-gradient-to-r from-50% from-card to-transparent pr-5 pl-0.5`}
        >
          <ChevronLeft className='size-5' />
        </button>
      ) : null}
      {edge.right ? (
        <button
          type='button'
          aria-label={t('option-candidates-scroll-right')}
          onClick={() => step(1)}
          className={`${arrow} right-0 bg-gradient-to-l from-50% from-card to-transparent pr-0.5 pl-5`}
        >
          <ChevronRight className='size-5' />
        </button>
      ) : null}
    </div>
  );
}

function revealCandidate(list: HTMLElement, i: number, smooth: boolean) {
  const card = list.children[i];
  if (!card) return;
  const box = list.getBoundingClientRect();
  const r = card.getBoundingClientRect();
  const dx =
    r.left < box.left
      ? r.left - box.left
      : r.right > box.right
        ? r.right - box.right
        : 0;
  if (dx !== 0)
    list.scrollBy({ left: dx, behavior: smooth ? 'smooth' : 'instant' });
}

function MatchSkeleton({ label }: { label: string }) {
  return (
    <div
      aria-busy='true'
      className='rounded-lg border border-input bg-card p-4 md:p-4.5'
    >
      <div className='mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1'>
        <div className='h-3.5 w-28 animate-pulse rounded bg-secondary md:w-40' />
        <span className='text-[11px] text-faint'>{label}</span>
      </div>
      <div className='mb-3.5 flex gap-2.5 overflow-hidden pt-2.5'>
        {[0, 1, 2].map((i) => (
          <div
            key={i}
            className={`${CANDIDATE_CARD_W} shrink-0 rounded-lg border border-input p-3.5`}
          >
            <div className='mt-1 h-3 w-32 animate-pulse rounded bg-secondary' />
            <div className='mt-1.5 mb-2.5 h-2.5 w-36 animate-pulse rounded bg-secondary/60' />
            <div className='flex flex-col gap-1.5'>
              {[0, 1, 2, 3, 4].map((r) => (
                <div
                  key={r}
                  className='flex items-center justify-between gap-4'
                >
                  <div className='h-2.5 w-12 animate-pulse rounded bg-secondary/60' />
                  <div className='h-2.5 w-16 animate-pulse rounded bg-secondary' />
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
      <div className='mb-3.5 rounded-md border border-input bg-background px-3.5 py-3'>
        <div className='h-2.5 w-full animate-pulse rounded bg-secondary/60' />
        <div className='mt-2 h-2.5 w-4/5 animate-pulse rounded bg-secondary/60' />
      </div>
      <div className='h-11 w-full animate-pulse rounded-md bg-secondary' />
    </div>
  );
}

export function OptionsNovicePage() {
  const setOptionMode = useUiStore((s) => s.setOptionMode);
  useEffect(() => setOptionMode('novice'), [setOptionMode]);
  const navigate = useNavigate();
  const location = useLocation();
  const carry = (location.state ?? undefined) as NoviceCarryState | undefined;
  const { asset: storedAsset, setAsset } = useUiStore();
  const [direction, setDirection] = useState<Direction>(
    carry?.direction ?? 'call',
  );
  useEffect(() => {
    if (carry?.asset) setAsset(carry.asset);
  }, [carry?.asset, setAsset]);
  const [exchangeChoice, setExchangeChoice] = useState<OptionExchangeId | null>(
    null,
  );
  const [expiryChoice, setExpiryChoice] = useState<number | null>(null);
  const [tierChoice, setTierChoice] = useState<StyleTier | null>(null);
  const [budgetUnitChoice, setBudgetUnit] = useState<BudgetUnit>('usdt');
  const [budgetInput, setBudgetInput] = useState('200');
  const [templateChoice, setTemplateChoice] = useState<string | null>(null);
  const [adhoc, setAdhoc] = useState<{
    template: TpslTemplate;
    rules: TpslRulesUpsert;
  } | null>(null);
  const [adhocOpen, setAdhocOpen] = useState(false);
  const [tpslDetailOpen, setTpslDetailOpen] = useState(false);
  const [selectedIdx, setSelectedIdx] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const { data: accounts } = useExchangeAccounts();
  const { data: portfolio } = usePortfolio();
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
  const underlyings = hostOptionUnderlyings(exchange);
  const asset = assetOn(exchange, storedAsset);
  const units = unitsOf(exchange, asset);
  const budgetUnit: BudgetUnit = units.includes(budgetUnitChoice)
    ? budgetUnitChoice
    : 'usdc';
  const settle = SETTLE_BY_UNIT[budgetUnit];
  const settleBudgetUnit = (
    nextExchange: OptionExchangeId,
    nextAsset: OptionUnderlying,
  ) => {
    const nextUnit: BudgetUnit = unitsOf(nextExchange, nextAsset).includes(
      budgetUnitChoice,
    )
      ? budgetUnitChoice
      : 'usdc';
    if (nextUnit !== budgetUnitChoice) setBudgetUnit(nextUnit);
    if (nextUnit !== budgetUnit || nextUnit === 'coin') {
      setBudgetInput(defaultBudget(nextUnit, nextExchange, nextAsset));
    }
  };
  const tradeAccount = useTradeAccount(exchange);
  const accountId = tradeAccount?.id;
  const setTradeAccount = useSetTradeAccount();
  const tradeTargets = useTradeTargetOptions(OPTION_EXCHANGES);
  const maskedKey = tradeAccount?.apiKeyMasked;
  const targetLabel = useTradeTargetLabel();
  const simulated = useExchangeSimulated(exchange);
  const expiriesQ = useExpiries(exchange, asset, settle);
  const envError = useMarketEnvError();
  const expiryOptions = useMemo(() => {
    const now = Date.now();
    const startOfDay = (ts: number) => {
      const d = new Date(ts);
      d.setHours(0, 0, 0, 0);
      return d.getTime();
    };
    const today0 = startOfDay(now);
    const seen = new Set<number>();
    const opts: { ts: number; days: number; label: string }[] = [];
    for (const ts of expiriesQ.data ?? []) {
      const days = Math.round((startOfDay(ts) - today0) / DAY_MS);
      if (days < 0 || seen.has(days)) continue;
      if (days === 0 && ts - now < TODAY_MIN_LEAD_MS) continue;
      seen.add(days);
      opts.push({
        ts,
        days,
        label: days === 0 ? t('option-today') : t('option-days', { days }),
      });
      if (opts.length >= QUICK_EXPIRY_COUNT) break;
    }
    return opts;
  }, [expiriesQ.data]);
  const activeExpiry =
    expiryOptions.find((o) => o.ts === expiryChoice) ??
    expiryOptions.find((o) => o.days >= 1) ??
    expiryOptions[0];
  const defaultTier: StyleTier =
    (activeExpiry &&
      DEFAULT_TIER_BY_EXPIRY[
        (activeExpiry.days === 0
          ? 'today'
          : `${activeExpiry.days}d`) as ExpiryChoice
      ]) ??
    'balanced';
  const tier = tierChoice ?? defaultTier;

  const perpTickers = useTickers('okx', ASSET_TICKER_SYMBOLS).data;
  const perpTickerOf = (a: OptionUnderlying) =>
    perpTickers?.find((tk) => tk.symbol === `${a}-USDT-PERP`)?.ticker;
  const perpTicker = perpTickerOf(asset);

  const budget = Number.parseFloat(budgetInput) || 0;
  const budgetReq = useMemo(
    () => ({
      budget: normBudget(budgetInput),
      budgetCcy: budgetUnit === 'coin' ? ('coin' as const) : ('usd' as const),
    }),
    [budgetInput, budgetUnit],
  );
  const debouncedBudgetReq = useDebounced(budgetReq, 350);
  const matchReq: AccountScoped<NoviceMatchRequest> | undefined = activeExpiry
    ? {
        exchange,
        accountId,
        underlying: asset,
        settle,
        direction: direction === 'call' ? 'up' : 'down',
        expiryTs: activeExpiry.ts,
        tier,
        ...debouncedBudgetReq,
      }
    : undefined;
  const matchQ = useNoviceMatch(matchReq);
  const match = useMemo(
    () => (matchQ.data ? toMatchOutcome(matchQ.data) : undefined),
    [matchQ.data],
  );
  const coinPrice = match?.spot || Number(perpTicker?.last ?? 0);
  const budgetUsd = budgetUnit === 'coin' ? budget * coinPrice : budget;

  const matchPending =
    envError === undefined &&
    (expiriesQ.isPending || (activeExpiry !== undefined && matchQ.isPending));
  const matchError =
    envError !== undefined || expiriesQ.isError || matchQ.isError;
  const retryMatch = () => {
    if (envError) return envError.retry();
    if (expiriesQ.isError) expiriesQ.refetch();
    if (matchQ.isError) matchQ.refetch();
  };

  const candidates = match?.cards ?? [];
  const selected =
    candidates[Math.min(selectedIdx, Math.max(0, candidates.length - 1))];

  const [candidateList, setCandidateList] = useState<HTMLDivElement | null>(
    null,
  );
  const candidateKey = candidates.map((c) => c.symbol).join('|');
  const selectedCandidateIdx = Math.min(
    selectedIdx,
    Math.max(0, candidates.length - 1),
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: align once only when the candidate set changes; if this followed selectedIdx, clicking a card (already smoothly scrolled in by revealCandidate) would get interrupted by a jump here
  useEffect(() => {
    if (candidateList)
      revealCandidate(candidateList, selectedCandidateIdx, false);
  }, [candidateList, candidateKey]);

  const spotDisplay = match?.spot || Number(perpTicker?.last ?? 0);
  const assetQuote = (a: OptionUnderlying) => {
    const tk = perpTickerOf(a);
    return {
      price: a === asset ? spotDisplay : Number(tk?.last ?? 0),
      changePct: tk ? Number(tk.change24hPct) : undefined,
    };
  };

  const usdCcy = usdSettleCcy(exchange);
  const settleCcy = settleCcyOf(exchange, settle, asset);
  const unitLabel = budgetUnit === 'coin' ? asset : budgetUnit.toUpperCase();
  const budgetInSettleCcy =
    settle === 'usd'
      ? budget
      : budgetUnit === 'coin'
        ? budget
        : coinPrice > 0
          ? budgetUsd / coinPrice
          : undefined;
  const equivNote =
    coinPrice <= 0
      ? undefined
      : budgetUnit === 'coin'
        ? `≈ $${fmtUsd(budgetUsd, 0)}`
        : budgetUnit === 'usdt' && budgetInSettleCcy !== undefined
          ? `≈ ${truncFixed(budgetInSettleCcy, 4)} ${asset}`
          : undefined;
  const fmtBudgetAmount = (usd: number) =>
    budgetUnit === 'coin'
      ? coinPrice > 0
        ? `${truncFixed(usd / coinPrice, 4)} ${asset}`
        : '—'
      : `${fmtUsd(usd)} ${unitLabel}`;

  const settleAvailable = useMemo(() => {
    const rows = (portfolio?.accounts ?? []).filter(
      (a) =>
        a.exchange === exchange &&
        a.coinBalances &&
        (!accountId || a.accountId === accountId),
    );
    if (!rows.length) return undefined;
    return rows.reduce(
      (sum, a) =>
        sum +
        (a.coinBalances ?? [])
          .filter((b) => b.currency === settleCcy)
          .reduce((s, b) => s + Number(b.available), 0),
      0,
    );
  }, [portfolio, exchange, accountId, settleCcy]);

  const insufficient =
    isBound &&
    settleAvailable !== undefined &&
    budgetInSettleCcy !== undefined &&
    budgetInSettleCcy > settleAvailable;
  const dirWord = direction === 'call' ? 'Call' : 'Put';
  const moveWord = direction === 'call' ? t('misc-up') : t('misc-down');
  const templatesQ = useTpslTemplates();

  useReportLoadError('novice-account', t('option-account-info'), {
    isError: envError !== undefined,
    refetch: () => envError?.retry(),
  });
  useReportLoadError('novice-expiries', t('option-expiry'), expiriesQ);
  useReportLoadError('novice-chain', t('option-option-chain'), matchQ);
  useReportLoadError('novice-tpsl', t('shell-tp-sl-strategies'), templatesQ);
  const baseTemplateOptions = useMemo(
    () => toTemplateOptions(templatesQ.data, 'option', 'novice'),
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
  const tpslDecayWarn =
    activeTemplate.template && rulesUsePremiumSource(activeTemplate.template)
      ? premiumDecayWarning(activeExpiry?.ts)
      : undefined;
  const tpslPreviewCtx: TpslPreviewCtx = {
    anchorPremium: selected?.askUsd,
    optionType: direction,
    refPrices: {
      underlying: match?.spot,
      spot: match?.spot,
      perp: Number(perpTicker?.last) || undefined,
    },
    fmtPremium: (n) => t('option-usd-v0-per-contract', { v0: fmtUsd(n) }),
    fmtUsd: (n) => `$${fmtUsd(n)}`,
    ...(selected ? { premiumSize: selected.qty } : {}),
    fmtPnl: (n) => `${n >= 0 ? '+$' : '-$'}${fmtUsd(Math.abs(n))}`,
  };
  const breakevenOk =
    selected && match?.expectedMovePct !== undefined
      ? Math.abs(selected.breakevenMovePct) <= match.expectedMovePct * 1.5
      : undefined;

  const resetMatch = () => setSelectedIdx(0);

  const orderM = usePlaceNoviceOrder();
  const noteDraft = useOrderNoteDraft(
    tradeNoteDraftKey('option', accountId ?? exchange, asset),
  );
  const matchStale = matchQ.isPlaceholderData;
  const { blocked: optionBlocked } = useOptionEligibility(exchange);
  const [highlightOrderId, setHighlightOrderId] = useState<string>();
  const closeConfirm = () => {
    setConfirmOpen(false);
    orderM.reset();
  };
  const viewPlacedOrder = () => {
    setHighlightOrderId(orderM.data?.exchangeOrderId);
    closeConfirm();
    scrollToOptionActivity();
  };
  const submitOrder = () => {
    if (!matchReq || !match || !selected || orderM.isPending || matchStale)
      return;
    const note = noteDraft.take();
    orderM.mutate(
      {
        match: matchReq,
        auditId: match.auditId,
        symbol: selected.symbol,
        priceOption: 'best',
        templateId:
          activeTemplate.id === TEMPLATE_NONE_ID
            ? undefined
            : activeTemplate.id,
        ...note.fields,
      },
      { onSuccess: note.accepted },
    );
  };

  const noMatch = match?.reason
    ? (() => {
        const suggestions: { label: string; onClick: () => void }[] = [];
        const nextExpiry = activeExpiry
          ? expiryOptions.find((o) => o.days > activeExpiry.days)
          : undefined;
        if (match.reason === 'budget_low' && match.minBudget) {
          const minBudget = match.minBudget;
          const minInUnit =
            budgetUnit === 'coin'
              ? coinPrice > 0
                ? Math.ceil((minBudget / coinPrice) * 1e4) / 1e4
                : undefined
              : minBudget;
          if (minInUnit !== undefined) {
            suggestions.push({
              label: t('option-raise-amount-amount-smallest-lot', {
                amount:
                  budgetUnit === 'coin'
                    ? `${minInUnit} ${asset}`
                    : `${fmtUsd(minInUnit)} ${unitLabel}`,
              }),
              onClick: () => setBudgetInput(String(minInUnit)),
            });
          }
        }
        if (tier !== 'steady') {
          suggestions.push({
            label: t('option-switch-steady-tier-money-spreads-tighter'),
            onClick: () => {
              setTierChoice('steady');
              resetMatch();
            },
          });
        }
        if (nextExpiry) {
          suggestions.push({
            label: t('option-try-label-expiry-instead-better-liquidity', {
              label: nextExpiry.label,
            }),
            onClick: () => {
              setExpiryChoice(nextExpiry.ts);
              resetMatch();
            },
          });
        }
        const desc: Record<NoMatchReason, string> = {
          no_liquidity: t('option-v0-v1-every-spread-expiry-over', {
            v0: activeExpiry?.label ?? '—',
            v1: TIER_NAME[tier],
          }),
          no_tier_match: t('option-no-contract-near-delta-range-v0', {
            v0: activeExpiry?.label ?? '—',
            v1: TIER_NAME[tier],
            min: DELTA_RANGE_BY_TIER[tier].min,
            max: DELTA_RANGE_BY_TIER[tier].max,
          }),
          budget_low: t('option-budget-unitlabel-not-enough-buy-smallest', {
            budget,
            unitLabel,
            v2: match.minBudget
              ? t('option-about-v0-needed', {
                  v0: fmtBudgetAmount(match.minBudget),
                })
              : '',
          }),
          no_expiry: t('option-v1-expiry-name-has-no-tradable', {
            name: exMeta.name,
            v1: activeExpiry?.label ?? '—',
          }),
        };
        return { desc: desc[match.reason], suggestions };
      })()
    : undefined;

  return (
    <div>
      <div className='border-input border-b'>
        <div className='mx-auto flex max-w-360 items-center gap-2 px-4 py-3 md:gap-4 md:px-6'>
          <div className='flex rounded-lg border border-input bg-card p-0.75'>
            <button
              type='button'
              className='tap-h whitespace-nowrap rounded-md bg-primary px-3.5 py-1.75 font-bold text-[13px] text-primary-foreground md:px-4.5'
            >
              {t('option-quick')}
            </button>
            <button
              type='button'
              className='tap-h whitespace-nowrap rounded-md px-3.5 py-1.75 text-[13px] text-muted-foreground hover:text-foreground md:px-4.5'
              onClick={() => navigate('/options/pro')}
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
              onValueChange={(v) => {
                const target = decodeTradeTarget(v);
                const next = target.exchange as OptionExchangeId;
                if (target.accountId) setTradeAccount(next, target.accountId);
                if (next === exchange) {
                  if (target.accountId !== accountId) resetMatch();
                  return;
                }
                setExchangeChoice(next);
                setExpiryChoice(null);
                settleBudgetUnit(next, assetOn(next, storedAsset));
                resetMatch();
              }}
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

      <div className='mx-auto max-w-360 px-4 py-4 md:px-6 md:py-6'>
        <PageLoadAlert className='mb-3 md:mb-4' />
        <div className='grid gap-4 min-[56rem]:grid-cols-[520px_1fr]'>
          <div className='min-w-0 rounded-lg border border-input bg-card p-4 md:p-5.5'>
            <div className='mb-4 flex items-center justify-between rounded-md border border-input bg-background px-3.5 py-2 text-xs'>
              <span className='text-muted-foreground'>
                {t('option-underlying')}
              </span>
              <Select
                value={asset}
                onValueChange={(v) => {
                  const a = v as OptionUnderlying;
                  setAsset(a);
                  setExpiryChoice(null);
                  settleBudgetUnit(exchange, a);
                  resetMatch();
                }}
              >
                <SelectTrigger className='border-transparent bg-transparent px-1 py-0.5 hover:border-transparent'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align='end'>
                  {underlyings.map((a) => {
                    const { price, changePct } = assetQuote(a);
                    return (
                      <SelectItem key={a} value={a}>
                        <span className='flex items-center gap-2'>
                          <span className='font-semibold'>{a}</span>
                          <span className='font-medium font-mono text-xs'>
                            {price > 0 ? `$${fmtPrice(price)}` : '—'}
                          </span>
                          {changePct !== undefined && (
                            <span
                              className={`font-mono text-xs ${changePct >= 0 ? 'text-up' : 'text-down'}`}
                            >
                              {fmtSignedPct(changePct)}
                            </span>
                          )}
                        </span>
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>

            <div className='mb-4 grid grid-cols-2 gap-2'>
              <button
                type='button'
                onClick={() => {
                  setDirection('call');
                  resetMatch();
                }}
                className={`rounded-md border py-3 text-[15px] ${
                  direction === 'call'
                    ? 'border-up bg-up-muted font-semibold text-up'
                    : 'border-transparent bg-secondary text-muted-foreground hover:border-primary'
                }`}
              >
                {tNodes('option-call', {
                  v0: (
                    <span className='hidden md:inline'>
                      {t('option-buy-call')}
                    </span>
                  ),
                })}
              </button>
              <button
                type='button'
                onClick={() => {
                  setDirection('put');
                  resetMatch();
                }}
                className={`rounded-md border py-3 text-[15px] ${
                  direction === 'put'
                    ? 'border-down bg-down-muted font-semibold text-down'
                    : 'border-transparent bg-secondary text-muted-foreground hover:border-primary'
                }`}
              >
                {tNodes('option-put', {
                  v0: (
                    <span className='hidden md:inline'>
                      {t('option-buy-put')}
                    </span>
                  ),
                })}
              </button>
            </div>

            <div className='relative mb-2 flex items-center justify-between rounded-md border border-input bg-background px-3.5 py-3'>
              <Tooltip>
                <TooltipTrigger asChild>
                  <button
                    type='button'
                    className='tap-area text-muted-foreground text-xs underline decoration-dotted underline-offset-2 hover:text-foreground'
                  >
                    {t('option-amount')}
                  </button>
                </TooltipTrigger>
                <TooltipContent
                  collisionPadding={12}
                  className='max-w-72 leading-relaxed'
                >
                  {units.includes('coin') ? (
                    <p>
                      {tNodes(
                        'option-v0-coin-margined-both-pricing-settlement',
                        {
                          v0: <b>USDT / {asset}</b>,
                          asset,
                          v2: asset,
                          v3: asset,
                        },
                      )}
                    </p>
                  ) : (
                    <p>
                      {t('option-asset-options-exchange-usd-margined-only', {
                        asset,
                        exchange: exMeta.name,
                      })}
                    </p>
                  )}
                  <p className='mt-1.5'>
                    {tNodes('option-v0-usd-margined-both-pricing-settlement', {
                      v0: <b>{usdCcy}</b>,
                      usdCcy,
                    })}
                  </p>
                </TooltipContent>
              </Tooltip>
              <span className='flex items-center gap-1 font-mono font-semibold text-lg'>
                <input
                  type='text'
                  inputMode='decimal'
                  value={budgetInput}
                  onChange={(e) => {
                    if (BUDGET_INPUT_RE.test(e.target.value)) {
                      setBudgetInput(e.target.value);
                      resetMatch();
                    }
                  }}
                  className='w-24 bg-transparent text-right outline-none'
                />
                {units.length === 1 ? (
                  <span className='px-1 py-0.5 font-normal font-sans text-[11px] text-faint'>
                    {usdCcy}
                  </span>
                ) : (
                  <Select
                    value={budgetUnit}
                    onValueChange={(v) => {
                      const next = v as BudgetUnit;
                      const crossSettle =
                        SETTLE_BY_UNIT[next] !== SETTLE_BY_UNIT[budgetUnit];
                      setBudgetUnit(next);
                      const converted =
                        !crossSettle && coinPrice > 0
                          ? next === 'coin'
                            ? usdToCoinInput(budgetUsd, coinPrice)
                            : String(truncTo(budgetUsd, 0))
                          : undefined;
                      setBudgetInput(
                        converted && Number(converted) > 0
                          ? converted
                          : defaultBudget(next, exchange, asset),
                      );
                      if (crossSettle) setExpiryChoice(null);
                      resetMatch();
                    }}
                  >
                    <SelectTrigger className='gap-1 border-transparent bg-transparent px-1 py-0.5 font-normal font-sans text-[11px] text-faint hover:border-transparent hover:text-foreground'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent align='end'>
                      <SelectItem value='usdt'>USDT</SelectItem>
                      <SelectItem value='coin'>{asset}</SelectItem>
                      <SelectItem value='usdc'>{usdCcy}</SelectItem>
                    </SelectContent>
                  </Select>
                )}
              </span>
              <span className='absolute right-3.5 bottom-0.5 flex items-center gap-1.5 text-[11px] text-faint leading-none'>
                <span>
                  {settle === 'usd'
                    ? t('option-usd-margined-settled-usdccy', { usdCcy })
                    : t('option-coin-margined-settled-asset', { asset })}
                </span>
                {equivNote && <span className='font-mono'>{equivNote}</span>}
              </span>
            </div>
            <div className='mb-2 flex gap-1.5 font-medium font-mono text-xs'>
              {(budgetUnit === 'coin'
                ? coinPresetsOf(exchange, asset)
                : STABLE_PRESETS
              ).map((b) => (
                <button
                  type='button'
                  key={b}
                  onClick={() => {
                    setBudgetInput(String(b));
                    resetMatch();
                  }}
                  className={`tap-h flex-1 rounded-[5px] border px-0.5 py-2 text-center leading-tight ${
                    budget === b
                      ? 'border-primary bg-accent text-accent-foreground'
                      : 'border-input text-muted-foreground hover:border-primary'
                  }`}
                >
                  {budgetUnit === 'coin' ? b : `$${b}`}
                  {budgetUnit === 'coin' && coinPrice > 0 && (
                    <span className='block font-normal text-[10px] text-faint'>
                      ≈${fmtUsdCompact(b * coinPrice)}
                    </span>
                  )}
                </button>
              ))}
            </div>
            {isBound && settleAvailable !== undefined && (
              <div
                className={`mb-3 text-[11px] ${insufficient ? 'text-destructive' : 'text-faint'}`}
              >
                {t('option-exchange-available-balance-about-amount', {
                  exchange: exMeta.name,
                  amount:
                    settle === 'coin'
                      ? `${truncFixed(settleAvailable, 4)} ${asset}`
                      : `${fmtUsd(settleAvailable)} ${settleCcy}`,
                })}
                {budgetUnit === 'usdt' &&
                  budgetInSettleCcy !== undefined &&
                  t('option-about-v0-asset-needed', {
                    v0: truncFixed(budgetInSettleCcy, 4),
                    asset,
                  })}
                {insufficient && t('option-amount-exceeds-balance')}
              </div>
            )}

            <div className='mb-1.5 flex items-center gap-1 text-muted-foreground text-xs'>
              {tNodes('option-expiry-v0', {
                v0: (
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <button
                        type='button'
                        aria-label={t('option-about-expiries')}
                        className='tap-area text-faint hover:text-foreground'
                      >
                        <Info size={12} />
                      </button>
                    </TooltipTrigger>
                    <TooltipContent>
                      {t('option-today-hidden-when-expiry-less-than')}
                    </TooltipContent>
                  </Tooltip>
                ),
              })}
            </div>
            <div className='scroll-x-only scrollbar-none mb-4 flex gap-1.5 font-medium font-mono text-xs'>
              {envError && (
                <LoadErrorLine className='py-2' onRetry={envError.retry} />
              )}
              {!envError && expiriesQ.isPending && (
                <span className='py-2 font-sans text-muted-foreground'>
                  {t('option-loading-expiries')}
                </span>
              )}
              {!envError && expiriesQ.isError && (
                <LoadErrorLine
                  className='py-2'
                  onRetry={() => void expiriesQ.refetch()}
                />
              )}
              {expiriesQ.isSuccess && !expiryOptions.length && (
                <span className='py-2 font-sans text-muted-foreground'>
                  {tNodes('option-v0-has-no-tradable-expiry-right', {
                    v0: exMeta.name,
                  })}
                </span>
              )}
              {expiryOptions.map((o) => (
                <button
                  type='button'
                  key={o.ts}
                  onClick={() => {
                    setExpiryChoice(o.ts);
                    resetMatch();
                  }}
                  className={`tap-h shrink-0 rounded-[5px] border px-3 py-2 ${
                    activeExpiry?.ts === o.ts
                      ? 'border-primary bg-accent text-accent-foreground'
                      : 'border-input text-muted-foreground hover:border-primary'
                  }`}
                >
                  {o.label}
                </button>
              ))}
            </div>

            <div className='mb-1.5 text-muted-foreground text-xs'>
              {t('option-style')}
            </div>
            <div className='mb-4 grid grid-cols-3 gap-2 text-center'>
              {TIERS.map((opt) => (
                <button
                  type='button'
                  key={opt.tier}
                  onClick={() => {
                    setTierChoice(opt.tier);
                    resetMatch();
                  }}
                  className={`rounded-md border py-2.5 ${
                    tier === opt.tier
                      ? 'border-primary bg-accent'
                      : 'border-input hover:border-primary'
                  }`}
                >
                  <div
                    className={`text-[13px] ${tier === opt.tier ? 'font-semibold' : 'text-muted-foreground'}`}
                  >
                    {opt.name}
                  </div>
                  <div className={`text-[11px] ${opt.descClass}`}>
                    {opt.desc}
                  </div>
                </button>
              ))}
            </div>

            <div className='mb-1.5 flex items-center justify-between rounded-md border border-input bg-background px-3.5 py-2 text-xs'>
              <span className='text-muted-foreground'>{t('tpsl-tp-sl')}</span>
              {templatesQ.isPending ? (
                <span className='px-1 py-0.5 text-faint'>
                  {t('option-loading-strategies')}
                </span>
              ) : (
                <Select
                  value={templateId}
                  onValueChange={(v) => {
                    if (v === TEMPLATE_MANAGE_ID)
                      void navigate('/sl-tp-templates', {
                        state: breadcrumbState({
                          label: t('shell-options'),
                          to: '/options',
                        }),
                      });
                    else if (v === TEMPLATE_ADHOC_ID) setAdhocOpen(true);
                    else setTemplateChoice(v);
                  }}
                >
                  <SelectTrigger className='border-transparent bg-transparent px-1 py-0.5 font-medium text-primary text-xs hover:border-transparent hover:brightness-108'>
                    <span className='flex min-w-0 items-center gap-2'>
                      <SelectValue />
                      {activeTemplate.template ? (
                        // biome-ignore lint/a11y/useSemanticElements: the outside is already a <button> (the Radix trigger); a second one can't be nested
                        // biome-ignore lint/a11y/useKeyWithClickEvents: keyboard users can still select via the dropdown and exit with the Sheet's own close key; this is just an optional extra entry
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
                          className='-my-1.5 shrink-0 cursor-pointer px-1 py-1.5 text-faint hover:text-foreground'
                        >
                          <Info size={14} />
                        </span>
                      ) : null}
                    </span>
                  </SelectTrigger>
                  <SelectContent align='end'>
                    <TemplateSelectBody
                      head={
                        <SelectItem value={TEMPLATE_NONE_ID}>
                          {TEMPLATE_NONE_OPTION.name}
                        </SelectItem>
                      }
                      adhocId={adhoc?.template.id}
                      adhocDisabledReason={
                        selected ? undefined : t('tpsl-match-contract-first')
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
            </div>
            <div className='mb-4 px-1'>
              {templatesQ.isError ? (
                <LoadErrorLine
                  label={t('option-strategies-unavailable-right-now-so-order')}
                  className='whitespace-normal text-[11px]'
                  onRetry={() => void templatesQ.refetch()}
                />
              ) : templatesQ.isSuccess && baseTemplateOptions.length === 1 ? (
                <div className='text-[11px] text-faint'>
                  {t('option-no-applicable-strategy-yet-create-one')}
                </div>
              ) : tpslDecayWarn ? (
                <div className='text-[11px] text-warning leading-relaxed'>
                  {tpslDecayWarn}
                </div>
              ) : null}
            </div>
            {adhocOpen ? (
              <OptionAdhocTpslDialog
                exchange={exchange}
                symbol={selected?.symbol ?? ''}
                anchor={
                  selected
                    ? {
                        entry: String(selected.askUsd),
                        qty: String(selected.qty),
                      }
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
                {...(activeExpiry ? { expiryTs: activeExpiry.ts } : {})}
                onClose={() => setTpslDetailOpen(false)}
              />
            ) : null}
          </div>

          <div className='flex min-w-0 flex-col gap-4'>
            {matchPending ? (
              <MatchSkeleton
                label={
                  expiriesQ.isPending
                    ? t('option-fetching-name-expiries', { name: exMeta.name })
                    : t('option-fetching-live-name-quotes', {
                        name: exMeta.name,
                      })
                }
              />
            ) : matchError ? (
              <div className='rounded-lg border border-input bg-card px-6 py-8 text-center'>
                <LoadErrorLine
                  label={t('option-no-match-available-right-now')}
                  onRetry={retryMatch}
                />
              </div>
            ) : selected ? (
              <div className='rounded-lg border border-input bg-card p-4 md:p-4.5'>
                <div className='mb-3 flex flex-wrap items-center justify-between gap-x-3 gap-y-1'>
                  <span className='font-semibold text-[13px]'>
                    {tNodes('option-auto-match-v0-candidate', {
                      v0: candidates.length,
                    })}
                  </span>
                  <span className='text-[11px] text-faint'>
                    {tNodes('option-quotes-refresh-within-5s-v0', {
                      v0: exMeta.name,
                    })}
                  </span>
                </div>

                <CandidateStrip listRef={setCandidateList}>
                  {candidates.map((c, i) => {
                    const isSelected =
                      i === Math.min(selectedIdx, candidates.length - 1);
                    return (
                      <button
                        type='button'
                        key={c.symbol}
                        onClick={(e) => {
                          setSelectedIdx(i);
                          const list = e.currentTarget.parentElement;
                          if (list) revealCandidate(list, i, true);
                        }}
                        className={`${CANDIDATE_CARD_W} relative shrink-0 snap-start rounded-lg border p-3.5 text-left ${
                          isSelected
                            ? 'border-primary bg-accent'
                            : 'border-input hover:border-primary'
                        }`}
                      >
                        {i === 0 && (
                          <span className='absolute -top-2 left-3 rounded bg-primary px-2 py-0.5 font-bold text-[10px] text-primary-foreground'>
                            {t('option-best-match')}
                          </span>
                        )}
                        <div className='mt-1 whitespace-nowrap font-mono font-semibold text-xs'>
                          {c.symbol}
                        </div>
                        <div
                          className={`mt-1 mb-2.5 text-[10px] ${c.labelClass}`}
                        >
                          {tNodes('option-v0-v1-spread-v2-oi-v3', {
                            v0: c.riskLabel,
                            v1: truncFixed(c.delta, 2),
                            v2: truncFixed(c.spreadPct, 1),
                            v3: fmtUsd(c.oi, 0),
                          })}
                        </div>
                        <div className='flex flex-col gap-1 whitespace-nowrap font-mono text-[11px] text-muted-foreground [&>div]:gap-3'>
                          <div className='flex justify-between'>
                            <span>{t('option-premium')}</span>
                            <span className='font-semibold text-foreground'>
                              ${fmtUsd(c.premium)}
                            </span>
                          </div>
                          <div className='flex justify-between'>
                            <span>{t('option-can-buy')}</span>
                            <span className='text-foreground'>
                              {tNodes('option-v0-contract-v1-asset', {
                                v0: c.qty,
                                v1: c.coinQty,
                                asset,
                              })}
                            </span>
                          </div>
                          <div className='flex justify-between'>
                            <span>{t('positions-leverage')}</span>
                            <span className='text-foreground'>
                              ~{fmtLeverage(c.leverage)}
                            </span>
                          </div>
                          <div className='flex justify-between'>
                            <span>{t('option-max-loss')}</span>
                            <span className='text-down'>
                              -${fmtUsd(c.premium)}
                            </span>
                          </div>
                          <div className='flex justify-between'>
                            <span>
                              {tNodes('option-needs-moveword-break-even', {
                                moveWord,
                              })}
                            </span>
                            <span className='font-semibold text-foreground'>
                              {fmtSignedPct(c.breakevenMovePct)}
                            </span>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </CandidateStrip>

                <div className='mb-3.5 rounded-md border border-input bg-background px-3.5 py-3 text-muted-foreground text-xs'>
                  {tNodes('option-selected-v0-expiry-asset-must-v2', {
                    v0:
                      selectedIdx === 0
                        ? t('option-best-match')
                        : selected.riskLabel,
                    asset,
                    v2:
                      direction === 'call' ? t('tpsl-rises') : t('tpsl-falls'),
                    v3: (
                      <b className='font-mono text-foreground'>
                        {fmtSignedPct(selected.breakevenMovePct)}
                      </b>
                    ),
                    v4: fmtPrice(selected.breakevenPrice),
                    v5: asset,
                    moveWord,
                    v7: (
                      <b className='font-mono text-foreground'>
                        +{fmtLambdaPct(selected.lambda)}
                      </b>
                    ),
                    v8:
                      match?.expectedMovePct !== undefined &&
                      tNodes('option-implied-move-expiry-v0-estimated-from', {
                        v0: (
                          <b className='font-mono text-up'>
                            {truncFixed(match.expectedMovePct, 2)}%
                          </b>
                        ),
                        v1: breakevenOk ? (
                          t('option-within-reasonable-range')
                        ) : (
                          <span className='text-warning'>
                            {t('option-move-needed-over-1-5-expected')}
                          </span>
                        ),
                      }),
                  })}
                </div>

                <div className='mb-2 text-center text-[10px] text-faint md:hidden'>
                  {tNodes('option-needs-v1-move-break-even-v3', {
                    moveWord,
                    v1: fmtSignedPct(selected.breakevenMovePct),
                    v2: moveWord,
                    v3: fmtLambdaPct(selected.lambda),
                    v4:
                      match?.expectedMovePct !== undefined &&
                      t('option-implied-move-v0-v1', {
                        v0: truncFixed(match.expectedMovePct, 2),
                        v1: breakevenOk ? ' ✓' : ' ⚠',
                      }),
                    v5:
                      activeTemplate.id !== TEMPLATE_NONE_ID &&
                      t('option-strategy-name-enabled', {
                        name: activeTemplate.name,
                      }),
                  })}
                </div>

                {isBound ? (
                  <>
                    <div className='flex gap-2.5'>
                      <button
                        type='button'
                        onClick={() => setConfirmOpen(true)}
                        disabled={insufficient || matchStale || optionBlocked}
                        className={`flex-1 rounded-md py-3 font-bold text-sm hover:brightness-108 disabled:cursor-not-allowed ${
                          insufficient
                            ? 'bg-secondary text-muted-foreground'
                            : direction === 'call'
                              ? 'bg-up text-up-foreground'
                              : 'bg-down text-down-foreground'
                        }`}
                      >
                        {insufficient
                          ? t('option-insufficient-balance')
                          : t('option-buy-dirword', { dirWord })}
                      </button>
                      <button
                        type='button'
                        onClick={() =>
                          navigate('/options/pro', {
                            state: {
                              exchange,
                              templateId,
                              ...(adhoc ? { adhoc } : {}),
                              settle,
                              expiryTs: activeExpiry?.ts,
                              strike: Number(selected.symbol.split('-')[2]),
                              side: direction,
                              lots: selected.qty,
                            } satisfies ProCarryState,
                          })
                        }
                        className='rounded-md border border-input px-4 py-3 text-[13px] text-muted-foreground hover:border-primary'
                      >
                        {t('option-open-pro-view')}
                      </button>
                    </div>
                    <TradeNoteOrderEntry
                      doc={noteDraft.doc}
                      onChange={noteDraft.set}
                      subtitle={asset}
                      className='mt-2'
                    />
                    {optionBlocked && <OptionEligibilityGate />}
                  </>
                ) : (
                  <div className='flex flex-col gap-2 md:flex-row'>
                    <button
                      type='button'
                      onClick={() =>
                        navigate(`/api-binding?exchange=${exMeta.name}`)
                      }
                      className='flex-1 rounded-md bg-primary py-3 font-bold text-primary-foreground text-sm hover:brightness-108'
                    >
                      {tNodes('option-connect-v0-api-key-order', {
                        v0: exMeta.name,
                      })}
                    </button>
                    <a
                      href={`/register/${exMeta.id}`}
                      target='_blank'
                      rel='noreferrer'
                      className='flex-1 rounded-md border border-input py-3 text-center text-[13px] text-muted-foreground hover:border-primary'
                    >
                      {optionSignupCtaLabel(
                        exMeta.name,
                        EXCHANGE_SIGNUPS[exMeta.id].benefit,
                      )}
                    </a>
                  </div>
                )}
              </div>
            ) : (
              <div className='rounded-lg border border-input bg-card px-6 py-6 text-center'>
                <div className='mb-2.5 text-[26px]'>🔍</div>
                <div className='mb-2 font-bold text-[15px]'>
                  {t('option-no-suitable-option-found')}
                </div>
                <div className='mb-4 text-muted-foreground text-xs leading-relaxed'>
                  {noMatch?.desc ??
                    t('option-no-tradable-contract-under-these-settings')}
                </div>
                <div className='flex flex-col gap-2 text-[13px]'>
                  {(noMatch?.suggestions ?? []).map((s) => (
                    <button
                      type='button'
                      key={s.label}
                      onClick={s.onClick}
                      className='rounded-lg border border-input bg-background py-3 hover:border-primary'
                    >
                      {s.label}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>

        <OptionActivityPanel highlightOrderId={highlightOrderId} />
      </div>

      {confirmOpen && selected && (
        <OrderConfirmShell onClose={closeConfirm} closable={!orderM.isPending}>
          {orderM.isSuccess ? (
            <OrderPlacedView
              placed={orderM.data}
              asset={asset}
              settle={settle}
              coinPrice={coinPrice}
              onClose={closeConfirm}
              onViewOrders={viewPlacedOrder}
            />
          ) : (
            <>
              <div className='mb-1 font-bold text-base'>
                {tNodes('option-confirm-buy-dirword', { dirWord })}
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
                    {selected.symbol}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('option-order-type')}
                  </span>
                  <span>
                    {tNodes('option-limit-ask-v0-contract-valid-30', {
                      v0: fmtUsd(selected.askUsd),
                    })}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('option-size-premium')}
                  </span>
                  <span className='font-mono'>
                    {tNodes('option-v0-contract-v1-asset-v3', {
                      v0: selected.qty,
                      v1: selected.coinQty,
                      asset,
                      v3: fmtUsd(selected.premium),
                    })}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('option-leverage-notional-premium')}
                  </span>
                  <span className='font-mono'>
                    ~{fmtLeverage(selected.leverage)}
                  </span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('option-fee-est')}
                  </span>
                  <span className='font-mono'>${fmtUsd(selected.fee)}</span>
                </div>
                <div className='flex justify-between'>
                  <span className='text-muted-foreground'>
                    {t('option-max-loss')}
                  </span>
                  <span className='font-mono font-semibold text-[13px] text-down'>
                    -${fmtUsd(selected.premium + selected.fee)}
                  </span>
                </div>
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
                {noteDraft.doc && (
                  <div className='flex justify-between gap-3'>
                    <span className='shrink-0 text-muted-foreground'>
                      {t('trade-note-title')}
                    </span>
                    <span className='truncate'>
                      {tradeNoteOneLine(noteDraft.doc)}
                    </span>
                  </div>
                )}
              </div>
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
                  disabled={orderM.isPending || matchStale}
                  className={`flex-1 rounded-lg py-3 font-bold text-[15px] hover:brightness-108 disabled:cursor-not-allowed disabled:opacity-60 ${
                    direction === 'call'
                      ? 'bg-up text-up-foreground'
                      : 'bg-down text-down-foreground'
                  }`}
                >
                  {orderM.isPending ? (
                    t('auth-submitting')
                  ) : (
                    <>
                      <span className='md:hidden'>
                        {t('option-slide-confirm')}
                      </span>
                      <span className='hidden md:inline'>
                        {t('option-place-order')}
                      </span>
                    </>
                  )}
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
