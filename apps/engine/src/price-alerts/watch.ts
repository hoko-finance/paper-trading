import { evaluate, expireIfDue, type PricePoint } from '@hoko/price-alerts';
import type { PriceAlert, Ticker } from '@hoko/schemas';

export const PRICE_ALERT_LATE_GAP_MS = 90_000;

export function feedKeyOf(
  a: Pick<PriceAlert, 'exchange' | 'env' | 'symbol'>,
): string {
  return `${a.exchange}:${a.env}:${a.symbol}`;
}

export function tickPoint(
  t: Pick<Ticker, 'last' | 'ts'>,
): PricePoint | undefined {
  const price = Number(t.last);
  if (!Number.isFinite(price) || price <= 0) return undefined;
  return { time: t.ts, price };
}

export interface Watched {
  alert: PriceAlert;
  userId: string;
}

export interface Firing {
  watched: Watched;
  next: PriceAlert;
  direction: 'up' | 'down';
  level: number;
  price: number;
  late: boolean;
}

interface Seen {
  point: PricePoint;
  armedAt: number | undefined;
}

export class PriceAlertWatch {
  private readonly watched = new Map<string, Watched>();
  private readonly seen = new Map<string, Seen>();

  replace(rows: readonly Watched[]): void {
    this.watched.clear();
    for (const w of rows) this.watched.set(w.alert.id, w);
    for (const id of this.seen.keys()) {
      const w = this.watched.get(id);
      if (w?.alert.status !== 'active') this.seen.delete(id);
    }
  }

  update(alert: PriceAlert): void {
    const w = this.watched.get(alert.id);
    if (!w) return;
    w.alert = alert;
    if (alert.status !== 'active') this.seen.delete(alert.id);
  }

  all(): Watched[] {
    return [...this.watched.values()];
  }

  feeds(): Map<string, PriceAlert> {
    const out = new Map<string, PriceAlert>();
    for (const { alert } of this.watched.values()) {
      if (alert.status === 'active') out.set(feedKeyOf(alert), alert);
    }
    return out;
  }

  tick(feedKey: string, point: PricePoint, now: number): Firing[] {
    const out: Firing[] = [];
    for (const w of this.watched.values()) {
      const a = w.alert;
      if (a.status !== 'active' || feedKeyOf(a) !== feedKey) continue;
      const seen = this.seen.get(a.id);
      const prev = seen && seen.armedAt === a.armedAt ? seen.point : undefined;
      if (prev && prev.time === point.time && prev.price === point.price)
        continue;
      this.seen.set(a.id, { point, armedAt: a.armedAt });
      const r = evaluate(a, prev, point, now);
      if (!r.fired) continue;
      w.alert = r.alert;
      if (r.alert.status !== 'active') this.seen.delete(a.id);
      out.push({
        watched: w,
        next: r.alert,
        direction: r.direction,
        level: r.level,
        price: point.price,
        late: r.gapMs > PRICE_ALERT_LATE_GAP_MS,
      });
    }
    return out;
  }

  due(now: number): Watched[] {
    return this.all().filter((w) => expireIfDue(w.alert, now) !== undefined);
  }
}
