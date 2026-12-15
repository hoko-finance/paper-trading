import {
  type CandleInterval,
  candleIntervalMs,
  type MarketDataAssetClass,
  type MassiveCredentials,
} from '@hoko/schemas';
import {
  type BarsRequest,
  type Candle,
  type Fetch,
  getJson,
  MarketDataError,
  type MarketDataQuote,
  type MarketDataSymbol,
} from './types';
import { MASSIVE_BASE, massiveHeaders, massivePlanRefusal } from './verify';

const SPAN: Record<CandleInterval, { mult: number; span: string }> = {
  '1m': { mult: 1, span: 'minute' },
  '5m': { mult: 5, span: 'minute' },
  '15m': { mult: 15, span: 'minute' },
  '1H': { mult: 1, span: 'hour' },
  '4H': { mult: 4, span: 'hour' },
  '1D': { mult: 1, span: 'day' },
};

const FUTURES_RESOLUTION: Record<CandleInterval, string> = {
  '1m': '1min',
  '5m': '5min',
  '15m': '15min',
  '1H': '1hour',
  '4H': '4hour',
  '1D': '1day',
};

export function pageWindowMs(interval: CandleInterval, limit: number): number {
  return Math.max(limit * candleIntervalMs[interval] * 3, 7 * 86_400_000);
}

const MIC_PREFIX: Record<string, string> = {
  XNAS: 'NASDAQ',
  XNYS: 'NYSE',
  ARCX: 'AMEX',
  XASE: 'AMEX',
  BATS: 'CBOE',
  XCME: 'CME',
  XCBT: 'CBOT',
  XNYM: 'NYMEX',
  XCEC: 'COMEX',
};

export const FUTURES: readonly {
  root: string;
  name: string;
  venue: keyof typeof MIC_PREFIX;
}[] = [
  { root: 'ES', name: 'E-mini S&P 500', venue: 'XCME' },
  { root: 'NQ', name: 'E-mini Nasdaq-100', venue: 'XCME' },
  { root: 'YM', name: 'E-mini Dow', venue: 'XCBT' },
  { root: 'RTY', name: 'E-mini Russell 2000', venue: 'XCME' },
  { root: 'MES', name: 'Micro E-mini S&P 500', venue: 'XCME' },
  { root: 'MNQ', name: 'Micro E-mini Nasdaq-100', venue: 'XCME' },
  { root: 'CL', name: 'Crude Oil (WTI)', venue: 'XNYM' },
  { root: 'NG', name: 'Natural Gas', venue: 'XNYM' },
  { root: 'GC', name: 'Gold', venue: 'XCEC' },
  { root: 'SI', name: 'Silver', venue: 'XCEC' },
  { root: 'HG', name: 'Copper', venue: 'XCEC' },
  { root: 'ZB', name: 'U.S. Treasury Bond', venue: 'XCBT' },
  { root: 'ZN', name: '10-Year T-Note', venue: 'XCBT' },
  { root: 'ZF', name: '5-Year T-Note', venue: 'XCBT' },
  { root: 'ZC', name: 'Corn', venue: 'XCBT' },
  { root: 'ZS', name: 'Soybeans', venue: 'XCBT' },
  { root: 'ZW', name: 'Wheat', venue: 'XCBT' },
  { root: '6E', name: 'Euro FX', venue: 'XCME' },
  { root: '6J', name: 'Japanese Yen', venue: 'XCME' },
  { root: '6B', name: 'British Pound', venue: 'XCME' },
  { root: 'BTC', name: 'Bitcoin', venue: 'XCME' },
  { root: 'ETH', name: 'Ether', venue: 'XCME' },
];

export const INDICES: readonly { ticker: string; name: string }[] = [
  { ticker: 'SPX', name: 'S&P 500' },
  { ticker: 'NDX', name: 'Nasdaq-100' },
  { ticker: 'COMP', name: 'Nasdaq Composite' },
  { ticker: 'DJI', name: 'Dow Jones Industrial Average' },
  { ticker: 'RUT', name: 'Russell 2000' },
  { ticker: 'VIX', name: 'Cboe Volatility Index' },
];

