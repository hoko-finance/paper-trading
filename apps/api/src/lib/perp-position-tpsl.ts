import { schema } from '@hoko/db';
import {
  AuthError,
  getAdapter,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
  type PrivateTradingClient,
  UnsupportedError,
} from '@hoko/exchange-adapters';
import type {
  AmendPerpPositionTpslRequest,
  CancelAllPerpPositionTpslRequest,
  CancelPerpPositionTpslRequest,
  ConditionalSpec,
  PerpPlanTriggerSource,
  PerpPositionTpslCancelItem,
  Position,
  PositionTpsl,
  PositionTpslLeg,
  Ticker,
} from '@hoko/schemas';
import {
  canCancelAttachedPositionTpsl,
  limitOnFillSide,
  perpLegTriggerSource,
  slBeyondLiquidation,
} from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';
import { authFailureCode } from './auth-failure';
import { cancelConditionalOrder } from './conditional-orders';
import { db } from './db';
import { gridDecimalString } from './decimal';
import {
  closeLockKey,
  LockUnavailableError,
  lockRenewer,
  lockRenewFailureStatus,
  tpslOrderLockKey,
  withRequiredLock,
} from './lock';
import { cached, getPublicClient, marketEnvTag } from './market';
import {
  optionAdapterConfig,
  resolveOptionAccount,
  upstreamMsg,
  withTimeout,
} from './option-order';
import {
  planTpslByPosition,
  platformTpslByPosition,
  platformTpslKey,
} from './perp-activity';
import { cancelOrphanedBackstops } from './perp-backstop';
import {
  isPerpTradeExchange,
  type PerpTradeExchange,
  perpInstrumentMeta,
} from './perp-order';
import {
  alignTriggerAway,
  cancelPlanOrderWithClient,
  refPriceOf,
  sameStep,
} from './perp-plan';
import { legCrossLevel } from './perp-tpsl';
import {
  amendFailureOutcome,
  positionAmendAuditRows,
  recordPerpTpslAmendments,
} from './perp-tpsl-amendments';
import { markMirrorPatched } from './snapshot-watermark';

const { perpPositions } = schema;

export type PerpPositionTpslAmendResult = { ok: true } | TpslAmendFail;
type TpslAmendFail = {
  ok: false;
  status: 422 | 409 | 502 | 503;
  error: string;
  ackUnknown?: true;
};

const amendFail = (
  status: TpslAmendFail['status'],
  error: string,
): TpslAmendFail => ({ ok: false, status, error });

export function amendLimitBeyondTrigger(
  side: 'long' | 'short' | undefined,
  leg:
    | Pick<PositionTpslLeg, 'execution' | 'orderPrice' | 'triggerPrice'>
    | undefined,
  triggerNext: string | undefined,
  target: { execution?: 'market' | 'limit'; price?: string; changed: boolean },
): boolean {
  if (!leg || !side) return false;
  if (triggerNext === undefined && !target.changed) return false;
  if ((target.execution ?? leg.execution) !== 'limit') return false;
  const price = target.price ?? leg.orderPrice;
  const trig = triggerNext ?? leg.triggerPrice;
  if (price === undefined || trig === undefined) return false;
  return !limitOnFillSide(side, Number(trig), Number(price));
}

