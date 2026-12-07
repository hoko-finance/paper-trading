import type { ConnectionStatus, Subscription } from '@hoko/exchange-adapters';
import {
  type Candle,
  type CandleInterval,
  candleInterval,
  type ExchangeId,
  type InstrumentRef,
  isOptionListed,
  type MarketType,
  type OptionUnderlying,
  perpSymbol,
} from '@hoko/schemas';
import { getPublicClient, type MarketEnv } from '../lib/clients';
import { incr } from '../lib/metrics';
import { publisher, redis } from '../lib/redis';
import { errMsg, sleep } from '../lib/util';
import { reconnectDelayMs } from './price-bus';

const CORE_TICKERS: { exchange: ExchangeId; symbols: string[] }[] = [
  {
    exchange: 'okx',
    symbols: ['BTC-USDT-PERP', 'ETH-USDT-PERP', 'SOL-USDT-PERP'],
  },
];

const STATUS_EXCHANGES: ExchangeId[] = ['okx', 'deribit', 'bitget'];

const CANDLE_STATUS_EXCHANGES: ExchangeId[] = ['okx'];

export function candleStatusAlerter(
  label: string,
): (status: ConnectionStatus) => void {
  let downSince: number | undefined;
  return (status) => {
    if (status.state === 'disconnected') {
      if (downSince !== undefined) return;
      downSince = status.since;
      incr('market_data', 'candle_ws_disconnect');
      console.error(
        `[ALERT][publisher] ${label} candle ws disconnected since=${new Date(status.since).toISOString()}：K 线推送已停，前端退回 REST 轮询（不熔断下单）`,
      );
      return;
    }
    if (status.state === 'connected' && downSince !== undefined) {
      console.warn(
        `[publisher] ${label} candle ws recovered after ${Math.round((status.since - downSince) / 1000)}s`,
      );
      downSince = undefined;
    }
  };
}

const DEMAND_EXCHANGES = new Set<ExchangeId>(['okx', 'deribit', 'bitget']);

const STATUS_KEY_TTL_S = 30;
const STATUS_REFRESH_MS = 10_000;

export const DEMAND_KEY_PREFIX = 'md:demand:';
const DEMAND_SWEEP_MS = 5_000;
const DYNAMIC_FEED_BUDGET: Record<MarketEnv, number> = { live: 200, demo: 40 };
const BOOK_DEPTH: Partial<Record<ExchangeId, number>> = { bitget: 10 };
const DEFAULT_BOOK_DEPTH = 5;

function bookDepthFor(exchange: ExchangeId): number {
  return BOOK_DEPTH[exchange] ?? DEFAULT_BOOK_DEPTH;
}

const SYMBOL_RE = /^[A-Za-z0-9._-]{1,64}$/;

export function parseDemand(key: string):
  | { kind: 'ticker' | 'book'; env: MarketEnv; ref: InstrumentRef }
  | {
      kind: 'candle';
      env: MarketEnv;
      ref: InstrumentRef;
      interval: CandleInterval;
    }
  | {
      kind: 'option';
      env: MarketEnv;
      exchange: ExchangeId;
      underlying: OptionUnderlying;
      expiryTs: number;
    }
  | null {
  const [kind, exchange, env, ...rest] = key.split(':');
  if (!DEMAND_EXCHANGES.has(exchange as ExchangeId)) return null;
  if (env !== 'live' && env !== 'demo') return null;
  const ex = exchange as ExchangeId;

  if (kind === 'option') {
    const [underlying, expiryRaw] = rest;
    const expiryTs = Number(expiryRaw);
    if (
      !underlying ||
      !isOptionListed(ex, underlying) ||
      !Number.isSafeInteger(expiryTs) ||
      expiryTs <= 0
    ) {
      return null;
    }
    return { kind, env, exchange: ex, underlying, expiryTs };
  }

  if (kind === 'candle') {
    const ivRaw = rest.pop();
    const iv = candleInterval.safeParse(ivRaw);
    const symbol = rest.join(':');
    if (!iv.success || !perpSymbol.safeParse(symbol).success) return null;
    return {
      kind,
      env,
      ref: { exchange: ex, marketType: 'perp', symbol },
      interval: iv.data,
    };
  }

  if (kind === 'ticker' || kind === 'book') {
    const symbol = rest.join(':');
    if (!SYMBOL_RE.test(symbol)) return null;
    const marketType: MarketType = /-([CP])$/.test(symbol)
      ? 'option'
      : symbol.endsWith('-PERP')
        ? 'perp'
        : 'spot';
    if (marketType === 'perp' && !perpSymbol.safeParse(symbol).success) {
      return null;
    }
    return { kind, env, ref: { exchange: ex, marketType, symbol } };
  }
  return null;
}

