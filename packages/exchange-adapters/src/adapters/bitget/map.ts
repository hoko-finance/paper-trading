import type {
  Candle,
  CandleInterval,
  FundingRate,
  InstrumentMeta,
  InstrumentRef,
  OrderBook,
  Ticker,
} from '@hoko/schemas';

export function perpSymbolToBitgetCategory(symbol: string): string {
  const quote = symbol.split('-')[1] ?? '';
  return `${quote}-FUTURES`;
}

const USDC_PERP_SUFFIX = 'PERP';

export function perpSymbolToBitget(symbol: string): string {
  const [base, quote] = symbol.split('-');
  if (!base || !quote) throw new Error(`invalid perp symbol: ${symbol}`);
  return quote === 'USDC' ? `${base}${USDC_PERP_SUFFIX}` : `${base}${quote}`;
}

export function normalizeBitgetCategory(
  category: string | null | undefined,
): string {
  return (category ?? 'USDT-FUTURES').toUpperCase();
}

export function bitgetSymbolToPerp(symbol: string, category: string): string {
  const quote = normalizeBitgetCategory(category).split('-')[0] ?? 'USDT';
  const suffix =
    quote === 'USDC' && symbol.endsWith(USDC_PERP_SUFFIX)
      ? USDC_PERP_SUFFIX
      : quote;
  const base = symbol.endsWith(suffix)
    ? symbol.slice(0, -suffix.length)
    : symbol;
  if (!base) throw new Error(`invalid bitget symbol: ${symbol} (${category})`);
  return `${base}-${quote}-PERP`;
}

export function bitgetPerpRef(symbol: string, category: string): InstrumentRef {
  return {
    exchange: 'bitget',
    marketType: 'perp',
    symbol: bitgetSymbolToPerp(symbol, category),
  };
}

export interface BitgetInstrumentRaw {
  symbol: string;
  pricePrecision?: string | null;
  priceMultiplier?: string | null;
  quantityPrecision?: string | null;
  quantityMultiplier?: string | null;
  minOrderQty?: string | null;
  maxLeverage?: string | null;
  buyLimitPriceRatio?: string | null;
  sellLimitPriceRatio?: string | null;
  type?: string | null;
  status?: string | null;
}

function precisionToStep(precision: string | null | undefined): string {
  const p = Number(precision);
  if (!Number.isInteger(p) || p < 0 || p > 12) return '0';
  return p === 0 ? '1' : `0.${'0'.repeat(p - 1)}1`;
}

function stepOf(
  multiplier: string | null | undefined,
  precision: string | null | undefined,
): string {
  return multiplier && Number(multiplier) > 0
    ? multiplier
    : precisionToStep(precision);
}

function mapBitgetStatus(
  status: string | null | undefined,
): InstrumentMeta['status'] {
  if (status === 'online') return 'live';
  if (status === 'offline') return 'delisted';
  return 'suspended';
}

export function mapBitgetInstrument(
  raw: BitgetInstrumentRaw,
  category: string,
): InstrumentMeta | null {
  if (raw.type && raw.type !== 'perpetual') return null;
  const ref = bitgetPerpRef(raw.symbol, category);
  const [base, quote] = ref.symbol.split('-');
  const band = priceBandOf(raw);
  return {
    ref,
    rawSymbol: raw.symbol,
    base: base ?? '',
    quote: quote ?? '',
    settle: quote ?? '',
    status: mapBitgetStatus(raw.status),
    tickSize: stepOf(raw.priceMultiplier, raw.pricePrecision),
    lotSize: stepOf(raw.quantityMultiplier, raw.quantityPrecision),
    minTradeSize: raw.minOrderQty ?? '0',
    contractMultiplier: '1',
    perp: {
      inverse: false,
      maxLeverage: Number(raw.maxLeverage ?? 0) || 0,
      ...(band ? { priceBand: band } : {}),
    },
  };
}