export async function amendPerpPositionTpsl(
  userId: string,
  args: AmendPerpPositionTpslRequest,
): Promise<PerpPositionTpslAmendResult> {
  const { exchange, symbol } = args;
  if (!isPerpTradeExchange(exchange)) {
    return amendFail(422, 'exchange_not_supported');
  }
  if (!getAdapter(exchange).capabilities.conditional.amend) {
    return amendFail(422, 'amend_not_supported');
  }
  const resolved = await resolveOptionAccount(userId, exchange, args.accountId);
  if ('ok' in resolved) return amendFail(422, resolved.error);
  const account = resolved.row;

  let locked:
    | { acquired: true; value: PerpPositionTpslAmendResult }
    | { acquired: false };
  try {
    locked = await withRequiredLock(
      tpslOrderLockKey(args.orderId),
      AMEND_LOCK_TTL_MS,
      async (token): Promise<PerpPositionTpslAmendResult> => {
        const renew = lockRenewer(
          [[tpslOrderLockKey(args.orderId), token]],
          AMEND_LOCK_TTL_MS,
        );
        const lockRenewFailed = () =>
          amendFail(lockRenewFailureStatus(renew.failure), renew.failure);
        const client = getAdapter(exchange).createPrivateClient(
          resolved.credentials,
          optionAdapterConfig(exchange),
        );
        try {
          const groups = await withTimeout(
            client.getPositionTpsl?.('perp') ?? Promise.resolve([]),
            READ_TIMEOUT_MS,
          );
          const legs = groups
            .filter((g) => g.symbol === symbol)
            .flatMap((g) => g.legs)
            .filter((l) => l.orderId === args.orderId);
          if (legs.length === 0) return amendFail(422, 'order_gone');
          if (!(await renew())) return lockRenewFailed();

          const tp = legs.find((l) => l.leg === 'takeProfit');
          const sl = legs.find((l) => l.leg === 'stopLoss');
          const tpNamed =
            args.takeProfitTriggerPrice !== undefined ||
            args.takeProfitExecution !== undefined ||
            args.takeProfitOrderPrice !== undefined ||
            args.takeProfitTriggerSource !== undefined;
          const slNamed =
            args.stopLossTriggerPrice !== undefined ||
            args.stopLossExecution !== undefined ||
            args.stopLossOrderPrice !== undefined ||
            args.stopLossTriggerSource !== undefined;
          if (tpNamed && !tp) return amendFail(422, 'tpsl_leg_not_found');
          if (slNamed && !sl) return amendFail(422, 'tpsl_leg_not_found');

          let livePositionsRead:
            | ReturnType<typeof client.getPositions>
            | undefined;
          const livePositions = () => {
            livePositionsRead ??= withTimeout(
              client.getPositions('perp'),
              READ_TIMEOUT_MS,
            );
            return livePositionsRead;
          };
          const sideCheck = await positionSideFor(
            account.id,
            symbol,
            groups,
            args,
            () =>
              livePositions().then((list) =>
                list.map((p) => ({ symbol: p.ref.symbol, side: p.side })),
              ),
          );
          if (!(await renew())) return lockRenewFailed();
          const meta = await perpInstrumentMeta(
            exchange,
            symbol,
            account.simulated,
          ).catch(() => undefined);
          const tick = meta?.tickSize ?? 0;
          let tpNext = args.takeProfitTriggerPrice;
          let slNext = args.stopLossTriggerPrice;
          const legSrc = (
            leg: PositionTpslLeg | undefined,
            want: 'last' | 'mark' | 'index' | undefined,
          ): 'last' | 'mark' | 'index' | undefined =>
            leg && want !== undefined && want !== leg.source ? want : undefined;
          const tpSrc = legSrc(tp, args.takeProfitTriggerSource);
          const slSrc = legSrc(sl, args.stopLossTriggerSource);
          const refFor = (
            leg: PositionTpslLeg | undefined,
            want: PerpPlanTriggerSource | undefined,
          ) =>
            currentRefPrice(
              exchange,
              symbol,
              account.simulated,
              want ?? leg?.source ?? 'mark',
            );
          const [tpRefRaw, slRefRaw] = await Promise.all([
            refFor(tp, args.takeProfitTriggerSource),
            refFor(sl, args.stopLossTriggerSource),
          ]);
          const tpRef =
            tpRefRaw !== undefined && tpRefRaw > 0 ? tpRefRaw : undefined;
          const slRef =
            slRefRaw !== undefined && slRefRaw > 0 ? slRefRaw : undefined;
          if (tick > 0) {
            if (tpNext !== undefined && tpRef !== undefined) {
              const a = alignTriggerAway(Number(tpNext), tpRef, tick);
              if (a === undefined)
                return amendFail(422, 'tp_trigger_side_invalid');
              tpNext = gridDecimalString(a, tick);
            }
            if (slNext !== undefined && slRef !== undefined) {
              const a = alignTriggerAway(Number(slNext), slRef, tick);
              if (a === undefined)
                return amendFail(422, 'sl_trigger_side_invalid');
              slNext = gridDecimalString(a, tick);
            }
          }
          if (sideCheck) {
            const long = sideCheck === 'long';
            const tpCheck =
              tpNext ?? (tpSrc !== undefined ? tp?.triggerPrice : undefined);
            const slCheck =
              slNext ?? (slSrc !== undefined ? sl?.triggerPrice : undefined);
            if (
              tpCheck !== undefined &&
              tpRef !== undefined &&
              Number(tpCheck) > tpRef !== long
            ) {
              return amendFail(422, 'tp_trigger_side_invalid');
            }
            if (
              slCheck !== undefined &&
              slRef !== undefined &&
              Number(slCheck) < slRef !== long
            ) {
              return amendFail(422, 'sl_trigger_side_invalid');
            }
            if (slNext !== undefined) {
              const liquidationPrice = await snapshotLiquidationPrice(
                account.id,
                symbol,
                sideCheck,
              );
              if (
                slBeyondLiquidation({
                  triggerPrice: Number(slNext),
                  liquidationPrice,
                  side: sideCheck,
                })
              ) {
                return amendFail(422, 'sl_beyond_liquidation');
              }
            }
          }

          const unchanged = (
            next: string | undefined,
            cur: string | undefined,
          ) =>
            next !== undefined &&
            (tick > 0
              ? sameStep(Number(next), Number(cur), tick)
              : Number(next) === Number(cur));
          const tpTrigChanged =
            tpNext !== undefined && !unchanged(tpNext, tp?.triggerPrice);
          const slTrigChanged =
            slNext !== undefined && !unchanged(slNext, sl?.triggerPrice);

          type LegTarget = {
            execution?: 'market' | 'limit';
            price?: string;
            changed: boolean;
          };
          const legExec = (
            leg: PositionTpslLeg | undefined,
            wantExec: 'market' | 'limit' | undefined,
            wantPrice: string | undefined,
            which: 'tp' | 'sl',
          ): LegTarget | { error: string } => {
            if (!leg) return { changed: false };
            if (wantExec === undefined && wantPrice === undefined) {
              return { changed: false };
            }
            const target = wantExec ?? leg.execution;
            if (target === 'market') {
              if (wantPrice !== undefined) {
                return { error: `${which}_execution_not_amendable` };
              }
              return {
                ...(wantExec !== undefined
                  ? { execution: 'market' as const }
                  : {}),
                changed: wantExec !== undefined && leg.execution !== 'market',
              };
            }
            const price =
              wantPrice ??
              (leg.execution === 'limit' ? leg.orderPrice : undefined);
            if (price === undefined || !(Number(price) > 0)) {
              return { error: `${which}_order_price_required` };
            }
            const execChanged =
              wantExec !== undefined && leg.execution !== 'limit';
            const priceChanged =
              execChanged ||
              (wantPrice !== undefined &&
                !unchanged(wantPrice, leg.orderPrice));
            return {
              ...(wantExec !== undefined
                ? { execution: 'limit' as const }
                : {}),
              ...(execChanged || priceChanged ? { price } : {}),
              changed: execChanged || priceChanged,
            };
          };
          const tpExec = legExec(
            tp,
            args.takeProfitExecution,
            args.takeProfitOrderPrice,
            'tp',
          );
          if ('error' in tpExec) return amendFail(422, tpExec.error);
          const slExec = legExec(
            sl,
            args.stopLossExecution,
            args.stopLossOrderPrice,
            'sl',
          );
          if ('error' in slExec) return amendFail(422, slExec.error);

          if (
            amendLimitBeyondTrigger(sideCheck, tp, tpNext, tpExec) ||
            amendLimitBeyondTrigger(sideCheck, sl, slNext, slExec)
          ) {
            return amendFail(422, 'limit_price_beyond_trigger');
          }

          const tpChanged =
            tpTrigChanged || tpExec.changed || tpSrc !== undefined;
          const slChanged =
            slTrigChanged || slExec.changed || slSrc !== undefined;
          if (!tpChanged && !slChanged) return amendFail(422, 'no_changes');

          const legPayload = (
            leg: PositionTpslLeg | undefined,
            next: string | undefined,
            target: LegTarget,
            nextSource: 'last' | 'mark' | 'index' | undefined,
          ) => {
            if (!leg) return undefined;
            const execTarget = target.execution ?? leg.execution;
            return {
              triggerPrice: next ?? leg.triggerPrice,
              ...(nextSource !== undefined
                ? { triggerSource: nextSource }
                : {}),
              ...(target.execution !== undefined
                ? { execution: target.execution }
                : {}),
              ...(execTarget === 'limit'
                ? (target.price ?? leg.orderPrice)
                  ? { price: (target.price ?? leg.orderPrice) as string }
                  : {}
                : {}),
            };
          };

          const tpPayload = tpChanged
            ? legPayload(tp, tpNext, tpExec, tpSrc)
            : undefined;
          const slPayload = slChanged
            ? legPayload(sl, slNext, slExec, slSrc)
            : undefined;
          const qty = await amendQuantityFor({
            legQuantity: tp?.quantity ?? sl?.quantity,
            side: sideCheck,
            symbol,
            livePositions,
          });
          if (!(await renew())) return lockRenewFailed();
          const auditRows = (outcome: 'accepted' | 'ack_unknown') =>
            positionAmendAuditRows({
              userId,
              exchangeAccountId: account.id,
              exchange,
              simulated: account.simulated,
              symbol,
              positionSide: sideCheck,
              orderId: args.orderId,
              changes: [
                ...(tp && tpPayload && tpChanged
                  ? [
                      {
                        before: tp,
                        payload: { ...tpPayload, quantity: qty.quantity },
                      },
                    ]
                  : []),
                ...(sl && slPayload && slChanged
                  ? [
                      {
                        before: sl,
                        payload: { ...slPayload, quantity: qty.quantity },
                      },
                    ]
                  : []),
              ],
              outcome,
            });
          if (!(await renew())) return lockRenewFailed();
          try {
            await withTimeout(
              client.amendPositionTpsl?.({
                ref: { exchange, marketType: 'perp', symbol },
                orderId: args.orderId,
                ...(tpPayload ? { takeProfit: tpPayload } : {}),
                ...(slPayload ? { stopLoss: slPayload } : {}),
                ...(qty.quantity ? { quantity: qty.quantity } : {}),
              }) ??
                Promise.reject(
                  new UnsupportedError(
                    exchange,
                    'amendPositionTpsl',
                    'amendPositionTpsl unavailable',
                  ),
                ),
              AMEND_TIMEOUT_MS,
            );
          } catch (e) {
            const outcome = amendFailureOutcome(e);
            if (outcome) {
              await recordPerpTpslAmendments(auditRows(outcome));
              return {
                ...amendFail(502, upstreamMsg(e)),
                ackUnknown: true as const,
              };
            }
            throw e;
          }
          await recordPerpTpslAmendments(auditRows('accepted'));
          console.log(
            `[audit] perp position tpsl amended user=${userId} exchange=${exchange} symbol=${symbol} orderId=${args.orderId} tp=${args.takeProfitTriggerPrice ?? '-'} sl=${args.stopLossTriggerPrice ?? '-'} tpExec=${args.takeProfitExecution ?? '-'} slExec=${args.stopLossExecution ?? '-'} tpSrc=${tpSrc ?? '-'} slSrc=${slSrc ?? '-'}${qty.cappedFrom ? ` qty=${qty.quantity}(capped from ${qty.cappedFrom})` : ''}`,
          );
          await patchPositionTpslMirror(account.id, args.orderId, {
            ...(tpPayload ? { takeProfit: tpPayload } : {}),
            ...(slPayload ? { stopLoss: slPayload } : {}),
          });
          return { ok: true };
        } catch (e) {
          if (e instanceof OrderGoneError) return amendFail(422, 'order_gone');
          if (e instanceof InvalidOrderError) return amendFail(422, e.reason);
          if (e instanceof PermissionError) {
            return amendFail(422, 'trade_permission_missing');
          }
          if (e instanceof AuthError) return amendFail(422, authFailureCode(e));
          return amendFail(502, upstreamMsg(e));
        } finally {
          await client.close().catch(() => {});
        }
      },
    );
  } catch (e) {
    if (e instanceof LockUnavailableError) {
      return amendFail(503, 'lock_unavailable');
    }
    throw e;
  }
  if (!locked.acquired) return amendFail(409, 'amend_in_progress');
  return locked.value;
}

