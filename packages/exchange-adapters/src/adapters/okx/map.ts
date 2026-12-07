import type {
  Candle,
  ChartInterval,
  FundingRate,
  InstrumentMeta,
  InstrumentRef,
  MarketType,
  OptionSettle,
  OptionUnderlying,
  OrderBook,
  Ticker,
} from '@hoko/schemas';
import { formatDecimal, PRICE_DP } from '@hoko/schemas';

const MONTHS = [
  'JAN',
  'FEB',
  'MAR',
  'APR',
  'MAY',
  'JUN',
  'JUL',
  'AUG',
  'SEP',
  'OCT',
  'NOV',
  'DEC',
] as const;

export function okxDateToUnified(yymmdd: string): string {
  const yy = yymmdd.slice(0, 2);
  const mm = Number(yymmdd.slice(2, 4));
  const dd = yymmdd.slice(4, 6);
  const mon = MONTHS[mm - 1];
  if (!mon) throw new Error(`invalid okx date segment: ${yymmdd}`);
  return `${dd}${mon}${yy}`;
}

export function unifiedDateToOkx(ddmmmyy: string): string {
  const dd = ddmmmyy.slice(0, 2);
  const mon = ddmmmyy.slice(2, 5) as (typeof MONTHS)[number];
  const yy = ddmmmyy.slice(5, 7);
  const mm = MONTHS.indexOf(mon) + 1;
  if (mm === 0) throw new Error(`invalid unified date segment: ${ddmmmyy}`);
  return `${yy}${String(mm).padStart(2, '0')}${dd}`;
}

export function okxOptionInstIdToSymbol(instId: string): string {
  const [base, quote, date, strike, cp] = instId.split('-');
  if (!base || !quote || !date || !strike || !cp) {
    throw new Error(`invalid okx option instId: ${instId}`);
  }
  const head = quote.endsWith('_UM') ? `${base}_USD` : base;
  return `${head}-${okxDateToUnified(date)}-${strike}-${cp}`;
}

export function symbolToOkxOptionInstId(symbol: string): string {
  const [head, date, strike, cp] = symbol.split('-');
  if (!head || !date || !strike || !cp)
    throw new Error(`invalid option symbol: ${symbol}`);
  const [base, linear] = head.split('_');
  return `${base}-USD${linear ? '_UM' : ''}-${unifiedDateToOkx(date)}-${strike}-${cp}`;
}

export function refToOkxInstId(ref: InstrumentRef): string {
  switch (ref.marketType) {
    case 'option':
      return symbolToOkxOptionInstId(ref.symbol);
    case 'perp':
      return ref.symbol.replace(/-PERP$/, '-SWAP');
    case 'spot':
      return ref.symbol;
  }
}

export function perpIndexInstId(symbol: string): string {
  return symbol.replace(/-PERP$/, '');
}

export function okxInstIdToRef(
  instId: string,
  marketType: InstrumentRef['marketType'],
): InstrumentRef {
  const symbol =
    marketType === 'option'
      ? okxOptionInstIdToSymbol(instId)
      : marketType === 'perp'
        ? instId.replace(/-SWAP$/, '-PERP')
        : instId;
  return { exchange: 'okx', marketType, symbol };
}

export function underlyingToInstFamily(
  underlying: OptionUnderlying,
  settle: OptionSettle = 'coin',
): string {
  return settle === 'usd' ? `${underlying}-USD_UM` : `${underlying}-USD`;
}

interface OkxInstrumentRaw {
  instId: string;
  instFamily?: string;
  baseCcy?: string;
  quoteCcy?: string;
  settleCcy?: string;
  ctVal?: string;
  ctValCcy?: string;
  ctMult?: string;
  ctType?: string;
  lever?: string;
  expTime?: string;
  stk?: string;
  optType?: string;
  uly?: string;
  tickSz: string;
  lotSz: string;
  minSz: string;
  state: string;
  instCategory?: string;
}

const OKX_INSTRUMENT_STATE: Record<string, InstrumentMeta['status']> = {
  live: 'live',
  suspend: 'suspended',
  rebase: 'suspended',
  post_only: 'suspended',
  preopen: 'suspended',
  test: 'suspended',
  settling: 'suspended',
};

function mapState(state: string): InstrumentMeta['status'] {
  return OKX_INSTRUMENT_STATE[state] ?? 'delisted';
}

function mapAssetClass(instCategory: string | undefined) {
  switch (instCategory) {
    case '1':
      return 'crypto' as const;
    case '3':
      return 'equity' as const;
    case '4':
      return 'commodity' as const;
    case '5':
      return 'fx' as const;
    case '6':
      return 'bond' as const;
    default:
      return undefined;
  }
}

