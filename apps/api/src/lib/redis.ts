import { Redis } from 'ioredis';
import { env } from './env';

export const redis = new Redis(env.REDIS_URL, { lazyConnect: true });

let lastErrorLogAt = 0;
redis.on('error', (err: Error) => {
  const now = Date.now();
  if (now - lastErrorLogAt > 30_000) {
    lastErrorLogAt = now;
    console.error(`[redis] ${err.message}`);
  }
});

export function createSubscriber(): Redis {
  return new Redis(env.REDIS_URL, { lazyConnect: true });
}

const SUBSCRIBE_RETRY_INITIAL_MS = 5_000;
const SUBSCRIBE_RETRY_MAX_MS = 30_000;

export type SubscribeConn = Pick<Redis, 'subscribe' | 'psubscribe' | 'status'>;

export function subscribeWithRetry(
  conn: SubscribeConn,
  opts: {
    kind: 'subscribe' | 'psubscribe';
    channels: string[];
    label: string;
    initialDelayMs?: number;
    maxDelayMs?: number;
  },
): void {
  const initial = opts.initialDelayMs ?? SUBSCRIBE_RETRY_INITIAL_MS;
  const max = opts.maxDelayMs ?? SUBSCRIBE_RETRY_MAX_MS;
  const what = opts.channels.join(' ');
  let attempt = 0;
  const run = (): void => {
    if (conn.status === 'end') return;
    attempt += 1;
    const p =
      opts.kind === 'psubscribe'
        ? conn.psubscribe(...opts.channels)
        : conn.subscribe(...opts.channels);
    p.then(
      () => {
        console.log(
          `[${opts.label}] redis subscribed ${what}${attempt > 1 ? ` (attempt ${attempt})` : ''}`,
        );
      },
      (e: unknown) => {
        if (conn.status === 'end') return;
        const delay = Math.min(initial * 2 ** (attempt - 1), max);
        console.warn(
          `[${opts.label}] redis subscribe failed (attempt ${attempt}), retry in ${delay}ms: ${e instanceof Error ? e.message : e}`,
        );
        const t = setTimeout(run, delay);
        t.unref?.();
      },
    );
  };
  run();
}

export async function closeRedisConnection(conn: Redis): Promise<void> {
  try {
    await conn.quit();
  } catch {
    conn.disconnect();
  }
}

export function closeRedis(): Promise<void> {
  return closeRedisConnection(redis);
}