export async function patchPositionTpslMirror(
  exchangeAccountId: string,
  legOrderId: string,
  next: Partial<
    Record<
      PositionTpslLeg['leg'],
      {
        triggerPrice: string;
        triggerSource?: PositionTpslLeg['source'];
        execution?: PositionTpslLeg['execution'];
        price?: string;
      }
    >
  >,
): Promise<void> {
  try {
    markMirrorPatched('tpsl', exchangeAccountId);
    const rows = await db.query.perpPositions.findMany({
      where: eq(perpPositions.exchangeAccountId, exchangeAccountId),
      columns: { id: true, tpsl: true },
    });
    for (const r of rows) {
      if (!r.tpsl) continue;
      let touched = false;
      const legs = r.tpsl.map((l) => {
        if (l.orderId !== legOrderId) return l;
        const n = next[l.leg];
        if (!n) return l;
        touched = true;
        const execution = n.execution ?? l.execution;
        const { orderPrice: _stale, ...rest } = l;
        const orderPrice =
          execution === 'limit' ? (n.price ?? l.orderPrice) : undefined;
        return {
          ...rest,
          triggerPrice: n.triggerPrice,
          ...(n.triggerSource ? { source: n.triggerSource } : {}),
          execution,
          ...(orderPrice ? { orderPrice } : {}),
        };
      });
      if (!touched) continue;
      await db
        .update(perpPositions)
        .set({ tpsl: legs })
        .where(eq(perpPositions.id, r.id));
    }
  } catch (e) {
    console.warn(
      `[perp-position-tpsl] mirror patch failed account=${exchangeAccountId} leg=${legOrderId}: ${e instanceof Error ? e.message : e}`,
    );
  }
}

