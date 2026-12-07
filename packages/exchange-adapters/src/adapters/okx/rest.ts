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
  candleIntervalToOkxBar,
  mapFundingRate,
  mapOkxCandle,
  mapOkxReferenceCandle,
  mapOptionInstrument,
  mapOrderBook,
  mapSwapInstrument,
  mapTicker,
  mulDecimal,
  type OkxCandleRaw,
  type OkxTickBandRaw,
  okxInstFamily,
  okxInstIdToRef,
  perpIndexInstId,
  refToOkxInstId,
  symbolToOkxOptionInstId,
  underlyingToInstFamily,
} from './map';
import { OkxPublicWs } from './ws-public';

const DEFAULT_REST = 'https://www.okx.com';
const DEFAULT_WS = 'wss://ws.okx.com:8443/ws/v5/public';
const OKX_REFERENCE_CANDLES_MAX_LIMIT = 100;

interface OkxEnvelope<T> {
  code: string;
  msg: string;
  data: T[];
}

interface TickerMergeState {
  markPx?: string | undefined;
  idxPx?: string | undefined;
  idxTs?: string | undefined;
}

function indexExtra(state: TickerMergeState): {
  indexPrice?: string;
  indexTs?: string;
} {
  if (!state.idxPx) return {};
  return {
    indexPrice: state.idxPx,
    ...(Number(state.idxTs) > 0 ? { indexTs: state.idxTs } : {}),
  };
}

function indexFields(state: TickerMergeState): {
  indexPrice?: string;
  indexTs?: number;
} {
  const e = indexExtra(state);
  return {
    ...(e.indexPrice ? { indexPrice: e.indexPrice } : {}),
    ...(e.indexTs ? { indexTs: Number(e.indexTs) } : {}),
  };
}

export class OkxPublicMarketClient implements PublicMarketClient {
  readonly exchange = 'okx' as const;
  private readonly baseUrl: string;
  private readonly wsUrl: string;
  private readonly headers: Record<string, string>;
  private readonly timeoutMs: number | undefined;
  private wsConn?: OkxPublicWs;
  private businessConn?: OkxPublicWs;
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

  private ws(): OkxPublicWs {
    if (!this.wsConn) this.wsConn = new OkxPublicWs(this.wsUrl);
    return this.wsConn;
  }

  private businessWs(): OkxPublicWs {
    if (!this.businessConn) {
      this.businessConn = new OkxPublicWs(
        this.wsUrl.replace(/\/ws\/v5\/public$/, '/ws/v5/business'),
        { name: 'okx-business' },
      );
    }
    return this.businessConn;
  }

  private async get<T>(
    path: string,
    params?: Record<string, string>,
  ): Promise<T[]> {
    const qs = params ? `?${new URLSearchParams(params)}` : '';
    const { res, body: parsed } = await publicGet(
      'okx',
      `${this.baseUrl}${path}${qs}`,
      path,
      { headers: this.headers, timeoutMs: this.timeoutMs },
    );
    if (res.status === 429) {
      throw new RateLimitError('okx', `okx rate limited: ${path}`);
    }
    if (!res.ok) {
      throw new ExchangeUnavailableError(
        'okx',
        `okx http ${res.status}: ${path}`,
      );
    }
    const body = parsed as OkxEnvelope<T> | undefined;
    if (!body) {
      throw new ExchangeUnavailableError(
        'okx',
        `okx http ${res.status} non-json body: ${path}`,
      );
    }
    if (body.code !== '0') {
      throw new ExchangeUnavailableError('okx', `okx api error: ${body.msg}`, {
        code: body.code,
        message: body.msg,
      });
    }
    return body.data;
  }

