import type { AlpacaCredentials, CandleInterval } from '@hoko/schemas';
import {
  type BarsRequest,
  type Candle,
  type Fetch,
  getJson,
  MarketDataError,
  type MarketDataQuote,
  type MarketDataSymbol,
} from './types';
import { ALPACA_DATA_BASE, alpacaHeaders } from './verify';

const ASSET_HOSTS = [
  'https://paper-api.alpaca.markets',
  'https://api.alpaca.markets',
] as const;

const HISTORY_START = '2015-12-01T00:00:00Z';

const RECENT_SIP_MS = 16 * 60_000;

const TIMEFRAME: Record<CandleInterval, string> = {
  '1m': '1Min',
  '5m': '5Min',
  '15m': '15Min',
  '1H': '1Hour',
  '4H': '4Hour',
  '1D': '1Day',
};

const PREFIX: Record<string, string> = {
  NASDAQ: 'NASDAQ',
  NYSE: 'NYSE',
  ARCA: 'AMEX',
  AMEX: 'AMEX',
  BATS: 'CBOE',
  TXSE: 'TXSE',
};

const FUND_WORD_RE = /\b(ETF|ETFs|ETN|ETNs|Fund)\b/i;
const ISSUER_RE =
  /\b(iShares|SPDR|ProShares|Direxion|Invesco|Vanguard|Schwab|WisdomTree|VanEck|Global X|First Trust|Franklin|JPMorgan|Dimensional|ARK|Roundhill|Defiance|YieldMax|GraniteShares|Grayscale|Bitwise|21Shares|Amplify|Pacer|Xtrackers|Avantis)\b/i;
const COMPANY_RE =
  /(Common Stock|Class [A-C]\b|\bInc\b|\bCorp\b|Corporation|\bLtd\b|\bplc\b|& Co\b|\bCompany\b|\bHoldings\b|\bGroup\b|\bN\.V\.|\bS\.A\.)/i;

export function looksLikeFund(name: string): boolean {
  if (FUND_WORD_RE.test(name)) return true;
  return ISSUER_RE.test(name) && !COMPANY_RE.test(name);
}

interface AlpacaAsset {
  symbol: string;
  name: string;
  exchange: string;
  status: string;
  tradable: boolean;
}

export async function alpacaSymbols(
  creds: AlpacaCredentials,
  fetchImpl: Fetch = fetch,
): Promise<MarketDataSymbol[]> {
  let last: unknown;
  for (const host of ASSET_HOSTS) {
    try {
      const rows = await getJson<AlpacaAsset[]>(
        fetchImpl,
        `${host}/v2/assets?status=active&asset_class=us_equity`,
        alpacaHeaders(creds),
      );
      return rows.flatMap((r) => {
        const prefix = PREFIX[r.exchange];
        if (!prefix || r.status !== 'active') return [];
        return [
          {
            ticker: r.symbol,
            description: r.name,
            type: looksLikeFund(r.name) ? ('etf' as const) : ('stock' as const),
            prefix,
          },
        ];
      });
    } catch (err) {
      if (
        err instanceof MarketDataError &&
        err.failure === 'credentials_invalid'
      ) {
        last = err;
        continue;
      }
      throw err;
    }
  }
  throw last;
}

interface AlpacaBar {
  t: string;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
}

export async function alpacaBars(
  creds: AlpacaCredentials,
  req: BarsRequest,
  fetchImpl: Fetch = fetch,
  now = Date.now(),
): Promise<Candle[]> {
  const q = new URLSearchParams({
    timeframe: TIMEFRAME[req.interval],
    start: HISTORY_START,
    limit: String(Math.min(req.limit, 10_000)),
    sort: 'desc',
    adjustment: 'split',
  });
  const sendEnd = req.before !== undefined && req.before <= now - RECENT_SIP_MS;
  if (sendEnd) q.set('end', new Date((req.before as number) - 1).toISOString());
  const body = await getJson<{ bars?: AlpacaBar[] | null }>(
    fetchImpl,
    `${ALPACA_DATA_BASE}/v2/stocks/${encodeURIComponent(req.ticker)}/bars?${q}`,
    alpacaHeaders(creds),
  );
  const bars = (body.bars ?? [])
    .map((b) => ({
      ts: Date.parse(b.t),
      open: String(b.o),
      high: String(b.h),
      low: String(b.l),
      close: String(b.c),
      volume: String(b.v),
    }))
    .filter((b) => req.before === undefined || b.ts < req.before);
  return bars.reverse();
}

interface AlpacaSnapshot {
  latestTrade?: { p: number; t: string };
  prevDailyBar?: { c: number };
  dailyBar?: { c: number; t: string };
}

export async function alpacaQuotes(
  creds: AlpacaCredentials,
  tickers: readonly string[],
  fetchImpl: Fetch = fetch,
): Promise<MarketDataQuote[]> {
  const q = new URLSearchParams({ symbols: tickers.join(','), feed: 'iex' });
  const body = await getJson<Record<string, AlpacaSnapshot | null>>(
    fetchImpl,
    `${ALPACA_DATA_BASE}/v2/stocks/snapshots?${q}`,
    alpacaHeaders(creds),
  );
  return tickers.flatMap((ticker) => {
    const s = body[ticker];
    const trade = s?.latestTrade;
    if (!trade) return [];
    return [
      {
        ticker,
        price: String(trade.p),
        prevClose: s.prevDailyBar ? String(s.prevDailyBar.c) : null,
        ts: Date.parse(trade.t),
      },
    ];
  });
}
