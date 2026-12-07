import type { PaperSource } from './store';

export interface PaperBus {
  publish(channel: string, message: string): Promise<void>;
  subscribe(
    channel: string,
    onMessage: (message: string) => void,
  ): Promise<() => void>;
}

export interface PaperKv {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
}

export interface RedisLike {
  publish(channel: string, message: string): Promise<unknown>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<unknown>;
  duplicate(): RedisSubscriberLike;
}

export interface RedisSubscriberLike {
  subscribe(channel: string): Promise<unknown>;
  unsubscribe(channel: string): Promise<unknown>;
  on(
    event: 'message',
    listener: (channel: string, message: string) => void,
  ): unknown;
}

export const PAPER_PREFIX = 'paper:';

export function paperAccountChannel(
  userId: string,
  source: PaperSource,
): string {
  return `${PAPER_PREFIX}acct:${userId}:${source}`;
}

export function paperLeverageKey(
  userId: string,
  source: PaperSource,
  symbol: string,
  marginMode: 'cross' | 'isolated',
): string {
  return `${PAPER_PREFIX}lev:${userId}:${source}:${symbol}:${marginMode}`;
}

export function redisPaperBus(redis: RedisLike): PaperBus {
  let sub: RedisSubscriberLike | undefined;
  const listeners = new Map<string, Set<(m: string) => void>>();
  const subscriber = (): RedisSubscriberLike => {
    if (!sub) {
      sub = redis.duplicate();
      sub.on('message', (channel, message) => {
        for (const fn of listeners.get(channel) ?? []) fn(message);
      });
    }
    return sub;
  };
  return {
    async publish(channel, message) {
      await redis.publish(channel, message);
    },
    async subscribe(channel, onMessage) {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
        await subscriber().subscribe(channel);
      }
      set.add(onMessage);
      return () => {
        const current = listeners.get(channel);
        if (!current) return;
        current.delete(onMessage);
        if (current.size === 0) {
          listeners.delete(channel);
          void subscriber()
            .unsubscribe(channel)
            .catch(() => {});
        }
      };
    },
  };
}

export function redisPaperKv(redis: RedisLike): PaperKv {
  return {
    get: (key) => redis.get(key),
    async set(key, value) {
      await redis.set(key, value);
    },
  };
}

export function memoryPaperBus(): PaperBus {
  const listeners = new Map<string, Set<(m: string) => void>>();
  return {
    async publish(channel, message) {
      for (const fn of listeners.get(channel) ?? []) fn(message);
    },
    async subscribe(channel, onMessage) {
      let set = listeners.get(channel);
      if (!set) {
        set = new Set();
        listeners.set(channel, set);
      }
      set.add(onMessage);
      return () => {
        set.delete(onMessage);
      };
    },
  };
}

export function memoryPaperKv(): PaperKv {
  const map = new Map<string, string>();
  return {
    get: async (key) => map.get(key) ?? null,
    set: async (key, value) => {
      map.set(key, value);
    },
  };
}