function priceBandOf(
  raw: BitgetInstrumentRaw,
): { buy: number; sell: number } | undefined {
  const buy = Number(raw.buyLimitPriceRatio);
  const sell = Number(raw.sellLimitPriceRatio);
  return buy > 0 && sell > 0 && sell < 1 ? { buy, sell } : undefined;
}

export function bitgetPriceLimitOf(
  band: { buy: number; sell: number },
  refs: ReadonlyArray<string | undefined>,
): { maxBuy?: string; minSell?: string } {
  const px = refs.map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (px.length === 0) return {};
  return {
    maxBuy: bandEdgeStr(Math.min(...px) * (1 + band.buy)),
    minSell: bandEdgeStr(Math.max(...px) * (1 - band.sell)),
  };
}

function bandEdgeStr(n: number): string {
  return Number(n.toPrecision(12))
    .toFixed(12)
    .replace(/0+$/, '')
    .replace(/\.$/, '');
}

export interface BitgetTickerRaw {
  symbol: string;
  lastPrice?: string | null;
  bid1Price?: string | null;
  ask1Price?: string | null;
  openPrice24h?: string | null;
  highPrice24h?: string | null;
  lowPrice24h?: string | null;
  volume24h?: string | null;
  turnover24h?: string | null;
  openInterest?: string | null;
  markPrice?: string | null;
  indexPrice?: string | null;
  fundingRate?: string | null;
  ts?: string | null;
}

export function mapBitgetTicker(
  raw: BitgetTickerRaw,
  ref: InstrumentRef,
): Ticker {
  const last = Number(raw.lastPrice);
  const open = Number(raw.openPrice24h);
  const changePct =
    open > 0 && Number.isFinite(last)
      ? (((last - open) / open) * 100).toFixed(2)
      : '0';
  const ts = Number(raw.ts) || Date.now();
  return {
    ref,
    last: raw.lastPrice || '0',
    bid: raw.bid1Price || '0',
    ask: raw.ask1Price || '0',
    ...(raw.markPrice ? { markPrice: raw.markPrice } : {}),
    ...(raw.indexPrice ? { indexPrice: raw.indexPrice } : {}),
    ...(raw.indexPrice ? { indexTs: ts } : {}),
    ...(raw.openPrice24h ? { open24h: raw.openPrice24h } : {}),
    ...(raw.highPrice24h ? { high24h: raw.highPrice24h } : {}),
    ...(raw.lowPrice24h ? { low24h: raw.lowPrice24h } : {}),
    volume24h: raw.volume24h || '0',
    ...(raw.turnover24h ? { turnover24h: raw.turnover24h } : {}),
    ...(raw.openInterest ? { openInterest: raw.openInterest } : {}),
    change24hPct: changePct,
    ts,
  };
}

export interface BitgetOrderBookRaw {
  a?: [string | number, string | number][] | null;
  b?: [string | number, string | number][] | null;
  ts?: string | null;
}

export function mapBitgetOrderBook(
  raw: BitgetOrderBookRaw,
  ref: InstrumentRef,
): OrderBook {
  const level = (l: [string | number, string | number]): [string, string] => [
    String(l[0]),
    String(l[1]),
  ];
  return {
    ref,
    bids: (raw.b ?? []).map(level),
    asks: (raw.a ?? []).map(level),
    ts: Number(raw.ts) || Date.now(),
  };
}

export interface BitgetFundingTimeRaw {
  symbol?: string | null;
  nextUpdate?: string | null;
  fundingRateInterval?: string | null;
}

export function mapBitgetFundingRate(
  rate: string,
  time: BitgetFundingTimeRaw | undefined,
  ref: InstrumentRef,
): FundingRate {
  const next = Number(time?.nextUpdate ?? 0);
  const interval = Number(time?.fundingRateInterval ?? 8);
  return {
    ref,
    rate: rate || '0',
    nextFundingTs: Number.isFinite(next) && next > 0 ? next : 0,
    intervalHours: Number.isFinite(interval) && interval > 0 ? interval : 8,
  };
}

