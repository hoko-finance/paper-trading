import {
  type CandleInterval,
  finestIntervalOf,
  type MarketDataAssetClass,
  type MarketDataProvider,
  resolveMarketDataSource,
  servesInterval,
} from '@hoko/schemas';
import { alpacaBars, alpacaQuotes, alpacaSymbols } from './alpaca';
import { cachedPerUser } from './cache';
import {
  loadMarketDataCredentials,
  readMarketDataSettings,
} from './credentials';
import {
  futuresRoot,
  massiveBars,
  massiveForexSymbols,
  massiveFrontContract,
  massiveFuturesBars,
  massiveSearchStocks,
  massiveStaticSymbols,
  quoteFromDaily,
} from './massive';
import { spendMassiveCall } from './quota';
import {
  type BarsRequest,
  type Candle,
  MarketDataError,
  type MarketDataQuote,
  type MarketDataSymbol,
} from './types';

const MIN = 60_000;
const HOUR = 60 * MIN;

const TTL = {
  alpacaList: 24 * HOUR,
  alpacaNewest: MIN,
  alpacaQuote: 15_000,
  massiveSearch: 24 * HOUR,
  massiveForexList: 7 * 24 * HOUR,
  massiveNewest: 10 * MIN,
  massiveQuote: 10 * MIN,
  frontContract: 6 * HOUR,
  history: HOUR,
} as const;

const MAX_SYMBOLS = 50;

const STOCK_LEADERS = [
  'AAPL',
  'NVDA',
  'MSFT',
  'TSLA',
  'AMZN',
  'GOOGL',
  'META',
  'AVGO',
  'AMD',
  'NFLX',
  'COIN',
  'MSTR',
  'PLTR',
];
const ETF_LEADERS = [
  'SPY',
  'QQQ',
  'VOO',
  'IVV',
  'VTI',
  'TQQQ',
  'SQQQ',
  'SOXL',
  'IWM',
  'GLD',
  'TLT',
  'IBIT',
  'ARKK',
];

export async function sourceFor(
  userId: string,
  cls: MarketDataAssetClass,
): Promise<MarketDataProvider> {
  const settings = await readMarketDataSettings(userId);
  const configured = new Set(
    settings.providers.filter((p) => p.configured).map((p) => p.provider),
  );
  const source = resolveMarketDataSource(cls, settings.routing, configured);
  if (!source) throw new MarketDataError('no_source', cls);
  return source;
}

async function keyOf<P extends MarketDataProvider>(userId: string, p: P) {
  const creds = await loadMarketDataCredentials(userId, p);
  if (!creds) throw new MarketDataError('no_source', p);
  return creds;
}

async function viaMassive<T>(userId: string, call: () => Promise<T>) {
  await spendMassiveCall(userId);
  return call();
}