const NOOP_FEED = (): void => {};

export interface DynamicFeed {
  stop: () => void;
  bucket: string | null;
  startedAt: number;
}

export function parseDemandWeight(raw: string | null | undefined): number {
  const n = Number(raw);
  return Number.isSafeInteger(n) && n > 0 ? n : 1;
}

export function demandBucket(key: string): string | null {
  const d = parseDemand(key);
  if (!d) return null;
  return `${d.kind === 'option' ? d.exchange : d.ref.exchange}:${d.env}`;
}

function bucketBudget(bucket: string): number {
  return DYNAMIC_FEED_BUDGET[bucket.endsWith(':demo') ? 'demo' : 'live'];
}

const MIN_FEED_AGE_MS = 5 * 60_000;
const OVER_BUDGET_WARN_MS = 60_000;
const MAX_EVICTIONS_PER_HOUR = 60;
const EVICTION_WINDOW_MS = 60 * 60_000;

export interface FeedEviction {
  bucket: string;
  evicted: string;
  evictedWeight: number;
  evictedAgeMs: number;
  by: string;
  byWeight: number;
}

export interface AdmitOptions {
  weightOf?: (key: string) => number;
  now?: number;
  evictions?: Map<string, number[]>;
}

export function admitDemand(
  demanded: Iterable<string>,
  feeds: Map<string, DynamicFeed>,
  skip: ReadonlySet<string>,
  start: (key: string) => () => void,
  opts: AdmitOptions = {},
): {
  used: Map<string, number>;
  over: Map<string, number>;
  evicted: FeedEviction[];
} {
  const weightOf = opts.weightOf ?? (() => 1);
  const now = opts.now ?? Date.now();
  const used = new Map<string, number>();
  for (const { bucket } of feeds.values()) {
    if (bucket) used.set(bucket, (used.get(bucket) ?? 0) + 1);
  }
  const fresh = [...demanded]
    .filter((key) => !feeds.has(key) && !skip.has(key))
    .map((key) => ({ key, weight: weightOf(key) }))
    .sort((a, b) => b.weight - a.weight);
  const over = new Map<string, number>();
  const evicted: FeedEviction[] = [];
  for (const { key, weight } of fresh) {
    const bucket = demandBucket(key);
    let victim: { key: string; weight: number } | undefined;
    if (bucket && (used.get(bucket) ?? 0) >= bucketBudget(bucket)) {
      victim = opts.evictions
        ? pickVictim(feeds, bucket, weight, weightOf, now, opts.evictions)
        : undefined;
      if (!victim) {
        over.set(bucket, (over.get(bucket) ?? 0) + 1);
        continue;
      }
    }
    let stop: () => void;
    try {
      stop = start(key);
    } catch (e) {
      console.error(
        `[ALERT][publisher] dynamic feed failed to start ${key}: ${errMsg(e)}`,
      );
      stop = NOOP_FEED;
    }
    const counted = stop === NOOP_FEED ? null : bucket;
    feeds.set(key, { stop, bucket: counted, startedAt: now });
    if (!counted) continue;
    if (victim) {
      const gone = feeds.get(victim.key);
      feeds.delete(victim.key);
      try {
        gone?.stop();
      } catch {}
      opts.evictions?.get(counted)?.push(now);
      evicted.push({
        bucket: counted,
        evicted: victim.key,
        evictedWeight: victim.weight,
        evictedAgeMs: now - (gone?.startedAt ?? now),
        by: key,
        byWeight: weight,
      });
    } else {
      used.set(counted, (used.get(counted) ?? 0) + 1);
    }
  }
  return { used, over, evicted };
}

