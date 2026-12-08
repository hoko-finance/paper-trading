import { schema } from '@hoko/db';
import { expireIfDue, recordAlertFiring } from '@hoko/price-alerts';
import { PRICE_ALERTS_VERSION_KEY, priceAlert } from '@hoko/schemas';
import { and, desc, eq, inArray, notInArray, sql } from 'drizzle-orm';
import { marketEnvFor } from '../lib/clients';
import { db } from '../lib/db';
import { measureTask } from '../lib/metrics';
import { notifyPriceAlertFired } from '../lib/notify-events';
import { redis } from '../lib/redis';
import { errMsg } from '../lib/util';
import type { PriceBus } from '../market-data/price-bus';
import { type Firing, PriceAlertWatch, tickPoint, type Watched } from './watch';

const { priceAlerts, priceAlertFirings } = schema;

const VERSION_POLL_MS = 2_000;
const RELOAD_INTERVAL_MS = 60_000;
const EXPIRY_CHECK_MS = 15_000;
const FIRINGS_KEPT_PER_USER = 200;

export class PriceAlertMonitor {
  private readonly watch = new PriceAlertWatch();
  private readonly subscriptions = new Map<string, () => void>();
  private timers: ReturnType<typeof setInterval>[] = [];
  private running = false;
  private version: string | null | undefined;
  private reloading: Promise<void> | undefined;

  constructor(private readonly bus: PriceBus) {}

  async start(): Promise<void> {
    this.running = true;
    await this.reload().catch((e) =>
      console.warn(`[price-alerts] initial reload failed: ${errMsg(e)}`),
    );
    this.timers = [
      setInterval(() => void this.pollVersion(), VERSION_POLL_MS),
      setInterval(
        () => void this.reload().catch(warn('reload')),
        RELOAD_INTERVAL_MS,
      ),
      setInterval(
        () => void this.expire().catch(warn('expire')),
        EXPIRY_CHECK_MS,
      ),
    ];
    console.log('[price-alerts] price alert monitor started');
  }

  async stop(): Promise<void> {
    this.running = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    for (const release of this.subscriptions.values()) release();
    this.subscriptions.clear();
    this.watch.replace([]);
  }

  private async pollVersion(): Promise<void> {
    if (!this.running) return;
    let v: string | null;
    try {
      v = await redis.get(PRICE_ALERTS_VERSION_KEY);
    } catch {
      return;
    }
    if (v === this.version) return;
    this.version = v;
    await this.reload().catch(warn('reload'));
  }

  private reload(): Promise<void> {
    if (this.reloading) {
      return this.reloading.then(() => this.reload());
    }
    this.reloading = measureTask('price_alerts', 'price_alert_reload', () =>
      this.reloadInner(),
    ).finally(() => {
      this.reloading = undefined;
    });
    return this.reloading;
  }

  private async reloadInner(): Promise<void> {
    if (!this.running) return;
    const rows = await db
      .select({
        id: priceAlerts.id,
        userId: priceAlerts.userId,
        doc: priceAlerts.doc,
      })
      .from(priceAlerts)
      .where(inArray(priceAlerts.status, ['active', 'paused']));
    const next: Watched[] = [];
    for (const r of rows) {
      const parsed = priceAlert.safeParse(r.doc);
      if (!parsed.success) {
        console.warn(`[price-alerts] alert ${r.id} fails the schema; skipped`);
        continue;
      }
      next.push({ alert: parsed.data, userId: r.userId });
    }
    this.watch.replace(next);
    this.syncFeeds();
  }

  private syncFeeds(): void {
    const wanted = this.watch.feeds();
    for (const [key, release] of this.subscriptions) {
      if (!wanted.has(key)) {
        release();
        this.subscriptions.delete(key);
      }
    }
    for (const [key, a] of wanted) {
      if (this.subscriptions.has(key)) continue;
      try {
        this.subscriptions.set(
          key,
          this.bus.subscribeTicker(
            marketEnvFor(a.exchange, a.env === 'demo'),
            { exchange: a.exchange, marketType: 'perp', symbol: a.symbol },
            (t) => this.onTick(key, t),
          ),
        );
      } catch (e) {
        console.warn(`[price-alerts] subscribe failed ${key}: ${errMsg(e)}`);
      }
    }
  }