const AMEND_TIMEOUT_MS = 10_000;
const AMEND_LOCK_TTL_MS = 25_000;
const READ_TIMEOUT_MS = 8_000;

export type PerpPositionTpslCancelResult =
  | { ok: true; canceledLegs: ('takeProfit' | 'stopLoss')[] }
  | { ok: false; status: 422 | 501 | 502; error: string };

export async function cancelPerpPositionTpsl(
  userId: string,
  args: CancelPerpPositionTpslRequest,
): Promise<PerpPositionTpslCancelResult> {
  const { exchange, symbol } = args;
  if (!isPerpTradeExchange(exchange)) {
    return { ok: false, status: 501, error: 'exchange_not_supported' };
  }
  if (!canCancelAttachedPositionTpsl(exchange)) {
    return { ok: false, status: 422, error: 'cancel_not_supported' };
  }
  const resolved = await resolveOptionAccount(userId, exchange, args.accountId);
  if ('ok' in resolved) {
    return { ok: false, status: 422, error: resolved.error };
  }
  const client = getAdapter(exchange).createPrivateClient(
    resolved.credentials,
    optionAdapterConfig(exchange),
  );
  try {
    const groups = await withTimeout(
      client.getPositionTpsl?.('perp') ?? Promise.resolve([]),
      READ_TIMEOUT_MS,
    );
    return await cancelAttachedTpslWithClient({
      exchangeAccountId: resolved.row.id,
      client,
      userId,
      exchange,
      symbol,
      orderId: args.orderId,
      legs: groups
        .filter((g) => g.symbol === symbol)
        .flatMap((g) => g.legs)
        .filter((l) => l.orderId === args.orderId),
    });
  } catch (e) {
    return cancelTpslFailFrom(e);
  } finally {
    await client.close().catch(() => {});
  }
}