  async getInstruments(type: MarketType): Promise<InstrumentMeta[]> {
    const key = `instruments:${type}`;
    const hit = this.instrumentsCache.get(key);
    if (hit && hit.exp > Date.now()) return hit.data;

    let data: InstrumentMeta[];
    if (type === 'option') {
      const families = ['BTC-USD', 'BTC-USD_UM', 'ETH-USD', 'ETH-USD_UM'];
      const [bands, ...raws] = await Promise.all([
        this.optionTickBands(),
        ...families.map((f) =>
          this.get<Parameters<typeof mapOptionInstrument>[0]>(
            '/api/v5/public/instruments',
            {
              instType: 'OPTION',
              instFamily: f,
            },
          ),
        ),
      ]);
      data = raws
        .flat()
        .map((r) => mapOptionInstrument(r, bands.get(okxInstFamily(r.instId))));
    } else if (type === 'perp') {
      const raw = await this.get<Parameters<typeof mapSwapInstrument>[0]>(
        '/api/v5/public/instruments',
        { instType: 'SWAP' },
      );
      data = raw.map(mapSwapInstrument);
    } else {
      throw new ExchangeUnavailableError(
        'okx',
        'spot instruments: TODO（现货 P2）',
      );
    }
    this.instrumentsCache.set(key, {
      exp: Date.now() + OkxPublicMarketClient.INSTRUMENTS_TTL_MS,
      data,
    });
    return data;
  }

  private async optionTickBands(): Promise<Map<string, OkxTickBandRaw[]>> {
    try {
      const rows = await this.get<{
        instFamily?: string;
        tickBand?: OkxTickBandRaw[];
      }>('/api/v5/public/instrument-tick-bands', { instType: 'OPTION' });
      return new Map(
        rows
          .filter((r) => r.instFamily && r.tickBand?.length)
          .map((r) => [r.instFamily as string, r.tickBand as OkxTickBandRaw[]]),
      );
    } catch (e) {
      console.warn(
        `[okx] option tick bands unavailable: ${e instanceof Error ? e.message : e}`,
      );
      return new Map();
    }
  }

  async getTicker(ref: InstrumentRef): Promise<Ticker> {
    const instId = refToOkxInstId(ref);
    const tickerP = this.get<Parameters<typeof mapTicker>[0]>(
      '/api/v5/market/ticker',
      { instId },
    );
    const markP =
      ref.marketType === 'spot'
        ? Promise.resolve<{ markPx: string }[]>([])
        : this.get<{ markPx: string }>('/api/v5/public/mark-price', {
            instType: ref.marketType === 'perp' ? 'SWAP' : 'OPTION',
            instId,
          });
    const oiP =
      ref.marketType === 'perp'
        ? this.get<{ oiCcy: string }>('/api/v5/public/open-interest', {
            instType: 'SWAP',
            instId,
          }).catch(() => [])
        : Promise.resolve<{ oiCcy: string }[]>([]);
    const idxP =
      ref.marketType === 'perp'
        ? this.get<{ idxPx: string; ts: string }>(
            '/api/v5/market/index-tickers',
            { instId: perpIndexInstId(ref.symbol) },
          ).catch(() => [])
        : Promise.resolve<{ idxPx: string; ts: string }[]>([]);
    const [[ticker], [mark], [oi], [idx]] = await Promise.all([
      tickerP,
      markP,
      oiP,
      idxP,
    ]);
    if (!ticker)
      throw new ExchangeUnavailableError('okx', `ticker not found: ${instId}`);
    return mapTicker(ticker, ref, {
      markPrice: mark?.markPx,
      indexPrice: idx?.idxPx,
      ...(idx?.ts ? { indexTs: idx.ts } : {}),
      openInterest: oi?.oiCcy,
    });
  }

  async getTickers(type: MarketType): Promise<Ticker[]> {
    if (type !== 'perp') {
      throw new ExchangeUnavailableError('okx', `getTickers(${type}): TODO`);
    }
    const raw = await this.get<
      Parameters<typeof mapTicker>[0] & { instId: string }
    >('/api/v5/market/tickers', { instType: 'SWAP' });
    return raw.map((t) => mapTicker(t, okxInstIdToRef(t.instId, 'perp')));
  }

  async getOrderBook(ref: InstrumentRef, depth = 20): Promise<OrderBook> {
    const instId = refToOkxInstId(ref);
    const [raw] = await this.get<Parameters<typeof mapOrderBook>[0]>(
      '/api/v5/market/books',
      {
        instId,
        sz: String(Math.max(1, Math.min(400, Math.floor(depth)))),
      },
    );
    if (!raw)
      throw new ExchangeUnavailableError(
        'okx',
        `order book not found: ${instId}`,
      );
    const ctVal =
      ref.marketType === 'spot' ? '1' : await this.contractMultiplier(ref);
    return mapOrderBook(raw, ref, ctVal);
  }

