import { evaluate, expireIfDue, type PricePoint } from '@hoko/price-alerts';
import type { PriceAlert, Ticker } from '@hoko/schemas';
import { tickerChannel, WS_TICKER_EXCHANGES } from '@/lib/market-live';
import { LIVE_MARK_MAX_AGE_MS } from '@/lib/perp-live-pnl';
import { type LiveEntry, liveKey, useMarketStore } from '@/stores/market';
import { acquireLeadership, type LockManagerLike } from './leader';
import { recordFiringLog } from './log';
import {
  expireDuePriceAlerts,
  recordFiring,
  usePriceAlertsStore,
} from './store';

export const PRICE_ALERT_LATE_GAP_MS = 90_000;

const EXPIRY_CHECK_MS = 15_000;

export function priceAlertSupported(a: Pick<PriceAlert, 'exchange'>): boolean {
  return WS_TICKER_EXCHANGES.has(a.exchange);
}

export function priceAlertChannels(alerts: readonly PriceAlert[]): string[] {
  const set = new Set<string>();
  for (const a of alerts) {
    if (a.status !== 'active' || !priceAlertSupported(a)) continue;
    const c = tickerChannel(a.exchange, a.env, a.symbol);
    if (c) set.add(c);
  }
  return [...set].sort();
}

export function tickerPoint(entry: LiveEntry<Ticker>): PricePoint | undefined {
  const price = Number(entry.data.last);
  if (!Number.isFinite(price) || price <= 0) return undefined;
  return { time: entry.data.ts, price };
}

export interface FiredPriceAlert {
  alert: PriceAlert;
  direction: 'up' | 'down';
  level: number;
  price: number;
  late: boolean;
}

interface Seen {
  point: PricePoint;
  entry: LiveEntry<Ticker>;
  armedAt: number | undefined;
}

export class PriceAlertEvaluator {
  private readonly seen = new Map<string, Seen>();

  step(
    alerts: readonly PriceAlert[],
    tickers: Readonly<Record<string, LiveEntry<Ticker>>>,
    now: number,
  ): FiredPriceAlert[] {
    const fired: FiredPriceAlert[] = [];
    const live = new Set<string>();
    for (const alert of alerts) {
      if (alert.status !== 'active' || !priceAlertSupported(alert)) continue;
      live.add(alert.id);
      const entry = tickers[liveKey(alert.exchange, alert.env, alert.symbol)];
      if (!entry) continue;
      if (now - entry.at >= LIVE_MARK_MAX_AGE_MS) continue;
      const seen = this.seen.get(alert.id);
      const prev = seen?.armedAt === alert.armedAt ? seen : undefined;
      if (prev?.entry === entry) continue;
      const point = tickerPoint(entry);
      if (!point) continue;
      this.seen.set(alert.id, { point, entry, armedAt: alert.armedAt });
      const r = evaluate(alert, prev?.point, point, now);
      if (!r.fired) continue;
      fired.push({
        alert: r.alert,
        direction: r.direction,
        level: r.level,
        price: point.price,
        late: r.gapMs > PRICE_ALERT_LATE_GAP_MS,
      });
    }
    for (const id of this.seen.keys()) if (!live.has(id)) this.seen.delete(id);
    return fired;
  }
}

export interface PriceAlertRuntimeOptions {
  userId: string;
  onFire: (f: FiredPriceAlert) => void;
  onLeaderChange?: (leader: boolean) => void;
  locks?: LockManagerLike | null;
  now?: () => number;
}

export function priceAlertLockName(userId: string): string {
  return `hoko:price-alerts:${userId}`;
}

export function startPriceAlertRuntime(
  opts: PriceAlertRuntimeOptions,
): () => void {
  const now = opts.now ?? Date.now;
  let unsubscribe: (() => void) | undefined;

  const begin = () => {
    const evaluator = new PriceAlertEvaluator();
    const run = () => {
      const { userId, alerts } = usePriceAlertsStore.getState();
      if (userId !== opts.userId) return;
      const t = now();
      if (alerts.some((a) => expireIfDue(a, t))) expireDuePriceAlerts(t);
      const fired = evaluator.step(
        alerts,
        useMarketStore.getState().tickers,
        now(),
      );
      for (const f of fired) {
        if (!recordFiring(f.alert)) continue;
        recordFiringLog(opts.userId, {
          alertId: f.alert.id,
          firedAt: f.alert.lastTriggeredAt ?? now(),
          exchange: f.alert.exchange,
          env: f.alert.env,
          symbol: f.alert.symbol,
          price: f.price,
          direction: f.direction,
        });
        opts.onFire(f);
      }
    };
    const off = useMarketStore.subscribe((s, p) => {
      if (s.tickers !== p.tickers) run();
    });
    const clock = setInterval(run, EXPIRY_CHECK_MS);
    unsubscribe = () => {
      off();
      clearInterval(clock);
    };
    run();
  };

  const giveUp = acquireLeadership(
    priceAlertLockName(opts.userId),
    (leader) => {
      if (leader && !unsubscribe) begin();
      if (!leader) {
        unsubscribe?.();
        unsubscribe = undefined;
      }
      opts.onLeaderChange?.(leader);
    },
    opts.locks,
  );

  return () => {
    unsubscribe?.();
    unsubscribe = undefined;
    giveUp();
  };
}
