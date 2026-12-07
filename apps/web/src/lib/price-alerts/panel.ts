import type {
  ExchangeId,
  PriceAlert,
  PriceAlertEnv,
  PriceAlertStatus,
} from '@hoko/schemas';

export interface AlertGroup {
  key: string;
  exchange: ExchangeId;
  env: PriceAlertEnv;
  symbol: string;
  alerts: PriceAlert[];
}

export function alertGroupKey(
  a: Pick<PriceAlert, 'exchange' | 'env' | 'symbol'>,
): string {
  return `${a.exchange}\0${a.env}\0${a.symbol}`;
}

const STATUS_RANK: Record<PriceAlertStatus, number> = {
  active: 0,
  triggered: 1,
  paused: 2,
  expired: 3,
};

export function groupAlerts(
  alerts: readonly PriceAlert[],
  current?: Pick<PriceAlert, 'exchange' | 'env' | 'symbol'>,
): AlertGroup[] {
  const byKey = new Map<string, AlertGroup>();
  for (const a of alerts) {
    const key = alertGroupKey(a);
    let g = byKey.get(key);
    if (!g) {
      g = {
        key,
        exchange: a.exchange,
        env: a.env,
        symbol: a.symbol,
        alerts: [],
      };
      byKey.set(key, g);
    }
    g.alerts.push(a);
  }
  const currentKey = current ? alertGroupKey(current) : undefined;
  const groups = [...byKey.values()];
  for (const g of groups) {
    g.alerts.sort(
      (x, y) =>
        STATUS_RANK[x.status] - STATUS_RANK[y.status] ||
        y.createdAt - x.createdAt ||
        x.id.localeCompare(y.id),
    );
  }
  return groups.sort((x, y) => {
    if (x.key === currentKey) return -1;
    if (y.key === currentKey) return 1;
    return (
      x.symbol.localeCompare(y.symbol) ||
      x.exchange.localeCompare(y.exchange) ||
      (x.env === y.env ? 0 : x.env === 'live' ? -1 : 1)
    );
  });
}

export type AlertRowAction = 'pause' | 'resume' | 'rearm' | 'edit' | 'delete';

export function alertRowActions(
  status: PriceAlertStatus,
): readonly AlertRowAction[] {
  switch (status) {
    case 'active':
      return ['pause', 'edit', 'delete'];
    case 'paused':
      return ['resume', 'edit', 'delete'];
    case 'triggered':
      return ['rearm', 'edit', 'delete'];
    case 'expired':
      return ['rearm', 'edit', 'delete'];
  }
}

export function activeAlertCount(alerts: readonly PriceAlert[]): number {
  let n = 0;
  for (const a of alerts) if (a.status === 'active') n++;
  return n;
}
