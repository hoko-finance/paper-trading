import { schema } from '@hoko/db';
import {
  AuthError,
  attemptClientOrderId,
  attemptClientOrderIdAliases,
  generateClientOrderId,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
  PreWriteTimeoutError,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import {
  type Balance,
  copyStoredOptionStrategy,
  type EntryOrderSnapshot,
  type InstrumentRef,
  isPremiumAxisSource,
  isRetiredSingleLegStrategy,
  type OptionQuote,
  type OptionRefSource,
  type OptionUnderlying,
  type OrderTpslSnapshot,
  optionPerpRefSymbol,
  optionStrategyLegSources,
  planStoredOptionStrategy,
  warnRetiredStrategy,
} from '@hoko/schemas';
import { childOrdersForSymbol } from '@hoko/tpsl-domain';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import { noteEngineAuthFailure } from '../lib/account-fault';
import {
  type AccountRow,
  getPublicClient,
  marketEnvFor,
  privateClientFor,
} from '../lib/clients';
import { db } from '../lib/db';
import { notifyEngineOrderFill } from '../lib/notify-events';
import { inAccountContext } from '../lib/telemetry-context';
import { decStr, errMsg, withTimeout } from '../lib/util';
import { BOOK_UNAVAILABLE } from './close-pricing';
import {
  type ConditionalExecutor,
  type ConditionalRow,
  type ExecOutcome,
  fillProgressOf,
  marketCircuitOpen,
  optionRef,
} from './executor';

const { conditionalOrders, orders } = schema;

type EntryTemplate = NonNullable<EntryOrderSnapshot['template']>;

function entryTpslSnapshot(
  template: EntryTemplate,
  anchorPremium: string,
  deferred: OrderTpslSnapshot['deferred'] = [],
): OrderTpslSnapshot {
  return {
    templateId: template.id,
    templateVersion: template.version,
    ...(template.name ? { name: template.name } : {}),
    ...(template.mode ? { mode: template.mode } : {}),
    rules: copyStoredOptionStrategy(template),
    anchorPremium,
    origin: 'entry_trigger',
    attached: [],
    deferred,
  };
}

export function clampBaseQtyToBalance(args: {
  avail: number;
  price: number;
  baseQty: number;
  step: number;
  minBase: number;
}): number | 'insufficient' | undefined {
  const { avail, price, baseQty, step, minBase } = args;
  if (!(price > 0) || !(baseQty > 0) || !(step > 0)) return undefined;
  if (!(avail > 0)) return undefined;
  if (price * baseQty <= avail) return undefined;
  const steps = Math.floor((avail / price / step) * (1 + 1e-9));
  const affordable = steps * step;
  if (!(affordable > 0) || affordable + 1e-12 < minBase) return 'insufficient';
  return Math.min(affordable, baseQty);
}

type ExecuteEntryArgs = {
  row: ConditionalRow;
  account: AccountRow;
  order: EntryOrderSnapshot;
  attempt: number;
};

export function entryPriceFollowsAsk(order: {
  execution?: EntryOrderSnapshot['execution'];
  priceOption?: EntryOrderSnapshot['priceOption'];
}): boolean {
  return order.execution === 'taker_limit' || order.priceOption === 'ask';
}

export type EntryExecutorDeps = Pick<
  ConditionalExecutor,
  'bookTop' | 'reconcile' | 'settleNotSubmitted'
>;

export class EntryExecutor {
  constructor(private readonly executor: EntryExecutorDeps) {}

  async executeEntry(args: ExecuteEntryArgs): Promise<ExecOutcome> {
    return inAccountContext(args.account, () =>
      this.executeEntryIn(args),
    ).catch((e) => {
      noteEngineAuthFailure(args.account.id, e);
      throw e;
    });
  }

  private async executeEntryIn(args: ExecuteEntryArgs): Promise<ExecOutcome> {
    const { row, account, order } = args;
    const ref = optionRef(row.exchange, row.symbol);
    const marketEnv = marketEnvFor(row.exchange, account.simulated);
    if (order.expiryTs <= Date.now()) {
      return { ok: false, retriable: false, error: 'contract_expired' };
    }

    if (await marketCircuitOpen(row.exchange)) {
      return { ok: false, retriable: true, error: 'market_circuit_open' };
    }
    if (account.lastCheck && !account.lastCheck.permissions.trade) {
      return { ok: false, retriable: false, error: 'no_trade_permission' };
    }

    let quote: OptionQuote | undefined;
    try {
      const chain = await withTimeout(
        getPublicClient(row.exchange, marketEnv).getOptionChain(
          order.underlying,
          order.expiryTs,
          order.settle,
        ),
        10_000,
      );
      quote = chain.quotes.find((q) => q.ref.symbol === order.symbol);
    } catch (e) {
      return { ok: false, retriable: true, error: `chain: ${errMsg(e)}` };
    }
    if (!quote)
      return { ok: false, retriable: false, error: 'contract_not_found' };
    const multiplier = Number(quote.contractMultiplier ?? 0);
    if (!(multiplier > 0)) {
      return { ok: false, retriable: true, error: 'no_multiplier' };
    }
    let baseQty = decStr(Number(order.quantity) * multiplier);
    let clampedFrom: string | undefined;

    let px: string;
    if (order.execution === 'taker_limit') {
      const top = await this.executor.bookTop(ref, marketEnv, 'asks');
      if (top === BOOK_UNAVAILABLE)
        return { ok: false, retriable: true, error: BOOK_UNAVAILABLE };
      if (!top) return { ok: false, retriable: true, error: 'no_liquidity' };
      px = top;
    } else {
      switch (order.priceOption) {
        case 'custom': {
          if (!order.customPrice || !(Number(order.customPrice) > 0)) {
            return {
              ok: false,
              retriable: false,
              error: 'custom_price_missing',
            };
          }
          px = order.customPrice;
          break;
        }
        case 'mark': {
          const mark = Math.round(Number(quote.markPrice) * 1e6) / 1e6;
          if (!(mark > 0))
            return { ok: false, retriable: true, error: 'no_mark' };
          px = decStr(mark);
          break;
        }
        case 'bid':
        case 'ask': {
          const top = await this.executor.bookTop(
            ref,
            marketEnv,
            order.priceOption === 'bid' ? 'bids' : 'asks',
          );
          if (top === BOOK_UNAVAILABLE)
            return { ok: false, retriable: true, error: BOOK_UNAVAILABLE };
          if (!top)
            return { ok: false, retriable: true, error: 'no_liquidity' };
          px = top;
          break;
        }
        default:
          return { ok: false, retriable: false, error: 'price_option_missing' };
      }
    }

    const clientOrderId = attemptClientOrderId(row.clientOrderId, args.attempt);
    const client = privateClientFor(account);
    try {
      const existing = await db.query.orders.findFirst({
        where: and(
          inArray(
            orders.clientOrderId,
            attemptClientOrderIdAliases(row.clientOrderId, args.attempt),
          ),
          or(
            eq(orders.conditionalOrderId, row.id),
            isNull(orders.conditionalOrderId),
          ),
        ),
      });
      if (existing) {
        const reconciled = await this.executor.reconcile(client, ref, existing);
        if (reconciled.state === 'placed') {
          if (reconciled.found) {
            notifyEngineOrderFill(existing, fillProgressOf(reconciled.found));
          }
          return this.entryPlaced(
            row,
            account,
            existing.id,
            existing.price ?? px,
            order,
          );
        }
        if (reconciled.state === 'unknown') {
          return {
            ok: false,
            retriable: true,
            error: 'ack_unknown: reconcile uncertain',
            keepGeneration: true,
          };
        }
        return { ok: false, retriable: true, error: 'attempt_id_burnt' };
      }

      if (order.cancelConflicts) {
        const cleared = await this.clearEntryConflicts(client, ref, row, px);
        if (!cleared.ok) return cleared.outcome;
        if (cleared.canceled > 0 && entryPriceFollowsAsk(order)) {
          const top = await this.executor.bookTop(ref, marketEnv, 'asks');
          if (top === BOOK_UNAVAILABLE)
            return { ok: false, retriable: true, error: BOOK_UNAVAILABLE };
          if (!top)
            return { ok: false, retriable: true, error: 'no_liquidity' };
          px = top;
        }
      }

      const afford = await this.affordableBaseQty({
        client,
        order,
        px,
        baseQty,
        quote,
        multiplier,
      });
      if (afford === 'insufficient') {
        console.error(
          `[ALERT][executor] entry insufficient balance id=${row.id} symbol=${row.symbol} px=${px} wantQty=${baseQty}`,
        );
        return { ok: false, retriable: false, error: 'insufficient_balance' };
      }
      if (afford !== undefined) {
        console.warn(
          `[audit] entry qty clamped by balance id=${row.id} symbol=${row.symbol} from=${baseQty} to=${afford} px=${px}`,
        );
        clampedFrom = baseQty;
        baseQty = afford;
      }

      const [pending] = await db
        .insert(orders)
        .values({
          userId: row.userId,
          exchangeAccountId: account.id,
          exchange: row.exchange,
          simulated: account.simulated,
          marketType: 'option',
          symbol: row.symbol,
          clientOrderId,
          side: 'buy',
          type: 'limit',
          timeInForce: 'gtc',
          orderIntent: order.execution === 'taker_limit' ? 'market' : 'limit',
          conditionalOrderId: row.id,
          price: px,
          quantity: baseQty,
          ttlMinutes: order.ttlMinutes,
          templateId: order.template?.id,
          templateVersion: order.template?.version,
          tpsl: order.template
            ? entryTpslSnapshot(order.template, px)
            : undefined,
          raw: {
            priceOption: `entry_${order.execution === 'taker_limit' ? 'market' : (order.priceOption ?? 'ask')}`,
            conditionalId: row.id,
            ...(clampedFrom !== undefined
              ? { qtyClampedFrom: clampedFrom, qtyClampReason: 'balance' }
              : {}),
          },
        })
        .returning();
      if (!pending) {
        return { ok: false, retriable: true, error: 'persist_failed' };
      }

      try {
        const placed = await withTimeout(
          client.placeOrder({
            ref,
            side: 'buy',
            type: 'limit',
            quantity: baseQty,
            price: px,
            timeInForce: 'gtc',
            clientOrderId,
          }),
          10_000,
        );
        await db
          .update(orders)
          .set({
            exchangeOrderId: placed.orderId,
            status: placed.status,
            ...(Number(placed.filledQuantity) > 0
              ? {
                  filledQuantity: placed.filledQuantity,
                  ...(placed.avgFillPrice
                    ? { avgFillPrice: placed.avgFillPrice }
                    : {}),
                }
              : {}),
            updatedAt: new Date(),
          })
          .where(eq(orders.id, pending.id));
        notifyEngineOrderFill(pending, fillProgressOf(placed));
        console.log(
          `[audit] entry executed id=${row.id} order=${pending.id} clOrdId=${clientOrderId} exOrdId=${placed.orderId} symbol=${row.symbol} px=${px} qty=${baseQty}`,
        );
        return this.entryPlaced(row, account, pending.id, px, order);
      } catch (err) {
        if (err instanceof PreWriteTimeoutError) {
          return this.executor.settleNotSubmitted(pending, row.id, err);
        }
        const rejected =
          err instanceof InvalidOrderError ||
          err instanceof AuthError ||
          err instanceof PermissionError;
        noteEngineAuthFailure(account.id, err);
        const rejectReason = rejected
          ? err instanceof InvalidOrderError
            ? err.reason
            : err.name
          : 'ack_unknown';
        await db
          .update(orders)
          .set({
            ...(rejected ? { status: 'rejected' as const } : {}),
            rejectReason,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, pending.id))
          .catch(() => {});
        if (
          err instanceof InvalidOrderError &&
          err.reason === 'DUPLICATE_CLIENT_ORDER_ID'
        ) {
          const reconciled = await this.executor.reconcile(
            client,
            ref,
            pending,
          );
          if (reconciled.state !== 'not_placed') {
            if (reconciled.state === 'placed' && reconciled.found) {
              notifyEngineOrderFill(pending, fillProgressOf(reconciled.found));
            }
            return this.entryPlaced(row, account, pending.id, px, order);
          }
        }
        if (rejected)
          return { ok: false, retriable: false, error: errMsg(err) };
        console.warn(
          `[executor] entry ack unknown id=${row.id} order=${pending.id} clOrdId=${clientOrderId}: ${errMsg(err)}`,
        );
        return {
          ok: false,
          retriable: true,
          error: `ack_unknown: ${errMsg(err)}`,
          keepGeneration: true,
        };
      }
    } finally {
      await client.close().catch(() => {});
    }
  }

  private async exchangeMaxAvailable(
    client: PrivateTradingClient,
    order: EntryOrderSnapshot,
  ): Promise<number | undefined> {
    if (!client.getMaxAvailable) return undefined;
    try {
      const r = await withTimeout(
        client.getMaxAvailable({
          exchange: client.exchange,
          marketType: 'option',
          symbol: order.symbol,
        }),
        8_000,
      );
      return r?.buy !== undefined ? Number(r.buy) : undefined;
    } catch (e) {
      console.warn(`[executor] max-avail unavailable, fall back: ${errMsg(e)}`);
      return undefined;
    }
  }

  private async affordableBaseQty(args: {
    client: PrivateTradingClient;
    order: EntryOrderSnapshot;
    px: string;
    baseQty: string;
    quote: OptionQuote;
    multiplier: number;
  }): Promise<string | 'insufficient' | undefined> {
    const { order, px, baseQty, quote, multiplier } = args;
    const price = Number(px);
    if (!(price > 0)) return undefined;

    let avail = await this.exchangeMaxAvailable(args.client, order);
    if (avail === undefined && order.settle === 'coin') {
      let balances: Balance[];
      try {
        balances = await withTimeout(args.client.getBalances(), 8_000);
      } catch (e) {
        console.warn(
          `[executor] balances unavailable, skip qty clamp: ${errMsg(e)}`,
        );
        return undefined;
      }
      const wantCcy = (order.underlying as string).toUpperCase();
      avail = balances
        .filter((b) => b.currency.toUpperCase() === wantCcy)
        .reduce((m, b) => Math.max(m, Number(b.available) || 0), 0);
    }
    if (avail === undefined || !(avail > 0)) return undefined;

    const step =
      Number(quote.lotSize ?? 0) > 0 ? Number(quote.lotSize) : multiplier;
    const minBase =
      Number(quote.minTradeSize ?? 0) > 0 ? Number(quote.minTradeSize) : step;
    const clamped = clampBaseQtyToBalance({
      avail,
      price,
      baseQty: Number(baseQty),
      step,
      minBase,
    });
    return typeof clamped === 'number' ? decStr(clamped) : clamped;
  }

  private async entryPlaced(
    row: ConditionalRow,
    account: AccountRow,
    localOrderId: string,
    px: string,
    order: EntryOrderSnapshot,
  ): Promise<ExecOutcome> {
    try {
      await this.linkEntryGroup(row, account, localOrderId, px, order);
    } catch (e) {
      console.error(
        `[ALERT][executor] entry post-work failed (will retry) order=${localOrderId}: ${errMsg(e)}`,
      );
      return {
        ok: false,
        retriable: true,
        error: `entry_link_failed: ${errMsg(e)}`,
        keepGeneration: true,
        placedLocalOrderId: localOrderId,
      };
    }
    return { ok: true, placed: true, localOrderId };
  }

  private async clearEntryConflicts(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    row: ConditionalRow,
    px: string,
  ): Promise<
    { ok: true; canceled: number } | { ok: false; outcome: ExecOutcome }
  > {
    const retry = (error: string): { ok: false; outcome: ExecOutcome } => ({
      ok: false,
      outcome: { ok: false, retriable: true, error },
    });
    let open: Awaited<ReturnType<typeof client.getOpenOrders>>;
    try {
      open = await withTimeout(client.getOpenOrders('option'), 8_000);
    } catch (e) {
      console.warn(
        `[executor] entry stp scan failed id=${row.id}: ${errMsg(e)}`,
      );
      return retry('stp_scan_failed');
    }
    const children = await childOrdersForSymbol(db, {
      exchangeAccountId: row.exchangeAccountId,
      symbol: ref.symbol,
    });
    if (children.some((c) => !c.exchangeOrderId)) {
      return retry('protective_order_pending');
    }
    const protectiveIds = new Set(
      children
        .map((c) => c.exchangeOrderId)
        .filter((id): id is string => Boolean(id)),
    );
    const protectiveClOrdIds = new Set(children.map((c) => c.clientOrderId));
    const limit = Number(px);
    const crossing = open.filter(
      (o) =>
        o.ref.symbol === ref.symbol &&
        o.side === 'sell' &&
        o.price !== undefined &&
        Number(o.price) <= limit,
    );
    const blocking = crossing.filter(
      (o) =>
        protectiveIds.has(o.orderId) || protectiveClOrdIds.has(o.clientOrderId),
    );
    if (blocking.length) {
      console.error(
        `[ALERT][executor] entry stp blocked by protective orders id=${row.id} symbol=${ref.symbol} n=${blocking.length}`,
      );
      return retry('self_cross_protective');
    }
    let canceled = 0;
    for (const o of crossing) {
      try {
        await withTimeout(
          client.cancelOrder(ref, { orderId: o.orderId }),
          10_000,
        );
      } catch (e) {
        if (e instanceof OrderGoneError) continue;
        console.warn(
          `[executor] entry stp cancel failed id=${row.id} exOrdId=${o.orderId}: ${errMsg(e)}`,
        );
        return retry('stp_cancel_failed');
      }
      await db
        .update(orders)
        .set({ status: 'canceled', updatedAt: new Date() })
        .where(
          and(
            eq(orders.userId, row.userId),
            eq(orders.exchangeAccountId, row.exchangeAccountId),
            eq(orders.exchange, ref.exchange),
            eq(orders.marketType, 'option'),
            eq(orders.exchangeOrderId, o.orderId),
          ),
        )
        .catch(() => {});
      canceled += 1;
      console.log(
        `[audit] entry stp canceled id=${row.id} exOrdId=${o.orderId} symbol=${ref.symbol} px=${o.price}`,
      );
    }
    return { ok: true, canceled };
  }

  private async linkEntryGroup(
    row: ConditionalRow,
    account: AccountRow,
    localOrderId: string,
    px: string,
    order: EntryOrderSnapshot,
  ): Promise<void> {
    if (row.groupId) {
      await db
        .update(conditionalOrders)
        .set({
          sourceOrderId: localOrderId,
          revision: sql`${conditionalOrders.revision} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(conditionalOrders.groupId, row.groupId),
            eq(conditionalOrders.kind, 'timed_close'),
          ),
        );
    }
    const template = order.template;
    if (!template) return;
    const existingLegs = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.sourceOrderId, localOrderId),
        inArray(conditionalOrders.kind, ['tp', 'sl']),
      ),
      columns: { id: true },
    });

    const legSources = optionStrategyLegSources(template);
    const deferred = (['takeProfit', 'stopLoss'] as const)
      .filter((leg) => legSources[leg] !== undefined)
      .map((leg) => ({ leg }));
    if (!deferred.length) {
      if (isRetiredSingleLegStrategy(template))
        warnRetiredStrategy(`entry order ${localOrderId}`);
      return;
    }

    const needs = new Set<OptionRefSource>();
    for (const d of deferred) {
      const source = legSources[d.leg] ?? 'premium';
      if (!isPremiumAxisSource(source)) needs.add(source);
    }
    const underlying = order.underlying as OptionUnderlying;
    const marketEnv = marketEnvFor(row.exchange, account.simulated);
    const refPrices: Partial<Record<OptionRefSource, string>> = {};
    if (needs.has('underlying') || needs.has('spot')) {
      try {
        const idx = await getPublicClient(
          row.exchange,
          marketEnv,
        ).getIndexPrice(underlying);
        if (needs.has('underlying')) refPrices.underlying = idx;
        if (needs.has('spot')) refPrices.spot = idx;
      } catch (e) {
        console.warn(`[executor] index ref price failed: ${errMsg(e)}`);
      }
    }
    if (needs.has('perp') || needs.has('perp_mark')) {
      try {
        const perpRef: InstrumentRef = {
          exchange: row.exchange,
          marketType: 'perp',
          symbol: optionPerpRefSymbol(row.exchange, underlying),
        };
        const perpTicker = await getPublicClient(
          row.exchange,
          marketEnv,
        ).getTicker(perpRef);
        if (needs.has('perp')) refPrices.perp = perpTicker.last;
        if (needs.has('perp_mark') && perpTicker.markPrice)
          refPrices.perp_mark = perpTicker.markPrice;
      } catch (e) {
        console.warn(`[executor] perp ref price failed: ${errMsg(e)}`);
      }
    }

    const { specs, skipped } = planStoredOptionStrategy(
      template,
      {
        anchorPremium: px,
        optionType: row.symbol.endsWith('-P') ? 'put' : 'call',
        refPrices,
      },
      { legs: deferred.map((d) => d.leg) },
    );
    for (const s of skipped) {
      console.error(
        `[executor] entry tpsl leg skipped order=${localOrderId} leg=${s.leg} reason=${s.reason}`,
      );
    }
    const produced = new Set(specs.map((sp) => sp.kind));
    let legs: OrderTpslSnapshot['deferred'] = deferred.map((d) => ({
      leg: d.leg,
      reason: produced.has(d.leg === 'takeProfit' ? 'tp' : 'sl')
        ? ('entry_trigger_order' as const)
        : ('rule_unusable' as const),
    }));
    let createFailed: unknown;
    try {
      if (specs.length && !existingLegs.length) {
        await db.insert(conditionalOrders).values(
          specs.map((spec) => ({
            userId: row.userId,
            exchangeAccountId: account.id,
            exchange: row.exchange,
            marketType: 'option' as const,
            symbol: row.symbol,
            kind: spec.kind,
            status: 'pending' as const,
            sourceOrderId: localOrderId,
            groupId: row.groupId ?? localOrderId,
            clientOrderId: generateClientOrderId(),
            spec,
            ...(order.expiryTs ? { expiresAt: new Date(order.expiryTs) } : {}),
          })),
        );
        console.log(
          `[audit] entry tpsl legs created order=${localOrderId} legs=${specs.map((sp) => sp.kind).join(',')}`,
        );
      }
    } catch (e) {
      console.error(
        `[ALERT][executor] entry tpsl legs create FAILED order=${localOrderId}: ${errMsg(e)}`,
      );
      legs = deferred.map((d) => ({
        leg: d.leg,
        reason: 'platform_create_failed' as const,
      }));
      createFailed = e;
    }
    await db
      .update(orders)
      .set({
        tpsl: entryTpslSnapshot(template, px, legs),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, localOrderId));
    if (createFailed) throw createFailed;
  }
}
