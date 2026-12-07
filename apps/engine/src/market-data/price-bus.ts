import type { IndexPrice, Subscription } from '@hoko/exchange-adapters';
import type { InstrumentRef, OptionUnderlying, Ticker } from '@hoko/schemas';
import { getPublicClient, type MarketEnv } from '../lib/clients';
import { errMsg, sleep } from '../lib/util';

type Listener<T> = (value: T) => void;

export const DEFAULT_MAX_AGE_MS = 30_000;

const RECONNECT_BACKOFF_MS = [1_000, 2_000, 5_000, 15_000, 30_000, 60_000];

export function reconnectDelayMs(attempt: number): number {
  const i = Math.min(Math.max(attempt, 0), RECONNECT_BACKOFF_MS.length - 1);
  return RECONNECT_BACKOFF_MS[i] ?? 60_000;
}

export function isFresh(
  lastAt: number,
  now: number,
  maxAgeMs: number,
): boolean {
  return lastAt > 0 && now - lastAt <= maxAgeMs;
}

class Feed<T> {
  last?: T;
  lastAt = 0;
  readonly listeners = new Set<Listener<T>>();
  private sub: Subscription<T>;
  private closed = false;

  constructor(
    private readonly create: () => Subscription<T>,
    private readonly label: string,
  ) {
    this.sub = create();
    void this.pump();
  }

  private async pump(): Promise<void> {
    let attempt = 0;
    while (!this.closed) {
      try {
        for await (const value of this.sub) {
          if (this.closed) return;
          this.last = value;
          this.lastAt = Date.now();
          attempt = 0;
          for (const listener of this.listeners) {
            try {
              listener(value);
            } catch (e) {
              console.warn(
                `[price-bus] listener failed ${this.label}: ${errMsg(e)}`,
              );
            }
          }
        }
        if (this.closed) return;
        console.error(
          `[ALERT][price-bus] feed ended ${this.label}, resubscribe`,
        );
      } catch (e) {
        if (this.closed) return;
        console.error(
          `[ALERT][price-bus] feed died ${this.label}: ${errMsg(e)}, resubscribe`,
        );
      }
      const base = reconnectDelayMs(attempt);
      attempt += 1;
      await sleep(Math.round(base * (0.8 + Math.random() * 0.4)));
      if (this.closed) return;
      try {
        this.sub.unsubscribe();
      } catch {}
      try {
        this.sub = this.create();
      } catch (e) {
        console.error(
          `[ALERT][price-bus] resubscribe failed ${this.label}: ${errMsg(e)}`,
        );
        this.sub = emptySubscription<T>();
      }
    }
  }

  close(): void {
    this.closed = true;
    this.sub.unsubscribe();
  }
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

interface Entry {
  feed: Feed<unknown>;
  refs: number;
}

export class PriceBus {
  private entries = new Map<string, Entry>();

  subscribeTicker(
    marketEnv: MarketEnv,
    ref: InstrumentRef,
    listener?: Listener<Ticker>,
  ): () => void {
    const key = `tkr:${ref.exchange}:${marketEnv}:${ref.marketType}:${ref.symbol}`;
    return this.acquire(
      key,
      () => getPublicClient(ref.exchange, marketEnv).watchTickers([ref]),
      listener as Listener<unknown> | undefined,
    );
  }

  lastTicker(
    marketEnv: MarketEnv,
    ref: InstrumentRef,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
  ): Ticker | undefined {
    const key = `tkr:${ref.exchange}:${marketEnv}:${ref.marketType}:${ref.symbol}`;
    return this.fresh(key, maxAgeMs) as Ticker | undefined;
  }

  subscribeIndex(
    exchange: InstrumentRef['exchange'],
    marketEnv: MarketEnv,
    underlying: OptionUnderlying,
    listener?: Listener<IndexPrice>,
  ): () => void {
    const key = `idx:${exchange}:${marketEnv}:${underlying}`;
    return this.acquire(
      key,
      () => getPublicClient(exchange, marketEnv).watchIndexPrices([underlying]),
      listener as Listener<unknown> | undefined,
    );
  }

  lastIndex(
    exchange: InstrumentRef['exchange'],
    marketEnv: MarketEnv,
    underlying: OptionUnderlying,
    maxAgeMs = DEFAULT_MAX_AGE_MS,
  ): IndexPrice | undefined {
    const key = `idx:${exchange}:${marketEnv}:${underlying}`;
    return this.fresh(key, maxAgeMs) as IndexPrice | undefined;
  }

  private fresh(key: string, maxAgeMs: number): unknown {
    const feed = this.entries.get(key)?.feed;
    if (!feed) return undefined;
    return isFresh(feed.lastAt, Date.now(), maxAgeMs) ? feed.last : undefined;
  }

  private acquire(
    key: string,
    create: () => Subscription<unknown>,
    listener?: Listener<unknown>,
  ): () => void {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = { feed: new Feed(create, key), refs: 0 };
      this.entries.set(key, entry);
    }
    entry.refs += 1;
    if (listener) entry.feed.listeners.add(listener);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const current = this.entries.get(key);
      if (!current) return;
      if (listener) current.feed.listeners.delete(listener);
      current.refs -= 1;
      if (current.refs <= 0) {
        current.feed.close();
        this.entries.delete(key);
      }
    };
  }

  close(): void {
    for (const entry of this.entries.values()) entry.feed.close();
    this.entries.clear();
  }
}
