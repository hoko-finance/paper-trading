import type { ExchangeId } from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { useQuery } from '@tanstack/react-query';
import { CandlestickChart, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  type ReactNode,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
} from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  useHideTopBarWhile,
  useTopBarAutoHideMode,
} from '@/components/clothesline-nav';
import { PerpChartPanel } from '@/components/perp-chart-panel';
import { PerpChartSheet } from '@/components/perp-chart-sheet';
import { PerpOrderPanel } from '@/components/perp-order-panel';
import { PerpPositionsPanel } from '@/components/perp-positions-panel';
import {
  PerpSymbolPicker,
  usePerpContracts,
} from '@/components/perp-symbol-picker';
import { ScrollTopButton } from '@/components/scroll-top-button';
import { PlaybookDesktopHost } from '@/components/trade-playbook';
import { useMarketChannels } from '@/hooks/use-market-ws';
import { useMediaQuery } from '@/hooks/use-media-query';
import { HOST } from '@/host-edition';
import { currentLang, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import { readChartExpanded, writeChartExpanded } from '@/lib/chart-view-state';
import { exchangeName } from '@/lib/exchanges';
import { floorToStep } from '@/lib/grid';
import {
  LoadErrorLine,
  PageLoadAlert,
  useReportLoadError,
} from '@/lib/load-errors';
import {
  marketEnvOf,
  restInterval,
  shouldBlankLiveTable,
  WS_TICKER_EXCHANGES,
} from '@/lib/market-live';
import { pageWidthClass, spansWindow } from '@/lib/perp-chart-width';
import {
  decStr,
  fmtCompactSize,
  fmtCompactUsd,
  fmtPct,
  parsePerpSymbol,
} from '@/lib/perp-format';
import { perpMarketQuery } from '@/lib/perp-market';
import {
  PERP_TRADE_EXCHANGES,
  usePerpExchange,
  usePerpExchangeChoice,
  usePerpInstrument,
  usePerpSimulated,
} from '@/lib/perp-orders';
import {
  availablePerpSizeUnits,
  fromPerpBaseQty,
  isPerpMoneyUnit,
  isTradFiUnderlying,
  type PerpQtyUnit,
  type PerpSizeUnit,
  perpQtyUnitLabel,
} from '@/lib/perp-qty-unit';
import { usePublishPerpSymbol } from '@/lib/perp-symbol-bridge';
import { readPerpUrlTarget, withoutPerpUrlTarget } from '@/lib/perp-url-target';
import { decimalsOf, fmtPrice } from '@/lib/price-format';
import { useScrollEdges } from '@/lib/scroll-edges';
import {
  decodeTradeTarget,
  encodeTradeTarget,
  useSetTradeAccount,
  useTradeAccountId,
  useTradeTargetLabel,
  useTradeTargetOptions,
} from '@/lib/trade-account';
import type { TradePanelTab } from '@/lib/trade-page-carry';
import { truncFixed } from '@/lib/truncate';
import { bestQuoteOf, publishPerpQuote, quoteKeyOf } from '@/lib/vela/bid-ask';
import { escRestoresChart } from '@/lib/vela/esc-passthrough';
import { FRESH_MS, isFresh, liveKey, useMarketStore } from '@/stores/market';

const DEFAULT_SYMBOL = 'BTC-USDT-PERP';

const PerpsVenueExtra = HOST.PerpsVenueExtra;

export interface PerpCarryState {
  symbol?: string;
  panel?: TradePanelTab;
}

const DEPTH = 10;
const MOBILE_DEPTH = 6;
const MOBILE_DEPTH_MIN = 4;

const WS_BOOK_EXCHANGES = new Set(['bitget']);

function mergeTicker<T extends object>(rest: T, live: T): T {
  const out = { ...rest };
  for (const [k, v] of Object.entries(live)) {
    if (v !== undefined) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

const TICKER_STALE_MS = 15_000;
const TICKER_STALE_CHECK_MS = 5_000;

function useMarketSnapshot(
  exchange: string | undefined,
  simulated: boolean | undefined,
  symbol: string,
) {
  const env = marketEnvOf(simulated);
  const tickerCh =
    exchange !== undefined && WS_TICKER_EXCHANGES.has(exchange) && env
      ? `md:ticker:${exchange}:${env}:${symbol}`
      : undefined;
  const bookCh =
    exchange !== undefined && WS_BOOK_EXCHANGES.has(exchange) && env
      ? `md:book:${exchange}:${env}:${symbol}`
      : undefined;
  const channels = useMemo(
    () => [tickerCh, bookCh].filter((c) => c !== undefined),
    [tickerCh, bookCh],
  );
  useMarketChannels(channels);

  const enabled = exchange !== undefined && simulated !== undefined;
  const query = useQuery({
    ...perpMarketQuery(exchange, simulated, symbol),
    refetchInterval: restInterval([tickerCh, bookCh], FRESH_MS.book, 2_000),
    refetchIntervalInBackground: true,
    retry: false,
  });

  const liveTicker = useMarketStore((s) =>
    exchange && env ? s.tickers[liveKey(exchange, env, symbol)] : undefined,
  );
  const liveBook = useMarketStore((s) =>
    bookCh && exchange && env
      ? s.books[liveKey(exchange, env, symbol)]
      : undefined,
  );
  const tickerFromWs =
    liveTicker !== undefined && isFresh(liveTicker, FRESH_MS.ticker);
  const bookFromWs = liveBook !== undefined && isFresh(liveBook, FRESH_MS.book);
  const data = useMemo(
    () =>
      query.data
        ? {
            ...query.data,
            ticker: tickerFromWs
              ? mergeTicker(query.data.ticker, liveTicker.data)
              : query.data.ticker,
            orderBook: bookFromWs ? liveBook.data : query.data.orderBook,
          }
        : undefined,
    [query.data, liveTicker, liveBook, tickerFromWs, bookFromWs],
  );

  const tickerAt = tickerFromWs ? liveTicker.at : query.dataUpdatedAt;
  const tickerAtRef = useRef(0);
  tickerAtRef.current = tickerAt;
  const enabledRef = useRef(false);
  enabledRef.current = enabled;
  const [, bumpStale] = useReducer((n: number) => n + 1, 0);
  const { refetch } = query;
  useEffect(() => {
    const timer = setInterval(() => {
      const at = tickerAtRef.current;
      if (enabledRef.current && at > 0 && Date.now() - at > TICKER_STALE_MS) {
        bumpStale();
        void refetch();
      }
    }, TICKER_STALE_CHECK_MS);
    return () => clearInterval(timer);
  }, [refetch]);
  const tickerStale = tickerAt > 0 && Date.now() - tickerAt > TICKER_STALE_MS;
  return { ...query, data, tickerStale, bookFromWs };
}

const SIDE_BY_SIDE_QUERY = '(max-width: 1023px)';

function matchesMedia(query: string): boolean {
  try {
    return window.matchMedia(query).matches;
  } catch {
    return false;
  }
}

function useSideBySide() {
  return useMediaQuery(SIDE_BY_SIDE_QUERY);
}

function useAdaptiveDepth(
  formEl: HTMLElement | null,
  bookEl: HTMLElement | null,
  enabled: boolean,
): { depth: number; pad: number } {
  const [fit, setFit] = useState({ depth: MOBILE_DEPTH, pad: 0 });
  useEffect(() => {
    if (!enabled || !formEl || !bookEl) {
      setFit({ depth: MOBILE_DEPTH, pad: 0 });
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      const row = bookEl.querySelector('[data-depth-row]');
      const rowH = row?.getBoundingClientRect().height ?? 0;
      if (!(rowH > 0)) return;
      const natural =
        bookEl.getBoundingClientRect().height -
        (Number.parseFloat(getComputedStyle(bookEl).paddingBottom) || 0);
      const delta = formEl.getBoundingClientRect().height - natural;
      const step = Math.abs(delta) < 4 ? 0 : Math.floor(delta / (rowH * 2));
      setFit((f) => {
        const depth = Math.min(
          DEPTH,
          Math.max(MOBILE_DEPTH_MIN, f.depth + step),
        );
        const pad = depth === f.depth ? Math.max(0, Math.round(delta)) : f.pad;
        return depth === f.depth && pad === f.pad ? f : { depth, pad };
      });
    };
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(sync, 0);
    });
    ro.observe(formEl);
    ro.observe(bookEl);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [formEl, bookEl, enabled]);
  return enabled ? fit : { depth: DEPTH, pad: 0 };
}

function useEqualHeight(
  formEl: HTMLElement | null,
  bookEl: HTMLElement | null,
  enabled: boolean,
): { form: number; book: number } {
  const [pad, setPad] = useState({ form: 0, book: 0 });
  useEffect(() => {
    if (!enabled || !formEl || !bookEl) {
      setPad({ form: 0, book: 0 });
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sync = () => {
      setPad((p) => {
        const form = formEl.getBoundingClientRect().height - p.form;
        const book = bookEl.getBoundingClientRect().height - p.book;
        if (!(form > 0 && book > 0)) return p;
        const next =
          Math.min(form, book) * 2 < Math.max(form, book)
            ? { form: 0, book: 0 }
            : {
                form: Math.max(0, Math.round(book - form)),
                book: Math.max(0, Math.round(form - book)),
              };
        return next.form === p.form && next.book === p.book ? p : next;
      });
    };
    const ro = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(sync, 0);
    });
    ro.observe(formEl);
    ro.observe(bookEl);
    return () => {
      clearTimeout(timer);
      ro.disconnect();
    };
  }, [formEl, bookEl, enabled]);
  return enabled ? pad : { form: 0, book: 0 };
}

function useCountdown(targetTs: number | undefined): string | undefined {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  if (targetTs === undefined) return undefined;
  const left = Math.floor((targetTs - now) / 1000);
  if (!(left > 0)) return undefined;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(left / 3600))}:${pad(Math.floor((left % 3600) / 60))}:${pad(left % 60)}`;
}

function FundingStat({
  rate,
  nextTs,
  intervalHours,
}: {
  rate: number;
  nextTs: number | undefined;
  intervalHours: number;
}) {
  const countdown = useCountdown(nextTs);
  return (
    <div className='flex flex-col items-end px-2 pb-1 text-[10px] leading-tight lg:text-[11px] xl:px-3'>
      <span className='text-faint'>{t('perp-funding-countdown')}</span>
      <span className='font-mono'>
        <span className={rate >= 0 ? 'text-up' : 'text-down'}>
          {Number.isFinite(rate)
            ? `${rate >= 0 ? '+' : '-'}${truncFixed(Math.abs(rate), 4)}%`
            : '—'}
        </span>
        <span className='text-muted-foreground'>
          {' / '}
          {countdown ?? `${intervalHours}h`}
        </span>
      </span>
    </div>
  );
}

type Level = [string, string];

function DepthRow({
  level,
  size,
  cum,
  maxCum,
  side,
  tick,
  hideOnMobile,
  onPick,
}: {
  level: Level;
  size: number;
  cum: number;
  maxCum: number;
  side: 'bid' | 'ask';
  tick: string | undefined;
  hideOnMobile?: boolean;
  onPick: (price: string) => void;
}) {
  const [px] = level;
  const width = maxCum > 0 ? Math.max(2, (cum / maxCum) * 100) : 0;
  return (
    <button
      type='button'
      data-depth-row
      onClick={() => onPick(px)}
      className={cn(
        'relative grid w-full grid-cols-[1.1fr_1fr] px-2 py-0.75 text-right font-mono text-[10px] hover:bg-secondary/60 lg:py-1 lg:text-[11px] xl:grid-cols-[1.1fr_1fr_1fr] xl:px-3',
        hideOnMobile && 'hidden lg:grid',
      )}
    >
      <span
        aria-hidden
        className={cn(
          'absolute inset-y-0 right-0 opacity-12',
          side === 'bid' ? 'bg-up' : 'bg-down',
        )}
        style={{ width: `${width}%` }}
      />
      <span
        className={cn(
          'relative text-left',
          side === 'bid' ? 'text-up' : 'text-down',
        )}
      >
        {fmtPrice(Number(px), tick)}
      </span>
      <span className='relative'>{fmtCompactSize(size)}</span>
      <span className='relative hidden text-muted-foreground xl:block'>
        {fmtCompactSize(cum)}
      </span>
    </button>
  );
}

function BookHead({
  base,
  quote,
  unit,
  units,
  onUnitChange,
}: {
  base: string;
  quote: string;
  unit: PerpSizeUnit;
  units: PerpSizeUnit[];
  onUnitChange: (unit: PerpSizeUnit) => void;
}) {
  return (
    <div className='grid grid-cols-[1.1fr_1fr] items-center px-2 pb-1 text-right text-[10px] text-faint xl:grid-cols-[1.1fr_1fr_1fr] xl:px-3'>
      <span className='whitespace-nowrap text-left'>
        <span className='lg:hidden'>{t('perp-price')}</span>
        <span className='hidden lg:inline'>
          {t('perp-price-v0', { v0: quote })}
        </span>
      </span>
      <Select
        value={unit}
        onValueChange={(v) => onUnitChange(v as PerpSizeUnit)}
      >
        <SelectTrigger
          aria-label={t('perp-order-book-size-unit')}
          className='ml-auto h-auto gap-0.5 rounded border-0 bg-transparent px-0 py-0 text-[10px] text-faint hover:text-foreground [&_svg]:size-3'
        >
          {tNodes('perp-size-v0', {
            v0: perpQtyUnitLabel(unit, { base, quote }),
          })}
        </SelectTrigger>
        <SelectContent>
          {units.map((u) => (
            <SelectItem key={u} value={u}>
              {perpQtyUnitLabel(u, { base, quote })}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <span className='hidden xl:block'>
        {t('perp-total-v0', { v0: perpQtyUnitLabel(unit, { base, quote }) })}
      </span>
    </div>
  );
}

function ImbalanceBar({ bid, ask }: { bid: number; ask: number }) {
  const total = bid + ask;
  if (!(total > 0)) return null;
  const bidPct = (bid / total) * 100;
  return (
    <div className='px-2 pt-2 xl:px-3'>
      <div className='mb-1 flex justify-between text-[10px]'>
        <span className='text-up'>
          {tNodes('perp-bid-v0', { v0: truncFixed(bidPct, 1) })}
        </span>
        <span className='text-down'>
          {tNodes('perp-ask-v0', { v0: truncFixed(100 - bidPct, 1) })}
        </span>
      </div>
      <div className='flex h-1 overflow-hidden rounded-full bg-secondary'>
        <span className='bg-up' style={{ width: `${bidPct}%` }} />
        <span className='flex-1 bg-down' />
      </div>
    </div>
  );
}

function OrderBookPanel({
  base,
  quote,
  tick,
  snapshot,
  loading,
  error,
  stale,
  bookFromWs,
  onRetry,
  mobileDepth,
  onPickPrice,
  unit,
  units,
  contractMultiplier,
  onUnitChange,
}: {
  base: string;
  quote: string;
  tick: string | undefined;
  snapshot: ReturnType<typeof useMarketSnapshot>['data'];
  loading: boolean;
  error: Error | null;
  stale: boolean;
  bookFromWs: boolean;
  onRetry: () => void;
  mobileDepth: number;
  onPickPrice: (price: string, follow?: boolean) => void;
  unit: PerpSizeUnit;
  units: PerpSizeUnit[];
  contractMultiplier: number;
  onUnitChange: (unit: PerpSizeUnit) => void;
}) {
  if (
    shouldBlankLiveTable({
      failed: error !== null,
      liveFromWs: bookFromWs,
      hasSnapshot: snapshot !== undefined,
    })
  ) {
    return (
      <div className='flex min-h-60 items-center justify-center px-4 text-center lg:min-h-100'>
        <LoadErrorLine
          label={t('perp-market-data-unavailable-right-now')}
          onRetry={onRetry}
        />
      </div>
    );
  }
  if (loading || !snapshot) {
    return (
      <div className='flex min-h-60 items-center justify-center text-muted-foreground text-xs lg:min-h-100'>
        {t('perp-loading-order-book')}
      </div>
    );
  }

  const { orderBook, ticker } = snapshot;
  const asks = orderBook.asks.slice(0, DEPTH);
  const bids = orderBook.bids.slice(0, DEPTH);
  const sizeOf = ([px, sz]: Level) =>
    fromPerpBaseQty(Number(sz), unit, {
      price: Number(px),
      contractMultiplier,
    });
  const askSizes = asks.map(sizeOf);
  const bidSizes = bids.map(sizeOf);
  const cum = (sizes: number[]) => {
    let acc = 0;
    return sizes.map((v) => (acc += v));
  };
  const askCum = cum(askSizes);
  const bidCum = cum(bidSizes);
  const maxCum = Math.max(askCum.at(-1) ?? 0, bidCum.at(-1) ?? 0);

  const bestAsk = Number(asks[0]?.[0]);
  const bestBid = Number(bids[0]?.[0]);
  const mid = (bestBid + bestAsk) / 2;

  const step = Number(tick);
  const dp = decimalsOf(tick);
  const onGrid = (v: number) =>
    step > 0 && Number.isFinite(v) ? floorToStep(v, step, dp) : v;
  const last = onGrid(Number(ticker.last));
  const mark = onGrid(Number(ticker.markPrice ?? ticker.last));
  const pick = (v: number, follow = false) => {
    if (!(v > 0)) return;
    onPickPrice(decStr(v, dp || 8), follow);
  };
  const lastUp = !Number.isFinite(mid) || last >= mid;
  const fillable =
    'cursor-pointer underline decoration-dotted decoration-faint underline-offset-2 hover:decoration-current';

  const priceLine = () => (
    <span className='flex flex-wrap items-baseline justify-center gap-x-2 gap-y-0.5 text-center'>
      <button
        type='button'
        onClick={() => pick(last, true)}
        aria-label={t('perp-set-order-price-last-price-keep')}
        className={cn(
          'font-bold font-mono text-sm lg:text-base',
          fillable,
          stale ? 'text-muted-foreground' : lastUp ? 'text-up' : 'text-down',
        )}
      >
        {fmtPrice(last, tick)}
      </button>
      <button
        type='button'
        onClick={() => pick(mark)}
        aria-label={t('perp-use-mark-price-order-price')}
        className={cn(
          'font-mono text-[10px] text-muted-foreground lg:text-[11px]',
          fillable,
        )}
      >
        {tNodes('perp-mark-v0', { v0: fmtPrice(mark, tick) })}
      </button>
      {stale ? (
        <span className='w-full text-[10px] text-warning'>
          {t('perp-these-two-prices-not-updating-right')}
        </span>
      ) : null}
    </span>
  );

  const funding = snapshot.fundingRate;
  return (
    <div className='flex flex-col py-2'>
      {error ? (
        <div className='px-3 pb-1'>
          <LoadErrorLine
            label={t('perp-market-data-unavailable-right-now')}
            onRetry={onRetry}
          />
        </div>
      ) : null}
      <div className='lg:hidden'>
        <FundingStat
          rate={Number(funding.rate) * 100}
          nextTs={funding.nextFundingTs}
          intervalHours={funding.intervalHours}
        />
      </div>

      <div className='flex flex-col'>
        <div className='flex flex-col-reverse'>
          {asks.map((lv, i) => (
            <DepthRow
              key={`a-${lv[0]}`}
              level={lv}
              size={askSizes[i] ?? 0}
              cum={askCum[i] ?? 0}
              maxCum={maxCum}
              side='ask'
              tick={tick}
              hideOnMobile={i >= mobileDepth}
              onPick={onPickPrice}
            />
          ))}
          <BookHead
            base={base}
            quote={quote}
            unit={unit}
            units={units}
            onUnitChange={onUnitChange}
          />
        </div>

        <div className='my-1 border-border border-y bg-secondary/40 px-2 py-1.5 lg:py-2 xl:px-3'>
          {priceLine()}
        </div>

        <div>
          {bids.map((lv, i) => (
            <DepthRow
              key={`b-${lv[0]}`}
              level={lv}
              size={bidSizes[i] ?? 0}
              cum={bidCum[i] ?? 0}
              maxCum={maxCum}
              side='bid'
              tick={tick}
              hideOnMobile={i >= mobileDepth}
              onPick={onPickPrice}
            />
          ))}
        </div>
      </div>

      <ImbalanceBar bid={bidCum.at(-1) ?? 0} ask={askCum.at(-1) ?? 0} />
    </div>
  );
}

function Stat({
  label,
  value,
  tone,
}: {
  label: string;
  value: ReactNode;
  tone?: 'up' | 'down';
}) {
  return (
    <span className='flex min-w-20 shrink-0 flex-col whitespace-nowrap leading-tight'>
      <span className='text-[10px] text-faint'>{label}</span>
      <span
        className={cn(
          'font-mono text-xs',
          tone === 'up' ? 'text-up' : tone === 'down' ? 'text-down' : '',
        )}
      >
        {value}
      </span>
    </span>
  );
}

function StatStrip({
  children,
  surface = 'background',
}: {
  children: ReactNode;
  surface?: 'background' | 'card';
}) {
  const { setEl, edge, page, dragClass } = useScrollEdges({ drag: true });
  const arrow = cn(
    'absolute inset-y-0 flex items-center text-muted-foreground hover:text-foreground',
    surface === 'card' ? 'bg-card' : 'bg-background',
  );
  return (
    <div className='relative hidden min-w-0 flex-1 lg:block'>
      <div
        ref={setEl}
        className={cn(
          'scroll-x-only scrollbar-none flex items-center gap-x-6',
          dragClass,
        )}
      >
        {children}
      </div>
      {edge.left ? (
        <button
          type='button'
          aria-label={t('perp-scroll-stats-left')}
          onClick={() => page(-1)}
          className={cn(arrow, '-left-6 pr-2 pl-6')}
        >
          <ChevronLeft size={16} />
        </button>
      ) : null}
      {edge.right ? (
        <button
          type='button'
          aria-label={t('perp-scroll-stats-right')}
          onClick={() => page(1)}
          className={cn(arrow, 'right-0 pl-2')}
        >
          <ChevronRight size={16} />
        </button>
      ) : null}
    </div>
  );
}

export function PerpsPage() {
  const location = useLocation();
  const carry = (location.state ?? undefined) as PerpCarryState | undefined;
  const [urlTarget] = useState(() => readPerpUrlTarget(location.search));
  const [selectedSymbol, setSelectedSymbol] = useState(
    urlTarget.symbol ?? carry?.symbol ?? DEFAULT_SYMBOL,
  );
  usePublishPerpSymbol(selectedSymbol, setSelectedSymbol);
  const [chartExpanded, setChartExpanded] = useState(
    () => !matchesMedia(SIDE_BY_SIDE_QUERY) && readChartExpanded(),
  );
  const toggleChartExpanded = (auto?: boolean) => {
    const next = !chartExpanded;
    setChartExpanded(next);
    if (!auto) writeChartExpanded(next);
  };
  const [chartMultiCell, setChartMultiCell] = useState(false);
  const wide = spansWindow({
    expanded: chartExpanded,
    multiCell: chartMultiCell,
  });
  const [chartSheetOpen, setChartSheetOpen] = useState(false);
  useEffect(() => {
    if (!chartExpanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (escRestoresChart(e)) {
        setChartExpanded(false);
        writeChartExpanded(false);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chartExpanded]);
  const [pricePick, setPricePick] = useState<{
    price: string;
    seq: number;
    follow?: boolean;
  }>();
  const pickPrice = (price: string, follow = false) =>
    setPricePick((prev) => ({ price, seq: (prev?.seq ?? 0) + 1, follow }));

  const [sizeUnit, setSizeUnit] = useState<PerpSizeUnit>('base');
  const [moneyMode, setMoneyMode] = useState<'cost' | 'loss' | null>(null);
  const qtyUnit: PerpQtyUnit = moneyMode ?? sizeUnit;
  const changeQtyUnit = (unit: PerpQtyUnit) => {
    if (isPerpMoneyUnit(unit)) {
      setMoneyMode(unit);
      return;
    }
    setMoneyMode(null);
    setSizeUnit(unit);
  };

  const [formEl, setFormEl] = useState<HTMLDivElement | null>(null);
  const [bookEl, setBookEl] = useState<HTMLDivElement | null>(null);
  const sideBySide = useSideBySide();
  const autoHideTopBar = useTopBarAutoHideMode() !== null;
  const tickerInChart = chartExpanded && autoHideTopBar && !sideBySide;
  useHideTopBarWhile(tickerInChart);
  const { depth: mobileDepth, pad: mobilePad } = useAdaptiveDepth(
    formEl,
    bookEl,
    sideBySide,
  );
  const equal = useEqualHeight(formEl, bookEl, !sideBySide);
  const bookPad = sideBySide ? mobilePad : equal.book;

  const exchange = usePerpExchange();
  const setExchange = usePerpExchangeChoice();
  const navigate = useNavigate();
  // biome-ignore lint/correctness/useExhaustiveDependencies: one-shot hand-off on mount
  useEffect(() => {
    if (!urlTarget.exchange && !urlTarget.symbol) return;
    if (urlTarget.exchange) setExchange(urlTarget.exchange);
    void navigate(
      {
        pathname: location.pathname,
        search: withoutPerpUrlTarget(location.search),
      },
      { replace: true, state: location.state },
    );
  }, []);
  const simulated = usePerpSimulated(exchange);
  const targetLabel = useTradeTargetLabel();
  const accountId = useTradeAccountId(exchange);
  const setTradeAccount = useSetTradeAccount();
  const tradeTargets = useTradeTargetOptions(
    PERP_TRADE_EXCHANGES.map((id) => ({ id, name: exchangeName(id) })),
  );

  const contractsQ = usePerpContracts(exchange, simulated, '');
  const contracts = contractsQ.data;

  const symbol = selectedSymbol;
  const marketQ = useMarketSnapshot(exchange, simulated, symbol);
  const quoteKey =
    exchange !== undefined && simulated !== undefined
      ? quoteKeyOf(exchange, simulated, symbol)
      : null;
  const quoteBook =
    marketQ.isError && !marketQ.bookFromWs
      ? undefined
      : marketQ.data?.orderBook;
  useEffect(() => {
    publishPerpQuote(quoteKey, quoteBook ? bestQuoteOf(quoteBook) : null);
  }, [quoteKey, quoteBook]);
  useEffect(() => () => publishPerpQuote(null, null), []);
  const instQ = usePerpInstrument(exchange, symbol);
  const tick = instQ.data?.tickSize;

  useReportLoadError('perps-contracts', t('perp-contracts'), contractsQ);
  useReportLoadError('perps-market', t('perp-market-data'), marketQ);
  const contractMultiplier =
    Number(instQ.data?.contractMultiplier) > 0
      ? Number(instQ.data?.contractMultiplier)
      : 0;
  const sizeUnits = availablePerpSizeUnits({
    exchange,
    contractMultiplier,
    tradFi: isTradFiUnderlying({
      assetClass: instQ.data?.assetClass,
      base: parsePerpSymbol(symbol).base,
    }),
  });
  const contractMissing = instQ.error?.message === 'contract_not_found';
  const fallbackSymbol = contracts?.[0]?.symbol;
  useEffect(() => {
    if (contractMissing && fallbackSymbol) setSelectedSymbol(fallbackSymbol);
  }, [contractMissing, fallbackSymbol]);

  const pickInstrument = (next: ExchangeId, nextSymbol: string) => {
    if (next !== exchange) setExchange(next);
    setSelectedSymbol(nextSymbol);
    if (sideBySide) window.scrollTo(0, 0);
  };

  const ticker = marketQ.data?.ticker;
  const funding = marketQ.data?.fundingRate;
  const last = Number(ticker?.last);
  const up = Number(ticker?.change24hPct ?? 0) >= 0;
  const { base, quote } = parsePerpSymbol(symbol);
  const open24h = Number(ticker?.open24h);
  const change24h =
    Number.isFinite(last) && open24h > 0 ? last - open24h : undefined;
  const turnover24h = ticker?.turnover24h
    ? Number(ticker.turnover24h)
    : Number(ticker?.volume24h) * last;
  const openInterestUsd = ticker?.openInterest
    ? Number(ticker.openInterest) * Number(ticker.markPrice ?? ticker.last)
    : Number.NaN;
  const fundingRatePct = funding ? Number(funding.rate) * 100 : Number.NaN;
  const fundingCountdown = useCountdown(funding?.nextFundingTs);

  const renderTicker = (surface: 'background' | 'card') => (
    <>
      <PerpSymbolPicker
        exchange={exchange}
        simulated={simulated}
        symbol={symbol}
        onSelect={setSelectedSymbol}
        searchShortcut
      />
      <span className='flex items-baseline gap-1.5 md:flex-col md:items-start md:gap-0 md:leading-tight'>
        <span
          className={cn(
            'font-mono font-semibold text-base md:text-lg',
            up ? 'text-up' : 'text-down',
          )}
        >
          {Number.isFinite(last) ? fmtPrice(last, tick) : '—'}
        </span>
        <span
          className={cn(
            'font-mono text-[11px] md:text-xs',
            up ? 'text-up' : 'text-down',
          )}
        >
          <span className='hidden md:inline'>
            {change24h !== undefined
              ? `${change24h >= 0 ? '+' : '-'}${fmtPrice(Math.abs(change24h), tick)} `
              : ''}
          </span>
          {fmtPct(ticker?.change24hPct)}
        </span>
      </span>
      <StatStrip surface={surface}>
        <Stat
          label={t('order-mark-price')}
          value={ticker?.markPrice ? fmtPrice(ticker.markPrice, tick) : '—'}
        />
        <Stat
          label={t('perp-index-price')}
          value={ticker?.indexPrice ? fmtPrice(ticker.indexPrice, tick) : '—'}
        />
        <Stat
          label={t('perp-24h-high')}
          value={ticker?.high24h ? fmtPrice(ticker.high24h, tick) : '—'}
        />
        <Stat
          label={t('perp-24h-low')}
          value={ticker?.low24h ? fmtPrice(ticker.low24h, tick) : '—'}
        />
        <Stat
          label={t('perp-24h-volume-v0', { v0: base })}
          value={fmtCompactSize(ticker?.volume24h)}
        />
        <Stat
          label={t('perp-24h-turnover-v0', { v0: quote })}
          value={fmtCompactUsd(turnover24h, { symbol: false })}
        />
        <Stat
          label={t('perp-open-interest-v0', { v0: quote })}
          value={fmtCompactUsd(openInterestUsd, { symbol: false })}
        />
        <Stat
          label={t('perp-funding-countdown-v0-h', {
            v0: funding?.intervalHours ?? 8,
          })}
          value={
            <>
              <span className={fundingRatePct >= 0 ? 'text-up' : 'text-down'}>
                {Number.isFinite(fundingRatePct)
                  ? `${fundingRatePct >= 0 ? '+' : '-'}${truncFixed(Math.abs(fundingRatePct), 4)}%`
                  : '—'}
              </span>
              <span className='text-muted-foreground'>
                {' / '}
                {fundingCountdown ?? '—'}
              </span>
            </>
          }
        />
      </StatStrip>
    </>
  );

  return (
    <div>
      {tickerInChart ? null : (
        <div className='border-input border-b'>
          <div
            className={cn(
              'mx-auto flex flex-wrap items-center gap-x-2.5 gap-y-2 px-4 py-2.5 max-[359px]:gap-x-2 md:gap-x-6 md:px-6 md:py-3',
              pageWidthClass(wide),
            )}
          >
            {renderTicker('background')}
            <span className='ml-auto flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground md:gap-2'>
              <button
                type='button'
                onClick={() => setChartSheetOpen(true)}
                aria-label={t('perp-view-chart')}
                className='tap-area p-0.5 text-foreground lg:hidden'
              >
                <CandlestickChart size={18} />
              </button>
              {currentLang() === 'en' ? null : (
                <span className='hidden md:inline'>
                  {t('perp-trading-venue')}
                </span>
              )}
              <Select
                value={exchange ? encodeTradeTarget(exchange, accountId) : ''}
                onValueChange={(v) => {
                  const target = decodeTradeTarget(v);
                  if (target.accountId)
                    setTradeAccount(target.exchange, target.accountId);
                  if (target.exchange !== exchange)
                    setExchange(target.exchange);
                }}
              >
                <SelectTrigger
                  aria-label={t('perp-pick-trading-venue')}
                  className='pointer-coarse:min-h-0 gap-1 px-1.5 py-0.75 font-semibold text-[11px] text-foreground md:gap-2 md:px-2.5 md:py-1 md:text-xs'
                >
                  {exchange ? (
                    <>
                      <span className='md:hidden'>
                        {exchangeName(exchange)}
                      </span>
                      <span className='hidden md:inline'>
                        {targetLabel(exchange, exchangeName(exchange))}
                      </span>
                    </>
                  ) : (
                    <SelectValue />
                  )}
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
                <span className='rounded-md border border-warning/40 px-1.5 py-0.75 font-semibold text-[10px] text-warning md:px-2'>
                  {t('shell-demo')}
                </span>
              ) : null}
              {PerpsVenueExtra && (
                <PerpsVenueExtra exchange={exchange} symbol={symbol} />
              )}
            </span>
          </div>
        </div>
      )}

      <div
        className={cn(
          'mx-auto px-4 py-4 md:px-6 md:py-5',
          chartExpanded && 'lg:pb-2',
          pageWidthClass(wide),
        )}
      >
        <PageLoadAlert className='mb-3 md:mb-4' />
        <div
          className={cn(
            'grid grid-cols-[minmax(0,1fr)_minmax(0,38%)] items-start gap-2 lg:items-stretch lg:gap-3 xl:gap-4',
            chartExpanded
              ? 'lg:grid-cols-1'
              : 'lg:grid-cols-[minmax(0,1fr)_320px_212px] xl:grid-cols-[minmax(0,1fr)_324px_264px]',
          )}
        >
          <div
            className={cn(
              'hidden lg:order-1 lg:block',
              chartExpanded &&
                (tickerInChart
                  ? 'lg:h-[max(480px,calc(100dvh_-_1.75rem_-_var(--desktop-topbar-h)_-_var(--statusbar-h)))]'
                  : 'lg:h-[max(480px,calc(100dvh_-_6rem_-_var(--desktop-topbar-h)_-_var(--statusbar-h)))]'),
            )}
          >
            {sideBySide ? null : (
              <PlaybookDesktopHost>
                <PerpChartPanel
                  exchange={exchange}
                  simulated={simulated}
                  symbol={symbol}
                  base={parsePerpSymbol(symbol).base}
                  assetClass={instQ.data?.assetClass}
                  tick={tick}
                  expanded={chartExpanded}
                  onToggleExpanded={toggleChartExpanded}
                  onMultiCellChange={setChartMultiCell}
                  demoWatermark={tickerInChart && simulated === true}
                  toolbarLead={
                    tickerInChart ? (
                      <div className='flex min-w-0 flex-1 items-center gap-x-6'>
                        {renderTicker('card')}
                      </div>
                    ) : undefined
                  }
                  limitOrders
                />
              </PlaybookDesktopHost>
            )}
          </div>

          <div
            ref={setBookEl}
            style={bookPad > 0 ? { paddingBottom: bookPad } : undefined}
            className={cn(
              'order-2 overflow-hidden rounded-lg border border-input bg-card lg:order-3 lg:self-start',
              chartExpanded && 'lg:hidden',
            )}
          >
            <OrderBookPanel
              base={parsePerpSymbol(symbol).base}
              quote={parsePerpSymbol(symbol).quote}
              tick={tick}
              snapshot={marketQ.data}
              loading={marketQ.isPending}
              error={marketQ.error}
              stale={marketQ.tickerStale}
              bookFromWs={marketQ.bookFromWs}
              onRetry={() => void marketQ.refetch()}
              mobileDepth={mobileDepth}
              onPickPrice={pickPrice}
              unit={sizeUnit}
              units={sizeUnits}
              contractMultiplier={contractMultiplier}
              onUnitChange={setSizeUnit}
            />
          </div>

          <div
            ref={setFormEl}
            className={cn(
              'order-1 lg:order-2 lg:self-start',
              chartExpanded && 'lg:hidden',
            )}
          >
            <PerpOrderPanel
              exchange={exchange}
              symbol={symbol}
              base={parsePerpSymbol(symbol).base}
              lastPrice={last}
              markPrice={Number(ticker?.markPrice ?? last)}
              book={marketQ.data?.orderBook}
              pricePick={pricePick}
              qtyUnit={qtyUnit}
              onQtyUnitChange={changeQtyUnit}
              padBottom={sideBySide ? 0 : equal.form}
            />
          </div>
        </div>

        <div className={cn('mt-3 lg:mt-4', tickerInChart && 'lg:hidden')}>
          <PerpPositionsPanel
            onPickInstrument={pickInstrument}
            initialTab={carry?.panel}
          />
        </div>
      </div>

      <ScrollTopButton />

      {chartSheetOpen ? (
        <PerpChartSheet
          exchange={exchange}
          simulated={simulated}
          symbol={symbol}
          onSymbolChange={setSelectedSymbol}
          tick={tick}
          ticker={ticker}
          turnover24h={turnover24h}
          onClose={() => setChartSheetOpen(false)}
        />
      ) : null}
    </div>
  );
}
