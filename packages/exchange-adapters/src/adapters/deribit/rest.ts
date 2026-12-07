import type {
  Candle,
  ChartInterval,
  FundingRate,
  InstrumentMeta,
  InstrumentRef,
  MarketType,
  OptionChain,
  OptionQuote,
  OptionSettle,
  OptionUnderlying,
  OrderBook,
  Ticker,
} from '@hoko/schemas';
import { isOptionListed } from '@hoko/schemas';
import type {
  IndexPrice,
  PriceLimit,
  PublicMarketClient,
} from '../../core/clients';
import { ExchangeUnavailableError, RateLimitError } from '../../core/errors';
import { publicGet } from '../../core/public-rest';
import type { AdapterConfig } from '../../core/registry';
import {
  type ConnectionStatus,
  PushSubscription,
  type Subscription,
} from '../../core/subscription';
import {
  type DeribitChartData,
  type DeribitRawError,
  dec,
  deribitChartResolution,
  deribitChartWindow,
  deribitErrorRaw,
  deribitIndexName,
  deribitOptionNameToSymbol,
  mapDeribitChartData,
  refToDeribitInstrumentName,
  symbolToDeribitOptionName,
} from './map';
import { DeribitPublicWs } from './ws-public';

export {
  deribitDateToUnified,
  deribitOptionNameToSymbol,
  symbolToDeribitOptionName,
} from './map';

const DEFAULT_REST = 'https://www.deribit.com';
const HISTORY_REST = 'https://history.deribit.com';
const DEFAULT_WS = 'wss://www.deribit.com/ws/api/v2';
const TEST_WS = 'wss://test.deribit.com/ws/api/v2';

interface DeribitEnvelope<T> {
  result?: T;
  error?: DeribitRawError;
}

interface DeribitOptionInstrument {
  instrument_name: string;
  base_currency: string;
  quote_currency: string;
  settlement_currency?: string;
  is_active: boolean;
  expiration_timestamp: number;
  strike: number;
  option_type: 'call' | 'put';
  tick_size: number;
  tick_size_steps?: { above_price: number; tick_size: number }[];
  contract_size: number;
  min_trade_amount: number;
}

interface DeribitBookSummary {
  instrument_name: string;
  bid_price: number | null;
  ask_price: number | null;
  mark_price: number;
  mark_iv?: number;
  open_interest: number;
  volume: number;
  underlying_price?: number;
  creation_timestamp: number;
}

function normCdf(x: number): number {
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = Math.exp((-x * x) / 2) / Math.sqrt(2 * Math.PI);
  const p =
    d *
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  return x >= 0 ? 1 - p : p;
}

export function optionRefPrices(
  indexPrice: number | null | undefined,
  underlyingPrice: number | null | undefined,
): { spot: number; forward: number } {
  const idx = indexPrice != null && indexPrice > 0 ? indexPrice : undefined;
  const fwd =
    underlyingPrice != null && underlyingPrice > 0
      ? underlyingPrice
      : undefined;
  return { spot: idx ?? fwd ?? 0, forward: fwd ?? idx ?? 0 };
}

export function bsGreeks(
  spot: number,
  strike: number,
  ivFraction: number,
  yearsToExpiry: number,
  type: 'call' | 'put',
): { delta: string; gamma: string; vega: string; theta: string } | undefined {
  if (!(spot > 0) || !(strike > 0) || !(ivFraction > 0) || !(yearsToExpiry > 0))
    return undefined;
  const sqrtT = Math.sqrt(yearsToExpiry);
  const d1 =
    (Math.log(spot / strike) +
      ((ivFraction * ivFraction) / 2) * yearsToExpiry) /
    (ivFraction * sqrtT);
  const pdf = Math.exp((-d1 * d1) / 2) / Math.sqrt(2 * Math.PI);
  const delta = type === 'call' ? normCdf(d1) : normCdf(d1) - 1;
  const gamma = pdf / (spot * ivFraction * sqrtT);
  const vega = (spot * pdf * sqrtT) / 100;
  const theta = -((spot * pdf * ivFraction) / (2 * sqrtT)) / 365;
  return {
    delta: dec(delta),
    gamma: dec(gamma),
    vega: dec(vega),
    theta: dec(theta),
  };
}

