import type { QueryClient } from '@tanstack/react-query';
import { invalidateActivity } from '@/lib/activity';
import { api } from '@/lib/api';
import type { SyncMarket } from '@/lib/post-mutation-sync';

const FOLLOW_UP_DELAY_MS = 3_000;

const inflight = new Map<SyncMarket, Promise<void>>();
const queued = new Map<SyncMarket, Promise<void>>();
const followUpTimer = new Map<SyncMarket, ReturnType<typeof setTimeout>>();

const MARKET_KEYS: Record<SyncMarket, readonly string[]> = {
  perp: [
    'perp-positions',
    'perp-fills',
    'perp-leverage',
    'perp-account',
    'perp-max-open',
  ],
  option: ['option-positions'],
};

const COMMON_KEYS = ['portfolio', 'positions'] as const;

export function invalidateActivityData(
  queryClient: QueryClient,
  market: SyncMarket,
): void {
  invalidateActivity(queryClient);
  for (const key of [...MARKET_KEYS[market], ...COMMON_KEYS]) {
    void queryClient.invalidateQueries({ queryKey: [key] });
  }
}

function syncOnce(queryClient: QueryClient, market: SyncMarket): Promise<void> {
  const running = inflight.get(market);
  if (running) {
    const next =
      queued.get(market) ??
      running
        .catch(() => {})
        .then(() => {
          if (queued.get(market) === next) queued.delete(market);
          return syncOnce(queryClient, market);
        });
    queued.set(market, next);
    return next;
  }
  const run = (async () => {
    try {
      await (market === 'perp'
        ? api.perps.sync.$post()
        : api.options.sync.$post());
    } catch {
    } finally {
      inflight.delete(market);
    }
    invalidateActivityData(queryClient, market);
  })();
  inflight.set(market, run);
  return run;
}

export function syncActivityAfterMutation(
  queryClient: QueryClient,
  markets: readonly SyncMarket[],
): void {
  for (const market of markets) {
    invalidateActivityData(queryClient, market);
    void syncOnce(queryClient, market);
    clearTimeout(followUpTimer.get(market));
    followUpTimer.set(
      market,
      setTimeout(() => {
        followUpTimer.delete(market);
        void syncOnce(queryClient, market);
      }, FOLLOW_UP_DELAY_MS),
    );
  }
}
