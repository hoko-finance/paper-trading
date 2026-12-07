import { schema } from '@hoko/db';
import {
  AuthError,
  attemptClientOrderId,
  attemptClientOrderIdAliases,
  getAdapter,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
  PreWriteTimeoutError,
  type PriceLimit,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import {
  claimedChildPositionSlot,
  claimedChildPositionThread,
  type FillProgress,
  type PositionThread,
} from '@hoko/notifications';
import {
  CONDITIONAL_LIMIT_TTL_MINUTES,
  type ConditionalExecution,
  type InstrumentRef,
  type OptionSettle,
  type OptionUnderlying,
  type Order,
} from '@hoko/schemas';
import {
  childOrdersForLegs,
  claimChildOrder,
  closedSoFarForLegs,
  effectiveCloseBase,
  ledgerBasisOf,
  manualClosedByBasis,
  optionExpiryTsFromSymbol,
} from '@hoko/tpsl-domain';
import { and, eq, inArray, isNull, ne, or } from 'drizzle-orm';
import { noteEngineAuthFailure } from '../lib/account-fault';
import {
  type AccountRow,
  getPublicClient,
  type MarketEnv,
  marketEnvFor,
  privateClientFor,
} from '../lib/clients';
import { db } from '../lib/db';
import { closeLockKey, type LockLease, withLock } from '../lib/lock';
import {
  notifyEngineOrderFill,
  notifyExchangeTriggerExecuted,
} from '../lib/notify-events';
import { redis } from '../lib/redis';
import { inAccountContext } from '../lib/telemetry-context';
import { decStr, errMsg, sleep, withTimeout } from '../lib/util';
import {
  alignCloseQty,
  type CloseTargetReads,
  closeTargetShape,
  computeCloseTarget,
  foreignSellReservedQty,
  loadCloseBase,
  OPEN_STATUSES,
} from './close-sizing';
import {
  type CloseCtx,
  type CloseOps,
  isHalt,
  type MarketProfile,
  marketProfileOf,
  type PricedCloseCtx,
} from './market-profile';

export {
  bookTopOutsideBand,
  clampToPriceBand,
  PERP_BAND_EDGE_MARGIN,
  perpLimitCloseBandPx,
  perpLimitClosePrice,
  sweepPrice,
} from './close-pricing';

import { BOOK_UNAVAILABLE } from './close-pricing';

export {
  alignCloseQty,
  capToGroupRemaining,
  floorToStep,
  foreignSellReservedQty,
  groupSpokenQty,
  lastStageTarget,
  OPEN_STATUSES,
} from './close-sizing';

const { conditionalOrders, orders, perpPlanOrderRequests } = schema;

export type ConditionalRow = typeof conditionalOrders.$inferSelect;
export type OrderRow = typeof orders.$inferSelect;

export function ackedPrice(placed: { price?: string | undefined }): {
  price?: string;
} {
  return placed.price ? { price: placed.price } : {};
}

export function auditPx(
  computed: string | undefined,
  placed: { price?: string | undefined },
): string {
  if (computed === undefined) return 'mkt';
  const sent = placed.price ?? computed;
  return sent === computed ? sent : `${sent} computed=${computed}`;
}

function idLabel(id: { orderId: string } | { clientOrderId: string }): string {
  return 'orderId' in id
    ? `exOrdId=${id.orderId}`
    : `clOrdId=${id.clientOrderId}`;
}

const FILL_COMPLETE_RATIO = 0.999;

const CLOSE_LOCK_TTL_MS = 150_000;

const CONFLICT_CANCEL_MAX = 5;

const READ_BACK_ATTEMPTS = 3;
const READ_BACK_BACKOFF_MS = [400, 1_000] as const;

const PRE_WRITE_TIMEOUT = 'pre_write_timeout';

export type ExecOutcome =
  | {
      ok: true;
      placed: true;
      localOrderId: string;
      filledBase?: string;
      closeComplete?: boolean;
      avgFillPrice?: string;
      entryPrice?: string;
      positionSide?: 'long' | 'short';
      leverage?: number;
    }
  | { ok: true; placed: false; reason: string }
  | {
      ok: false;
      retriable: boolean;
      error: string;
      keepGeneration?: true;
      placedLocalOrderId?: string;
    };

export function optionRef(
  exchange: OrderRow['exchange'],
  symbol: string,
): InstrumentRef {
  return { exchange, marketType: 'option', symbol };
}

function refFor(
  exchange: OrderRow['exchange'],
  marketType: 'option' | 'perp',
  symbol: string,
): InstrumentRef {
  return { exchange, marketType, symbol };
}

function rowMarketType(row: ConditionalRow): 'option' | 'perp' {
  return row.marketType === 'perp' ? 'perp' : 'option';
}

export async function marketCircuitOpen(
  exchange: OrderRow['exchange'],
): Promise<boolean> {
  try {
    const raw = await withTimeout(
      redis.get(`engine:market-status:${exchange}`),
      2_000,
    );
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { state?: string };
    return parsed.state === 'disconnected';
  } catch {
    return false;
  }
}

export function attributionSourceOf(
  row: Pick<ConditionalRow, 'kind' | 'sourceOrderId'>,
): string | undefined {
  if (row.kind !== 'tp' && row.kind !== 'sl') return undefined;
  return row.sourceOrderId || undefined;
}

type Reconciled =
  | { state: 'placed'; found?: Order }
  | { state: 'not_placed' }
  | { state: 'unknown' };

function reconciledFill(r: Reconciled): {
  filledBase?: string;
  avgFillPrice?: string;
} {
  if (r.state !== 'placed' || !r.found) return {};
  if (!(Number(r.found.filledQuantity) > 0)) return {};
  return {
    filledBase: r.found.filledQuantity,
    ...(r.found.avgFillPrice ? { avgFillPrice: r.found.avgFillPrice } : {}),
  };
}

export function fillProgressOf(o: {
  status: string;
  filledQuantity: string;
  avgFillPrice?: string | undefined;
  updatedTs?: number | undefined;
}): FillProgress {
  return {
    status: o.status,
    filledQuantity: o.filledQuantity,
    avgFillPrice: o.avgFillPrice,
    filledAt: o.updatedTs,
  };
}

const CLAIM_NOTIFY_MAX_AGE_MS = 2 * 3_600_000;

function withPositionBasis(
  outcome: ExecOutcome,
  pos: {
    entryPrice?: string | undefined;
    side: 'long' | 'short';
    leverage?: number | undefined;
  },
): ExecOutcome {
  if (!outcome.ok || !outcome.placed) return outcome;
  return {
    ...outcome,
    ...(pos.entryPrice ? { entryPrice: pos.entryPrice } : {}),
    positionSide: pos.side,
    ...(pos.leverage !== undefined ? { leverage: pos.leverage } : {}),
  };
}

type ProbeSourceRow = Pick<
  OrderRow,
  | 'id'
  | 'exchange'
  | 'symbol'
  | 'marketType'
  | 'exchangeOrderId'
  | 'clientOrderId'
  | 'status'
>;

type PlanTriggerProbeArgs = {
  planRequestId: string;
  planOrderId: string;
  symbol: string;
};

export type ExecuteCloseArgs = {
  row: ConditionalRow;
  account: AccountRow;
  ratioPct: number;
  execution: ConditionalExecution;
  premiumBasePx?: string;
  attempt: number;
  carried?: boolean;
  reason: string;
};

export type CancelLocalOutcome =
  | 'canceled'
  | 'canceled_unverified'
  | 'gone'
  | 'gone_unverified'
  | 'failed';

export class ConditionalExecutor {
  private planProbeSupport = new Map<string, boolean>();

  async executeClose(args: ExecuteCloseArgs): Promise<ExecOutcome> {
    return inAccountContext(args.account, () =>
      this.executeCloseIn(args),
    ).catch((e) => {
      noteEngineAuthFailure(args.account.id, e);
      throw e;
    });
  }

  private async executeCloseIn(args: ExecuteCloseArgs): Promise<ExecOutcome> {
    const { row, account } = args;
    const profile = marketProfileOf(row);
    const ref = refFor(row.exchange, profile.marketType, row.symbol);

    const closeBase = await loadCloseBase(row, {
      requireTerminalSource: false,
      shrink: (r, base) => this.ledgerShrunkBase(r, base),
    });
    if (!closeBase.ok) {
      return { ok: true, placed: false, reason: closeBase.reason };
    }
    const baseFilled = closeBase.base;
    const target = await this.closeTarget(
      row,
      args.ratioPct,
      baseFilled,
      args.attempt,
    );
    if (!(target > 1e-12)) {
      return { ok: true, placed: false, reason: 'already_done' };
    }

    const locked = await withLock(
      closeLockKey(account.id, row.symbol),
      CLOSE_LOCK_TTL_MS,
      (lease) => this.placeClose(args, ref, baseFilled, profile, lease),
    );
    if (locked.acquired) return locked.value;
    return { ok: true, placed: false, reason: 'close_locked' };
  }

  private async placeClose(
    args: ExecuteCloseArgs,
    ref: InstrumentRef,
    baseFilled: number,
    profile: MarketProfile,
    lease: LockLease,
  ): Promise<ExecOutcome> {
    const { row, account } = args;
    const fresh = await db.query.conditionalOrders.findFirst({
      where: eq(conditionalOrders.id, row.id),
      columns: { status: true, revision: true },
    });
    if (
      !fresh ||
      fresh.status !== row.status ||
      fresh.revision !== row.revision
    ) {
      console.log(
        `[executor] ${profile.closeLogTag}leg abandoned in lock id=${row.id} status=${row.status}->${fresh?.status ?? 'gone'} revision=${row.revision}->${fresh?.revision ?? '-'}`,
      );
      return { ok: true, placed: false, reason: 'leg_abandoned' };
    }
    const sides = profile.resolveSides(row);
    if (isHalt(sides)) return sides.halt;
    const client = this.closeClientFor(account);
    try {
      const recovered = await this.recoverAttempt(
        client,
        ref,
        args,
        baseFilled,
      );
      if (recovered) return recovered;
      let positions: Awaited<ReturnType<typeof client.getPositions>>;
      try {
        positions = await withTimeout(
          client.getPositions(profile.marketType),
          8_000,
        );
      } catch (e) {
        return {
          ok: false,
          retriable: true,
          error: `getPositions: ${errMsg(e)}`,
        };
      }
      const pos = profile.pickPosition(positions, row, sides);
      if (!pos) {
        return { ok: true, placed: false, reason: 'no_position' };
      }
      const ctx: CloseCtx = {
        ops: this.closeOps,
        client,
        ref,
        args,
        sides,
        pos,
        held: () => !lease.lost,
      };
      await profile.clearConflicts(ctx);
      if (lease.lost) {
        console.warn(
          `[executor] ${profile.closeLogTag}close lock lost while clearing id=${row.id} symbol=${row.symbol}`,
        );
        return { ok: true, placed: false, reason: 'close_lock_lost' };
      }
      const target = await this.closeTarget(
        row,
        args.ratioPct,
        baseFilled,
        args.attempt,
      );
      if (!(target > 1e-12)) {
        return { ok: true, placed: false, reason: 'already_done' };
      }
      const reserved = await profile.reservedQty(ctx);
      const closable = Number(pos.quantity) - reserved;
      if (!(closable > 1e-12)) {
        return { ok: true, placed: false, reason: 'nothing_closable' };
      }

      const marketEnv = marketEnvFor(row.exchange, account.simulated);
      const priced: PricedCloseCtx = { ...ctx, marketEnv };
      const grid = await profile.qtyGrid(priced);
      if (isHalt(grid)) return grid.halt;
      const aligned = alignCloseQty({
        target,
        closable,
        step: grid.step,
        minBase: grid.minBase,
      });
      if (aligned === 'nothing_closable') {
        return { ok: true, placed: false, reason: 'nothing_closable' };
      }
      const qty = aligned;
      if (!(await lease.confirm())) {
        console.warn(
          `[executor] ${profile.closeLogTag}close lock lost before placing id=${row.id} symbol=${row.symbol} qty=${qty}`,
        );
        return { ok: true, placed: false, reason: 'close_lock_lost' };
      }

      return withPositionBasis(await profile.priceAndPlace(priced, qty), pos);
    } finally {
      await client.close().catch(() => {});
    }
  }

  private readonly closeOps: CloseOps = {
    cancelSellConflicts: (client, ref, row, account, held) =>
      this.cancelSellConflicts(client, ref, row, account, held),
    cancelSiblingCloseOrders: (account, row, held) =>
      this.cancelSiblingCloseOrders(account, row, held),
    scanForeignSellReserved: (client, ref, accountId) =>
      this.scanForeignSellReserved(client, ref, accountId),
    reservedCloseQty: (accountId, symbol, marketType, side) =>
      this.reservedCloseQty(accountId, symbol, marketType, side),
    closeQtyGrid: (ref, marketEnv, fallbackExpiryTs) =>
      this.closeQtyGrid(ref, marketEnv, fallbackExpiryTs),
    perpQtyGrid: (ref, marketEnv) => this.perpQtyGrid(ref, marketEnv),
    book: (ref, marketEnv) => this.book(ref, marketEnv),
    bookTop: (ref, marketEnv, side) => this.bookTop(ref, marketEnv, side),
    priceBand: (ref, marketEnv) => this.priceBand(ref, marketEnv),
    perpRefPx: (ref, marketEnv) => this.perpRefPx(ref, marketEnv),
    placeSell: (...a) => this.placeSell(...a),
    placePerpCloseOrder: (...a) => this.placePerpCloseOrder(...a),
  };

  private perpGridCache = new Map<
    string,
    { v: { step: number; minBase: number; inverse: boolean }; ts: number }
  >();

  private async perpQtyGrid(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<{ step: number; minBase: number; inverse: boolean } | undefined> {
    const key = `${ref.exchange}:${marketEnv}:${ref.symbol}`;
    const hit = this.perpGridCache.get(key);
    if (hit && Date.now() - hit.ts < 60_000) return hit.v;
    try {
      const list = await withTimeout(
        getPublicClient(ref.exchange, marketEnv).getInstruments('perp'),
        10_000,
      );
      const found = list.find((i) => i.ref.symbol === ref.symbol);
      if (!found) return undefined;
      const step = Number(found.lotSize ?? 0);
      if (!(step > 0)) return undefined;
      const minBase =
        Number(found.minTradeSize ?? 0) > 0 ? Number(found.minTradeSize) : step;
      const v = { step, minBase, inverse: found.perp?.inverse ?? false };
      this.perpGridCache.set(key, { v, ts: Date.now() });
      return v;
    } catch (e) {
      console.warn(
        `[executor] perp qty grid unavailable ${ref.symbol}: ${errMsg(e)}`,
      );
      return undefined;
    }
  }

  private async perpRefPx(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<string | undefined> {
    try {
      const t = await withTimeout(
        getPublicClient(ref.exchange, marketEnv).getTicker(ref),
        8_000,
      );
      const px = Number(t.markPrice ?? t.last);
      return px > 0 ? decStr(px) : undefined;
    } catch (e) {
      console.warn(
        `[executor] perp ref price failed ${ref.symbol}: ${errMsg(e)}`,
      );
      return undefined;
    }
  }

  private async placePerpCloseOrder(
    client: PrivateTradingClient,
    args: {
      row: ConditionalRow;
      account: AccountRow;
      attempt: number;
      reason: string;
    },
    ref: InstrumentRef,
    qty: number,
    order: {
      side: 'buy' | 'sell';
      type: 'market' | 'limit';
      px?: string;
      tif: 'gtc' | 'ioc';
      marginMode: 'cross' | 'isolated';
      priceRounding?: 'down' | 'up';
    },
  ): Promise<ExecOutcome> {
    const { row, account } = args;
    const clientOrderId = attemptClientOrderId(row.clientOrderId, args.attempt);

    const attributionSource = attributionSourceOf(row);
    const attribution = attributionSource
      ? await db.query.orders.findFirst({
          where: eq(orders.id, attributionSource),
          columns: { templateId: true, templateVersion: true },
        })
      : undefined;

    const [pending] = await db
      .insert(orders)
      .values({
        userId: row.userId,
        exchangeAccountId: account.id,
        exchange: row.exchange,
        simulated: account.simulated,
        marketType: 'perp',
        symbol: row.symbol,
        clientOrderId,
        side: order.side,
        ...(attribution?.templateId
          ? {
              templateId: attribution.templateId,
              templateVersion: attribution.templateVersion,
            }
          : {}),
        type: order.type,
        timeInForce: order.tif,
        reduceOnly: true,
        marginMode: order.marginMode,
        conditionalOrderId: row.id,
        price: order.px ?? null,
        quantity: decStr(qty),
        ...(order.tif === 'gtc'
          ? { ttlMinutes: CONDITIONAL_LIMIT_TTL_MINUTES }
          : {}),
        raw: {
          priceOption: `conditional_${args.reason}`,
          conditionalId: row.id,
          marginMode: order.marginMode,
        },
      })
      .returning();
    if (!pending)
      return { ok: false, retriable: true, error: 'persist_failed' };

    try {
      const placed = await withTimeout(
        client.placeOrder({
          ref,
          side: order.side,
          type: order.type,
          quantity: decStr(qty),
          ...(order.px ? { price: order.px } : {}),
          ...(order.type === 'limit'
            ? {
                priceRounding:
                  order.priceRounding ??
                  ((order.side === 'sell' ? 'down' : 'up') as 'down' | 'up'),
              }
            : {}),
          timeInForce: order.tif,
          marginMode: order.marginMode,
          reduceOnly: true,
          clientOrderId,
        }),
        10_000,
      );

      let filledBase: string | undefined =
        Number(placed.filledQuantity) > 0 ? placed.filledQuantity : undefined;
      let status = placed.status;
      let avgFillPrice = placed.avgFillPrice;
      if (order.tif === 'ioc') {
        const confirmed = await this.confirmFinal(client, ref, placed.orderId);
        if (confirmed === 'unverified') {
          await db
            .update(orders)
            .set({
              exchangeOrderId: placed.orderId,
              ...ackedPrice(placed),
              status,
              ...(filledBase ? { filledQuantity: filledBase } : {}),
              ...(avgFillPrice ? { avgFillPrice } : {}),
              updatedAt: new Date(),
            })
            .where(eq(orders.id, pending.id));
          return {
            ok: false,
            retriable: true,
            error: 'ioc_fill_unverified',
            keepGeneration: true,
          };
        }
        if (confirmed.final) {
          status = confirmed.final.status;
          filledBase = confirmed.final.filledQuantity;
          avgFillPrice = confirmed.final.avgFillPrice;
        }
      }
      await db
        .update(orders)
        .set({
          exchangeOrderId: placed.orderId,
          ...ackedPrice(placed),
          status,
          ...(filledBase ? { filledQuantity: filledBase } : {}),
          ...(avgFillPrice ? { avgFillPrice } : {}),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, pending.id));

      if (order.tif === 'ioc') {
        const filled = Number(filledBase ?? 0);
        if (!(filled >= qty * FILL_COMPLETE_RATIO)) {
          notifyEngineOrderFill(pending, {
            filledQuantity: filledBase ?? '0',
            avgFillPrice,
            status,
          });
          return {
            ok: false,
            retriable: true,
            error: `ioc_partial:${filledBase ?? 'unknown'}/${decStr(qty)}`,
          };
        }
      }
      console.log(
        `[audit] perp conditional executed id=${row.id} kind=${row.kind} reason=${args.reason} order=${pending.id} clOrdId=${clientOrderId} exOrdId=${placed.orderId} symbol=${row.symbol} side=${order.side} px=${auditPx(order.px, placed)} qty=${decStr(qty)} tif=${order.tif}`,
      );
      return {
        ok: true,
        placed: true,
        localOrderId: pending.id,
        ...(filledBase ? { filledBase } : {}),
        ...(avgFillPrice ? { avgFillPrice } : {}),
        closeComplete:
          order.tif === 'ioc'
            ? true
            : Number(filledBase ?? 0) >= qty * FILL_COMPLETE_RATIO,
      };
    } catch (err) {
      if (err instanceof PreWriteTimeoutError) {
        return this.settleNotSubmitted(pending, row.id, err);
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
        const reconciled = await this.reconcile(client, ref, pending);
        if (reconciled.state !== 'not_placed') {
          return this.closeFromReconciled(client, ref, pending, reconciled);
        }
      }
      if (
        order.type === 'limit' &&
        err instanceof InvalidOrderError &&
        err.reason === 'PRICE_OUT_OF_RANGE'
      ) {
        console.warn(
          `[executor] perp limit close outside price band, retrying id=${row.id} order=${pending.id} px=${order.px}: ${errMsg(err)}`,
        );
        return { ok: false, retriable: true, error: errMsg(err) };
      }
      if (rejected) return { ok: false, retriable: false, error: errMsg(err) };
      console.warn(
        `[executor] perp close ack unknown id=${row.id} order=${pending.id} clOrdId=${clientOrderId}: ${errMsg(err)}`,
      );
      return {
        ok: false,
        retriable: true,
        error: `ack_unknown: ${errMsg(err)}`,
        keepGeneration: true,
      };
    }
  }

  private async closeQtyGrid(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
    fallbackExpiryTs?: number,
  ): Promise<{ step: number; minBase: number } | undefined> {
    const expiryTs = optionExpiryTsFromSymbol(ref.symbol) ?? fallbackExpiryTs;
    if (!expiryTs) return undefined;
    const head = ref.symbol.split('-')[0] ?? '';
    const underlying = (head.split('_')[0] ?? 'BTC') as OptionUnderlying;
    const settle: OptionSettle = head.includes('_USD') ? 'usd' : 'coin';
    try {
      const chain = await withTimeout(
        getPublicClient(ref.exchange, marketEnv).getOptionChain(
          underlying,
          expiryTs,
          settle,
        ),
        10_000,
      );
      const quote = chain.quotes.find((q) => q.ref.symbol === ref.symbol);
      if (!quote) return undefined;
      const multiplier = Number(quote.contractMultiplier ?? 0);
      const step =
        Number(quote.lotSize ?? 0) > 0 ? Number(quote.lotSize) : multiplier;
      if (!(step > 0)) return undefined;
      const minBase =
        Number(quote.minTradeSize ?? 0) > 0 ? Number(quote.minTradeSize) : step;
      return { step, minBase };
    } catch (e) {
      console.warn(
        `[executor] close qty grid unavailable ${ref.symbol}: ${errMsg(e)}`,
      );
      return undefined;
    }
  }

  async closedByLegs(legIds: string[]): Promise<Map<string, number>> {
    return closedSoFarForLegs(db, legIds);
  }

  async ledgerShrunkBase(row: ConditionalRow, base: number): Promise<number> {
    const basis = ledgerBasisOf(row);
    if (!basis || !(base > 0)) return base;
    const spec = row.spec;
    const frozen =
      (spec.kind === 'tp' || spec.kind === 'sl') && spec.baseQty !== undefined;
    const markRaw =
      frozen && (spec.kind === 'tp' || spec.kind === 'sl')
        ? spec.baseManualClosed
        : undefined;
    if (frozen && markRaw === undefined) return base;
    let manualNow: number | undefined;
    try {
      manualNow = (
        await manualClosedByBasis(db, {
          exchangeAccountId: row.exchangeAccountId,
          symbol: row.symbol,
          marketType: rowMarketType(row),
          by: basis.by,
          ids: [basis.id],
        })
      ).get(basis.id);
    } catch (e) {
      console.warn(
        `[executor] ledger basis unavailable id=${row.id} ${basis.by}=${basis.id}: ${errMsg(e)}; using unshrunk base=${base}`,
      );
      return base;
    }
    const shrunk = effectiveCloseBase({
      base,
      frozen,
      ...(markRaw !== undefined ? { mark: Number(markRaw) } : {}),
      ...(manualNow !== undefined ? { manualNow } : {}),
    });
    if (shrunk < base) {
      console.log(
        `[audit] close base shrunk by manual closes id=${row.id} kind=${row.kind} ${basis.by}=${basis.id} base=${base} -> ${shrunk} manualNow=${manualNow} mark=${markRaw ?? 0}`,
      );
    }
    return shrunk;
  }

  private async closeTarget(
    row: ConditionalRow,
    ratioPct: number,
    baseFilled: number,
    attempt: number,
  ): Promise<number> {
    return computeCloseTarget({
      row,
      ratioPct,
      baseFilled,
      reads: await this.closeTargetReads(row, ratioPct, attempt),
    });
  }

  private async closeTargetReads(
    row: ConditionalRow,
    ratioPct: number,
    attempt: number,
  ): Promise<CloseTargetReads> {
    const shape = closeTargetShape(row, ratioPct);
    if (shape.shape === 'whole_leg') {
      return {
        shape: 'whole_leg',
        groupClosed: await this.closedByGroup(shape.groupId),
      };
    }
    if (shape.shape === 'staged') {
      const groupLegs = await db.query.conditionalOrders.findMany({
        where: and(
          eq(conditionalOrders.groupId, shape.groupId),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
        ),
        columns: { id: true, kind: true, status: true, spec: true },
      });
      const groupIds = groupLegs.map((s) => s.id);
      const closed = await closedSoFarForLegs(db, groupIds);
      const ownAttempts = attemptClientOrderIdAliases(
        row.clientOrderId,
        attempt,
      );
      return {
        shape: 'staged',
        stageIndex: shape.stageIndex,
        groupLegs,
        closed,
        children: await childOrdersForLegs(db, groupIds),
        ownAttempts,
      };
    }
    return {
      shape: 'single',
      ownClosed: (await closedSoFarForLegs(db, [row.id])).get(row.id) ?? 0,
    };
  }

  private async closedByGroup(groupId: string): Promise<number> {
    const legs = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.groupId, groupId),
        inArray(conditionalOrders.kind, ['tp', 'sl']),
      ),
      columns: { id: true },
    });
    const closed = await closedSoFarForLegs(
      db,
      legs.map((l) => l.id),
    );
    let total = 0;
    for (const v of closed.values()) total += v;
    return total;
  }

  private async cancelSiblingCloseOrders(
    account: AccountRow,
    row: ConditionalRow,
    held?: () => boolean,
  ): Promise<number> {
    if (!row.groupId) return 0;
    const siblings = await db.query.conditionalOrders.findMany({
      where: and(
        eq(conditionalOrders.groupId, row.groupId),
        ne(conditionalOrders.id, row.id),
      ),
      columns: { id: true },
    });
    if (!siblings.length) return 0;
    const kids = await db.query.orders.findMany({
      where: and(
        inArray(
          orders.conditionalOrderId,
          siblings.map((s) => s.id),
        ),
        inArray(orders.status, [...OPEN_STATUSES]),
      ),
    });
    if (!kids.length) return 0;
    if (kids.length > CONFLICT_CANCEL_MAX) {
      console.warn(
        `[executor] sibling close orders truncated id=${row.id} group=${row.groupId} total=${kids.length} cancelling=${CONFLICT_CANCEL_MAX}（余量仍计入 reserved，下一轮继续清）`,
      );
    }
    let canceled = 0;
    for (const kid of kids.slice(0, CONFLICT_CANCEL_MAX)) {
      if (held && !held()) break;
      const outcome = await this.cancelLocalOrder(
        account,
        kid,
        'canceled',
      ).catch((e) => {
        console.warn(
          `[executor] sibling close cancel threw id=${row.id} order=${kid.id}: ${errMsg(e)}`,
        );
        return 'failed' as const;
      });
      if (outcome === 'failed') {
        console.warn(
          `[executor] sibling close cancel failed id=${row.id} order=${kid.id} exOrdId=${kid.exchangeOrderId}（可平量仍被它占用）`,
        );
        continue;
      }
      canceled += 1;
    }
    if (canceled) {
      console.log(
        `[audit] sibling close orders canceled id=${row.id} kind=${row.kind} group=${row.groupId} count=${canceled}（为整腿平仓让出可平量）`,
      );
    }
    return canceled;
  }

  private async cancelSellConflicts(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    row: ConditionalRow,
    account: AccountRow,
    held?: () => boolean,
  ): Promise<number> {
    let open: Awaited<ReturnType<typeof client.getOpenOrders>>;
    try {
      open = await withTimeout(client.getOpenOrders('option'), 8_000);
    } catch (e) {
      console.warn(
        `[executor] sell conflict scan failed id=${row.id} symbol=${row.symbol}: ${errMsg(e)}`,
      );
      return 0;
    }
    const conflicts = open.filter(
      (o) => o.ref.symbol === ref.symbol && o.side === 'sell',
    );
    if (conflicts.length > CONFLICT_CANCEL_MAX) {
      console.warn(
        `[executor] sell conflicts truncated id=${row.id} symbol=${row.symbol} total=${conflicts.length} cancelling=${CONFLICT_CANCEL_MAX}（余量计入 reserved，下一轮继续清）`,
      );
    }
    let canceled = 0;
    for (const o of conflicts.slice(0, CONFLICT_CANCEL_MAX)) {
      if (held && !held()) break;
      const local = await this.conflictLocalRow(row, ref, o);
      if (
        local &&
        local !== 'unknown' &&
        (!local.exchangeOrderId || local.exchangeOrderId === o.orderId)
      ) {
        const settle = local.exchangeOrderId
          ? this.cancelLocalOrder(account, local, 'canceled')
          : this.cancelLocalOrderByClientId(account, local, 'canceled');
        const outcome = await settle.catch((e) => {
          console.warn(
            `[executor] sell conflict cancel threw id=${row.id} order=${local.id}: ${errMsg(e)}`,
          );
          return 'failed' as const;
        });
        if (outcome === 'failed') {
          console.warn(
            `[executor] sell conflict cancel failed id=${row.id} order=${local.id} exOrdId=${o.orderId}`,
          );
          continue;
        }
        if (outcome === 'gone' || outcome === 'gone_unverified') continue;
        canceled += 1;
        console.log(
          `[audit] conditional sell conflict canceled id=${row.id} order=${local.id} exOrdId=${o.orderId} symbol=${ref.symbol} outcome=${outcome}`,
        );
        continue;
      }
      try {
        await withTimeout(
          client.cancelOrder(ref, { orderId: o.orderId }),
          10_000,
        );
      } catch (err) {
        if (!(err instanceof OrderGoneError)) {
          console.warn(
            `[executor] sell conflict cancel failed id=${row.id} exOrdId=${o.orderId}: ${errMsg(err)}`,
          );
        }
        continue;
      }
      canceled += 1;
      console.log(
        `[audit] conditional sell conflict canceled id=${row.id} exOrdId=${o.orderId} symbol=${ref.symbol}`,
      );
    }
    return canceled;
  }

  private async conflictLocalRow(
    row: ConditionalRow,
    ref: InstrumentRef,
    o: { orderId: string; clientOrderId?: string | undefined },
  ): Promise<OrderRow | null | 'unknown'> {
    try {
      const found = await db.query.orders.findFirst({
        where: and(
          eq(orders.userId, row.userId),
          eq(orders.exchangeAccountId, row.exchangeAccountId),
          eq(orders.exchange, ref.exchange),
          eq(orders.marketType, 'option'),
          o.clientOrderId
            ? or(
                eq(orders.exchangeOrderId, o.orderId),
                eq(orders.clientOrderId, o.clientOrderId),
              )
            : eq(orders.exchangeOrderId, o.orderId),
        ),
      });
      return found ?? null;
    } catch (e) {
      console.warn(
        `[executor] sell conflict local row lookup failed id=${row.id} exOrdId=${o.orderId}: ${errMsg(e)}`,
      );
      return 'unknown';
    }
  }

  private async scanForeignSellReserved(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    accountId: string,
  ): Promise<number> {
    let open: Awaited<ReturnType<typeof client.getOpenOrders>>;
    try {
      open = await withTimeout(client.getOpenOrders('option'), 8_000);
    } catch (e) {
      console.warn(
        `[executor] foreign sell scan failed ${ref.symbol}: ${errMsg(e)}（fail-open，退回本地占用口径）`,
      );
      return 0;
    }
    const local = await db.query.orders.findMany({
      where: and(
        eq(orders.exchangeAccountId, accountId),
        eq(orders.marketType, 'option'),
        eq(orders.symbol, ref.symbol),
        eq(orders.side, 'sell'),
        inArray(orders.status, [...OPEN_STATUSES]),
      ),
      columns: { exchangeOrderId: true, clientOrderId: true },
    });
    const foreign = foreignSellReservedQty({
      open: open.map((o) => ({
        symbol: o.ref.symbol,
        side: o.side,
        orderId: o.orderId,
        ...(o.clientOrderId ? { clientOrderId: o.clientOrderId } : {}),
        quantity: Number(o.quantity),
        filledQuantity: Number(o.filledQuantity),
      })),
      symbol: ref.symbol,
      localExchangeOrderIds: new Set(
        local
          .map((r) => r.exchangeOrderId)
          .filter((id): id is string => Boolean(id)),
      ),
      localClientOrderIds: new Set(local.map((r) => r.clientOrderId)),
    });
    if (foreign > 1e-12) {
      console.log(
        `[audit] foreign sell orders reserve close qty symbol=${ref.symbol} qty=${decStr(foreign)}`,
      );
    }
    return foreign;
  }

  private async reservedCloseQty(
    accountId: string,
    symbol: string,
    marketType: 'option' | 'perp',
    side: 'buy' | 'sell' = 'sell',
  ): Promise<number> {
    const rows = await db.query.orders.findMany({
      where: and(
        eq(orders.exchangeAccountId, accountId),
        eq(orders.marketType, marketType),
        eq(orders.symbol, symbol),
        eq(orders.side, side),
        inArray(orders.status, [...OPEN_STATUSES]),
        ...(marketType === 'perp' ? [eq(orders.reduceOnly, true)] : []),
      ),
      columns: { quantity: true, filledQuantity: true },
    });
    return rows.reduce(
      (acc, r) =>
        acc + Math.max(0, Number(r.quantity) - Number(r.filledQuantity)),
      0,
    );
  }

  private async book(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<
    | { bids: [string, string][]; asks: [string, string][] }
    | typeof BOOK_UNAVAILABLE
  > {
    try {
      return await withTimeout(
        getPublicClient(ref.exchange, marketEnv).getOrderBook(ref, 5),
        8_000,
      );
    } catch (e) {
      console.warn(`[executor] book failed ${ref.symbol}: ${errMsg(e)}`);
      return BOOK_UNAVAILABLE;
    }
  }

  private async priceBand(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
  ): Promise<PriceLimit | undefined> {
    const client = getPublicClient(ref.exchange, marketEnv);
    if (!client.getPriceLimit) return undefined;
    try {
      return await withTimeout(client.getPriceLimit(ref), 5_000);
    } catch (e) {
      console.warn(`[executor] price band failed ${ref.symbol}: ${errMsg(e)}`);
      return undefined;
    }
  }

  async bookTop(
    ref: InstrumentRef,
    marketEnv: MarketEnv,
    side: 'bids' | 'asks',
  ): Promise<string | undefined | typeof BOOK_UNAVAILABLE> {
    const book = await this.book(ref, marketEnv);
    if (book === BOOK_UNAVAILABLE) return BOOK_UNAVAILABLE;
    const top = book[side][0]?.[0];
    return top && Number(top) > 0 ? top : undefined;
  }

  private async placeSell(
    client: PrivateTradingClient,
    args: {
      row: ConditionalRow;
      account: AccountRow;
      attempt: number;
      reason: string;
    },
    ref: InstrumentRef,
    qty: number,
    px: string,
    tif: 'gtc' | 'ioc',
    posMarginMode?: 'cross' | 'isolated' | 'cash',
    priceRounding?: 'nearest' | 'down' | 'up',
  ): Promise<ExecOutcome> {
    const { row, account } = args;
    const clientOrderId = attemptClientOrderId(row.clientOrderId, args.attempt);

    const attributionSource = attributionSourceOf(row);
    const attribution = attributionSource
      ? await db.query.orders.findFirst({
          where: eq(orders.id, attributionSource),
          columns: { templateId: true, templateVersion: true },
        })
      : undefined;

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
        side: 'sell',
        ...(attribution?.templateId
          ? {
              templateId: attribution.templateId,
              templateVersion: attribution.templateVersion,
            }
          : {}),
        type: 'limit',
        timeInForce: tif,
        conditionalOrderId: row.id,
        price: px,
        quantity: decStr(qty),
        reduceOnly: true,
        ...(tif === 'gtc' ? { ttlMinutes: CONDITIONAL_LIMIT_TTL_MINUTES } : {}),
        raw: {
          priceOption: `conditional_${args.reason}`,
          conditionalId: row.id,
        },
      })
      .returning();
    if (!pending)
      return { ok: false, retriable: true, error: 'persist_failed' };

    try {
      const placed = await withTimeout(
        client.placeOrder({
          ref,
          side: 'sell',
          type: 'limit',
          quantity: decStr(qty),
          price: px,
          timeInForce: tif,
          clientOrderId,
          ...(priceRounding ? { priceRounding } : {}),
          ...(row.exchange === 'okx'
            ? { marginMode: posMarginMode ?? 'cash' }
            : {}),
          ...(getAdapter(row.exchange).capabilities.orders.optionReduceOnly
            ? { reduceOnly: true }
            : {}),
        }),
        10_000,
      );

      let filledBase: string | undefined =
        Number(placed.filledQuantity) > 0 ? placed.filledQuantity : undefined;
      let status = placed.status;
      let avgFillPrice = placed.avgFillPrice;
      if (tif === 'ioc') {
        const confirmed = await this.confirmFinal(client, ref, placed.orderId);
        if (confirmed === 'unverified') {
          await db
            .update(orders)
            .set({
              exchangeOrderId: placed.orderId,
              ...ackedPrice(placed),
              status,
              ...(filledBase ? { filledQuantity: filledBase } : {}),
              ...(avgFillPrice ? { avgFillPrice } : {}),
              updatedAt: new Date(),
            })
            .where(eq(orders.id, pending.id));
          return {
            ok: false,
            retriable: true,
            error: 'ioc_fill_unverified',
            keepGeneration: true,
          };
        }
        if (confirmed.final) {
          status = confirmed.final.status;
          filledBase = confirmed.final.filledQuantity;
          avgFillPrice = confirmed.final.avgFillPrice;
        }
      }
      await db
        .update(orders)
        .set({
          exchangeOrderId: placed.orderId,
          ...ackedPrice(placed),
          status,
          ...(filledBase ? { filledQuantity: filledBase } : {}),
          ...(avgFillPrice ? { avgFillPrice } : {}),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, pending.id));

      if (tif === 'ioc') {
        const filled = Number(filledBase ?? 0);
        if (!(filled >= qty * FILL_COMPLETE_RATIO)) {
          notifyEngineOrderFill(pending, {
            filledQuantity: filledBase ?? '0',
            avgFillPrice,
            status,
          });
          return {
            ok: false,
            retriable: true,
            error: `ioc_partial:${filledBase ?? 'unknown'}/${decStr(qty)}`,
          };
        }
      }
      console.log(
        `[audit] conditional executed id=${row.id} kind=${row.kind} reason=${args.reason} order=${pending.id} clOrdId=${clientOrderId} exOrdId=${placed.orderId} symbol=${row.symbol} px=${auditPx(px, placed)} qty=${decStr(qty)} tif=${tif}`,
      );
      return {
        ok: true,
        placed: true,
        localOrderId: pending.id,
        ...(filledBase ? { filledBase } : {}),
        ...(avgFillPrice ? { avgFillPrice } : {}),
        closeComplete:
          tif === 'ioc'
            ? true
            : Number(filledBase ?? 0) >= qty * FILL_COMPLETE_RATIO,
      };
    } catch (err) {
      if (err instanceof PreWriteTimeoutError) {
        return this.settleNotSubmitted(pending, row.id, err);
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
        const reconciled = await this.reconcile(client, ref, pending);
        if (reconciled.state !== 'not_placed') {
          return this.closeFromReconciled(client, ref, pending, reconciled);
        }
      }
      if (
        err instanceof InvalidOrderError &&
        err.reason === 'PRICE_OUT_OF_RANGE'
      ) {
        console.warn(
          `[executor] option close outside price band, retrying id=${row.id} order=${pending.id} px=${px} tif=${tif}: ${errMsg(err)}`,
        );
        return { ok: false, retriable: true, error: errMsg(err) };
      }
      if (rejected) return { ok: false, retriable: false, error: errMsg(err) };
      console.warn(
        `[executor] close ack unknown id=${row.id} order=${pending.id} clOrdId=${clientOrderId}: ${errMsg(err)}`,
      );
      return {
        ok: false,
        retriable: true,
        error: `ack_unknown: ${errMsg(err)}`,
        keepGeneration: true,
      };
    }
  }

  private async recoverAttempt(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    args: {
      row: ConditionalRow;
      account: AccountRow;
      attempt: number;
      ratioPct: number;
      carried?: boolean;
    },
    baseFilled: number,
  ): Promise<ExecOutcome | undefined> {
    const clientOrderId = attemptClientOrderId(
      args.row.clientOrderId,
      args.attempt,
    );
    const existing = await db.query.orders.findFirst({
      where: and(
        inArray(
          orders.clientOrderId,
          attemptClientOrderIdAliases(args.row.clientOrderId, args.attempt),
        ),
        or(
          eq(orders.conditionalOrderId, args.row.id),
          isNull(orders.conditionalOrderId),
        ),
      ),
    });
    if (!existing) return undefined;
    const reconciled = await this.reconcile(client, ref, existing);
    if (reconciled.state === 'placed') {
      const outcome = await this.closeFromReconciled(
        client,
        ref,
        existing,
        reconciled,
      );
      if (!args.carried || !outcome.ok || !outcome.placed) return outcome;
      let remaining = await this.closeTarget(
        args.row,
        args.ratioPct,
        baseFilled,
        args.attempt + 1,
      );
      const whole = (baseFilled * args.ratioPct) / 100;
      const tol = Math.max(1e-12, whole * (1 - FILL_COMPLETE_RATIO));
      const fresh = await db.query.orders.findFirst({
        where: eq(orders.id, existing.id),
      });
      const resting =
        fresh && (OPEN_STATUSES as readonly string[]).includes(fresh.status)
          ? Math.max(
              0,
              Number(fresh.quantity) - Number(fresh.filledQuantity ?? 0),
            )
          : 0;
      if (!(remaining - resting > tol)) return outcome;
      if (fresh && resting > 0) {
        const canceled = await this.cancelLocalOrder(
          args.account,
          fresh,
          'canceled',
        );
        if (canceled !== 'canceled' && canceled !== 'gone') {
          console.warn(
            `[executor] carried attempt resting order cancel ${canceled} id=${args.row.id} order=${existing.id}（不换代，下一轮再认回再撤）`,
          );
          return {
            ok: false,
            retriable: true,
            error: `carried_resting_unverified:${canceled}`,
            keepGeneration: true,
          };
        }
        remaining = await this.closeTarget(
          args.row,
          args.ratioPct,
          baseFilled,
          args.attempt + 1,
        );
        if (!(remaining > tol)) return outcome;
      }
      if (reconciled.found && Number(outcome.filledBase ?? 0) > 0) {
        notifyEngineOrderFill(existing, fillProgressOf(reconciled.found));
      }
      console.warn(
        `[executor] carried attempt recovered but short id=${args.row.id} order=${existing.id} filled=${outcome.filledBase ?? '?'} remaining=${decStr(remaining)}（上一次触发的单，基数已变，换代补平）`,
      );
      return {
        ok: false,
        retriable: true,
        error: `carried_short:${outcome.filledBase ?? '?'}/${decStr(remaining)}`,
      };
    }
    if (reconciled.state === 'unknown') {
      return {
        ok: false,
        retriable: true,
        error: 'ack_unknown: reconcile uncertain',
        keepGeneration: true,
      };
    }
    console.log(
      `[executor] attempt not placed, id burnt id=${args.row.id} clOrdId=${clientOrderId} order=${existing.id}`,
    );
    return { ok: false, retriable: true, error: 'attempt_id_burnt' };
  }

  private async closeFromReconciled(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    before: OrderRow,
    reconciled: Reconciled,
  ): Promise<ExecOutcome> {
    const placed = {
      ok: true as const,
      placed: true as const,
      localOrderId: before.id,
    };
    if (before.timeInForce !== 'ioc' && before.timeInForce !== 'fok') {
      return { ...placed, ...reconciledFill(reconciled) };
    }
    const unknown: ExecOutcome = {
      ok: false,
      retriable: true,
      error: 'ack_unknown: reconcile uncertain',
      keepGeneration: true,
    };
    if (reconciled.state !== 'placed') return unknown;
    let found = reconciled.found;
    if (!found) {
      if (!before.exchangeOrderId) return unknown;
      found = await withTimeout(
        client.getOrder(ref, { orderId: before.exchangeOrderId }),
        8_000,
      ).catch((e: unknown) => {
        console.warn(
          `[executor] reconciled ioc read-back failed order=${before.id}: ${errMsg(e)}`,
        );
        return undefined;
      });
      if (!found) return unknown;
      await db
        .update(orders)
        .set({
          status: found.status,
          filledQuantity: found.filledQuantity,
          avgFillPrice: found.avgFillPrice ?? null,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, before.id))
        .catch(() => {});
    }
    if ((OPEN_STATUSES as readonly string[]).includes(found.status)) {
      return unknown;
    }
    const target = Number(before.quantity);
    const filled = Number(found.filledQuantity);
    if (Number.isFinite(target) && target > 0) {
      if (filled >= target * FILL_COMPLETE_RATIO) {
        return {
          ...placed,
          filledBase: found.filledQuantity,
          ...(found.avgFillPrice ? { avgFillPrice: found.avgFillPrice } : {}),
          closeComplete: true,
        };
      }
    } else {
      return unknown;
    }
    if (filled > 0) notifyEngineOrderFill(before, fillProgressOf(found));
    console.warn(
      `[executor] reconciled ioc partial order=${before.id} filled=${found.filledQuantity}/${before.quantity}`,
    );
    return {
      ok: false,
      retriable: true,
      error: `ioc_partial:${found.filledQuantity}/${decStr(target)}`,
    };
  }

  async settleNotSubmitted(
    pending: OrderRow,
    conditionalId: string,
    err: PreWriteTimeoutError,
  ): Promise<ExecOutcome> {
    const settled = await db
      .update(orders)
      .set({
        status: 'rejected',
        rejectReason: PRE_WRITE_TIMEOUT,
        updatedAt: new Date(),
      })
      .where(eq(orders.id, pending.id))
      .then(
        () => true,
        (e: unknown) => {
          console.warn(
            `[executor] not-submitted order settle failed order=${pending.id}: ${errMsg(e)}`,
          );
          return false;
        },
      );
    console.warn(
      `[executor] order not submitted (pre-write read timed out) id=${conditionalId} order=${pending.id} clOrdId=${pending.clientOrderId}: ${errMsg(err)}`,
    );
    return settled
      ? { ok: false, retriable: true, error: PRE_WRITE_TIMEOUT }
      : {
          ok: false,
          retriable: true,
          error: PRE_WRITE_TIMEOUT,
          keepGeneration: true,
        };
  }

  async reconcile(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    localRow: OrderRow,
  ): Promise<Reconciled> {
    if (localRow.exchangeOrderId) return { state: 'placed' };
    try {
      const found = await withTimeout(
        client.getOrder(ref, { clientOrderId: localRow.clientOrderId }),
        8_000,
      );
      await db
        .update(orders)
        .set({
          exchangeOrderId: found.orderId,
          status: found.status,
          filledQuantity: found.filledQuantity,
          avgFillPrice: found.avgFillPrice ?? null,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, localRow.id));
      return { state: 'placed', found };
    } catch (err) {
      if (err instanceof OrderGoneError) {
        await db
          .update(orders)
          .set({ status: 'canceled', updatedAt: new Date() })
          .where(eq(orders.id, localRow.id))
          .catch(() => {});
        return { state: 'not_placed' };
      }
      console.warn(
        `[executor] reconcile uncertain clOrdId=${localRow.clientOrderId}: ${errMsg(err)}`,
      );
      return { state: 'unknown' };
    }
  }

  private async confirmFinal(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    exchangeOrderId: string,
  ): Promise<
    | {
        final:
          | Awaited<ReturnType<PrivateTradingClient['getOrder']>>
          | undefined;
      }
    | 'unverified'
  > {
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((r) => setTimeout(r, 400));
      let o: Awaited<ReturnType<PrivateTradingClient['getOrder']>>;
      try {
        o = await this.readBackOrderOrThrow(client, ref, {
          orderId: exchangeOrderId,
        });
      } catch (e) {
        console.warn(
          `[executor] ioc confirm failed exOrdId=${exchangeOrderId}: ${errMsg(e)}`,
        );
        return 'unverified';
      }
      if (
        o.status === 'filled' ||
        o.status === 'canceled' ||
        o.status === 'rejected' ||
        o.status === 'expired'
      ) {
        return { final: o };
      }
    }
    return { final: undefined };
  }

  private async readBackOrderOrThrow(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    id: { orderId: string } | { clientOrderId: string },
  ): Promise<Awaited<ReturnType<PrivateTradingClient['getOrder']>>> {
    let lastErr: unknown;
    for (let i = 0; i < READ_BACK_ATTEMPTS; i++) {
      try {
        return await withTimeout(client.getOrder(ref, id), 8_000);
      } catch (e) {
        if (e instanceof OrderGoneError) throw e;
        lastErr = e;
        if (i < READ_BACK_ATTEMPTS - 1) await sleep(READ_BACK_BACKOFF_MS[i]!);
      }
    }
    throw lastErr;
  }

  private async readBackOrder(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    id: { orderId: string } | { clientOrderId: string },
  ): Promise<
    | {
        orderId: string;
        status: string;
        filledQuantity: string;
        avgFillPrice?: string;
      }
    | undefined
  > {
    try {
      const found = await this.readBackOrderOrThrow(client, ref, id);
      return {
        orderId: found.orderId,
        status: found.status,
        filledQuantity: found.filledQuantity,
        ...(found.avgFillPrice ? { avgFillPrice: found.avgFillPrice } : {}),
      };
    } catch (e) {
      console.warn(`[executor] order read-back failed: ${errMsg(e)}`);
      return undefined;
    }
  }

  async cancelLocalOrder(
    account: AccountRow,
    orderRow: OrderRow,
    finalStatus: 'canceled' | 'expired',
  ): Promise<CancelLocalOutcome> {
    return inAccountContext(account, () =>
      this.cancelLocalOrderIn(account, orderRow, finalStatus),
    );
  }

  private cancelClientFor(account: AccountRow): PrivateTradingClient {
    return privateClientFor(account);
  }

  private closeClientFor(account: AccountRow): PrivateTradingClient {
    return privateClientFor(account);
  }

  private async cancelLocalOrderIn(
    account: AccountRow,
    orderRow: OrderRow,
    finalStatus: 'canceled' | 'expired',
  ): Promise<CancelLocalOutcome> {
    if (!orderRow.exchangeOrderId) return 'failed';
    return this.cancelAndSettle(account, orderRow, finalStatus, {
      orderId: orderRow.exchangeOrderId,
    });
  }

  private async cancelAndSettle(
    account: AccountRow,
    orderRow: OrderRow,
    finalStatus: 'canceled' | 'expired',
    id: { orderId: string } | { clientOrderId: string },
  ): Promise<CancelLocalOutcome> {
    const byClientId = 'clientOrderId' in id;
    const ref = refFor(
      orderRow.exchange,
      orderRow.marketType === 'perp' ? 'perp' : 'option',
      orderRow.symbol,
    );
    const client = this.cancelClientFor(account);
    try {
      await withTimeout(client.cancelOrder(ref, id), 10_000);
      const settled = await this.readBackOrder(client, ref, id);
      if (!settled) {
        console.warn(
          `[executor] cancel ok but read-back failed order=${orderRow.id} ${idLabel(id)}: 行保持在途，交对账/下轮 TTL 扫描收口`,
        );
        return 'canceled_unverified';
      }
      const wrote = await db
        .update(orders)
        .set({
          status: finalStatus,
          filledQuantity: settled.filledQuantity,
          avgFillPrice: settled.avgFillPrice ?? orderRow.avgFillPrice,
          ...(byClientId ? { exchangeOrderId: settled.orderId } : {}),
          updatedAt: new Date(),
        })
        .where(eq(orders.id, orderRow.id))
        .then(
          () => true,
          (e) => {
            console.warn(
              `[executor] cancel ok but write-back failed order=${orderRow.id}: ${errMsg(e)}`,
            );
            return false;
          },
        );
      if (!wrote) return 'canceled_unverified';
      notifyEngineOrderFill(orderRow, {
        status: finalStatus,
        filledQuantity: settled.filledQuantity,
        ...(settled.avgFillPrice ? { avgFillPrice: settled.avgFillPrice } : {}),
      });
      return 'canceled';
    } catch (err) {
      if (err instanceof OrderGoneError) {
        return this.settleGoneOrder(client, ref, orderRow, id, finalStatus);
      }
      console.warn(
        `[executor] cancel failed order=${orderRow.id} ${idLabel(id)}: ${errMsg(err)}`,
      );
      return 'failed';
    } finally {
      await client.close().catch(() => {});
    }
  }

  private async settleGoneOrder(
    client: PrivateTradingClient,
    ref: InstrumentRef,
    orderRow: OrderRow,
    id: { orderId: string } | { clientOrderId: string },
    finalStatus: 'canceled' | 'expired',
  ): Promise<'gone' | 'gone_unverified'> {
    const byClientId = 'clientOrderId' in id;
    let found: Awaited<ReturnType<PrivateTradingClient['getOrder']>>;
    try {
      found = await this.readBackOrderOrThrow(client, ref, id);
    } catch (e) {
      if (e instanceof OrderGoneError) {
        if (!byClientId) return 'gone';
        const closed = await db
          .update(orders)
          .set({ status: finalStatus, updatedAt: new Date() })
          .where(eq(orders.id, orderRow.id))
          .then(
            () => true,
            (e2) => {
              console.warn(
                `[executor] order unknown to exchange, close-out write failed order=${orderRow.id}: ${errMsg(e2)}`,
              );
              return false;
            },
          );
        return closed ? 'gone' : 'gone_unverified';
      }
      console.warn(
        `[executor] order gone but read-back failed order=${orderRow.id} ${idLabel(id)}: ${errMsg(e)}（行保持在途，成交量未核实）`,
      );
      return 'gone_unverified';
    }
    const wrote = await db
      .update(orders)
      .set({
        status: found.status,
        filledQuantity: found.filledQuantity,
        avgFillPrice: found.avgFillPrice ?? null,
        ...(byClientId ? { exchangeOrderId: found.orderId } : {}),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderRow.id))
      .then(
        () => true,
        (e) => {
          console.warn(
            `[executor] order gone, write-back failed order=${orderRow.id}: ${errMsg(e)}`,
          );
          return false;
        },
      );
    if (!wrote) return 'gone_unverified';
    notifyEngineOrderFill(orderRow, fillProgressOf(found));
    if ((OPEN_STATUSES as readonly string[]).includes(found.status)) {
      console.warn(
        `[executor] cancel said gone but order still live order=${orderRow.id} ${idLabel(id)} status=${found.status} filled=${found.filledQuantity}（撤单与查单口径不一致，行保持在途）`,
      );
      return 'gone_unverified';
    }
    return 'gone';
  }

  async cancelLocalOrderByClientId(
    account: AccountRow,
    orderRow: OrderRow,
    finalStatus: 'canceled' | 'expired',
  ): Promise<CancelLocalOutcome> {
    return inAccountContext(account, () =>
      this.cancelLocalOrderByClientIdIn(account, orderRow, finalStatus),
    );
  }

  private async cancelLocalOrderByClientIdIn(
    account: AccountRow,
    orderRow: OrderRow,
    finalStatus: 'canceled' | 'expired',
  ): Promise<CancelLocalOutcome> {
    return this.cancelAndSettle(account, orderRow, finalStatus, {
      clientOrderId: orderRow.clientOrderId,
    });
  }

  async probeSourceFill(
    account: AccountRow,
    srcRow: ProbeSourceRow,
  ): Promise<number | 'gone' | undefined> {
    return inAccountContext(account, () =>
      this.probeSourceFillIn(account, srcRow),
    );
  }

  private async probeSourceFillIn(
    account: AccountRow,
    srcRow: ProbeSourceRow,
  ): Promise<number | 'gone' | undefined> {
    const ref = refFor(
      srcRow.exchange,
      srcRow.marketType === 'perp' ? 'perp' : 'option',
      srcRow.symbol,
    );
    const id = srcRow.exchangeOrderId
      ? { orderId: srcRow.exchangeOrderId }
      : { clientOrderId: srcRow.clientOrderId };
    const client = privateClientFor(account);
    try {
      const found = await withTimeout(client.getOrder(ref, id), 8_000);
      const before = await db.query.orders
        .findFirst({ where: eq(orders.id, srcRow.id) })
        .catch(() => undefined);
      const unchanged =
        before?.exchangeOrderId &&
        before.status === found.status &&
        Number(before.filledQuantity) === Number(found.filledQuantity) &&
        (before.avgFillPrice === null
          ? found.avgFillPrice == null
          : Number(before.avgFillPrice) === Number(found.avgFillPrice));
      if (!unchanged) {
        await db
          .update(orders)
          .set({
            ...(srcRow.exchangeOrderId
              ? {}
              : { exchangeOrderId: found.orderId }),
            status: found.status,
            filledQuantity: found.filledQuantity,
            avgFillPrice: found.avgFillPrice ?? null,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, srcRow.id))
          .catch(() => {});
      }
      if (before) notifyEngineOrderFill(before, fillProgressOf(found));
      return Number(found.filledQuantity);
    } catch (e) {
      if (e instanceof OrderGoneError) {
        console.warn(
          `[executor] source probe gone order=${srcRow.id} clOrdId=${srcRow.clientOrderId}`,
        );
        return 'gone';
      }
      console.warn(
        `[executor] source probe failed order=${srcRow.id}: ${errMsg(e)}`,
      );
      return undefined;
    } finally {
      await client.close().catch(() => {});
    }
  }

  async probePlanTrigger(
    account: AccountRow,
    args: PlanTriggerProbeArgs,
  ): Promise<'claimed' | 'canceled' | 'wait'> {
    return inAccountContext(account, () =>
      this.probePlanTriggerIn(account, args),
    );
  }

  private async probePlanTriggerIn(
    account: AccountRow,
    args: PlanTriggerProbeArgs,
  ): Promise<'claimed' | 'canceled' | 'wait'> {
    if (this.planProbeSupport.get(account.exchange) === false) return 'wait';
    const client = privateClientFor(account);
    try {
      const probe = client.getConditionalOrderChildren?.bind(client);
      this.planProbeSupport.set(account.exchange, probe !== undefined);
      if (!probe) return 'wait';
      const ref = refFor(account.exchange, 'perp', args.symbol);
      const found = await withTimeout(probe(ref, args.planOrderId), 8_000);
      const childId = found.childOrderIds[0];
      if (!childId) {
        return found.state === 'canceled' ? 'canceled' : 'wait';
      }
      const child = await withTimeout(
        client.getOrder(ref, { orderId: childId }),
        8_000,
      );
      const outcome = await claimChildOrder(
        db,
        {
          id: account.id,
          userId: account.userId,
          exchange: account.exchange,
          simulated: account.simulated,
        },
        {
          order: child,
          planRequestId: args.planRequestId,
          claimedFrom: 'planTriggerProbe',
        },
      );
      console.log(
        `[executor] plan trigger claimed planRequest=${args.planRequestId} planOrdId=${args.planOrderId} child=${childId} claimed=${outcome.claimed} ledger=${outcome.ledgerAdvanced} legs=${outcome.legsBound}`,
      );
      const claimedRow = outcome.claimedRows[0];
      const recent =
        Date.now() - (child.updatedTs ?? child.createdTs) <=
        CLAIM_NOTIFY_MAX_AGE_MS;
      if (claimedRow && (recent || !child.reduceOnly)) {
        const ledger = await db
          .select({ request: perpPlanOrderRequests.request })
          .from(perpPlanOrderRequests)
          .where(eq(perpPlanOrderRequests.id, args.planRequestId))
          .limit(1)
          .catch(() => []);
        const positionThread = await claimedChildPositionThread(db, {
          slot: claimedChildPositionSlot(account.id, child, ledger[0]?.request),
          reduceOnly: child.reduceOnly,
          filledQuantity: child.filledQuantity,
          claimedOrderId: claimedRow.id,
          filledAt: child.updatedTs,
          placedAt: child.createdTs,
        }).catch((): PositionThread => ({ send: true, threadKey: undefined }));
        if (recent) {
          void notifyExchangeTriggerExecuted({
            positionThread,
            userId: account.userId,
            exchangeAccountId: account.id,
            symbol: args.symbol,
            exchangeOrderId: child.orderId,
            reduceOnly: child.reduceOnly,
            side: child.side,
            filledQuantity: child.filledQuantity,
            ...(child.avgFillPrice ? { avgFillPrice: child.avgFillPrice } : {}),
            status: child.status,
            filledAt: child.updatedTs,
            account: {
              exchange: account.exchange,
              apiKeyMasked: account.apiKeyMasked,
              simulated: account.simulated,
            },
          });
        }
      }
      return 'claimed';
    } catch (e) {
      console.warn(
        `[executor] plan trigger probe failed planRequest=${args.planRequestId} planOrdId=${args.planOrderId}: ${errMsg(e)}`,
      );
      return 'wait';
    } finally {
      await client.close().catch(() => {});
    }
  }
}