function pickVictim(
  feeds: ReadonlyMap<string, DynamicFeed>,
  bucket: string,
  weight: number,
  weightOf: (key: string) => number,
  now: number,
  evictions: Map<string, number[]>,
): { key: string; weight: number } | undefined {
  const recent = (evictions.get(bucket) ?? []).filter(
    (t) => now - t < EVICTION_WINDOW_MS,
  );
  evictions.set(bucket, recent);
  if (recent.length >= MAX_EVICTIONS_PER_HOUR) return undefined;
  let best: { key: string; weight: number; startedAt: number } | undefined;
  for (const [key, feed] of feeds) {
    if (feed.bucket !== bucket) continue;
    if (now - feed.startedAt < MIN_FEED_AGE_MS) continue;
    const w = weightOf(key);
    if (w >= weight) continue;
    if (
      !best ||
      w < best.weight ||
      (w === best.weight && feed.startedAt < best.startedAt)
    ) {
      best = { key, weight: w, startedAt: feed.startedAt };
    }
  }
  return best;
}

function emptySubscription<T>(): Subscription<T> {
  return {
    [Symbol.asyncIterator](): AsyncIterator<T> {
      return {
        next: () => Promise.resolve({ done: true, value: undefined }),
      };
    },
    unsubscribe() {},
  };
}

export class MarketDataPublisher {
  private stops: (() => void)[] = [];
  private statusTimer?: ReturnType<typeof setInterval>;
  private demandTimer?: ReturnType<typeof setInterval>;
  private sweeping = false;
  private lastStatus = new Map<ExchangeId, ConnectionStatus>();
  private optionFeeds = new Map<string, { stop: () => void; refs: number }>();
  private dynamicFeeds = new Map<string, DynamicFeed>();
  private evictions = new Map<string, number[]>();
  private overBudgetLogged = new Map<string, { line: string; at: number }>();
  private staticChannels = new Set<string>();

  async start(): Promise<void> {
    await redis.connect().catch(() => {});
    await publisher.connect().catch(() => {});

    for (const { exchange, symbols } of CORE_TICKERS) {
      for (const symbol of symbols) {
        const ref: InstrumentRef = { exchange, marketType: 'perp', symbol };
        this.stops.push(
          this.pump(
            () => getPublicClient(exchange, 'live').watchTickers([ref]),
            `md:ticker:${exchange}:live:${symbol}`,
          ),
        );
        this.staticChannels.add(`ticker:${exchange}:live:${symbol}`);
      }
    }

    for (const exchange of STATUS_EXCHANGES) {
      this.stops.push(
        this.resilientPump(
          () => getPublicClient(exchange, 'live').watchStatus(),
          `status:${exchange}`,
          (status) => {
            this.lastStatus.set(exchange, status);
            return this.writeStatus(exchange, status);
          },
          () => {
            this.lastStatus.delete(exchange);
          },
        ),
      );
    }
    for (const exchange of CANDLE_STATUS_EXCHANGES) {
      for (const env of ['live', 'demo'] as const) {
        const label = `${exchange}:${env}`;
        const onStatus = candleStatusAlerter(label);
        this.stops.push(
          this.resilientPump(
            () => {
              const sub = getPublicClient(exchange, env).watchCandleStatus?.();
              if (!sub) throw new Error(`${exchange} has no watchCandleStatus`);
              return sub;
            },
            `candle-status:${label}`,
            onStatus,
          ),
        );
      }
    }

    this.statusTimer = setInterval(() => {
      for (const [exchange, status] of this.lastStatus) {
        void this.writeStatus(exchange, status);
      }
    }, STATUS_REFRESH_MS);

    this.demandTimer = setInterval(() => {
      void this.sweepDemand();
    }, DEMAND_SWEEP_MS);
    void this.sweepDemand();

    console.log('[publisher] started');
  }