const FX_MAJORS = [
  'EURUSD',
  'USDJPY',
  'GBPUSD',
  'AUDUSD',
  'USDCAD',
  'USDCHF',
  'NZDUSD',
  'EURJPY',
  'EURGBP',
  'GBPJPY',
  'XAUUSD',
  'XAGUSD',
];

export function massiveTicker(
  cls: MarketDataAssetClass,
  ticker: string,
): string {
  if (cls === 'forex') return `C:${ticker}`;
  if (cls === 'index') return `I:${ticker}`;
  return ticker;
}

interface TickerRow {
  ticker: string;
  name: string;
  primary_exchange?: string;
  type?: string;
}

interface Page<T> {
  results?: T[];
  next_url?: string;
}

export function massiveStaticSymbols(
  cls: 'futures' | 'index',
): MarketDataSymbol[] {
  if (cls === 'futures') {
    return FUTURES.map((f) => ({
      ticker: `${f.root}1!`,
      description: f.name,
      type: 'futures',
      prefix: MIC_PREFIX[f.venue],
    }));
  }
  return INDICES.map((i) => ({
    ticker: i.ticker,
    description: i.name,
    type: 'index',
  }));
}

const NEXT_URL_HOSTS: ReadonlySet<string> = new Set([
  'api.massive.com',
  'api.polygon.io',
]);

export function vendorNextUrl(next: string | undefined): string | undefined {
  if (!next) return undefined;
  try {
    const u = new URL(next);
    return u.protocol === 'https:' && NEXT_URL_HOSTS.has(u.hostname)
      ? u.href
      : undefined;
  } catch {
    return undefined;
  }
}

export async function massiveForexSymbols(
  creds: MassiveCredentials,
  opts: {
    beforePage?: () => Promise<void>;
    fetchImpl?: Fetch;
    maxPages?: number;
  } = {},
): Promise<MarketDataSymbol[]> {
  const { beforePage, fetchImpl = fetch, maxPages = 3 } = opts;
  const rows: TickerRow[] = [];
  let url: string | undefined =
    `${MASSIVE_BASE}/v3/reference/tickers?market=fx&active=true&limit=1000`;
  for (let i = 0; url && i < maxPages; i++) {
    await beforePage?.();
    const page: Page<TickerRow> = await getJson(
      fetchImpl,
      url,
      massiveHeaders(creds),
      massivePlanRefusal,
    );
    rows.push(...(page.results ?? []));
    url = vendorNextUrl(page.next_url);
  }
  const rank = (t: string) => {
    const i = FX_MAJORS.indexOf(t);
    return i === -1 ? FX_MAJORS.length : i;
  };
  return rows
    .map((r) => ({
      ticker: r.ticker.replace(/^C:/, ''),
      description: r.name,
      type: 'forex' as const,
    }))
    .sort(
      (a, b) =>
        rank(a.ticker) - rank(b.ticker) || a.ticker.localeCompare(b.ticker),
    );
}

export async function massiveSearchStocks(
  creds: MassiveCredentials,
  cls: 'stock' | 'etf',
  query: string,
  fetchImpl: Fetch = fetch,
): Promise<MarketDataSymbol[]> {
  const q = new URLSearchParams({
    market: 'stocks',
    active: 'true',
    search: query,
    type: cls === 'etf' ? 'ETF' : 'CS',
    limit: '50',
  });
  const page = await getJson<Page<TickerRow>>(
    fetchImpl,
    `${MASSIVE_BASE}/v3/reference/tickers?${q}`,
    massiveHeaders(creds),
    massivePlanRefusal,
  );
  return (page.results ?? []).map((r) => ({
    ticker: r.ticker,
    description: r.name,
    type: cls,
    ...(r.primary_exchange && MIC_PREFIX[r.primary_exchange]
      ? { prefix: MIC_PREFIX[r.primary_exchange] }
      : {}),
  }));
}

