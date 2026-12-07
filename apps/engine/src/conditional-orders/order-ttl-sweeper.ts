import { schema } from '@hoko/db';
import type { ConditionalState } from '@hoko/schemas';
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lte,
  sql,
} from 'drizzle-orm';
import { type AccountRow, ownedAccount } from '../lib/clients';
import { db } from '../lib/db';
import { notifyOrderTtlExpired } from '../lib/notify-events';
import { inAccountContext } from '../lib/telemetry-context';
import { errMsg } from '../lib/util';
import {
  type ConditionalExecutor,
  OPEN_STATUSES,
  type OrderRow,
} from './executor';
import { marketProfileOf } from './market-profile';

const { conditionalOrders, orders } = schema;

const TTL_SCAN_LIMIT = 200;
const TTL_ORPHAN_RETRY_MS = 60_000;

export interface OrderTtlSweeperDeps {
  accountsFor(ids: string[]): Promise<Map<string, AccountRow>>;
  cleanupLocal(id: string): void;
  isStopping(): boolean;
}

export class OrderTtlSweeper {
  private ttlScanning = false;
  private ttlOrphanAttempts = new Map<string, number>();
  private ttlUnverifiedAttempts = new Map<string, number>();
  private ttlStuckAlerted = new Set<string>();

  constructor(
    private readonly executor: ConditionalExecutor,
    private readonly deps: OrderTtlSweeperDeps,
  ) {}

  clearAttempts(): void {
    this.ttlOrphanAttempts.clear();
    this.ttlUnverifiedAttempts.clear();
  }

  async ttlScan(): Promise<void> {
    if (this.ttlScanning || this.deps.isStopping()) return;
    this.ttlScanning = true;
    try {
      const expired = lte(
        orders.createdAt,
        sql`now() - (${orders.ttlMinutes} * interval '1 minute')`,
      );
      const rows = await db.query.orders.findMany({
        where: and(
          inArray(orders.marketType, ['option', 'perp']),
          inArray(orders.status, [...OPEN_STATUSES]),
          isNotNull(orders.ttlMinutes),
          isNotNull(orders.exchangeOrderId),
          expired,
        ),
        orderBy: asc(orders.createdAt),
        limit: TTL_SCAN_LIMIT,
      });
      const accountsById = await this.deps.accountsFor([
        ...rows.map((r) => r.exchangeAccountId),
      ]);
      for (const row of rows) {
        const lastUnverified = this.ttlUnverifiedAttempts.get(row.id);
        if (
          lastUnverified !== undefined &&
          Date.now() - lastUnverified < TTL_ORPHAN_RETRY_MS
        ) {
          continue;
        }
        const account = ownedAccount(
          accountsById.get(row.exchangeAccountId),
          row,
        );
        if (account?.status !== 'active') {
          this.warnTtlStuck(
            row,
            `account_not_active:${account?.status ?? 'missing'}`,
          );
          continue;
        }
        await inAccountContext(account, () => this.ttlExpireRow(row, account));
      }

      const orphans = await db.query.orders.findMany({
        where: and(
          inArray(orders.marketType, ['option', 'perp']),
          inArray(orders.status, [...OPEN_STATUSES]),
          isNotNull(orders.ttlMinutes),
          isNull(orders.exchangeOrderId),
          expired,
        ),
        orderBy: asc(orders.createdAt),
        limit: TTL_SCAN_LIMIT,
      });
      this.pruneTtlMemory(rows, orphans);
      const now = Date.now();
      const orphanAccounts = await this.deps.accountsFor(
        orphans.map((r) => r.exchangeAccountId),
      );
      for (const row of orphans) {
        const last = this.ttlOrphanAttempts.get(row.id);
        if (last !== undefined && now - last < TTL_ORPHAN_RETRY_MS) continue;
        this.ttlOrphanAttempts.set(row.id, now);
        const account = ownedAccount(
          orphanAccounts.get(row.exchangeAccountId),
          row,
        );
        if (account?.status !== 'active') {
          this.warnTtlStuck(
            row,
            `account_not_active:${account?.status ?? 'missing'}`,
          );
          continue;
        }
        await inAccountContext(account, () =>
          this.ttlExpireOrphan(row, account, last === undefined),
        );
      }
    } finally {
      this.ttlScanning = false;
    }
  }

  private pruneTtlMemory(
    rows: readonly { id: string }[],
    orphans: readonly { id: string }[],
  ): void {
    if (rows.length >= TTL_SCAN_LIMIT || orphans.length >= TTL_SCAN_LIMIT) {
      return;
    }
    const live = new Set([...rows, ...orphans].map((r) => r.id));
    for (const memo of [
      this.ttlUnverifiedAttempts,
      this.ttlOrphanAttempts,
      this.ttlStuckAlerted,
    ]) {
      for (const id of memo.keys()) {
        if (!live.has(id)) memo.delete(id);
      }
    }
  }

  private async ttlExpireRow(
    row: OrderRow,
    account: AccountRow,
  ): Promise<void> {
    const result = await this.executor.cancelLocalOrder(
      account,
      row,
      'expired',
    );
    console.log(
      `[audit] ttl expired order=${row.id} exOrdId=${row.exchangeOrderId} symbol=${row.symbol} ttl=${row.ttlMinutes}min result=${result}`,
    );
    if (result === 'canceled' || result === 'canceled_unverified') {
      await this.rearmAfterLegExpired(row);
    }
    if (result === 'failed') this.warnTtlStuck(row, 'cancel_failed');
    if (result !== 'failed') await this.notifyTtlExpired(row, account);
    if (result === 'canceled_unverified' || result === 'gone_unverified') {
      this.noteTtlUnverified(row);
      return;
    }
    if (result !== 'failed') {
      this.ttlStuckAlerted.delete(row.id);
      this.ttlUnverifiedAttempts.delete(row.id);
    }
  }