  private onTick(key: string, t: Parameters<typeof tickPoint>[0]): void {
    if (!this.running) return;
    const point = tickPoint(t);
    if (!point) return;
    for (const f of this.watch.tick(key, point, Date.now())) {
      void this.record(f).catch((e) =>
        console.warn(
          `[price-alerts] firing of ${f.next.id} not recorded: ${errMsg(e)}`,
        ),
      );
    }
  }

  private async record(f: Firing): Promise<void> {
    const id = f.next.id;
    const firedAt = f.next.lastTriggeredAt;
    if (firedAt === undefined) return;
    const barStart =
      f.next.frequency.kind === 'perBar' ? f.next.lastBarStart : undefined;
    const stored = await db.transaction(async (tx) => {
      const [row] = await tx
        .select({ doc: priceAlerts.doc })
        .from(priceAlerts)
        .where(eq(priceAlerts.id, id))
        .for('update');
      if (!row) return { kept: undefined, fired: undefined };
      const cur = priceAlert.safeParse(row.doc);
      if (!cur.success) return { kept: undefined, fired: undefined };
      const next = recordAlertFiring(cur.data, { firedAt, barStart });
      if (!next || !priceAlert.safeParse(next).success)
        return { kept: cur.data, fired: undefined };
      await tx
        .update(priceAlerts)
        .set({
          status: next.status,
          doc: next,
          revision: sql`${priceAlerts.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(eq(priceAlerts.id, id));
      await tx.insert(priceAlertFirings).values({
        userId: f.watched.userId,
        alertId: id,
        firedAt: new Date(firedAt),
        exchange: next.exchange,
        env: next.env,
        symbol: next.symbol,
        price: f.price,
        level: f.level,
        direction: f.direction,
        late: f.late,
      });
      await pruneFirings(tx, f.watched.userId);
      return { kept: next, fired: next };
    });
    if (stored.kept) {
      this.watch.update(stored.kept);
      if (stored.kept.status !== 'active') this.syncFeeds();
    }
    if (!stored.fired) return;
    await notifyPriceAlertFired({
      userId: f.watched.userId,
      alert: stored.fired,
      firedAt,
      direction: f.direction,
      level: f.level,
      price: f.price,
      late: f.late,
    });
  }

  private async expire(): Promise<void> {
    if (!this.running) return;
    const now = Date.now();
    const due = this.watch.due(now);
    if (due.length === 0) return;
    for (const w of due) {
      const kept = await db.transaction(async (tx) => {
        const [row] = await tx
          .select({ doc: priceAlerts.doc })
          .from(priceAlerts)
          .where(eq(priceAlerts.id, w.alert.id))
          .for('update');
        if (!row) return undefined;
        const cur = priceAlert.safeParse(row.doc);
        if (!cur.success) return undefined;
        const expired = expireIfDue(cur.data, now);
        if (!expired) return cur.data;
        await tx
          .update(priceAlerts)
          .set({
            status: expired.status,
            doc: expired,
            revision: sql`${priceAlerts.revision} + 1`,
            updatedAt: new Date(),
          })
          .where(eq(priceAlerts.id, w.alert.id));
        return expired;
      });
      if (kept) this.watch.update(kept);
    }
    this.syncFeeds();
  }
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

async function pruneFirings(tx: Tx, userId: string): Promise<void> {
  const keep = tx
    .select({ id: priceAlertFirings.id })
    .from(priceAlertFirings)
    .where(eq(priceAlertFirings.userId, userId))
    .orderBy(desc(priceAlertFirings.firedAt))
    .limit(FIRINGS_KEPT_PER_USER);
  await tx
    .delete(priceAlertFirings)
    .where(
      and(
        eq(priceAlertFirings.userId, userId),
        notInArray(priceAlertFirings.id, keep),
      ),
    );
}

function warn(what: string): (e: unknown) => void {
  return (e) => console.warn(`[price-alerts] ${what} failed: ${errMsg(e)}`);
}