  async getCandles(
    ref: InstrumentRef,
    interval: ChartInterval,
    limit = 300,
    opts?: { before?: number },
  ): Promise<Candle[]> {
    const instId = refToOkxInstId(ref);
    const before = opts?.before;
    const raw = await this.get<OkxCandleRaw>(
      before === undefined
        ? '/api/v5/market/candles'
        : '/api/v5/market/history-candles',
      {
        instId,
        bar: okxBarOrThrow(interval),
        limit: String(Math.min(300, Math.max(1, limit))),
        ...(before === undefined ? {} : { after: String(before) }),
      },
    );
    return raw.flatMap((r) => mapOkxCandle(r, ref.marketType) ?? []).reverse();
  }

  async getReferenceCandles(
    type: ReferenceCandleType,
    ref: InstrumentRef,
    interval: ChartInterval,
    limit = 100,
    opts?: { before?: number },
  ): Promise<Candle[]> {
    const before = opts?.before;
    const kind = type === 'mark' ? 'mark-price' : 'index';
    const raw = await this.get<OkxCandleRaw>(
      before === undefined
        ? `/api/v5/market/${kind}-candles`
        : `/api/v5/market/history-${kind}-candles`,
      {
        instId:
          type === 'mark' ? refToOkxInstId(ref) : perpIndexInstId(ref.symbol),
        bar: okxBarOrThrow(interval),
        limit: String(
          Math.min(OKX_REFERENCE_CANDLES_MAX_LIMIT, Math.max(1, limit)),
        ),
        ...(before === undefined ? {} : { after: String(before) }),
      },
    );
    return raw.flatMap((r) => mapOkxReferenceCandle(r) ?? []).reverse();
  }

  async getFundingRate(ref: InstrumentRef): Promise<FundingRate> {
    const instId = refToOkxInstId(ref);
    const [raw] = await this.get<Parameters<typeof mapFundingRate>[0]>(
      '/api/v5/public/funding-rate',
      { instId },
    );
    if (!raw)
      throw new ExchangeUnavailableError(
        'okx',
        `funding rate not found: ${instId}`,
      );
    return mapFundingRate(raw, ref);
  }

  async getPriceLimit(ref: InstrumentRef): Promise<PriceLimit> {
    const instId = refToOkxInstId(ref);
    const [row] = await this.get<{
      buyLmt?: string;
      sellLmt?: string;
      enabled?: boolean;
    }>('/api/v5/public/price-limit', { instId });
    if (!row || row.enabled === false) return {};
    const out: PriceLimit = {};
    if (Number(row.buyLmt) > 0) out.maxBuy = row.buyLmt as string;
    if (Number(row.sellLmt) > 0) out.minSell = row.sellLmt as string;
    return out;
  }

  async getOptionDeliveryPrice(
    ref: InstrumentRef,
    expiryTs: number,
  ): Promise<string | undefined> {
    const instId = refToOkxInstId(ref);
    const instFamily = instId.split('-').slice(0, 2).join('-');
    const rows = await this.get<{
      ts: string;
      details: { insId: string; px: string; type: string }[];
    }>('/api/v5/public/delivery-exercise-history', {
      instType: 'OPTION',
      instFamily,
      after: String(expiryTs + 3_600_000),
      limit: '3',
    });
    for (const row of rows) {
      const hit = row.details.find((d) => d.insId === instId);
      if (hit && Number(hit.px) > 0) return hit.px;
    }
    return undefined;
  }

  async getIndexPrice(underlying: OptionUnderlying): Promise<string> {
    const [row] = await this.get<{ idxPx: string }>(
      '/api/v5/market/index-tickers',
      { instId: `${underlying}-USD` },
    );
    if (!row?.idxPx) {
      throw new ExchangeUnavailableError(
        'okx',
        `index price not found: ${underlying}-USD`,
      );
    }
    return row.idxPx;
  }