interface ContractRow {
  ticker: string;
  last_trade_date: string;
  type?: string;
  date?: string;
}

export async function massiveFrontContract(
  creds: MassiveCredentials,
  root: string,
  fetchImpl: Fetch = fetch,
  today = new Date().toISOString().slice(0, 10),
): Promise<string> {
  const q = new URLSearchParams({
    product_code: root,
    date: today,
    active: 'true',
    limit: '100',
  });
  const page = await getJson<Page<ContractRow>>(
    fetchImpl,
    `${MASSIVE_BASE}/futures/v1/contracts?${q}`,
    massiveHeaders(creds),
    massivePlanRefusal,
  );
  const front = (page.results ?? [])
    .filter(
      (c) => (c.type ?? 'single') === 'single' && c.last_trade_date >= today,
    )
    .sort((a, b) => a.last_trade_date.localeCompare(b.last_trade_date))[0];
  if (!front)
    throw new MarketDataError('not_found', `no front month for ${root}`);
  return front.ticker;
}

export function futuresRoot(ticker: string): string | null {
  const m = /^([A-Z0-9]{1,4})1!$/.exec(ticker);
  const root = m?.[1];
  return root && FUTURES.some((f) => f.root === root) ? root : null;
}

interface Agg {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v?: number;
}

const toCandle = (
  ts: number,
  a: { o: number; h: number; l: number; c: number; v?: number },
): Candle => ({
  ts,
  open: String(a.o),
  high: String(a.h),
  low: String(a.l),
  close: String(a.c),
  volume: String(a.v ?? 0),
});

export async function massiveBars(
  creds: MassiveCredentials,
  cls: Exclude<MarketDataAssetClass, 'futures'>,
  req: BarsRequest,
  fetchImpl: Fetch = fetch,
  now = Date.now(),
): Promise<Candle[]> {
  const to = req.before === undefined ? now : req.before - 1;
  const from = to - pageWindowMs(req.interval, req.limit);
  const { mult, span } = SPAN[req.interval];
  const q = new URLSearchParams({
    adjusted: 'true',
    sort: 'desc',
    limit: '50000',
  });
  const page = await getJson<{ results?: Agg[] }>(
    fetchImpl,
    `${MASSIVE_BASE}/v2/aggs/ticker/${encodeURIComponent(massiveTicker(cls, req.ticker))}/range/${mult}/${span}/${from}/${to}?${q}`,
    massiveHeaders(creds),
    massivePlanRefusal,
  );
  return (page.results ?? [])
    .filter((a) => req.before === undefined || a.t < req.before)
    .slice(0, req.limit)
    .map((a) => toCandle(a.t, a))
    .reverse();
}

interface FuturesAgg {
  window_start: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

export async function massiveFuturesBars(
  creds: MassiveCredentials,
  contract: string,
  req: BarsRequest,
  fetchImpl: Fetch = fetch,
): Promise<Candle[]> {
  const q = new URLSearchParams({
    resolution: FUTURES_RESOLUTION[req.interval],
    limit: String(Math.min(req.limit, 5000)),
    sort: 'window_start.desc',
  });
  if (req.before !== undefined) {
    q.set('window_start.lt', `${req.before}000000`);
  }
  const page = await getJson<{ results?: FuturesAgg[] }>(
    fetchImpl,
    `${MASSIVE_BASE}/futures/v1/aggs/${encodeURIComponent(contract)}?${q}`,
    massiveHeaders(creds),
    massivePlanRefusal,
  );
  return (page.results ?? [])
    .map((a) =>
      toCandle(Math.floor(a.window_start / 1e6), {
        o: a.open,
        h: a.high,
        l: a.low,
        c: a.close,
        v: a.volume,
      }),
    )
    .reverse();
}

export function quoteFromDaily(
  ticker: string,
  daily: readonly Candle[],
): MarketDataQuote | null {
  const last = daily.at(-1);
  if (!last) return null;
  return {
    ticker,
    price: last.close,
    prevClose: daily.at(-2)?.close ?? null,
    ts: last.ts,
  };
}