interface DeribitTickerData {
  instrument_name: string;
  best_bid_price: number | null;
  best_bid_amount?: number;
  best_ask_price: number | null;
  best_ask_amount?: number;
  last_price: number | null;
  mark_price: number;
  mark_iv?: number;
  index_price?: number;
  underlying_price?: number;
  open_interest?: number;
  greeks?: { delta: number; gamma: number; vega: number; theta: number };
  stats?: { volume: number | null; price_change: number | null };
  min_price?: number;
  max_price?: number;
  timestamp: number;
}

function lastTradeField(t: DeribitTickerData): { lastTradePrice?: string } {
  return t.last_price != null && t.last_price > 0
    ? { lastTradePrice: dec(t.last_price) }
    : {};
}

const DERIBIT_RATE_LIMIT_CODES = new Set([10028]);

export class DeribitPublicMarketClient implements PublicMarketClient {
  readonly exchange = 'deribit' as const;
  private readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly timeoutMs: number | undefined;
  private wsConn?: DeribitPublicWs;
  private instrumentsCache = new Map<
    string,
    { exp: number; data: InstrumentMeta[] }
  >();
  private instrumentsInflight = new Map<string, Promise<InstrumentMeta[]>>();
  private static readonly INSTRUMENTS_TTL_MS = 5 * 60_000;

  constructor(config?: AdapterConfig) {
    this.baseUrl = config?.endpoints?.rest ?? DEFAULT_REST;
    this.timeoutMs = config?.publicRestTimeoutMs;
    this.wsUrl =
      config?.endpoints?.ws ??
      (this.baseUrl.includes('test.deribit.com') ? TEST_WS : DEFAULT_WS);
  }

  private ws(): DeribitPublicWs {
    if (!this.wsConn) this.wsConn = new DeribitPublicWs(this.wsUrl);
    return this.wsConn;
  }

  private async get<T>(
    path: string,
    params: Record<string, string>,
    baseUrl: string = this.baseUrl,
  ): Promise<T> {
    const qs = `?${new URLSearchParams(params)}`;
    const { res, body: parsed } = await publicGet(
      'deribit',
      `${baseUrl}${path}${qs}`,
      path,
      { timeoutMs: this.timeoutMs },
    );
    if (res.status === 429) {
      throw new RateLimitError('deribit', `deribit rate limited: ${path}`);
    }
    const body = parsed as DeribitEnvelope<T> | undefined;
    if (body?.error && DERIBIT_RATE_LIMIT_CODES.has(body.error.code)) {
      throw new RateLimitError(
        'deribit',
        `deribit rate limited ${body.error.code}: ${path}`,
      );
    }
    if (!res.ok || !body || body.error || body.result === undefined) {
      const raw = body?.error
        ? deribitErrorRaw(body.error)
        : { code: String(res.status), message: `http ${res.status}` };
      throw new ExchangeUnavailableError(
        'deribit',
        `deribit api error: ${raw.code} ${raw.message}${raw.reason ? ` — ${raw.reason}` : ''}`,
        raw,
      );
    }
    return body.result;
  }