  async getFillIndexPrice(args: {
    symbol: string;
    fillId: string;
    ts: number;
  }): Promise<string | undefined> {
    const underlying = args.symbol.split('-')[0];
    if (!underlying) return undefined;
    const minute = Math.floor(args.ts / 60_000) * 60_000;
    const rows = await this.get<string[]>(
      '/api/v5/market/history-index-candles',
      {
        instId: `${underlying}-USD`,
        bar: '1m',
        after: String(minute + 60_000),
        limit: '1',
      },
    );
    const row = rows[0];
    if (!row || Number(row[0]) !== minute) return undefined;
    const close = row[4];
    return close && Number(close) > 0 ? close : undefined;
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
    const family = underlyingToInstFamily(underlying, settle);
    const indexInstId = underlyingToInstFamily(underlying, 'coin');
    const [instruments, tickers, summaries, marks, ois, indexes] =
      await Promise.all([
        this.getInstruments('option'),
        this.get<{
          instId: string;
          bidPx: string;
          bidSz: string;
          askPx: string;
          askSz: string;
          vol24h: string;
          volCcy24h: string;
          ts: string;
        }>('/api/v5/market/tickers', {
          instType: 'OPTION',
          instFamily: family,
        }),
        this.get<{
          instId: string;
          markVol: string;
          deltaBS: string;
          gammaBS: string;
          vegaBS: string;
          thetaBS: string;
        }>('/api/v5/public/opt-summary', { instFamily: family }),
        this.get<{ instId: string; markPx: string }>(
          '/api/v5/public/mark-price',
          {
            instType: 'OPTION',
            instFamily: family,
          },
        ),
        this.get<{ instId: string; oiCcy: string }>(
          '/api/v5/public/open-interest',
          {
            instType: 'OPTION',
            instFamily: family,
          },
        ),
        this.get<{ idxPx: string }>('/api/v5/market/index-tickers', {
          instId: indexInstId,
        }),
      ]);

    const tickerBy = new Map(tickers.map((t) => [t.instId, t]));
    const summaryBy = new Map(summaries.map((s) => [s.instId, s]));
    const markBy = new Map(marks.map((m) => [m.instId, m]));
    const oiBy = new Map(ois.map((o) => [o.instId, o]));
    const underlyingPrice = indexes[0]?.idxPx ?? '0';

    const quotes: OptionQuote[] = [];
    for (const meta of instruments) {
      if (
        meta.option?.underlying !== underlying ||
        meta.option.expiryTs !== expiryTs
      )
        continue;
      if (meta.option.settle !== settle) continue;
      if (meta.status !== 'live') continue;
      const instId = meta.rawSymbol;
      const ticker = tickerBy.get(instId);
      const summary = summaryBy.get(instId);
      const mark = markBy.get(instId);
      if (!ticker || !mark) continue;

      quotes.push({
        ref: meta.ref,
        bid:
          ticker.bidPx && Number(ticker.bidPx) > 0
            ? {
                price: ticker.bidPx,
                size: mulDecimal(ticker.bidSz, meta.contractMultiplier),
              }
            : undefined,
        ask:
          ticker.askPx && Number(ticker.askPx) > 0
            ? {
                price: ticker.askPx,
                size: mulDecimal(ticker.askSz, meta.contractMultiplier),
              }
            : undefined,
        markPrice: mark.markPx,
        markIv: summary?.markVol ?? '0',
        greeks: summary
          ? {
              delta: summary.deltaBS,
              gamma: summary.gammaBS,
              vega: summary.vegaBS,
              theta: summary.thetaBS,
            }
          : undefined,
        openInterest: oiBy.get(instId)?.oiCcy ?? '0',
        volume24h: ticker.volCcy24h ?? '0',
        underlyingPrice,
        quoteTs: Number(ticker.ts),
        contractMultiplier: meta.contractMultiplier,
        minTradeSize: meta.minTradeSize,
        lotSize: meta.lotSize,
      });
    }

    return { exchange: 'okx', underlying, settle, expiryTs, quotes };
  }

  private async contractMultiplier(ref: InstrumentRef): Promise<string> {
    const instruments = await this.getInstruments(ref.marketType);
    return (
      instruments.find((m) => m.ref.symbol === ref.symbol)
        ?.contractMultiplier ?? '1'
    );
  }