export interface OkxTickBandRaw {
  minPx: string;
  maxPx: string;
  tickSz: string;
}

const warnedTickBands = new Set<string>();

export function __resetTickBandWarnings(): void {
  warnedTickBands.clear();
}

function warnIfNotEquivalent(sorted: OkxTickBandRaw[]): void {
  const problems: string[] = [];
  const lowest = sorted[0];
  if (lowest && Number(lowest.minPx) > 0) {
    problems.push(`最低档不从 0 起: [${lowest.minPx}, ..)（已补下界到 0）`);
  }
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    const cur = sorted[i];
    if (!prev || !cur) continue;
    if (Number(cur.tickSz) < Number(prev.tickSz)) {
      problems.push(`tickSz 非单调: ${prev.tickSz} → ${cur.tickSz}`);
    }
    if (Number(prev.maxPx) !== Number(cur.minPx)) {
      problems.push(`区间不连续: [.., ${prev.maxPx}) 接 [${cur.minPx}, ..)`);
    }
  }
  if (!problems.length) return;
  const sig = JSON.stringify(sorted);
  if (warnedTickBands.has(sig)) return;
  warnedTickBands.add(sig);
  console.warn(
    `[okx:tickBands] 梯度表不满足「升序 + 单调变粗 + 区间首尾相接 + 最低档从 0 起」，` +
      `分档判定可能与交易所不一致：${problems.join('；')}｜表=${sig}`,
  );
}

export function tickBandsToSteps(
  bands: OkxTickBandRaw[] | undefined,
  baseTick: string,
): { abovePrice: string; tickSize: string }[] | undefined {
  if (!bands?.length) return undefined;
  const base = Number(baseTick);
  const sorted = [...bands].sort((a, b) => Number(a.minPx) - Number(b.minPx));
  warnIfNotEquivalent(sorted);
  const steps = sorted
    .map((b, i) => (i === 0 && Number(b.minPx) > 0 ? { ...b, minPx: '0' } : b))
    .filter((b) => Number(b.tickSz) > 0 && !(Number(b.tickSz) <= base))
    .map((b) => ({ abovePrice: b.minPx, tickSize: b.tickSz }));
  return steps.length ? steps : undefined;
}

export function okxInstFamily(instId: string): string {
  return instId.split('-').slice(0, 2).join('-');
}

export function mapOptionInstrument(
  raw: OkxInstrumentRaw,
  tickBands?: OkxTickBandRaw[],
): InstrumentMeta {
  const ref = okxInstIdToRef(raw.instId, 'option');
  const [base] = raw.instId.split('-');
  const multiplier = mulDecimal(raw.ctVal ?? '1', raw.ctMult ?? '1');
  const lotBase = mulDecimal(raw.lotSz, multiplier);
  const minBase = mulDecimal(raw.minSz, multiplier);
  const settle: OptionSettle = raw.ctType === 'linear' ? 'usd' : 'coin';
  const tickSizeSteps = tickBandsToSteps(tickBands, raw.tickSz);
  return {
    ref,
    rawSymbol: raw.instId,
    base: base ?? '',
    quote: 'USD',
    settle: raw.settleCcy ?? base ?? '',
    status: mapState(raw.state),
    assetClass: mapAssetClass(raw.instCategory),
    tickSize: raw.tickSz,
    ...(tickSizeSteps ? { tickSizeSteps } : {}),
    lotSize: lotBase,
    minTradeSize: minBase,
    contractMultiplier: multiplier,
    option: {
      underlying: (base ?? 'BTC') as OptionUnderlying,
      settle,
      strike: raw.stk ?? '0',
      expiryTs: Number(raw.expTime ?? 0),
      type: raw.optType === 'P' ? 'put' : 'call',
    },
  };
}

export function mapSwapInstrument(raw: OkxInstrumentRaw): InstrumentMeta {
  const ref = okxInstIdToRef(raw.instId, 'perp');
  const [base, quote] = raw.instId.split('-');
  const ctVal = raw.ctVal ?? '1';
  return {
    ref,
    rawSymbol: raw.instId,
    base: base ?? '',
    quote: quote ?? '',
    settle: raw.settleCcy ?? quote ?? '',
    status: mapState(raw.state),
    assetClass: mapAssetClass(raw.instCategory),
    tickSize: raw.tickSz,
    lotSize: mulDecimal(raw.lotSz, ctVal),
    minTradeSize: mulDecimal(raw.minSz, ctVal),
    contractMultiplier: ctVal,
    perp: {
      inverse: raw.ctType === 'inverse',
      maxLeverage: Number(raw.lever ?? 0),
    },
  };
}

interface OkxTickerRaw {
  instId: string;
  last: string;
  bidPx: string;
  askPx: string;
  vol24h: string;
  volCcy24h: string;
  open24h: string;
  high24h?: string;
  low24h?: string;
  ts: string;
}