  async getInstruments(type: MarketType): Promise<InstrumentMeta[]> {
    if (type !== 'option') {
      throw new ExchangeUnavailableError(
        'deribit',
        `getInstruments(${type}): TODO`,
      );
    }
    const key = `instruments:${type}`;
    const hit = this.instrumentsCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.data;
    const inflight = this.instrumentsInflight.get(key);
    if (inflight) return inflight;

    const task = (async () => {
      const raw = await this.get<DeribitOptionInstrument[]>(
        '/api/v2/public/get_instruments',
        { currency: 'any', kind: 'option', expired: 'false' },
      );
      return raw
        .filter((r) =>
          isOptionListed(
            'deribit',
            r.base_currency,
            (r.settlement_currency ?? r.base_currency) === r.base_currency
              ? 'coin'
              : 'usd',
          ),
        )
        .map((inst): InstrumentMeta => {
          const underlying = inst.base_currency as OptionUnderlying;
          const settleCcy = inst.settlement_currency ?? inst.base_currency;
          return {
            ref: {
              exchange: 'deribit',
              marketType: 'option',
              symbol: deribitOptionNameToSymbol(inst.instrument_name),
            },
            rawSymbol: inst.instrument_name,
            base: inst.base_currency,
            quote: inst.quote_currency,
            settle: settleCcy,
            status: inst.is_active ? 'live' : 'suspended',
            tickSize: dec(inst.tick_size),
            ...(inst.tick_size_steps?.length
              ? {
                  tickSizeSteps: inst.tick_size_steps.map((s) => ({
                    abovePrice: dec(s.above_price),
                    tickSize: dec(s.tick_size),
                  })),
                }
              : {}),
            lotSize: dec(inst.min_trade_amount),
            minTradeSize: dec(inst.min_trade_amount),
            contractMultiplier: dec(inst.contract_size),
            option: {
              underlying,
              settle: settleCcy === inst.base_currency ? 'coin' : 'usd',
              strike: dec(inst.strike),
              expiryTs: inst.expiration_timestamp,
              type: inst.option_type,
            },
          };
        });
    })();

    this.instrumentsInflight.set(key, task);
    try {
      const data = await task;
      this.instrumentsCache.set(key, {
        exp: Date.now() + DeribitPublicMarketClient.INSTRUMENTS_TTL_MS,
        data,
      });
      return data;
    } finally {
      this.instrumentsInflight.delete(key);
    }
  }

  async getOptionExpiries(
    underlying: OptionUnderlying,
    settle: OptionSettle = 'coin',
  ): Promise<number[]> {
    const instruments = await this.getInstruments('option');
    const set = new Set<number>();
    for (const meta of instruments) {
      if (
        meta.option?.underlying === underlying &&
        meta.option.settle === settle &&
        meta.status === 'live'
      ) {
        set.add(meta.option.expiryTs);
      }
    }
    return [...set].sort((a, b) => a - b);
  }

  async getOptionChain(
    underlying: OptionUnderlying,
    expiryTs: number,
    settle: OptionSettle = 'coin',
  ): Promise<OptionChain> {
    const [instruments, summaries, index] = await Promise.all([
      this.getInstruments('option'),
      this.get<DeribitBookSummary[]>(
        '/api/v2/public/get_book_summary_by_currency',
        {
          currency: settle === 'usd' ? 'USDC' : underlying,
          kind: 'option',
        },
      ),
      this.get<{ index_price: number }>('/api/v2/public/get_index_price', {
        index_name: `${underlying.toLowerCase()}_${settle === 'usd' ? 'usdc' : 'usd'}`,
      }),
    ]);

    const summaryBy = new Map(summaries.map((s) => [s.instrument_name, s]));
    const indexPrice = index.index_price;

    const quotes: OptionQuote[] = [];
    for (const meta of instruments) {
      if (
        meta.option?.underlying !== underlying ||
        meta.option.expiryTs !== expiryTs
      )
        continue;
      if (meta.option.settle !== settle) continue;
      if (meta.status !== 'live') continue;
      const summary = summaryBy.get(meta.rawSymbol);
      if (!summary) continue;

      const { spot, forward } = optionRefPrices(
        indexPrice,
        summary.underlying_price,
      );
      const iv = summary.mark_iv;
      const ivFraction =
        iv != null && Number.isFinite(iv) ? iv / 100 : undefined;
      const greeks =
        ivFraction !== undefined && ivFraction > 0
          ? bsGreeks(
              forward,
              Number(meta.option.strike),
              ivFraction,
              (expiryTs - Date.now()) / (365 * 86_400_000),
              meta.option.type,
            )
          : undefined;

      quotes.push({
        ref: meta.ref,
        bid:
          summary.bid_price != null && summary.bid_price > 0
            ? { price: dec(summary.bid_price) }
            : undefined,
        ask:
          summary.ask_price != null && summary.ask_price > 0
            ? { price: dec(summary.ask_price) }
            : undefined,
        markPrice: dec(summary.mark_price),
        markIv: dec(ivFraction ?? 0),
        ...(greeks ? { greeks } : {}),
        openInterest: dec(summary.open_interest),
        volume24h: dec(summary.volume),
        underlyingPrice: dec(spot),
        quoteTs: summary.creation_timestamp,
        contractMultiplier: meta.contractMultiplier,
        minTradeSize: meta.minTradeSize,
        lotSize: meta.lotSize,
      });
    }

    return { exchange: 'deribit', underlying, settle, expiryTs, quotes };
  }