  watchTickers(refs: InstrumentRef[]): Subscription<Ticker> {
    const sub = new PushSubscription<Ticker>();
    const cleanups: (() => void)[] = [];
    for (const ref of refs) {
      const instId = refToOkxInstId(ref);
      const state: TickerMergeState & { lastTicker?: Ticker } = {};
      if (ref.marketType !== 'spot') {
        cleanups.push(
          this.ws().subscribe({ channel: 'mark-price', instId }, (rows) => {
            const row = rows.at(-1);
            if (!row?.markPx) return;
            state.markPx = row.markPx;
            const base: Ticker = state.lastTicker ?? {
              ref,
              last: '0',
              bid: '0',
              ask: '0',
              volume24h: '0',
              change24hPct: '0',
              ts: Number(row.ts) || Date.now(),
            };
            const merged: Ticker = {
              ...base,
              markPrice: row.markPx,
              ...indexFields(state),
              ts: Math.max(base.ts, Number(row.ts) || 0),
            };
            state.lastTicker = merged;
            sub.push(merged);
          }),
        );
      }
      if (ref.marketType === 'perp') {
        cleanups.push(
          this.ws().subscribe(
            { channel: 'index-tickers', instId: perpIndexInstId(ref.symbol) },
            (rows) => {
              const row = rows.at(-1);
              if (!row?.idxPx) return;
              state.idxPx = row.idxPx;
              state.idxTs = row.ts;
              const base: Ticker = state.lastTicker ?? {
                ref,
                last: '0',
                bid: '0',
                ask: '0',
                volume24h: '0',
                change24hPct: '0',
                ts: Number(row.ts) || Date.now(),
              };
              const merged: Ticker = {
                ...base,
                ...(state.markPx ? { markPrice: state.markPx } : {}),
                ...indexFields(state),
                ts: Math.max(base.ts, Number(row.ts) || 0),
              };
              state.lastTicker = merged;
              sub.push(merged);
            },
          ),
        );
      }
      cleanups.push(
        this.ws().subscribe({ channel: 'tickers', instId }, (rows) => {
          for (const row of rows) {
            const t = mapTicker(
              row as unknown as Parameters<typeof mapTicker>[0],
              ref,
              {
                ...(state.markPx ? { markPrice: state.markPx } : {}),
                ...indexExtra(state),
              },
            );
            state.lastTicker = t;
            sub.push(t);
          }
        }),
      );
    }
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
    const instId = refToOkxInstId(ref);
    const cleanup = this.businessWs().subscribe(
      { channel: `candle${okxBarOrThrow(interval)}`, instId },
      (rows) => {
        for (const row of rows as unknown as OkxCandleRaw[]) {
          const c = mapOkxCandle(row, ref.marketType);
          if (c) sub.push(c);
        }
      },
    );
    sub.onUnsubscribe = cleanup;
    return sub;
  }

  watchOrderBook(ref: InstrumentRef, _depth?: number): Subscription<OrderBook> {
    const sub = new PushSubscription<OrderBook>();
    const instId = refToOkxInstId(ref);
    let cleanup: (() => void) | undefined;
    let cancelled = false;
    void (async () => {
      const ctVal =
        ref.marketType === 'spot' ? '1' : await this.contractMultiplier(ref);
      if (cancelled) return;
      cleanup = this.ws().subscribe({ channel: 'books5', instId }, (rows) => {
        for (const row of rows) {
          sub.push(
            mapOrderBook(
              row as unknown as Parameters<typeof mapOrderBook>[0],
              ref,
              ctVal,
            ),
          );
        }
      });
    })().catch((e) => {
      console.warn(
        `[okx-ws] watchOrderBook setup failed ${instId}: ${e instanceof Error ? e.message : e}`,
      );
      sub.unsubscribe();
    });
    sub.onUnsubscribe = () => {
      cancelled = true;
      cleanup?.();
    };
    return sub;
  }

