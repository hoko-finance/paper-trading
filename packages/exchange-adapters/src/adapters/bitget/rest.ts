import type {
  Candle,
  CandleInterval,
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
  ReferenceCandleType,
  Ticker,
} from '@hoko/schemas';
import { candleIntervalMs, isCandleInterval } from '@hoko/schemas';
import type {
  IndexPrice,
  PriceLimit,
  PublicMarketClient,
} from '../../core/clients';
import {
  ExchangeUnavailableError,
  RateLimitError,
  UnsupportedError,
} from '../../core/errors';
import { publicGet } from '../../core/public-rest';
import type { AdapterConfig } from '../../core/registry';
import {
  type ConnectionStatus,
  PushSubscription,
  type Subscription,
} from '../../core/subscription';
import {
  applyBitgetBookFrame,
  type BitgetBookFrame,
  type BitgetCandleRaw,
  type BitgetFundingTimeRaw,
  type BitgetInstrumentRaw,
  type BitgetOrderBookRaw,
  type BitgetTickerRaw,
  bitgetBookTop,
  bitgetPerpRef,
  bitgetPriceLimitOf,
  candleIntervalToBitget,
  createBitgetBookState,
  mapBitgetCandle,
  mapBitgetFundingRate,
  mapBitgetInstrument,
  mapBitgetOrderBook,
  mapBitgetTicker,
  mapBitgetWsCandle,
  perpSymbolToBitget,
  perpSymbolToBitgetCategory,
  perpSymbolToBitgetInstType,
} from './map';
import { BitgetPublicWs, type BitgetWsArg } from './ws-public';

const DEFAULT_REST = 'https://api.bitget.com';
const DEFAULT_WS = 'wss://ws.bitget.com/v3/ws/public';
const BITGET_CANDLES_MAX_LIMIT = 1000;
const BITGET_HISTORY_CANDLES_MAX_LIMIT = 100;
type BitgetCandleType = 'market' | ReferenceCandleType;

interface BitgetEnvelope<T> {
  code: string;
  msg: string;
  data: T;
}

export class BitgetPublicMarketClient implements PublicMarketClient {
  readonly exchange = 'bitget' as const;
  private readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number | undefined;
  private wsConn?: BitgetPublicWs;
  private instrumentsCache = new Map<
    string,
    { exp: number; data: InstrumentMeta[] }
  >();
  private static readonly INSTRUMENTS_TTL_MS = 5 * 60_000;

  constructor(config?: AdapterConfig) {
    this.baseUrl = config?.endpoints?.rest ?? DEFAULT_REST;
    this.wsUrl = config?.endpoints?.ws ?? DEFAULT_WS;
    this.headers = config?.headers ?? {};
    this.timeoutMs = config?.publicRestTimeoutMs;
  }

  private async get<T>(
    path: string,
    params?: Record<string, string>,
  ): Promise<T> {
    const qs = params ? `?${new URLSearchParams(params)}` : '';
    const { res, body: parsed } = await publicGet(
      'bitget',
      `${this.baseUrl}${path}${qs}`,
      path,
      { headers: this.headers, timeoutMs: this.timeoutMs },
    );
    if (res.status === 429) {
      throw new RateLimitError('bitget', `bitget rate limited: ${path}`);
    }
    const body = (parsed ?? null) as BitgetEnvelope<T> | null;
    if (body?.code !== '00000') {
      throw new ExchangeUnavailableError(
        'bitget',
        body
          ? `bitget api error ${body.code}: ${body.msg}`
          : `bitget http ${res.status}: ${path}`,
        body ? { code: body.code, message: body.msg } : undefined,
      );
    }
    return body.data;
  }

  private static rows<T>(data: unknown): T[] {
    if (Array.isArray(data)) return data as T[];
    const list = (data as { list?: T[] } | null)?.list;
    return Array.isArray(list) ? list : [];
  }

  async getInstruments(type: MarketType): Promise<InstrumentMeta[]> {
    if (type !== 'perp') {
      throw new ExchangeUnavailableError(
        'bitget',
        `bitget getInstruments(${type}): 未接入（当前仅 USDT 本位永续）`,
      );
    }
    const category = 'USDT-FUTURES';
    const key = `instruments:${category}`;
    const hit = this.instrumentsCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.data;

    const raw = await this.get<unknown>('/api/v3/market/instruments', {
      category,
    });
    const data = BitgetPublicMarketClient.rows<BitgetInstrumentRaw>(
      raw,
    ).flatMap((r) => mapBitgetInstrument(r, category) ?? []);
    this.instrumentsCache.set(key, {
      exp: Date.now() + BitgetPublicMarketClient.INSTRUMENTS_TTL_MS,
      data,
    });
    return data;
  }