export async function cancelPositionTpslLegs(
  userId: string,
  args: CancelPerpPositionTpslRequest & {
    legs: readonly ('takeProfit' | 'stopLoss')[];
  },
): Promise<PerpPositionTpslCancelResult> {
  const { exchange, symbol } = args;
  if (!isPerpTradeExchange(exchange)) {
    return { ok: false, status: 501, error: 'exchange_not_supported' };
  }
  if (!canCancelAttachedPositionTpsl(exchange)) {
    return { ok: false, status: 422, error: 'cancel_not_supported' };
  }
  const resolved = await resolveOptionAccount(userId, exchange, args.accountId);
  if ('ok' in resolved) {
    return { ok: false, status: 422, error: resolved.error };
  }
  const client = getAdapter(exchange).createPrivateClient(
    resolved.credentials,
    optionAdapterConfig(exchange),
  );
  try {
    const groups = await withTimeout(
      client.getPositionTpsl?.('perp') ?? Promise.resolve([]),
      READ_TIMEOUT_MS,
    );
    const onOrder = groups
      .filter((g) => g.symbol === symbol)
      .flatMap((g) => g.legs)
      .filter((l) => l.orderId === args.orderId);
    const named = onOrder.filter((l) => args.legs.includes(l.leg));
    if (named.length === 0) {
      return { ok: false, status: 422, error: 'order_gone' };
    }
    return await cancelAttachedTpslWithClient({
      exchangeAccountId: resolved.row.id,
      client,
      userId,
      exchange,
      symbol,
      orderId: args.orderId,
      legs: client.cancelPositionTpsl ? named : onOrder,
    });
  } catch (e) {
    return cancelTpslFailFrom(e);
  } finally {
    await client.close().catch(() => {});
  }
}

function cancelTpslFailFrom(e: unknown): PerpPositionTpslCancelResult {
  if (e instanceof OrderGoneError) {
    return { ok: false, status: 422, error: 'order_gone' };
  }
  if (e instanceof InvalidOrderError) {
    return { ok: false, status: 422, error: e.reason };
  }
  if (e instanceof PermissionError) {
    return { ok: false, status: 422, error: 'trade_permission_missing' };
  }
  if (e instanceof AuthError) {
    return { ok: false, status: 422, error: authFailureCode(e) };
  }
  return { ok: false, status: 502, error: upstreamMsg(e) };
}

export async function dropPositionTpslMirrorLegs(
  exchangeAccountId: string,
  legOrderId: string,
  onlyLegs?: readonly ('takeProfit' | 'stopLoss')[],
): Promise<void> {
  try {
    markMirrorPatched('tpsl', exchangeAccountId);
    const rows = await db.query.perpPositions.findMany({
      where: eq(perpPositions.exchangeAccountId, exchangeAccountId),
      columns: { id: true, tpsl: true },
    });
    for (const r of rows) {
      if (!r.tpsl) continue;
      const legs = r.tpsl.filter(
        (l) =>
          l.orderId !== legOrderId ||
          (onlyLegs !== undefined && !onlyLegs.includes(l.leg)),
      );
      if (legs.length === r.tpsl.length) continue;
      await db
        .update(perpPositions)
        .set({ tpsl: legs })
        .where(eq(perpPositions.id, r.id));
    }
  } catch (e) {
    console.warn(
      `[perp-position-tpsl] mirror leg drop failed account=${exchangeAccountId} leg=${legOrderId}: ${e instanceof Error ? e.message : e}`,
    );
  }
}