  async getTicker(ref: InstrumentRef): Promise<Ticker> {
    const t = await this.get<DeribitTickerData>('/api/v2/public/ticker', {
      instrument_name: refToDeribitInstrumentName(ref),
    });
    return {
      ref,
      last: dec(t.last_price ?? t.mark_price),
      ...lastTradeField(t),
      bid: t.best_bid_price != null ? dec(t.best_bid_price) : '0',
      ask: t.best_ask_price != null ? dec(t.best_ask_price) : '0',
      markPrice: dec(t.mark_price),
      ...(t.index_price != null ? { indexPrice: dec(t.index_price) } : {}),
      volume24h: dec(t.stats?.volume ?? 0),
      change24hPct: dec(t.stats?.price_change ?? 0),
      ts: t.timestamp,
    };
  }
  async getTickers(_type: MarketType): Promise<Ticker[]> {
    throw new ExchangeUnavailableError('deribit', 'getTickers: TODO');
  }

  async getPriceLimit(ref: InstrumentRef): Promise<PriceLimit> {
    const t = await this.get<DeribitTickerData>('/api/v2/public/ticker', {
      instrument_name: refToDeribitInstrumentName(ref),
    });
    const out: PriceLimit = {};
    if (t.max_price != null && t.max_price > 0) out.maxBuy = dec(t.max_price);
    if (t.min_price != null && t.min_price > 0) out.minSell = dec(t.min_price);
    return out;
  }

  async getOptionDeliveryPrice(
    ref: InstrumentRef,
    expiryTs: number,
  ): Promise<string | undefined> {
    const head = ref.symbol.split('-')[0] ?? '';
    const [base = '', linear] = head.split('_');
    const indexName = linear
      ? `${base}_${linear}`.toLowerCase()
      : deribitIndexName(base);
    const date = new Date(expiryTs).toISOString().slice(0, 10);
    const days = Math.floor((Date.now() - expiryTs) / 86_400_000);
    const res = await this.get<{
      data: { date: string; delivery_price: number }[];
    }>('/api/v2/public/get_delivery_prices', {
      index_name: indexName,
      count: String(Math.min(1000, Math.max(2, days + 3))),
    });
    const hit = res.data.find((d) => d.date === date);
    return hit && hit.delivery_price > 0 ? dec(hit.delivery_price) : undefined;
  }

  async getIndexPrice(underlying: OptionUnderlying): Promise<string> {
    const index = await this.get<{ index_price: number }>(
      '/api/v2/public/get_index_price',
      { index_name: deribitIndexName(underlying) },
    );
    if (!(index.index_price > 0)) {
      throw new ExchangeUnavailableError(
        'deribit',
        `index price not found: ${underlying}`,
      );
    }
    return dec(index.index_price);
  }
  async getFillIndexPrice(args: {
    symbol: string;
    fillId: string;
    ts: number;
  }): Promise<string | undefined> {
    const params = {
      instrument_name: symbolToDeribitOptionName(args.symbol),
      start_timestamp: String(args.ts - 2_000),
      end_timestamp: String(args.ts + 2_000),
      count: '1000',
      sorting: 'asc',
    };
    const path = '/api/v2/public/get_last_trades_by_instrument_and_time';
    const bases = [this.baseUrl];
    if (this.baseUrl === DEFAULT_REST) bases.push(HISTORY_REST);
    for (const base of bases) {
      const res = await this.get<{
        trades: { trade_id: string; index_price?: number }[];
      }>(path, params, base);
      const hit = res.trades.find((t) => t.trade_id === args.fillId);
      if (hit && Number(hit.index_price) > 0) {
        return dec(hit.index_price as number);
      }
    }
    return undefined;
  }

