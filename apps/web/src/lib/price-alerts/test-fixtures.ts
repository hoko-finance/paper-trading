import type { Ticker } from '@hoko/schemas';
import type { LockManagerLike } from './leader';
import type { NewPriceAlert } from './store';

export const T0 = 1_800_000_000_000;

export function newAlert(over: Partial<NewPriceAlert> = {}): NewPriceAlert {
  return {
    exchange: 'okx',
    env: 'live',
    symbol: 'BTC-USDT-PERP',
    target: { kind: 'price', price: '100' },
    condition: 'cross',
    frequency: { kind: 'once' },
    ...over,
  };
}

export function tickerFrame(
  price: string,
  ts: number,
  over: { exchange?: 'okx' | 'bitget'; symbol?: string } = {},
): Ticker {
  return {
    ref: {
      exchange: over.exchange ?? 'okx',
      marketType: 'perp',
      symbol: over.symbol ?? 'BTC-USDT-PERP',
    },
    last: price,
    bid: price,
    ask: price,
    volume24h: '0',
    change24hPct: '0',
    ts,
  };
}

interface Waiter {
  run: () => void;
  signal?: AbortSignal;
}

export function fakeLocks(): LockManagerLike {
  const held = new Set<string>();
  const queues = new Map<string, Waiter[]>();
  const pump = (name: string) => {
    if (held.has(name)) return;
    const next = queues.get(name)?.shift();
    if (next) next.run();
  };
  return {
    request(name, options, callback) {
      return new Promise((resolve, reject) => {
        const waiter: Waiter = {
          signal: options.signal,
          run: () => {
            held.add(name);
            void Promise.resolve(callback({ name })).finally(() => {
              held.delete(name);
              resolve(undefined);
              pump(name);
            });
          },
        };
        options.signal?.addEventListener('abort', () => {
          const q = queues.get(name) ?? [];
          const i = q.indexOf(waiter);
          if (i < 0) return;
          q.splice(i, 1);
          reject(new Error('AbortError'));
        });
        const q = queues.get(name) ?? [];
        q.push(waiter);
        queues.set(name, q);
        pump(name);
      });
    },
  };
}