async function cancelAttachedTpslWithClient(args: {
  exchangeAccountId: string;
  client: PrivateTradingClient;
  userId: string;
  exchange: PerpTradeExchange;
  symbol: string;
  orderId: string;
  legs: PositionTpslLeg[];
}): Promise<PerpPositionTpslCancelResult> {
  const { client, userId, exchange, symbol, orderId, legs } = args;
  if (legs.length === 0) {
    return { ok: false, status: 422, error: 'order_gone' };
  }
  const ref = { exchange, marketType: 'perp' as const, symbol };
  try {
    const canceledLegs = [...new Set(legs.map((l) => l.leg))];
    await withTimeout(
      client.cancelPositionTpsl
        ? client.cancelPositionTpsl({ ref, orderId, legs: canceledLegs })
        : client.cancelConditionalOrder(ref, orderId),
      AMEND_TIMEOUT_MS,
    );
    console.log(
      `[audit] perp position tpsl canceled user=${userId} exchange=${exchange} symbol=${symbol} orderId=${orderId} legs=${canceledLegs.join('+')}`,
    );
    await dropPositionTpslMirrorLegs(
      args.exchangeAccountId,
      orderId,
      canceledLegs,
    );
    return { ok: true, canceledLegs };
  } catch (e) {
    return cancelTpslFailFrom(e);
  }
}

export async function amendQuantityFor(args: {
  legQuantity: string | undefined;
  side: 'long' | 'short' | undefined;
  symbol: string;
  livePositions: () => Promise<
    { ref: { symbol: string }; side: 'long' | 'short'; quantity: string }[]
  >;
}): Promise<{ quantity: string | undefined; cappedFrom?: string }> {
  const { legQuantity, side, symbol } = args;
  if (legQuantity === undefined || side === undefined) {
    return { quantity: legQuantity };
  }
  let rows: { quantity: string }[];
  try {
    rows = (await args.livePositions()).filter(
      (p) =>
        p.ref.symbol === symbol && p.side === side && Number(p.quantity) > 0,
    );
  } catch {
    return { quantity: legQuantity };
  }
  const held = rows.length === 1 ? rows[0]?.quantity : undefined;
  if (held === undefined) return { quantity: legQuantity };
  return Number(legQuantity) > Number(held) * (1 + 1e-9)
    ? { quantity: held, cappedFrom: legQuantity }
    : { quantity: legQuantity };
}

async function positionSideFor(
  exchangeAccountId: string,
  symbol: string,
  groups: PositionTpsl[],
  args: AmendPerpPositionTpslRequest,
  livePositions?: () => Promise<{ symbol: string; side: 'long' | 'short' }[]>,
): Promise<'long' | 'short' | undefined> {
  const declared = groups.find(
    (g) =>
      g.symbol === symbol && g.legs.some((l) => l.orderId === args.orderId),
  )?.positionSide;
  if (declared) return declared;
  const rows = await db.query.perpPositions.findMany({
    where: and(
      eq(perpPositions.exchangeAccountId, exchangeAccountId),
      eq(perpPositions.symbol, symbol),
    ),
  });
  const sides = new Set(rows.map((r) => r.side));
  if (sides.size === 1) return rows[0]?.side;
  if (sides.size > 1 || !livePositions) return undefined;
  try {
    const live = (await livePositions()).filter((p) => p.symbol === symbol);
    const liveSides = new Set(live.map((p) => p.side));
    return liveSides.size === 1 ? live[0]?.side : undefined;
  } catch {
    return undefined;
  }
}

export async function firstCrossedLeg(
  exchange: PerpTradeExchange,
  symbol: string,
  simulated: boolean,
  specs: readonly ConditionalSpec[],
): Promise<string | undefined> {
  let ticker: Promise<Ticker | undefined> | undefined;
  for (const spec of specs) {
    if (!('trigger' in spec) || !spec.trigger) continue;
    const cross = legCrossLevel(spec);
    if (!cross) continue;
    const { level, direction } = cross;
    ticker ??= currentTicker(exchange, symbol, simulated);
    const ref = refFromTicker(
      await ticker,
      perpLegTriggerSource(spec.trigger.source),
    );
    if (ref === undefined) continue;
    const crossed = direction === 'risesTo' ? ref >= level : ref <= level;
    if (crossed) return `${spec.kind}@${direction}${level}`;
  }
  return undefined;
}

