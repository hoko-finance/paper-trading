import {
  accountEvent,
  type PriceAlert,
  type PriceAlertFiredEvent,
} from '@hoko/schemas';
import { WS_TICKER_EXCHANGES } from '@/lib/market-live';
import type { FiringLogEntry } from './log';

export function priceAlertSupported(a: Pick<PriceAlert, 'exchange'>): boolean {
  return WS_TICKER_EXCHANGES.has(a.exchange);
}

export interface FiredPriceAlert {
  alert: PriceAlert;
  direction: 'up' | 'down';
  level: number;
  price: number;
  late: boolean;
}

export function firedFromEvent(
  data: unknown,
): { event: PriceAlertFiredEvent; fired: FiredPriceAlert } | undefined {
  const parsed = accountEvent.safeParse(data);
  if (!parsed.success || parsed.data.type !== 'price-alert-fired')
    return undefined;
  const e = parsed.data;
  return {
    event: e,
    fired: {
      alert: e.alert,
      direction: e.direction,
      level: e.level,
      price: e.price,
      late: e.late,
    },
  };
}

export function logEntryOf(
  e: PriceAlertFiredEvent,
  id: string = crypto.randomUUID(),
): FiringLogEntry {
  return {
    id,
    alertId: e.alert.id,
    firedAt: e.ts,
    exchange: e.alert.exchange,
    env: e.alert.env,
    symbol: e.alert.symbol,
    price: e.price,
    level: e.level,
    direction: e.direction,
    late: e.late,
  };
}

export function watchingAlerts(
  s: { userId: string | null; alerts: readonly Pick<PriceAlert, 'status'>[] },
  userId: string | null,
): boolean {
  return (
    userId !== null &&
    s.userId === userId &&
    s.alerts.some((a) => a.status === 'active')
  );
}