export function rankSymbols(
  rows: readonly MarketDataSymbol[],
  query: string,
  leaders: readonly string[] = [],
): MarketDataSymbol[] {
  const q = query.trim().toUpperCase();
  if (!q) {
    const lead = leaders.flatMap((t) => rows.filter((r) => r.ticker === t));
    const rest = rows.filter((r) => !leaders.includes(r.ticker));
    return [...lead, ...rest].slice(0, MAX_SYMBOLS);
  }
  const score = (r: MarketDataSymbol) => {
    const t = r.ticker.toUpperCase();
    if (t === q) return 0;
    if (t.startsWith(q)) return 1;
    if (t.includes(q)) return 2;
    if (r.description.toUpperCase().includes(q)) return 3;
    return -1;
  };
  return rows
    .map((r, i) => ({ r, i, s: score(r) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => a.s - b.s || a.i - b.i)
    .slice(0, MAX_SYMBOLS)
    .map((x) => x.r);
}

export async function searchSymbols(
  userId: string,
  cls: MarketDataAssetClass,
  query: string,
): Promise<{
  source: MarketDataProvider;
  finest: CandleInterval;
  symbols: MarketDataSymbol[];
}> {
  const source = await sourceFor(userId, cls);
  const finest = finestIntervalOf(source, cls);
  if (!finest) throw new MarketDataError('no_source', `${source}/${cls}`);
  const symbols = await symbolsFrom(userId, source, cls, query.trim());
  return { source, finest, symbols };
}

async function symbolsFrom(
  userId: string,
  source: MarketDataProvider,
  cls: MarketDataAssetClass,
  q: string,
): Promise<MarketDataSymbol[]> {
  if (cls === 'futures' || cls === 'index') {
    return rankSymbols(massiveStaticSymbols(cls), q);
  }
  if (source === 'alpaca') {
    const all = await cachedPerUser(
      `${userId}:alpaca:list`,
      TTL.alpacaList,
      async () => alpacaSymbols(await keyOf(userId, 'alpaca')),
    );
    const rows = all.filter((r) => r.type === cls);
    const leaders = cls === 'etf' ? ETF_LEADERS : STOCK_LEADERS;
    return rankSymbols(rows, q, leaders);
  }
  if (cls === 'forex') {
    const all = await cachedPerUser(
      `${userId}:massive:fx`,
      TTL.massiveForexList,
      async () =>
        massiveForexSymbols(await keyOf(userId, 'massive'), {
          beforePage: () => spendMassiveCall(userId),
        }),
    );
    return rankSymbols(all, q);
  }
  if (!q) return [];
  const rows = await cachedPerUser(
    `${userId}:massive:search:${cls}:${q.toUpperCase()}`,
    TTL.massiveSearch,
    async () => {
      const creds = await keyOf(userId, 'massive');
      return viaMassive(userId, () =>
        massiveSearchStocks(creds, cls as 'stock' | 'etf', q),
      );
    },
  );
  return rankSymbols(rows, q);
}

export async function bars(
  userId: string,
  cls: MarketDataAssetClass,
  req: BarsRequest,
): Promise<Candle[]> {
  const source = await sourceFor(userId, cls);
  if (!servesInterval(source, cls, req.interval)) {
    throw new MarketDataError('interval_not_served', req.interval);
  }
  const page = req.before === undefined ? 'new' : String(req.before);
  const key = `${userId}:${source}:bars:${cls}:${req.ticker}:${req.interval}:${req.limit}:${page}`;

  if (source === 'alpaca') {
    return cachedPerUser(
      key,
      req.before === undefined ? TTL.alpacaNewest : TTL.history,
      async () => alpacaBars(await keyOf(userId, 'alpaca'), req),
    );
  }
  const ttl = req.before === undefined ? TTL.massiveNewest : TTL.history;
  if (cls === 'futures') {
    const root = futuresRoot(req.ticker);
    if (!root) throw new MarketDataError('not_found', req.ticker);
    const contract = await cachedPerUser(
      `${userId}:massive:front:${root}`,
      TTL.frontContract,
      async () => {
        const creds = await keyOf(userId, 'massive');
        return viaMassive(userId, () => massiveFrontContract(creds, root));
      },
    );
    return cachedPerUser(key, ttl, async () => {
      const creds = await keyOf(userId, 'massive');
      return viaMassive(userId, () => massiveFuturesBars(creds, contract, req));
    });
  }
  return cachedPerUser(key, ttl, async () => {
    const creds = await keyOf(userId, 'massive');
    return viaMassive(userId, () => massiveBars(creds, cls, req));
  });
}

export async function quote(
  userId: string,
  cls: MarketDataAssetClass,
  ticker: string,
): Promise<MarketDataQuote | null> {
  const source = await sourceFor(userId, cls);
  if (source === 'alpaca') {
    const [q] = await cachedPerUser(
      `${userId}:alpaca:quote:${ticker}`,
      TTL.alpacaQuote,
      async () => alpacaQuotes(await keyOf(userId, 'alpaca'), [ticker]),
    );
    return q ?? null;
  }
  const daily = await cachedPerUser(
    `${userId}:massive:quote:${cls}:${ticker}`,
    TTL.massiveQuote,
    () => bars(userId, cls, { ticker, interval: '1D', limit: 2 }),
  );
  return quoteFromDaily(ticker, daily);
}
