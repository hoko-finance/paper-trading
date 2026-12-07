import { schema } from '@hoko/db';
import { getAdapter, OrderGoneError } from '@hoko/exchange-adapters';
import type { InstrumentRef } from '@hoko/schemas';
import { and, asc, eq, gt, inArray, isNotNull } from 'drizzle-orm';
import {
  type AccountRow,
  marketEnvFor,
  ownedAccount,
  privateClientFor,
} from '../lib/clients';
import { db } from '../lib/db';
import { measureTask } from '../lib/metrics';
import { notifyEngineOrderFill } from '../lib/notify-events';
import { inAccountContext } from '../lib/telemetry-context';
import { errMsg, withTimeout } from '../lib/util';
import type { PriceBus } from '../market-data/price-bus';
import type { ChasePolicy } from './policies';

const { exchangeAccounts, orders } = schema;

type OrderRow = typeof orders.$inferSelect;

const SCAN_MS = 3_000;
const MIN_AMEND_INTERVAL_MS = 1_500;
const ORDER_CHECK_MS = 8_000;
const SCAN_PAGE_SIZE = 200;
const SCAN_MAX_ROWS = 5_000;

interface Chase {
  order: OrderRow;
  account: AccountRow;
  unsub: () => void;
  initialPrice: number;
  currentPrice: number;
  lastAmendAt: number;
  lastCheckAt: number;
  busy: boolean;
  capReached: boolean;
}

export class OrderChaser {
  private chases = new Map<string, Chase>();
  private scanTimer?: ReturnType<typeof setInterval>;
  private scanning = false;
  private stopping = false;
  private readonly tag: string;

  constructor(
    private readonly bus: PriceBus,
    private readonly policy: ChasePolicy,
  ) {
    this.tag = `[chaser:${policy.name}]`;
  }