export async function snapshotLiquidationPrice(
  exchangeAccountId: string,
  symbol: string,
  side: 'long' | 'short',
): Promise<number | undefined> {
  const snaps = await db.query.perpPositions.findMany({
    where: and(
      eq(perpPositions.exchangeAccountId, exchangeAccountId),
      eq(perpPositions.symbol, symbol),
      eq(perpPositions.side, side),
    ),
  });
  const liqs = snaps
    .map((m) => Number((m.data as Position).liquidationPrice))
    .filter((n) => Number.isFinite(n) && n > 0);
  if (!liqs.length) return undefined;
  return side === 'long' ? Math.max(...liqs) : Math.min(...liqs);
}

export async function currentRefPrice(
  exchange: PerpTradeExchange,
  symbol: string,
  simulated: boolean,
  source: PerpPlanTriggerSource,
): Promise<number | undefined> {
  return refFromTicker(
    await currentTicker(exchange, symbol, simulated),
    source,
  );
}

async function currentTicker(
  exchange: PerpTradeExchange,
  symbol: string,
  simulated: boolean,
): Promise<Ticker | undefined> {
  try {
    return await cached(
      `perp:mark:${exchange}${marketEnvTag(exchange, simulated)}:${symbol}`,
      1_500,
      () =>
        getPublicClient(exchange, { simulated }).getTicker({
          exchange,
          marketType: 'perp',
          symbol,
        }),
    );
  } catch {
    return undefined;
  }
}

function refFromTicker(
  ticker: Ticker | undefined,
  source: PerpPlanTriggerSource,
): number | undefined {
  if (!ticker) return undefined;
  const n = refPriceOf(ticker, source);
  return n > 0 ? n : undefined;
}

const CANCEL_ALL_MAX_LEGS = 40;

const CANCEL_ALL_BUDGET_MS = 60_000;

const TPSL_LOCK_TTL_MS = 30_000;

export type PerpPositionTpslCancelAllOutcome =
  | { ok: true; items: PerpPositionTpslCancelItem[]; truncated?: boolean }
  | { ok: false; status: 409 | 422 | 501 | 503; error: string };

export async function cancelAllPerpPositionTpsl(
  userId: string,
  args: CancelAllPerpPositionTpslRequest,
): Promise<PerpPositionTpslCancelAllOutcome> {
  if (!isPerpTradeExchange(args.exchange)) {
    return { ok: false, status: 501, error: 'exchange_not_supported' };
  }
  const perpExchange: PerpTradeExchange = args.exchange;
  const resolved = await resolveOptionAccount(
    userId,
    perpExchange,
    args.accountId,
  );
  if ('ok' in resolved) {
    return { ok: false, status: 422, error: resolved.error };
  }
  const account = resolved.row;

  const side = await resolveCancelSide(account.id, args);
  if (!side) {
    return { ok: false, status: 422, error: 'position_side_required' };
  }

  const lockKey = closeLockKey(account.id, args.symbol);
  try {
    const outcome = await withRequiredLock(
      lockKey,
      TPSL_LOCK_TTL_MS,
      async (token) => {
        const renew = lockRenewer([[lockKey, token]], TPSL_LOCK_TTL_MS);
        const client = getAdapter(perpExchange).createPrivateClient(
          resolved.credentials,
          optionAdapterConfig(perpExchange),
        );
        try {
          const planLegs =
            (await planTpslByPosition(userId, [account.id])).get(
              `${account.id}:${args.symbol}:${side}`,
            ) ?? [];
          const platformLegs =
            (await platformTpslByPosition(userId, [account.id])).get(
              platformTpslKey(account.id, args.symbol, side, args.marginMode),
            ) ?? [];
          const attachedOrders: { orderId: string; legs: PositionTpslLeg[] }[] =
            [];
          let attachedReadFailed = false;
          if (canCancelAttachedPositionTpsl(perpExchange)) {
            const groups = await withTimeout(
              client.getPositionTpsl?.('perp') ?? Promise.resolve([]),
              READ_TIMEOUT_MS,
            ).catch((e: unknown) => {
              console.warn(
                `[perp-position-tpsl] cancel-all attached read failed account=${account.id} symbol=${args.symbol}: ${e instanceof Error ? e.message : e}`,
              );
              attachedReadFailed = true;
              return [];
            });
            const byOrder = new Map<string, PositionTpslLeg[]>();
            for (const g of groups) {
              if (g.symbol !== args.symbol) continue;
              if (g.positionSide !== undefined && g.positionSide !== side) {
                continue;
              }
              for (const leg of g.legs) {
                const cur = byOrder.get(leg.orderId);
                if (cur) cur.push(leg);
                else byOrder.set(leg.orderId, [leg]);
              }
            }
            for (const [orderId, legs] of byOrder) {
              attachedOrders.push({ orderId, legs });
            }
          }

          type Task =
            | { carrier: 'exchange'; id: string; legs: PositionTpslLeg[] }
            | { carrier: 'plan'; id: string }
            | { carrier: 'platform'; id: string };
          const tasks: Task[] = [
            ...attachedOrders.map((o) => ({
              carrier: 'exchange' as const,
              id: o.orderId,
              legs: o.legs,
            })),
            ...planLegs.map((l) => ({
              carrier: 'plan' as const,
              id: l.planOrderId,
            })),
            ...platformLegs.map((l) => ({
              carrier: 'platform' as const,
              id: l.conditionalId,
            })),
          ];
          const truncated = tasks.length > CANCEL_ALL_MAX_LEGS;
          const batch = tasks.slice(0, CANCEL_ALL_MAX_LEGS);

          const startedAt = Date.now();
          const items: PerpPositionTpslCancelItem[] = [];
          let budgetExceeded = false;
          for (const [i, task] of batch.entries()) {
            if (!(await renew())) {
              items.push(
                ...batch.slice(i).map((rest) => ({
                  carrier: rest.carrier,
                  id: rest.id,
                  ok: false,
                  error: renew.failure,
                })),
              );
              break;
            }
            if (Date.now() - startedAt > CANCEL_ALL_BUDGET_MS) {
              budgetExceeded = true;
              break;
            }
            items.push(
              await cancelOneProtectionLeg({
                task,
                client,
                userId,
                exchangeAccountId: account.id,
                exchange: perpExchange,
                symbol: args.symbol,
              }),
            );
          }
          await cancelOrphanedBackstops(
            {
              userId,
              accountId: account.id,
              symbol: args.symbol,
              side,
              ...(args.marginMode ? { marginMode: args.marginMode } : {}),
            },
            { all: true },
          );
          return {
            items,
            truncated:
              truncated ||
              budgetExceeded ||
              attachedReadFailed ||
              items.length < batch.length,
          };
        } finally {
          await client.close?.().catch(() => {});
        }
      },
    );
    if (!outcome.acquired) {
      return { ok: false, status: 409, error: 'close_in_progress' };
    }
    const { items, truncated } = outcome.value;
    console.log(
      `[audit] perp position tpsl cancel-all user=${userId} exchange=${perpExchange} symbol=${args.symbol} side=${side} legs=${items.length} ok=${items.filter((i) => i.ok).length} truncated=${truncated}`,
    );
    return {
      ok: true,
      items,
      ...(truncated ? { truncated: true } : {}),
    };
  } catch (e) {
    if (e instanceof LockUnavailableError) {
      return { ok: false, status: 503, error: 'lock_unavailable' };
    }
    throw e;
  }
}