  watchOptionQuotes(
    underlying: OptionUnderlying,
    expiryTs: number,
  ): Subscription<OptionQuote> {
    const sub = new PushSubscription<OptionQuote>();
    const quotes = new Map<string, OptionQuote>();
    const cleanups: (() => void)[] = [];
    const tickerSubscribed = new Set<string>();
    let closed = false;

    const applySnapshot = async (): Promise<void> => {
      for (const settle of ['coin', 'usd'] as const) {
        let chain: OptionChain;
        try {
          chain = await this.getOptionChain(underlying, expiryTs, settle);
        } catch (e) {
          console.warn(
            `[okx-ws] option chain snapshot failed ${underlying}/${settle}: ${e instanceof Error ? e.message : e}`,
          );
          continue;
        }
        if (closed) return;
        for (const q of chain.quotes) {
          const instId = symbolToOkxOptionInstId(q.ref.symbol);
          const prev = quotes.get(instId);
          const merged =
            prev && prev.quoteTs > q.quoteTs
              ? { ...q, bid: prev.bid, ask: prev.ask, quoteTs: prev.quoteTs }
              : { ...q };
          quotes.set(instId, merged);
          if (!tickerSubscribed.has(instId)) {
            tickerSubscribed.add(instId);
            cleanups.push(
              this.ws().subscribe({ channel: 'tickers', instId }, (rows) => {
                const cur = quotes.get(instId);
                const row = rows.at(-1);
                if (!cur || !row) return;
                const mult = cur.contractMultiplier ?? '1';
                cur.bid =
                  row.bidPx && Number(row.bidPx) > 0
                    ? {
                        price: row.bidPx,
                        size: mulDecimal(row.bidSz ?? '0', mult),
                      }
                    : undefined;
                cur.ask =
                  row.askPx && Number(row.askPx) > 0
                    ? {
                        price: row.askPx,
                        size: mulDecimal(row.askSz ?? '0', mult),
                      }
                    : undefined;
                if (row.volCcy24h) cur.volume24h = row.volCcy24h;
                cur.quoteTs = Number(row.ts) || cur.quoteTs;
                sub.push({ ...cur });
              }),
            );
          }
        }
      }
    };

    for (const settle of ['coin', 'usd'] as const) {
      cleanups.push(
        this.ws().subscribe(
          {
            channel: 'opt-summary',
            instFamily: underlyingToInstFamily(underlying, settle),
          },
          (rows) => {
            for (const row of rows) {
              const cur = row.instId ? quotes.get(row.instId) : undefined;
              if (!cur) continue;
              if (row.markVol) cur.markIv = row.markVol;
              if (row.deltaBS) {
                cur.greeks = {
                  delta: row.deltaBS,
                  gamma: row.gammaBS ?? '0',
                  vega: row.vegaBS ?? '0',
                  theta: row.thetaBS ?? '0',
                };
              }
            }
          },
        ),
      );
    }
    cleanups.push(
      this.ws().subscribe(
        {
          channel: 'index-tickers',
          instId: underlyingToInstFamily(underlying, 'coin'),
        },
        (rows) => {
          const px = rows.at(-1)?.idxPx;
          if (!px) return;
          for (const q of quotes.values()) q.underlyingPrice = px;
        },
      ),
    );

    void applySnapshot();
    const timer = setInterval(() => void applySnapshot(), 15_000);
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
        { channel: 'index-tickers', instId: `${underlying}-USD` },
        (rows) => {
          for (const row of rows) {
            if (!row.idxPx) continue;
            sub.push({
              underlying,
              price: row.idxPx,
              ts: Number(row.ts) || Date.now(),
            });
          }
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

  watchCandleStatus(): Subscription<ConnectionStatus> {
    const sub = new PushSubscription<ConnectionStatus>();
    const off = this.businessWs().onStatus((s) => sub.push(s));
    sub.onUnsubscribe = off;
    return sub;
  }

  async close(): Promise<void> {
    this.wsConn?.close();
    this.wsConn = undefined;
    this.businessConn?.close();
    this.businessConn = undefined;
    this.instrumentsCache.clear();
  }
}

function okxBarOrThrow(interval: ChartInterval): string {
  const bar = candleIntervalToOkxBar(interval);
  if (bar === undefined)
    throw new UnsupportedError(
      'okx',
      'candles',
      `okx has no candle bar for ${interval}`,
    );
  return bar;
}