  async start(): Promise<void> {
    await this.scan().catch((e) => {
      console.warn(`${this.tag} initial scan failed: ${errMsg(e)}`);
    });
    this.scanTimer = setInterval(() => {
      void this.scan().catch((e) => {
        console.warn(`${this.tag} scan failed: ${errMsg(e)}`);
      });
    }, SCAN_MS);
    console.log(`${this.tag} started`);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.scanTimer) clearInterval(this.scanTimer);
    for (const chase of this.chases.values()) chase.unsub();
    this.chases.clear();
    console.log(`${this.tag} stopped`);
  }

  private async scan(): Promise<void> {
    if (this.scanning || this.stopping) return;
    this.scanning = true;
    try {
      const { rows, complete } = await this.loadChaseable();
      const seen = new Set<string>();
      for (const row of rows) {
        seen.add(row.id);
        let chase = this.chases.get(row.id);
        if (chase) {
          chase.order = row;
          continue;
        }
        if (!getAdapter(row.exchange).capabilities.orders.amend) {
          console.warn(
            `${this.tag} ${row.exchange} amend unsupported, skip order=${row.id}`,
          );
          continue;
        }
        const account = ownedAccount(
          await db.query.exchangeAccounts.findFirst({
            where: eq(exchangeAccounts.id, row.exchangeAccountId),
          }),
          row,
        );
        if (account?.status !== 'active') continue;
        chase = this.startChase(row, account);
        this.chases.set(row.id, chase);
      }
      if (complete) {
        for (const [id, chase] of this.chases) {
          if (!seen.has(id)) {
            chase.unsub();
            this.chases.delete(id);
          }
        }
      }
    } finally {
      this.scanning = false;
    }
  }

  private async loadChaseable(): Promise<{
    rows: OrderRow[];
    complete: boolean;
  }> {
    const out: OrderRow[] = [];
    let cursor: string | undefined;
    for (;;) {
      const page: OrderRow[] = await db.query.orders.findMany({
        where: and(
          eq(orders.marketType, this.policy.marketType),
          inArray(orders.status, ['pending', 'open', 'partiallyFilled']),
          isNotNull(orders.exchangeOrderId),
          ...this.policy.where,
          ...(cursor ? [gt(orders.id, cursor)] : []),
        ),
        orderBy: asc(orders.id),
        limit: SCAN_PAGE_SIZE,
      });
      out.push(...page);
      if (page.length < SCAN_PAGE_SIZE) return { rows: out, complete: true };
      if (out.length >= SCAN_MAX_ROWS) {
        console.error(
          `[ALERT]${this.tag} scan hit row cap ${SCAN_MAX_ROWS}; not stopping unseen chases this round`,
        );
        return { rows: out, complete: false };
      }
      cursor = page[page.length - 1]?.id;
      if (!cursor) return { rows: out, complete: true };
    }
  }

  private startChase(row: OrderRow, account: AccountRow): Chase {
    const ref: InstrumentRef = {
      exchange: row.exchange,
      marketType: this.policy.marketType,
      symbol: row.symbol,
    };
    const marketEnv = marketEnvFor(row.exchange, account.simulated);
    const initial = Number(row.price ?? 0);
    const chase: Chase = {
      order: row,
      account,
      unsub: () => {},
      initialPrice: initial,
      currentPrice: initial,
      lastAmendAt: 0,
      lastCheckAt: Date.now(),
      busy: false,
      capReached: false,
    };
    chase.unsub = this.bus.subscribeTicker(marketEnv, ref, (ticker) => {
      void this.onTick(chase, ref, { bid: ticker.bid, ask: ticker.ask });
    });
    console.log(
      `${this.tag} chasing order=${row.id} symbol=${row.symbol} side=${row.side} from=${row.price}`,
    );
    return chase;
  }

  private async onTick(
    chase: Chase,
    ref: InstrumentRef,
    book: { bid: string; ask: string },
  ): Promise<void> {
    if (this.stopping || chase.busy) return;
    const now = Date.now();

    if (now - chase.lastCheckAt >= ORDER_CHECK_MS) {
      chase.lastCheckAt = now;
      chase.busy = true;
      try {
        await inAccountContext(chase.account, () =>
          this.refreshOrder(chase, ref),
        );
      } finally {
        chase.busy = false;
      }
      if (!this.chases.has(chase.order.id)) return;
    }

    const decision = this.policy.decide(
      {
        side: chase.order.side,
        currentPrice: chase.currentPrice,
        initialPrice: chase.initialPrice,
      },
      book,
    );
    if (decision.kind === 'hold') return;
    if (decision.kind === 'cap') {
      if (!chase.capReached) {
        chase.capReached = true;
        console.warn(
          `${this.tag} chase cap reached order=${chase.order.id} target=${decision.target} cap=${decision.cap}，停止追价、留单等待`,
        );
      }
      return;
    }
    chase.capReached = false;
    if (now - chase.lastAmendAt < MIN_AMEND_INTERVAL_MS) return;

    chase.busy = true;
    chase.lastAmendAt = now;
    try {
      await inAccountContext(chase.account, () =>
        this.amend(chase, ref, String(decision.target)),
      );
    } finally {
      chase.busy = false;
    }
  }

  private async amend(
    chase: Chase,
    ref: InstrumentRef,
    newPrice: string,
  ): Promise<void> {
    return measureTask('order_chasing', 'order_chase_amend', () =>
      this.amendInner(chase, ref, newPrice),
    );
  }

  private async amendInner(
    chase: Chase,
    ref: InstrumentRef,
    newPrice: string,
  ): Promise<void> {
    const row = chase.order;
    const client = privateClientFor(chase.account);
    try {
      const rounding = this.policy.priceRounding?.(row.side);
      await withTimeout(
        client.amendOrder({
          ref,
          orderId: row.exchangeOrderId ?? undefined,
          newPrice,
          ...(rounding ? { priceRounding: rounding } : {}),
        }),
        10_000,
      );
      chase.currentPrice = Number(newPrice);
      await db
        .update(orders)
        .set({ price: newPrice, updatedAt: new Date() })
        .where(eq(orders.id, row.id))
        .catch(() => {});
      console.log(
        `[audit] ${this.policy.name} amended order=${row.id} symbol=${row.symbol} side=${row.side} -> ${newPrice}`,
      );
    } catch (err) {
      if (err instanceof OrderGoneError) {
        await this.refreshOrder(chase, ref);
        return;
      }
      console.warn(`${this.tag} amend failed order=${row.id}: ${errMsg(err)}`);
    } finally {
      await client.close().catch(() => {});
    }
  }

  private async refreshOrder(chase: Chase, ref: InstrumentRef): Promise<void> {
    const row = chase.order;
    if (!row.exchangeOrderId) return;
    const client = privateClientFor(chase.account);
    try {
      const o = await withTimeout(
        client.getOrder(ref, { orderId: row.exchangeOrderId }),
        8_000,
      );
      await db
        .update(orders)
        .set({
          status: o.status,
          filledQuantity: o.filledQuantity,
          avgFillPrice: o.avgFillPrice ?? null,
          price: o.price ?? row.price,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, row.id))
        .catch(() => {});

      notifyEngineOrderFill(row, {
        status: o.status,
        filledQuantity: o.filledQuantity,
        avgFillPrice: o.avgFillPrice,
        filledAt: o.updatedTs,
      });
      if (Number(o.filledQuantity) > Number(row.filledQuantity ?? '0')) {
        chase.order = { ...row, filledQuantity: o.filledQuantity };
      }
      if (
        o.status === 'filled' ||
        o.status === 'canceled' ||
        o.status === 'rejected' ||
        o.status === 'expired'
      ) {
        chase.unsub();
        this.chases.delete(row.id);
        console.log(
          `${this.tag} chase finished order=${row.id} status=${o.status} filled=${o.filledQuantity}`,
        );
      } else if (o.price) {
        chase.currentPrice = Number(o.price);
      }
    } catch (err) {
      if (err instanceof OrderGoneError) {
        chase.unsub();
        this.chases.delete(row.id);
        await db
          .update(orders)
          .set({ status: 'canceled', updatedAt: new Date() })
          .where(eq(orders.id, row.id))
          .catch(() => {});
        return;
      }
      console.warn(
        `${this.tag} order check failed order=${row.id}: ${errMsg(err)}`,
      );
    } finally {
      await client.close().catch(() => {});
    }
  }
}