  private noteTtlUnverified(row: OrderRow): void {
    const seenBefore = this.ttlUnverifiedAttempts.has(row.id);
    this.ttlUnverifiedAttempts.set(row.id, Date.now());
    if (!seenBefore || this.ttlStuckAlerted.has(row.id)) return;
    this.ttlStuckAlerted.add(row.id);
    console.error(
      `[ALERT][monitor] ttl expired but fill unverified: order=${row.id} symbol=${row.symbol} account=${row.exchangeAccountId} —— 撤单回报已不挂着，但成交量连续读不到（或回读查到仍在途：撤单与查单口径不一致），行保持在途按 ${TTL_ORPHAN_RETRY_MS / 1000}s 节流重试`,
    );
  }

  private async ttlExpireOrphan(
    row: OrderRow,
    account: AccountRow,
    firstAttempt = true,
  ): Promise<void> {
    const result = await this.executor.cancelLocalOrderByClientId(
      account,
      row,
      'expired',
    );
    if (firstAttempt) {
      console.error(
        `[ALERT][monitor] ttl expired without exchange order id order=${row.id} clOrdId=${row.clientOrderId} symbol=${row.symbol} ttl=${row.ttlMinutes}min result=${result}`,
      );
    }
    if (result === 'canceled' || result === 'canceled_unverified') {
      await this.rearmAfterLegExpired(row);
    }
    if (result === 'failed') this.warnTtlStuck(row, 'cancel_failed');
    if (result !== 'failed') await this.notifyTtlExpired(row, account);
    if (result === 'canceled_unverified' || result === 'gone_unverified') {
      this.noteTtlUnverified(row);
    }
    if (result === 'canceled' || result === 'gone') {
      this.ttlOrphanAttempts.delete(row.id);
      this.ttlUnverifiedAttempts.delete(row.id);
      this.ttlStuckAlerted.delete(row.id);
    }
  }

  private warnTtlStuck(
    row: { id: string; symbol: string; exchangeAccountId: string },
    reason: string,
  ): void {
    if (this.ttlStuckAlerted.has(row.id)) return;
    this.ttlStuckAlerted.add(row.id);
    console.error(
      `[ALERT][monitor] ttl expired but not settled: order=${row.id} symbol=${row.symbol} account=${row.exchangeAccountId} reason=${reason} —— 有效期承诺无法兑现，该单仍挂在交易所`,
    );
  }

  private async notifyTtlExpired(
    row: typeof orders.$inferSelect,
    account: AccountRow,
  ): Promise<void> {
    if (row.conditionalOrderId || row.origin === 'exchange') return;
    if (row.marketType !== 'option' && row.marketType !== 'perp') return;
    if (!row.ttlMinutes) return;
    try {
      const settled = await db.query.orders.findFirst({
        columns: { status: true, filledQuantity: true, quantity: true },
        where: eq(orders.id, row.id),
      });
      if (settled?.status !== 'expired' && settled?.status !== 'canceled')
        return;
      await notifyOrderTtlExpired({
        userId: row.userId,
        orderId: row.id,
        symbol: row.symbol,
        marketType: row.marketType,
        ttlMinutes: row.ttlMinutes,
        quantity: settled.quantity,
        ...(settled.filledQuantity
          ? { filledBase: settled.filledQuantity }
          : {}),
        exchangeAccountId: row.exchangeAccountId,
        account: {
          exchange: account.exchange,
          apiKeyMasked: account.apiKeyMasked,
          simulated: row.simulated,
        },
      });
    } catch (e) {
      console.warn(`[monitor] ttl notify failed order=${row.id}: ${errMsg(e)}`);
    }
  }

  private async rearmAfterLegExpired(orderRow: OrderRow): Promise<void> {
    const legId = orderRow.conditionalOrderId;
    if (!legId) return;
    const isCloseOrder = marketProfileOf(orderRow).isCloseChildOrder(orderRow);
    if (!isCloseOrder) return;
    const leg = await db.query.conditionalOrders.findFirst({
      where: eq(conditionalOrders.id, legId),
    });
    if (!leg || (leg.kind !== 'tp' && leg.kind !== 'sl')) return;
    if (leg.status !== 'done') return;
    if (leg.expiresAt && leg.expiresAt.getTime() <= Date.now()) return;
    const state: ConditionalState = {
      ...(leg.state ?? {}),
      attempts: (leg.state?.attempts ?? 0) + 1,
      lastError: 'protection_order_expired',
    };
    const [updated] = await db
      .update(conditionalOrders)
      .set({
        status: 'active',
        error: 'protection_order_expired',
        state,
        revision: leg.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, leg.id),
          eq(conditionalOrders.revision, leg.revision),
          eq(conditionalOrders.status, 'done'),
        ),
      )
      .returning({ revision: conditionalOrders.revision });
    if (!updated) {
      console.warn(
        `[monitor] leg rearm skipped (row moved) leg=${leg.id} order=${orderRow.id}`,
      );
      return;
    }
    this.deps.cleanupLocal(leg.id);
    console.error(
      `[ALERT][monitor] protection order expired unfilled, leg rearmed leg=${leg.id} kind=${leg.kind} symbol=${orderRow.symbol} order=${orderRow.id} filled=${orderRow.filledQuantity}`,
    );
  }
}