  async getOrderBook(ref: InstrumentRef, depth = 20): Promise<OrderBook> {
    if (ref.marketType !== 'option') {
      throw new ExchangeUnavailableError(
        'deribit',
        `getOrderBook(${ref.marketType}): TODO`,
      );
    }
    const raw = await this.get<{
      bids: [number, number][];
      asks: [number, number][];
      timestamp: number;
    }>('/api/v2/public/get_order_book', {
      instrument_name: symbolToDeribitOptionName(ref.symbol),
      depth: String(depth),
    });
    const level = ([px, sz]: [number, number]): [string, string] => [
      dec(px),
      dec(sz),
    ];
    return {
      ref,
      bids: raw.bids.map(level),
      asks: raw.asks.map(level),
      ts: raw.timestamp,
    };
  }
  async getFundingRate(_ref: InstrumentRef): Promise<FundingRate> {
    throw new ExchangeUnavailableError('deribit', 'getFundingRate: TODO');
  }

  async getCandles(
    ref: InstrumentRef,
    interval: ChartInterval,
    limit = 300,
    opts?: { before?: number },
  ): Promise<Candle[]> {
    const before = opts?.before;
    const n = Math.min(300, Math.max(1, limit));
    const { start, end } = deribitChartWindow(interval, n, before, Date.now());
    const raw = await this.get<DeribitChartData>(
      '/api/v2/public/get_tradingview_chart_data',
      {
        instrument_name: refToDeribitInstrumentName(ref),
        resolution: deribitChartResolution(interval).resolution,
        start_timestamp: String(start),
        end_timestamp: String(end),
      },
    );
    return mapDeribitChartData(raw, interval, before).slice(-n);
  }

  watchTickers(refs: InstrumentRef[]): Subscription<Ticker> {
    const sub = new PushSubscription<Ticker>();
    const cleanups = refs.map((ref) =>
      this.ws().subscribe(
        `ticker.${refToDeribitInstrumentName(ref)}.100ms`,
        (data) => {
          const t = data as DeribitTickerData;
          sub.push({
            ref,
            last: dec(t.last_price ?? t.mark_price),
            ...lastTradeField(t),
            bid: t.best_bid_price != null ? dec(t.best_bid_price) : '0',
            ask: t.best_ask_price != null ? dec(t.best_ask_price) : '0',
            markPrice: dec(t.mark_price),
            ...(t.index_price != null
              ? { indexPrice: dec(t.index_price) }
              : {}),
            volume24h: dec(t.stats?.volume ?? 0),
            change24hPct: dec(t.stats?.price_change ?? 0),
            ts: t.timestamp,
          });
        },
      ),
    );
    sub.onUnsubscribe = () => {
      for (const fn of cleanups) fn();
    };
    return sub;
  }

  watchOrderBook(ref: InstrumentRef, depth = 10): Subscription<OrderBook> {
    const sub = new PushSubscription<OrderBook>();
    const allowed = depth <= 1 ? 1 : depth <= 10 ? 10 : 20;
    const cleanup = this.ws().subscribe(
      `book.${refToDeribitInstrumentName(ref)}.none.${allowed}.100ms`,
      (data) => {
        const book = data as {
          bids: [number, number][];
          asks: [number, number][];
          timestamp: number;
        };
        const level = ([px, sz]: [number, number]): [string, string] => [
          dec(px),
          dec(sz),
        ];
        sub.push({
          ref,
          bids: book.bids.map(level),
          asks: book.asks.map(level),
          ts: book.timestamp,
        });
      },
    );
    sub.onUnsubscribe = cleanup;
    return sub;
  }