export interface OkxTickerExtra {
  markPrice?: string;
  indexPrice?: string;
  indexTs?: string;
  openInterest?: string;
}

export function mapTicker(
  raw: OkxTickerRaw,
  ref: InstrumentRef,
  extra?: string | OkxTickerExtra,
): Ticker {
  const ext: OkxTickerExtra =
    typeof extra === 'string' ? { markPrice: extra } : (extra ?? {});
  const last = Number(raw.last);
  const open = Number(raw.open24h);
  const changePct = open > 0 ? (((last - open) / open) * 100).toFixed(2) : '0';
  return {
    ref,
    last: raw.last,
    ...(last > 0 ? { lastTradePrice: raw.last } : {}),
    bid: raw.bidPx || '0',
    ask: raw.askPx || '0',
    markPrice: ext.markPrice,
    ...(ext.indexPrice ? { indexPrice: ext.indexPrice } : {}),
    ...(ext.indexPrice && Number(ext.indexTs) > 0
      ? { indexTs: Number(ext.indexTs) }
      : {}),
    ...(raw.open24h ? { open24h: raw.open24h } : {}),
    ...(raw.high24h ? { high24h: raw.high24h } : {}),
    ...(raw.low24h ? { low24h: raw.low24h } : {}),
    volume24h: raw.volCcy24h || raw.vol24h || '0',
    ...(ext.openInterest ? { openInterest: ext.openInterest } : {}),
    change24hPct: changePct,
    ts: Number(raw.ts),
  };
}

interface OkxBooksRaw {
  asks: [string, string, string, string][];
  bids: [string, string, string, string][];
  ts: string;
}

export function mapOrderBook(
  raw: OkxBooksRaw,
  ref: InstrumentRef,
  ctVal: string,
): OrderBook {
  const level = ([px, sz]: [string, string, string, string]): [
    string,
    string,
  ] => [px, mulDecimal(sz, ctVal)];
  return {
    ref,
    bids: raw.bids.map(level),
    asks: raw.asks.map(level),
    ts: Number(raw.ts),
  };
}

interface OkxFundingRaw {
  instId: string;
  fundingRate: string;
  fundingTime: string;
  nextFundingTime?: string;
  settFundingRate?: string;
}

export function mapFundingRate(
  raw: OkxFundingRaw,
  ref: InstrumentRef,
): FundingRate {
  const cur = Number(raw.fundingTime);
  const next = Number(raw.nextFundingTime ?? 0);
  const intervalHours = next > cur ? Math.round((next - cur) / 3_600_000) : 8;
  return {
    ref,
    rate: raw.fundingRate,
    nextFundingTs: cur,
    intervalHours,
    ...(raw.settFundingRate ? { lastSettledRate: raw.settFundingRate } : {}),
  };
}

const OKX_BAR: Partial<Record<ChartInterval, string>> = {
  '1m': '1m',
  '3m': '3m',
  '5m': '5m',
  '15m': '15m',
  '30m': '30m',
  '1H': '1H',
  '2H': '2H',
  '4H': '4H',
  '6H': '6H',
  '12H': '12H',
  '1D': '1D',
  '2D': '2D',
  '3D': '3D',
  '1W': '1W',
  '1M': '1M',
  '3M': '3M',
};

export function candleIntervalToOkxBar(
  interval: ChartInterval,
): string | undefined {
  return OKX_BAR[interval];
}

export type OkxCandleRaw = string[];

export function mapOkxCandle(
  raw: OkxCandleRaw,
  marketType: MarketType = 'perp',
): Candle | null {
  const [ts, open, high, low, close, vol, volCcy] = raw;
  if (!ts || !open || !high || !low || !close) return null;
  const baseVolume = marketType === 'spot' ? (vol ?? volCcy) : (volCcy ?? vol);
  return {
    ts: Number(ts),
    open,
    high,
    low,
    close,
    volume: baseVolume ?? '0',
  };
}

export function mapOkxReferenceCandle(raw: OkxCandleRaw): Candle | null {
  const [ts, open, high, low, close] = raw;
  if (!ts || !open || !high || !low || !close) return null;
  return { ts: Number(ts), open, high, low, close, volume: '0' };
}

export function mulDecimal(a: string, b: string): string {
  const r = Number(a) * Number(b);
  if (!Number.isFinite(r)) return '0';
  const dp = (s: string) => {
    const i = s.indexOf('.');
    return /e/i.test(s) ? PRICE_DP : i < 0 ? 0 : s.length - i - 1;
  };
  return formatDecimal(r, Math.min(dp(a.trim()) + dp(b.trim()), 20));
}