  private async writeStatus(
    exchange: ExchangeId,
    status: ConnectionStatus,
  ): Promise<void> {
    try {
      await redis.set(
        `engine:market-status:${exchange}`,
        JSON.stringify({ state: status.state, since: status.since }),
        'EX',
        STATUS_KEY_TTL_S,
      );
      if (status.state !== 'connected') {
        console.warn(
          `[publisher] ${exchange} market ws ${status.state} since=${new Date(status.since).toISOString()}`,
        );
      }
    } catch (e) {
      console.warn(`[publisher] status write failed: ${errMsg(e)}`);
    }
  }

  private async sweepDemand(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const demanded = new Map<string, number>();
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(
          cursor,
          'MATCH',
          `${DEMAND_KEY_PREFIX}*`,
          'COUNT',
          100,
        );
        cursor = next;
        const dynamicKeys = keys.filter(
          (key) =>
            !this.staticChannels.has(key.slice(DEMAND_KEY_PREFIX.length)),
        );
        if (dynamicKeys.length === 0) continue;
        const values = await redis.mget(...dynamicKeys);
        dynamicKeys.forEach((key, i) => {
          demanded.set(
            key.slice(DEMAND_KEY_PREFIX.length),
            parseDemandWeight(values[i]),
          );
        });
      } while (cursor !== '0');

