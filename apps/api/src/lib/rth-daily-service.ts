import { schema } from '@hoko/db';
import { marketEnvFor } from '@hoko/exchange-adapters';
import type { TradFiSession } from '@hoko/market-hours';
import type { CandlePriceType, ExchangeId } from '@hoko/schemas';
import { and, eq, gte, lte, sql } from 'drizzle-orm';
import { db } from './db';
import { lockRenewer, withRequiredLock } from './lock';
import {
  cached,
  candlesCacheKey,
  candlesCacheTtlMs,
  fetchPerpCandles,
  getPublicClient,
} from './market';
import {
  backfillRthDaily,
  createRthBackfiller,
  type RthDailyRead,
  type RthDailyStore,
  type RthPageFetcher,
  type RthSeriesKey,
  readRthDaily,
  rthPageGapMs,
  type StoredRthDay,
} from './rth-daily';

const t = schema.rthDailyBars;
const series = schema.rthDailySeries;

const seriesRowOf = (k: RthSeriesKey) =>
  and(
    eq(series.exchange, k.exchange),
    eq(series.env, k.env),
    eq(series.symbol, k.symbol),
    eq(series.priceType, k.priceType),
    eq(series.specId, k.specId),
  );

const seriesWhere = (k: RthSeriesKey) =>
  and(
    eq(t.exchange, k.exchange),
    eq(t.env, k.env),
    eq(t.symbol, k.symbol),
    eq(t.priceType, k.priceType),
    eq(t.specId, k.specId),
  );

export const pgRthDailyStore: RthDailyStore = {
  async days(k, from, to) {
    const rows = await db
      .select()
      .from(t)
      .where(and(seriesWhere(k), gte(t.day, from), lte(t.day, to)));
    return rows.map(
      (r): StoredRthDay => ({
        day: r.day,
        openTime: r.openTime.getTime(),
        open: r.open,
        high: r.high,
        low: r.low,
        close: r.close,
        volume: r.volume,
        empty: r.empty,
        spans: r.spans,
        version: r.version,
      }),
    );
  },
  async signatures(k) {
    const rows = await db
      .select({ day: t.day, spans: t.spans, version: t.version })
      .from(t)
      .where(seriesWhere(k));
    return new Map(
      rows.map((r) => [r.day, { spans: r.spans, version: r.version }]),
    );
  },
  async upsert(k, days) {
    if (days.length === 0) return;
    await db
      .insert(t)
      .values(
        days.map((d) => ({
          ...k,
          day: d.day,
          openTime: new Date(d.openTime),
          open: d.open,
          high: d.high,
          low: d.low,
          close: d.close,
          volume: d.volume,
          empty: d.empty,
          spans: d.spans,
          version: d.version,
        })),
      )
      .onConflictDoUpdate({
        target: [t.exchange, t.env, t.symbol, t.priceType, t.specId, t.day],
        set: {
          openTime: sql`excluded.open_time`,
          open: sql`excluded.open`,
          high: sql`excluded.high`,
          low: sql`excluded.low`,
          close: sql`excluded.close`,
          volume: sql`excluded.volume`,
          empty: sql`excluded.empty`,
          spans: sql`excluded.spans`,
          version: sql`excluded.version`,
          updatedAt: sql`now()`,
        },
      });
  },
  async genesis(k) {
    const [row] = await db
      .select({ genesisAt: series.genesisAt })
      .from(series)
      .where(seriesRowOf(k));
    return row?.genesisAt ? row.genesisAt.getTime() : null;
  },
  async setGenesis(k, at) {
    await db
      .insert(series)
      .values({ ...k, genesisAt: new Date(at) })
      .onConflictDoUpdate({
        target: [
          series.exchange,
          series.env,
          series.symbol,
          series.priceType,
          series.specId,
        ],
        set: { genesisAt: new Date(at), updatedAt: sql`now()` },
      });
  },
  async clearGenesis(k) {
    await db
      .update(series)
      .set({ genesisAt: null, updatedAt: sql`now()` })
      .where(seriesRowOf(k));
  },
};

const PAGE_ROWS = 100;

function pageFetcher(
  exchange: ExchangeId,
  simulated: boolean,
  symbol: string,
  priceType: CandlePriceType,
  opts: { cacheHistory: boolean },
): RthPageFetcher {
  const fetch = (before: number | undefined) =>
    fetchPerpCandles(
      getPublicClient(exchange, { simulated }),
      { exchange, symbol },
      '15m',
      PAGE_ROWS,
      before,
      priceType,
    );
  return (before) => {
    if (before !== undefined && !opts.cacheHistory) return fetch(before);
    return cached(
      candlesCacheKey({
        exchange,
        simulated,
        symbol,
        interval: '15m',
        count: PAGE_ROWS,
        before,
        priceType,
      }),
      candlesCacheTtlMs('15m', before, Date.now()),
      () => fetch(before),
    );
  };
}

const LOCK_TTL_MS = 60_000;

const MAX_PAGES = 300;

const backfiller = createRthBackfiller({
  lock: async (key, fn) => {
    const out = await withRequiredLock(key, LOCK_TTL_MS, (token) => {
      const renew = lockRenewer([[key, token]], LOCK_TTL_MS);
      return fn(() => renew());
    });
    return out.acquired ? { acquired: true, value: out.value } : out;
  },
  run: (key, spec, renew) =>
    backfillRthDaily(
      key,
      spec,
      {
        store: pgRthDailyStore,
        fetchPage: pageFetcher(
          key.exchange as ExchangeId,
          key.env === 'demo',
          key.symbol,
          key.priceType,
          { cacheHistory: false },
        ),
        now: Date.now,
        sleep: (ms) => Bun.sleep(ms),
        log: (m) => console.info(m),
        renew,
      },
      {
        pageGapMs: rthPageGapMs(key.exchange),
        maxPages: MAX_PAGES,
        tries: 3,
        retryBaseMs: 1_000,
      },
    ),
  now: Date.now,
  log: (m) => console.info(m),
});

export async function rthDailyBars(args: {
  exchange: ExchangeId;
  simulated: boolean;
  symbol: string;
  priceType: CandlePriceType;
  spec: TradFiSession;
  before: number | undefined;
  limit: number;
}): Promise<RthDailyRead> {
  const key: RthSeriesKey = {
    exchange: args.exchange,
    env: marketEnvFor(args.exchange, args.simulated),
    symbol: args.symbol,
    priceType: args.priceType,
    specId: args.spec.id,
  };
  const out = await readRthDaily(
    key,
    args.spec,
    { before: args.before, limit: args.limit },
    {
      store: pgRthDailyStore,
      fetchPage: pageFetcher(
        args.exchange,
        args.simulated,
        args.symbol,
        args.priceType,
        { cacheHistory: true },
      ),
      now: Date.now,
    },
  );
  if (out.backfilling) void backfiller.ensure(key, args.spec);
  return out;
}