  async getTicker(ref: InstrumentRef): Promise<Ticker> {
    const category = perpSymbolToBitgetCategory(ref.symbol);
    const raw = await this.get<unknown>('/api/v3/market/tickers', {
      category,
      symbol: perpSymbolToBitget(ref.symbol),
    });
    const row = BitgetPublicMarketClient.rows<BitgetTickerRaw>(raw)[0];
    if (!row) {
      throw new ExchangeUnavailableError(
        'bitget',
        `bitget ticker not found: ${ref.symbol}`,
      );
    }
    return mapBitgetTicker(row, ref);
  }

  async getPriceLimit(ref: InstrumentRef): Promise<PriceLimit> {
    if (ref.marketType !== 'perp') return {};
    const [list, ticker] = await Promise.all([
      this.getInstruments('perp'),
      this.getTicker(ref),
    ]);
    const band = list.find((i) => i.ref.symbol === ref.symbol)?.perp?.priceBand;
    if (!band) return {};
    return bitgetPriceLimitOf(band, [ticker.last, ticker.markPrice]);
  }

  async getTickers(type: MarketType): Promise<Ticker[]> {
    if (type !== 'perp') {
      throw new ExchangeUnavailableError(
        'bitget',
        `getTickers(${type}): 未接入`,
      );
    }
    const category = 'USDT-FUTURES';
    const raw = await this.get<unknown>('/api/v3/market/tickers', { category });
    return BitgetPublicMarketClient.rows<BitgetTickerRaw>(raw).map((t) =>
      mapBitgetTicker(t, bitgetPerpRef(t.symbol, category)),
    );
  }

  async getOrderBook(ref: InstrumentRef, depth = 20): Promise<OrderBook> {
    const raw = await this.get<BitgetOrderBookRaw>('/api/v3/market/orderbook', {
      category: perpSymbolToBitgetCategory(ref.symbol),
      symbol: perpSymbolToBitget(ref.symbol),
      limit: String(depth),
    });
    return mapBitgetOrderBook(raw, ref);
  }

  getCandles(
    ref: InstrumentRef,
    interval: ChartInterval,
    limit = 100,
    opts?: { before?: number },
  ): Promise<Candle[]> {
    return this.candles(
      'market',
      ref,
      bitgetInterval(interval),
      limit,
      opts?.before,
    );
  }

  getReferenceCandles(
    type: ReferenceCandleType,
    ref: InstrumentRef,
    interval: ChartInterval,
    limit = 100,
    opts?: { before?: number },
  ): Promise<Candle[]> {
    return this.candles(
      type,
      ref,
      bitgetInterval(interval),
      limit,
      opts?.before,
    );
  }

  private async candles(
    type: BitgetCandleType,
    ref: InstrumentRef,
    interval: CandleInterval,
    limit: number,
    before: number | undefined,
  ): Promise<Candle[]> {
    if (before !== undefined) {
      return this.historyCandles(type, ref, interval, limit, before);
    }
    const raw = await this.get<unknown>('/api/v3/market/candles', {
      category: perpSymbolToBitgetCategory(ref.symbol),
      symbol: perpSymbolToBitget(ref.symbol),
      interval: candleIntervalToBitget(interval),
      ...(type === 'market' ? {} : { type }),
      limit: String(Math.min(BITGET_CANDLES_MAX_LIMIT, Math.max(1, limit))),
    });
    return BitgetPublicMarketClient.rows<BitgetCandleRaw>(raw)
      .flatMap((r) => mapBitgetCandle(r) ?? [])
      .sort((a, b) => a.ts - b.ts);
  }

  private async historyCandles(
    type: BitgetCandleType,
    ref: InstrumentRef,
    interval: CandleInterval,
    limit: number,
    before: number,
  ): Promise<Candle[]> {
    const raw = await this.get<unknown>('/api/v3/market/history-candles', {
      category: perpSymbolToBitgetCategory(ref.symbol),
      symbol: perpSymbolToBitget(ref.symbol),
      interval: candleIntervalToBitget(interval),
      ...(type === 'market' ? {} : { type }),
      endTime: String(before - 1 + candleIntervalMs[interval]),
      limit: String(
        Math.min(BITGET_HISTORY_CANDLES_MAX_LIMIT, Math.max(1, limit)),
      ),
    });
    return BitgetPublicMarketClient.rows<BitgetCandleRaw>(raw)
      .flatMap((r) => mapBitgetCandle(r) ?? [])
      .filter((c) => c.ts < before)
      .sort((a, b) => a.ts - b.ts);
  }

  async getFundingRate(ref: InstrumentRef): Promise<FundingRate> {
    const category = perpSymbolToBitgetCategory(ref.symbol);
    const symbol = perpSymbolToBitget(ref.symbol);
    const [tickerRaw, timeRaw] = await Promise.all([
      this.get<unknown>('/api/v3/market/tickers', { category, symbol }),
      this.get<unknown>('/api/v3/market/current-fund-rate', {
        category,
        symbol,
      }).catch(() => undefined),
    ]);
    const ticker = BitgetPublicMarketClient.rows<BitgetTickerRaw>(tickerRaw)[0];
    if (!ticker) {
      throw new ExchangeUnavailableError(
        'bitget',
        `bitget funding rate not found: ${ref.symbol}`,
      );
    }
    const time =
      timeRaw === undefined
        ? undefined
        : (BitgetPublicMarketClient.rows<BitgetFundingTimeRaw>(timeRaw)[0] ??
          (timeRaw as BitgetFundingTimeRaw));
    return mapBitgetFundingRate(ticker.fundingRate || '0', time, ref);
  }

