import { schema } from '@hoko/db';
import { type NotificationAccount, perpPositionKey } from '@hoko/notifications';
import {
  LIQUIDATION_PROTECTED_BUCKET,
  liquidationBucket,
  liquidationBufferUsedPct,
  liquidationDistance,
  liquidationPriceBand,
  type StopLossProtection,
  stopLossProtection,
  wrongSideStopLosses,
} from '@hoko/position-risk';
import type { InstrumentRef, PositionTpslLeg } from '@hoko/schemas';
import { eq, isNull } from 'drizzle-orm';
import { type MarketEnv, marketEnvFor } from '../lib/clients';
import { db } from '../lib/db';
import { measureTask } from '../lib/metrics';
import {
  notifyLiquidationRisk,
  notifyStopLossWrongSide,
} from '../lib/notify-events';
import { inAccountContext } from '../lib/telemetry-context';
import { decStr, errMsg } from '../lib/util';
import type { PriceBus } from '../market-data/price-bus';

const { exchangeAccounts, perpPositions } = schema;

export { liquidationBucket };

const EVAL_INTERVAL_MS = 15_000;

const RELOAD_INTERVAL_MS = 60_000;

const PRICE_MAX_AGE_MS = 30_000;

export interface LiquidationAlertDecision {
  bucketPct: number;
  distancePct: number;
  bufferUsedPct?: number;
  protection: StopLossProtection;
}

export function liquidationAlertDecision(args: {
  side: 'long' | 'short';
  markPrice: number;
  liquidationPrice: number;
  entryPrice: number | undefined;
  quantity: number | undefined;
  tpsl: PositionTpslLeg[] | null;
}): LiquidationAlertDecision | undefined {
  const distancePct = liquidationDistance(args);
  if (distancePct === undefined) return undefined;
  const bucketPct = liquidationBucket(args);
  if (bucketPct === undefined) return undefined;
  const bufferUsedPct = liquidationBufferUsedPct(args);

  const protection = stopLossProtection({ ...args, legs: args.tpsl });
  if (protection.effective && bucketPct < LIQUIDATION_PROTECTED_BUCKET) {
    return undefined;
  }

  return {
    bucketPct,
    distancePct,
    ...(bufferUsedPct !== undefined ? { bufferUsedPct } : {}),
    protection,
  };
}

export interface WrongSideStopLossDecision {
  triggerPrices: number[];
  fingerprint: string;
}

export function wrongSideStopLossDecision(args: {
  side: 'long' | 'short';
  markPrice: number;
  liquidationPrice: number;
  tpsl: PositionTpslLeg[] | null;
}): WrongSideStopLossDecision | undefined {
  const triggerPrices = wrongSideStopLosses({
    side: args.side,
    markPrice: args.markPrice,
    liquidationPrice: args.liquidationPrice,
    quantity: null,
    legs: args.tpsl,
  });
  if (triggerPrices.length === 0) return undefined;
  const band = liquidationPriceBand(args.liquidationPrice);
  if (band === undefined) return undefined;
  return {
    triggerPrices,
    fingerprint: `${triggerPrices.map((p) => decStr(p)).join(',')}@${band}`,
  };
}

interface Watched {
  positionKey: string;
  userId: string;
  exchangeAccountId: string;
  symbol: string;
  ref: InstrumentRef;
  marketEnv: MarketEnv;
  side: 'long' | 'short';
  liquidationPrice: number;
  entryPrice: number | undefined;
  snapshotMark: number;
  quantity: number | undefined;
  tpsl: PositionTpslLeg[] | null;
  account: NotificationAccount;
}

export class LiquidationAlertMonitor {
  private timer: ReturnType<typeof setInterval> | null = null;
  private reloadTimer: ReturnType<typeof setInterval> | null = null;
  private watched: Watched[] = [];
  private subscriptions = new Map<string, () => void>();
  private running = false;

  constructor(private readonly bus: PriceBus) {}