      for (const [key, feed] of this.dynamicFeeds) {
        if (!demanded.has(key)) {
          feed.stop();
          this.dynamicFeeds.delete(key);
        }
      }
      const { used, over, evicted } = admitDemand(
        demanded.keys(),
        this.dynamicFeeds,
        this.staticChannels,
        (key) => this.startDynamicFeed(key),
        {
          weightOf: (key) => demanded.get(key) ?? 1,
          evictions: this.evictions,
        },
      );
      for (const e of evicted) {
        incr('market_data', `dynamic_feed_evicted:${e.bucket}`);
        console.warn(
          `[publisher] dynamic feed evicted ${e.evicted} (watchers=${e.evictedWeight}, age=${Math.round(e.evictedAgeMs / 1000)}s) for ${e.by} (watchers=${e.byWeight})`,
        );
      }
      for (const [bucket, n] of over) {
        incr('market_data', `dynamic_feed_over_budget:${bucket}`, n);
        this.warnOverBudget(bucket, used.get(bucket) ?? 0, n);
      }
      for (const bucket of this.overBudgetLogged.keys()) {
        if (!over.has(bucket)) {
          this.overBudgetLogged.delete(bucket);
          console.warn(`[publisher] dynamic feed budget released ${bucket}`);
        }
      }
    } catch (e) {
      console.warn(`[publisher] demand sweep failed: ${errMsg(e)}`);
    } finally {
      this.sweeping = false;
    }
  }

  private startDynamicFeed(key: string): () => void {
    const demand = parseDemand(key);
    if (!demand) {
      console.warn(`[publisher] unknown demand key ignored: ${key}`);
      return NOOP_FEED;
    }
    if (demand.kind === 'option') {
      return this.ensureOptionQuotes(
        demand.exchange,
        demand.underlying,
        demand.expiryTs,
        demand.env,
      );
    }
    if (demand.kind === 'candle') {
      const { ref, env, interval } = demand;
      const client = getPublicClient(ref.exchange, env);
      if (!client.watchCandles) return NOOP_FEED;
      return this.pump(() => {
        const sub = getPublicClient(ref.exchange, env).watchCandles?.(
          ref,
          interval,
        );
        return sub ?? emptySubscription<Candle>();
      }, `md:candle:${ref.exchange}:${env}:${ref.symbol}:${interval}`);
    }
    const { ref, env } = demand;
    return demand.kind === 'ticker'
      ? this.pump(
          () => getPublicClient(ref.exchange, env).watchTickers([ref]),
          `md:ticker:${ref.exchange}:${env}:${ref.symbol}`,
        )
      : this.pump(
          () =>
            getPublicClient(ref.exchange, env).watchOrderBook(
              ref,
              bookDepthFor(ref.exchange),
            ),
          `md:book:${ref.exchange}:${env}:${ref.symbol}`,
        );
  }

  ensureOptionQuotes(
    exchange: ExchangeId,
    underlying: OptionUnderlying,
    expiryTs: number,
    env: MarketEnv = 'live',
  ): () => void {
    const key = `${exchange}:${env}:${underlying}:${expiryTs}`;
    let feed = this.optionFeeds.get(key);
    if (!feed) {
      const stop = this.pump(
        () =>
          getPublicClient(exchange, env).watchOptionQuotes(
            underlying,
            expiryTs,
          ),
        `md:option:${exchange}:${env}:${underlying}:${expiryTs}`,
      );
      feed = { stop, refs: 0 };
      this.optionFeeds.set(key, feed);
    }
    feed.refs += 1;
    return () => {
      const current = this.optionFeeds.get(key);
      if (!current) return;
      current.refs -= 1;
      if (current.refs <= 0) {
        current.stop();
        this.optionFeeds.delete(key);
      }
    };
  }

  private pump<T>(create: () => Subscription<T>, channel: string): () => void {
    return this.resilientPump(create, channel, async (value) => {
      incr('market_data', 'market_message_published');
      await publisher
        .publish(channel, JSON.stringify(value))
        .catch((e: unknown) => {
          console.warn(`[publisher] publish failed ${channel}: ${errMsg(e)}`);
        });
    });
  }

  private warnOverBudget(bucket: string, used: number, rejected: number): void {
    const line = `${used}/${bucketBudget(bucket)}, ${rejected} keys not started`;
    const now = Date.now();
    const prev = this.overBudgetLogged.get(bucket);
    if (prev && prev.line === line && now - prev.at < OVER_BUDGET_WARN_MS)
      return;
    this.overBudgetLogged.set(bucket, { line, at: now });
    console.warn(`[publisher] dynamic feed budget reached ${bucket} (${line})`);
  }

  private resilientPump<T>(
    create: () => Subscription<T>,
    label: string,
    onValue: (value: T) => Promise<void> | void,
    onDown?: () => void,
  ): () => void {
    let sub: Subscription<T>;
    try {
      sub = create();
    } catch (e) {
      console.error(
        `[ALERT][publisher] subscribe failed ${label}: ${errMsg(e)}, retry`,
      );
      sub = emptySubscription<T>();
    }
    let closed = false;
    void (async () => {
      let attempt = 0;
      while (!closed) {
        try {
          for await (const value of sub) {
            if (closed) return;
            attempt = 0;
            await onValue(value);
          }
          if (closed) return;
          console.error(`[ALERT][publisher] feed ended ${label}, resubscribe`);
        } catch (e) {
          if (closed) return;
          console.error(
            `[ALERT][publisher] feed died ${label}: ${errMsg(e)}, resubscribe`,
          );
        }
        onDown?.();
        const base = reconnectDelayMs(attempt);
        attempt += 1;
        await sleep(Math.round(base * (0.8 + Math.random() * 0.4)));
        if (closed) return;
        try {
          sub.unsubscribe();
        } catch {}
        try {
          sub = create();
        } catch (e) {
          console.error(
            `[ALERT][publisher] resubscribe failed ${label}: ${errMsg(e)}`,
          );
          sub = emptySubscription<T>();
        }
      }
    })();
    return (): void => {
      closed = true;
      sub.unsubscribe();
    };
  }

  async stop(): Promise<void> {
    if (this.statusTimer) clearInterval(this.statusTimer);
    if (this.demandTimer) clearInterval(this.demandTimer);
    for (const stop of this.stops) stop();
    for (const feed of this.dynamicFeeds.values()) feed.stop();
    this.dynamicFeeds.clear();
    for (const feed of this.optionFeeds.values()) feed.stop();
    this.optionFeeds.clear();
  }
}