  getIndexPrice(underlying: OptionUnderlying): Promise<string> {
    throw new ExchangeUnavailableError(
      'bitget',
      `bitget getIndexPrice(${underlying}): 未接入`,
    );
  }

  getOptionExpiries(): Promise<number[]> {
    throw new ExchangeUnavailableError('bitget', 'bitget 期权未接入');
  }

  getOptionChain(
    _underlying: OptionUnderlying,
    _expiryTs: number,
    _settle?: OptionSettle,
  ): Promise<OptionChain> {
    throw new ExchangeUnavailableError('bitget', 'bitget 期权未接入');
  }

  private ws(): BitgetPublicWs {
    if (!this.wsConn) this.wsConn = new BitgetPublicWs(this.wsUrl);
    return this.wsConn;
  }

  private wsArg(ref: InstrumentRef, topic: string): BitgetWsArg {
    return {
      instType: perpSymbolToBitgetInstType(ref.symbol),
      topic,
      symbol: perpSymbolToBitget(ref.symbol),
    };
  }

  watchTickers(refs: InstrumentRef[]): Subscription<Ticker> {
    const sub = new PushSubscription<Ticker>();
    const cleanups = refs.map((ref) =>
      this.ws().subscribe(this.wsArg(ref, 'ticker'), (msg) => {
        for (const row of msg.data ?? []) {
          const raw = { ...row, ts: String(msg.ts ?? '') } as BitgetTickerRaw;
          sub.push(mapBitgetTicker(raw, ref));
        }
      }),
    );
    sub.onUnsubscribe = () => {
      for (const fn of cleanups) fn();
    };
    return sub;
  }

  watchCandles(
    ref: InstrumentRef,
    interval: CandleInterval,
  ): Subscription<Candle> {
    const sub = new PushSubscription<Candle>();
    const cleanup = this.ws().subscribe(
      {
        ...this.wsArg(ref, 'kline'),
        interval: candleIntervalToBitget(interval),
      },
      (msg) => {
        const rows = (msg.data ?? [])
          .flatMap((row) => mapBitgetWsCandle(row) ?? [])
          .sort((a, b) => a.ts - b.ts);
        const out = msg.action === 'snapshot' ? rows.slice(-1) : rows;
        for (const c of out) sub.push(c);
      },
    );
    sub.onUnsubscribe = cleanup;
    return sub;
  }

  watchOrderBook(ref: InstrumentRef, depth = 10): Subscription<OrderBook> {
    const sub = new PushSubscription<OrderBook>();
    const arg = this.wsArg(ref, 'books');
    let state = createBitgetBookState();
    let cleanup: (() => void) | undefined;
    let closed = false;

    const connect = (): void => {
      if (closed) return;
      cleanup = this.ws().subscribe(arg, (msg) => {
        for (const row of msg.data ?? []) {
          const outcome = applyBitgetBookFrame(
            state,
            msg.action,
            row as BitgetBookFrame,
          );
          if (outcome === 'gap') {
            console.warn(
              `[bitget-ws] book gap ${arg.symbol} (seq=${state.seq}), resubscribe`,
            );
            cleanup?.();
            cleanup = undefined;
            state = createBitgetBookState();
            setTimeout(connect, 0);
            return;
          }
          sub.push(bitgetBookTop(state, ref, depth));
        }
      });
    };
    connect();

    sub.onUnsubscribe = () => {
      closed = true;
      cleanup?.();
    };
    return sub;
  }

  watchOptionQuotes(): Subscription<OptionQuote> {
    throw new ExchangeUnavailableError('bitget', 'bitget 期权未接入');
  }

  watchIndexPrices(): Subscription<IndexPrice> {
    throw new ExchangeUnavailableError('bitget', 'bitget 期权未接入');
  }

  watchStatus(): Subscription<ConnectionStatus> {
    const sub = new PushSubscription<ConnectionStatus>();
    const ws = this.ws();
    ws.ensureConnected();
    const off = ws.onStatus((s) => sub.push(s));
    sub.onUnsubscribe = off;
    return sub;
  }

  async close(): Promise<void> {
    this.wsConn?.close();
    this.wsConn = undefined;
    this.instrumentsCache.clear();
  }
}

function bitgetInterval(interval: ChartInterval): CandleInterval {
  if (!isCandleInterval(interval))
    throw new UnsupportedError(
      'bitget',
      'candles',
      `bitget candles are wired for the six shared intervals, not ${interval}`,
    );
  return interval;
}