const BITGET_INTERVAL: Record<CandleInterval, string> = {
  '1m': '1m',
  '5m': '5m',
  '15m': '15m',
  '1H': '1H',
  '4H': '4H',
  '1D': '1D',
};

export function candleIntervalToBitget(interval: CandleInterval): string {
  return BITGET_INTERVAL[interval];
}

export type BitgetCandleRaw = string[];

export function mapBitgetCandle(raw: BitgetCandleRaw): Candle | null {
  const [ts, open, high, low, close, volume] = raw;
  if (!ts || !open || !high || !low || !close) return null;
  return { ts: Number(ts), open, high, low, close, volume: volume ?? '0' };
}

export function mapBitgetWsCandle(row: Record<string, unknown>): Candle | null {
  const s = (k: string) =>
    typeof row[k] === 'string' ? (row[k] as string) : '';
  const ts = Number(s('start'));
  const open = s('open');
  const high = s('high');
  const low = s('low');
  const close = s('close');
  if (!Number.isFinite(ts) || ts <= 0 || !open || !high || !low || !close) {
    return null;
  }
  return { ts, open, high, low, close, volume: s('volume') || '0' };
}

export function perpSymbolToBitgetInstType(symbol: string): string {
  return perpSymbolToBitgetCategory(symbol).toLowerCase();
}

export interface BitgetBookFrame {
  a?: [string, string][] | null;
  b?: [string, string][] | null;
  seq?: number | string | null;
  pseq?: number | string | null;
  ts?: string | number | null;
}

export interface BitgetBookState {
  bids: Map<string, string>;
  asks: Map<string, string>;
  seq?: bigint;
  fresh?: boolean;
  ts: number;
}

export function createBitgetBookState(): BitgetBookState {
  return { bids: new Map(), asks: new Map(), ts: 0 };
}

function seqOf(v: string | number | undefined | null): bigint | undefined {
  if (v === undefined || v === null || v === '') return undefined;
  try {
    return BigInt(typeof v === 'number' ? Math.trunc(v) : v.trim());
  } catch {
    return undefined;
  }
}

export function applyBitgetBookFrame(
  state: BitgetBookState,
  action: string | undefined,
  frame: BitgetBookFrame,
): 'applied' | 'gap' {
  const seq = seqOf(frame.seq);
  if (seq === undefined) return 'gap';

  if (action === 'snapshot') {
    state.bids.clear();
    state.asks.clear();
    state.fresh = true;
  } else {
    const prev = state.seq;
    if (prev === undefined) return 'gap';
    const pseq = seqOf(frame.pseq);
    if (pseq === undefined) return 'gap';
    const ok = state.fresh ? pseq <= prev && prev <= seq : pseq === prev;
    if (!ok) return 'gap';
    state.fresh = false;
  }

  applySide(state.bids, frame.b);
  applySide(state.asks, frame.a);
  state.seq = seq;
  state.ts = Number(frame.ts) || Date.now();
  return 'applied';
}

function applySide(
  side: Map<string, string>,
  levels: [string, string][] | null | undefined,
): void {
  for (const [price, size] of levels ?? []) {
    if (price === undefined || size === undefined) continue;
    if (Number(size) === 0) side.delete(price);
    else side.set(price, size);
  }
}

export function bitgetBookTop(
  state: BitgetBookState,
  ref: InstrumentRef,
  depth: number,
): OrderBook {
  return {
    ref,
    bids: sortedTop(state.bids, depth, (x, y) => y - x),
    asks: sortedTop(state.asks, depth, (x, y) => x - y),
    ts: state.ts || Date.now(),
  };
}

function sortedTop(
  side: Map<string, string>,
  depth: number,
  cmp: (a: number, b: number) => number,
): [string, string][] {
  return [...side.entries()]
    .sort(([a], [b]) => cmp(Number(a), Number(b)))
    .slice(0, depth);
}