  async start(): Promise<void> {
    this.running = true;
    await this.reload().catch((e) =>
      console.warn(`[liq] initial reload failed: ${errMsg(e)}`),
    );
    this.reloadTimer = setInterval(() => {
      void this.reload().catch((e) =>
        console.warn(`[liq] reload failed: ${errMsg(e)}`),
      );
    }, RELOAD_INTERVAL_MS);
    this.timer = setInterval(() => {
      void this.evaluate().catch((e) =>
        console.warn(`[liq] evaluate failed: ${errMsg(e)}`),
      );
    }, EVAL_INTERVAL_MS);
    console.log('[liq] liquidation alert monitor started');
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.timer) clearInterval(this.timer);
    if (this.reloadTimer) clearInterval(this.reloadTimer);
    this.timer = null;
    this.reloadTimer = null;
    for (const release of this.subscriptions.values()) release();
    this.subscriptions.clear();
    this.watched = [];
  }

  private async reload(): Promise<void> {
    if (!this.running) return;
    const rows = await db
      .select({
        userId: perpPositions.userId,
        exchange: perpPositions.exchange,
        symbol: perpPositions.symbol,
        side: perpPositions.side,
        marginMode: perpPositions.marginMode,
        exchangeAccountId: perpPositions.exchangeAccountId,
        data: perpPositions.data,
        tpsl: perpPositions.tpsl,
        apiKeyMasked: exchangeAccounts.apiKeyMasked,
        simulated: exchangeAccounts.simulated,
      })
      .from(perpPositions)
      .innerJoin(
        exchangeAccounts,
        eq(perpPositions.exchangeAccountId, exchangeAccounts.id),
      )
      .where(isNull(exchangeAccounts.unboundAt));

    const next: Watched[] = [];
    for (const row of rows) {
      const liquidationPrice = Number(row.data.liquidationPrice ?? '');
      const snapshotMark = Number(row.data.markPrice ?? '');
      const entryPrice = Number(row.data.entryPrice ?? '');
      const quantity = Number(row.data.quantity ?? '');
      if (!Number.isFinite(liquidationPrice) || liquidationPrice <= 0) continue;
      if (!Number.isFinite(snapshotMark) || snapshotMark <= 0) continue;
      next.push({
        positionKey: perpPositionKey(
          row.exchangeAccountId,
          row.symbol,
          row.side,
          row.marginMode,
        ),
        userId: row.userId,
        exchangeAccountId: row.exchangeAccountId,
        symbol: row.symbol,
        ref: row.data.ref,
        marketEnv: marketEnvFor(row.exchange, row.simulated),
        side: row.side,
        liquidationPrice,
        entryPrice:
          Number.isFinite(entryPrice) && entryPrice > 0
            ? entryPrice
            : undefined,
        snapshotMark,
        quantity:
          Number.isFinite(quantity) && quantity > 0 ? quantity : undefined,
        tpsl: row.tpsl,
        account: {
          exchange: row.exchange,
          apiKeyMasked: row.apiKeyMasked,
          simulated: row.simulated,
        },
      });
    }
    this.watched = next;
    this.syncSubscriptions(next);
  }

  private syncSubscriptions(watched: Watched[]): void {
    const wanted = new Map<string, Watched>();
    for (const w of watched) {
      wanted.set(`${w.ref.exchange}:${w.marketEnv}:${w.ref.symbol}`, w);
    }
    for (const [key, release] of this.subscriptions) {
      if (!wanted.has(key)) {
        release();
        this.subscriptions.delete(key);
      }
    }
    for (const [key, w] of wanted) {
      if (this.subscriptions.has(key)) continue;
      try {
        this.subscriptions.set(
          key,
          this.bus.subscribeTicker(w.marketEnv, w.ref),
        );
      } catch (e) {
        console.warn(`[liq] subscribe failed ${key}: ${errMsg(e)}`);
      }
    }
  }

  private async evaluate(): Promise<void> {
    if (!this.running) return;
    return measureTask('liq_alerts', 'liq_alert_evaluate', () =>
      this.evaluateInner(),
    );
  }

  private async evaluateInner(): Promise<void> {
    for (const w of this.watched) {
      const live = this.bus.lastTicker(w.marketEnv, w.ref, PRICE_MAX_AGE_MS);
      const mark = Number(live?.markPrice ?? live?.last ?? w.snapshotMark);
      if (!Number.isFinite(mark) || mark <= 0) continue;

      const wrongSide = wrongSideStopLossDecision({
        side: w.side,
        markPrice: mark,
        liquidationPrice: w.liquidationPrice,
        tpsl: w.tpsl,
      });
      const decision = liquidationAlertDecision({ ...w, markPrice: mark });
      if (!wrongSide && !decision) continue;

      await inAccountContext(
        { id: w.exchangeAccountId, userId: w.userId },
        () => this.notifyPosition(w, wrongSide, decision),
      );
    }
  }

  private async notifyPosition(
    w: Watched,
    wrongSide: ReturnType<typeof wrongSideStopLossDecision>,
    decision: ReturnType<typeof liquidationAlertDecision>,
  ): Promise<void> {
    if (wrongSide) {
      await notifyStopLossWrongSide({
        userId: w.userId,
        positionKey: w.positionKey,
        symbol: w.symbol,
        side: w.side,
        triggerPrices: wrongSide.triggerPrices.map((p) => decStr(p)),
        liquidationPrice: decStr(w.liquidationPrice),
        fingerprint: wrongSide.fingerprint,
        account: w.account,
      });
    }
    if (!decision) return;
    await notifyLiquidationRisk({
      userId: w.userId,
      positionKey: w.positionKey,
      symbol: w.symbol,
      ...decision,
      liquidationPrice: decStr(w.liquidationPrice),
      account: w.account,
    });
  }
}