  watchOptionQuotes(
    underlying: OptionUnderlying,
    expiryTs: number,
  ): Subscription<OptionQuote> {
    const sub = new PushSubscription<OptionQuote>();
    const cleanups: (() => void)[] = [];
    const subscribed = new Set<string>();
    let closed = false;

    const subscribeInstruments = async (): Promise<void> => {
      const instruments = await this.getInstruments('option');
      if (closed) return;
      for (const meta of instruments) {
        if (
          meta.option?.underlying !== underlying ||
          meta.option.expiryTs !== expiryTs ||
          meta.status !== 'live' ||
          subscribed.has(meta.rawSymbol)
        ) {
          continue;
        }
        subscribed.add(meta.rawSymbol);
        cleanups.push(
          this.ws().subscribe(`ticker.${meta.rawSymbol}.100ms`, (data) => {
            const t = data as DeribitTickerData;
            const { spot } = optionRefPrices(t.index_price, t.underlying_price);
            sub.push({
              ref: meta.ref,
              bid:
                t.best_bid_price != null && t.best_bid_price > 0
                  ? {
                      price: dec(t.best_bid_price),
                      ...(t.best_bid_amount != null
                        ? { size: dec(t.best_bid_amount) }
                        : {}),
                    }
                  : undefined,
              ask:
                t.best_ask_price != null && t.best_ask_price > 0
                  ? {
                      price: dec(t.best_ask_price),
                      ...(t.best_ask_amount != null
                        ? { size: dec(t.best_ask_amount) }
                        : {}),
                    }
                  : undefined,
              markPrice: dec(t.mark_price),
              markIv: dec((t.mark_iv ?? 0) / 100),
              greeks: t.greeks
                ? {
                    delta: dec(t.greeks.delta),
                    gamma: dec(t.greeks.gamma),
                    vega: dec(t.greeks.vega),
                    theta: dec(t.greeks.theta),
                  }
                : undefined,
              openInterest: dec(t.open_interest ?? 0),
              volume24h: dec(t.stats?.volume ?? 0),
              underlyingPrice: dec(spot),
              quoteTs: t.timestamp,
              contractMultiplier: meta.contractMultiplier,
              minTradeSize: meta.minTradeSize,
              lotSize: meta.lotSize,
            });
          }),
        );
      }
    };

    void subscribeInstruments().catch((e) => {
      console.warn(
        `[deribit-ws] watchOptionQuotes setup failed ${underlying}@${expiryTs}: ${e instanceof Error ? e.message : e}`,
      );
    });
    const timer = setInterval(() => {
      void subscribeInstruments().catch(() => {});
    }, 60_000);
    sub.onUnsubscribe = () => {
      closed = true;
      clearInterval(timer);
      for (const fn of cleanups) fn();
    };
    return sub;
  }

  watchIndexPrices(underlyings: OptionUnderlying[]): Subscription<IndexPrice> {
    const sub = new PushSubscription<IndexPrice>();
    const cleanups = underlyings.map((underlying) =>
      this.ws().subscribe(
        `deribit_price_index.${deribitIndexName(underlying)}`,
        (data) => {
          const p = data as { price: number; timestamp: number };
          if (!(p.price > 0)) return;
          sub.push({
            underlying,
            price: dec(p.price),
            ts: p.timestamp,
          });
        },
      ),
    );
    sub.onUnsubscribe = () => {
      for (const fn of cleanups) fn();
    };
    return sub;
  }

  watchStatus(): Subscription<ConnectionStatus> {
    const sub = new PushSubscription<ConnectionStatus>();
    const off = this.ws().onStatus((s) => sub.push(s));
    sub.onUnsubscribe = off;
    return sub;
  }

  async close(): Promise<void> {
    this.wsConn?.close();
    this.wsConn = undefined;
    this.instrumentsCache.clear();
    this.instrumentsInflight.clear();
  }
}