async function cancelOneProtectionLeg(args: {
  task:
    | { carrier: 'exchange'; id: string; legs: PositionTpslLeg[] }
    | { carrier: 'plan'; id: string }
    | { carrier: 'platform'; id: string };
  client: PrivateTradingClient;
  userId: string;
  exchangeAccountId: string;
  exchange: PerpTradeExchange;
  symbol: string;
}): Promise<PerpPositionTpslCancelItem> {
  const { task, client, userId, exchangeAccountId, exchange, symbol } = args;
  if (task.carrier === 'exchange') {
    const r = await cancelAttachedTpslWithClient({
      exchangeAccountId,
      client,
      userId,
      exchange,
      symbol,
      orderId: task.id,
      legs: task.legs,
    });
    return r.ok
      ? {
          carrier: 'exchange',
          id: task.id,
          ok: true,
          canceledLegs: r.canceledLegs,
        }
      : { carrier: 'exchange', id: task.id, ok: false, error: r.error };
  }
  if (task.carrier === 'plan') {
    const r = await cancelPlanOrderWithClient({
      client,
      userId,
      exchangeAccountId,
      exchange,
      symbol,
      planOrderId: task.id,
    });
    return r.ok
      ? { carrier: 'plan', id: task.id, ok: true }
      : { carrier: 'plan', id: task.id, ok: false, error: r.error };
  }
  const r = await cancelConditionalOrder(userId, task.id);
  return r.ok
    ? { carrier: 'platform', id: task.id, ok: true }
    : { carrier: 'platform', id: task.id, ok: false, error: r.error };
}

async function resolveCancelSide(
  exchangeAccountId: string,
  args: CancelAllPerpPositionTpslRequest,
): Promise<'long' | 'short' | undefined> {
  if (args.positionSide) return args.positionSide;
  const rows = await db.query.perpPositions.findMany({
    where: and(
      eq(perpPositions.exchangeAccountId, exchangeAccountId),
      eq(perpPositions.symbol, args.symbol),
    ),
    columns: { side: true },
  });
  const sides = new Set(rows.map((r) => r.side));
  return sides.size === 1 ? rows[0]?.side : undefined;
}
