import { z } from 'zod';
import { syncPerpPositions } from './perp-activity';
import {
  closeRedisConnection,
  createSubscriber,
  redis,
  subscribeWithRetry,
} from './redis';
import { privyDidOf } from './user-identity';

export const POSITIONS_CHANGED_CHANNEL = 'perp-positions:changed';

const event = z.object({
  userId: z.string().min(1),
  accountId: z.string().min(1),
  exchange: z.enum([
    'okx',
    'bitget',
    'deribit',
    'binance',
    'bybit',
    'hyperliquid',
  ]),
  kind: z.enum(['update', 'resync']),
  symbol: z.string().optional(),
  ts: z.number(),
});
type PositionsChangedEvent = z.infer<typeof event>;

let subscriber: ReturnType<typeof createSubscriber> | undefined;
const running = new Map<
  string,
  { task: Promise<void>; again: boolean; latest: PositionsChangedEvent }
>();
const MAX_ROUNDS = 3;

async function claimEvent(e: PositionsChangedEvent): Promise<boolean> {
  try {
    const key = `perp-positions:evt:${e.accountId}:${e.kind}:${e.ts}:${e.symbol ?? ''}`;
    return (await redis.set(key, '1', 'PX', 10_000, 'NX')) === 'OK';
  } catch {
    return true;
  }
}

async function refreshAndNotify(e: PositionsChangedEvent): Promise<void> {
  const outcome = await syncPerpPositions(e.userId, e.exchange, {
    accountId: e.accountId,
    force: true,
  });
  if (outcome.error) {
    console.warn(
      `[positions-stream] fast lane failed account=${e.accountId}: ${outcome.error}`,
    );
    return;
  }
  const did = await privyDidOf(e.userId);
  if (!did) return;
  await redis.publish(
    `acct:${did}:positions`,
    JSON.stringify({
      accountId: e.accountId,
      exchange: e.exchange,
      kind: e.kind,
      ...(e.symbol ? { symbol: e.symbol } : {}),
      ts: e.ts,
      syncedAt: outcome.syncedAt,
    }),
  );
}

export function scheduleRefresh(
  e: PositionsChangedEvent,
  run: (e: PositionsChangedEvent) => Promise<void> = refreshAndNotify,
): Promise<void> {
  const current = running.get(e.accountId);
  if (current) {
    current.again = true;
    current.latest = e;
    return current.task;
  }
  const entry = { again: false, latest: e, task: Promise.resolve() };
  entry.task = (async () => {
    try {
      for (let round = 0; round < MAX_ROUNDS; round += 1) {
        entry.again = false;
        try {
          await run(entry.latest);
        } catch (err) {
          console.warn(
            `[positions-stream] refresh failed account=${e.accountId}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
        if (!entry.again) break;
      }
    } finally {
      running.delete(e.accountId);
    }
  })();
  running.set(e.accountId, entry);
  return entry.task;
}

async function handle(message: string): Promise<void> {
  let parsed: PositionsChangedEvent;
  try {
    parsed = event.parse(JSON.parse(message));
  } catch {
    return;
  }
  if (!(await claimEvent(parsed))) return;
  await scheduleRefresh(parsed);
}

export function startPerpPositionsStream(): void {
  subscriber = createSubscriber();
  subscriber.on('error', () => {});
  subscribeWithRetry(subscriber, {
    kind: 'subscribe',
    channels: [POSITIONS_CHANGED_CHANNEL],
    label: 'positions-stream',
  });
  subscriber.on('message', (_channel: string, message: string) => {
    void handle(message);
  });
}

export async function stopPerpPositionsStream(): Promise<void> {
  if (!subscriber) return;
  await closeRedisConnection(subscriber);
  subscriber = undefined;
}
