import {
  NYSE_SESSION,
  rthSessions,
  type TradFiSession,
} from '@hoko/market-hours';
import {
  type Candle,
  type CandleInterval,
  candleIntervalMs,
  MARKET_DATA_ASSET_CLASSES,
  MARKET_DATA_FINEST,
  type MarketDataAssetClass,
} from '@hoko/schemas';

export const DATA_VENUE_OF = {
  stock: 'md_stock',
  etf: 'md_etf',
  forex: 'md_forex',
  futures: 'md_futures',
  index: 'md_index',
} as const satisfies Record<MarketDataAssetClass, string>;

export type DataVenue = (typeof DATA_VENUE_OF)[MarketDataAssetClass];

export const DATA_VENUES: readonly DataVenue[] = MARKET_DATA_ASSET_CLASSES.map(
  (c) => DATA_VENUE_OF[c],
);

const CLASS_OF = new Map<string, MarketDataAssetClass>(
  MARKET_DATA_ASSET_CLASSES.map((c) => [DATA_VENUE_OF[c], c]),
);

export function isDataVenue(v: string): v is DataVenue {
  return CLASS_OF.has(v);
}

export function classOfDataVenue(v: DataVenue): MarketDataAssetClass {
  return CLASS_OF.get(v) as MarketDataAssetClass;
}

const FUTURES_TICK: Record<string, string> = {
  ES: '0.25',
  MES: '0.25',
  NQ: '0.25',
  MNQ: '0.25',
  YM: '1',
  RTY: '0.1',
  CL: '0.01',
  NG: '0.001',
  GC: '0.1',
  SI: '0.005',
  HG: '0.0005',
  ZB: '0.03125',
  ZN: '0.015625',
  ZF: '0.0078125',
  ZC: '0.25',
  ZS: '0.25',
  ZW: '0.25',
  '6E': '0.00005',
  '6J': '0.0000005',
  '6B': '0.0001',
  BTC: '5',
  ETH: '0.5',
};

export function dataVenueTick(v: DataVenue, ticker: string): string {
  const cls = classOfDataVenue(v);
  if (cls === 'forex') return /JPY$/.test(ticker) ? '0.001' : '0.00001';
  if (cls === 'futures') {
    const root = /^([A-Z0-9]+)1!$/.exec(ticker)?.[1];
    return (root && FUTURES_TICK[root]) ?? '0.01';
  }
  return '0.01';
}

export function dataVenuePollMs(v: DataVenue): number {
  const cls = classOfDataVenue(v);
  return cls === 'stock' || cls === 'etf' ? 60_000 : 5 * 60_000;
}

export function dataVenueServes(
  v: DataVenue,
  interval: CandleInterval,
): boolean {
  const cls = classOfDataVenue(v);
  const finest = Object.values(MARKET_DATA_FINEST)
    .map((byClass) => byClass[cls])
    .filter((f): f is CandleInterval => f !== undefined);
  if (finest.length === 0) return false;
  const coarsest = Math.max(...finest.map((f) => candleIntervalMs[f]));
  return candleIntervalMs[interval] >= coarsest;
}

export const MARKET_DATA_MAX_BARS = 1000;

export function dataVenueSession(v: DataVenue): TradFiSession | null {
  const cls = classOfDataVenue(v);
  return cls === 'stock' || cls === 'etf' ? NYSE_SESSION : null;
}

const DAY_MS = 86_400_000;

export function dailyAtSessionOpen(
  bars: readonly Candle[],
  spec: TradFiSession,
): Candle[] {
  const first = bars[0];
  const last = bars.at(-1);
  if (!first || !last) return [];
  const opens = new Map<number, number>();
  for (const s of rthSessions(
    spec,
    first.ts - 2 * DAY_MS,
    last.ts + 3 * DAY_MS,
  )) {
    const open = s.spans[0]?.[0];
    if (open !== undefined) opens.set(s.day, open);
  }
  const out: Candle[] = [];
  for (const b of bars) {
    const open = opens.get(Math.floor((b.ts + DAY_MS / 2) / DAY_MS));
    if (open === undefined) continue;
    const prev = out.at(-1);
    if (prev && prev.ts === open) out.pop();
    out.push({ ...b, ts: open });
  }
  return out;
}

export type { Candle };
