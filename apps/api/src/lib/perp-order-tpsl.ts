import { schema } from '@hoko/db';
import type {
  ExchangeCredentials,
  PerpPositionMode,
} from '@hoko/exchange-adapters';
import {
  AuthError,
  getAdapter,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
  UnsupportedError,
} from '@hoko/exchange-adapters';
import type {
  AmendPerpOrderTpslRequest,
  AttachedTpslLegPatch,
  ExchangeId,
  PerpTpslLeg,
} from '@hoko/schemas';
import {
  alignTriggerAwayFromAnchor,
  limitOnFillSide,
  perpLegUp,
  slBeyondLiquidation,
} from '@hoko/schemas';
import { and, eq, sql } from 'drizzle-orm';
import { authFailureCode } from './auth-failure';
import { db } from './db';
import { gridDecimalString } from './decimal';
import {
  LockUnavailableError,
  tpslOrderLockKey,
  withRequiredLock,
} from './lock';
import {
  optionAdapterConfig,
  resolveOptionAccount,
  upstreamMsg,
  withTimeout,
} from './option-order';
import {
  isPerpTradeExchange,
  type PerpTradeExchange,
  perpInstrumentMeta,
  readFrozenTpslLegs,
} from './perp-order';
import {
  currentRefPrice,
  snapshotLiquidationPrice,
} from './perp-position-tpsl';
import {
  amendAckUnknown,
  amendFailureOutcome,
  attachedAmendAuditRows,
  recordPerpTpslAmendments,
} from './perp-tpsl-amendments';
import {
  nativeAttachIsOrderScoped,
  platformProtectionLive,
} from './perp-tpsl-carrier-gate';

const { orders } = schema;

const AMEND_TIMEOUT_MS = 10_000;
const VERIFY_TIMEOUT_MS = 4_000;
const AMEND_LOCK_TTL_MS = 20_000;

type Fail = {
  ok: false;
  status: 409 | 422 | 500 | 501 | 502 | 503;
  error: string;
  ackUnknown?: true;
};
const fail = (status: Fail['status'], error: string): Fail => ({
  ok: false,
  status,
  error,
});

export type AmendPerpOrderTpslResult = { ok: true; legs: PerpTpslLeg[] } | Fail;

export type AttachedLegPlan =
  | { kind: 'set'; leg: PerpTpslLeg; price?: string }
  | { kind: 'remove' }
  | { kind: 'remove_local' }
  | { kind: 'keep' }
  | { kind: 'reject'; error: string };

export function planAttachedLeg(args: {
  leg: 'takeProfit' | 'stopLoss';
  patch: AttachedTpslLegPatch | undefined;
  current: PerpTpslLeg[];
  side: 'buy' | 'sell';
  anchor: number;
  tick: number;
}): AttachedLegPlan {
  const { leg, patch, current, side, anchor, tick } = args;
  if (!patch) return { kind: 'keep' };
  if ('remove' in patch) {
    const local = current.find((l) => l.leg === leg);
    if (!local) return { kind: 'keep' };
    return local.registered === false
      ? { kind: 'remove_local' }
      : { kind: 'remove' };
  }
  const cur = current.find((l) => l.leg === leg && l.registered !== false);
  const up = perpLegUp(leg, side);
  const invalid =
    leg === 'takeProfit'
      ? 'tp_trigger_side_invalid'
      : 'sl_trigger_side_invalid';
  const rawPx = Number(patch.triggerPrice);
  if (up ? rawPx <= anchor : rawPx >= anchor) {
    return { kind: 'reject', error: invalid };
  }
  const aligned = alignTriggerAwayFromAnchor(rawPx, anchor, up, tick);
  if (aligned === undefined) return { kind: 'reject', error: invalid };
  const snapPx = (n: number): string => gridDecimalString(n, tick, 8);
  const triggerPrice = snapPx(aligned);
  const rawOrderPx =
    patch.execution === 'limit' && patch.price
      ? Number(patch.price)
      : undefined;
  if (
    rawOrderPx !== undefined &&
    !limitOnFillSide(side === 'buy' ? 'long' : 'short', rawPx, rawOrderPx)
  ) {
    return { kind: 'reject', error: 'limit_price_beyond_trigger' };
  }
  const nextOrderPrice =
    rawOrderPx === undefined
      ? undefined
      : snapPx(tick > 0 ? Math.round(rawOrderPx / tick) * tick : rawOrderPx);
  if (
    cur &&
    Number(cur.triggerPrice) === Number(triggerPrice) &&
    cur.source === patch.source &&
    (cur.orderPrice === undefined) === (nextOrderPrice === undefined) &&
    (nextOrderPrice === undefined ||
      Number(cur.orderPrice) === Number(nextOrderPrice))
  ) {
    return { kind: 'keep' };
  }
  return {
    kind: 'set',
    leg: {
      leg,
      triggerPrice,
      source: patch.source,
      carrier: 'native',
      ...(nextOrderPrice !== undefined ? { orderPrice: nextOrderPrice } : {}),
    },
    ...(nextOrderPrice !== undefined ? { price: nextOrderPrice } : {}),
  };
}

export function amendedAttachIsOrderScoped(args: {
  exchange: ExchangeId;
  positionMode: PerpPositionMode | null | undefined;
  orderStatus: string;
}): boolean {
  return (
    args.orderStatus === 'open' &&
    nativeAttachIsOrderScoped(args.exchange, 'order_amend', args.positionMode)
  );
}

export async function amendPerpOrderTpsl(
  userId: string,
  req: AmendPerpOrderTpslRequest,
  opts: {
    lockHeld?: boolean;
  } = {},
): Promise<AmendPerpOrderTpslResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const exchange: PerpTradeExchange = req.exchange;
  const caps = getAdapter(exchange).capabilities;
  if (!caps.orders.amendAttachedTpSl) {
    return fail(501, 'amend_attached_not_supported');
  }
  const resolved = await resolveOptionAccount(
    userId,
    req.exchange,
    req.accountId,
  );
  if ('ok' in resolved) return fail(resolved.status, resolved.error);
  const account = resolved.row;

  const row = await db.query.orders.findFirst({
    where: and(
      eq(orders.userId, userId),
      eq(orders.exchangeAccountId, account.id),
      eq(orders.exchange, req.exchange),
      eq(orders.marketType, 'perp'),
      eq(orders.exchangeOrderId, req.orderId),
    ),
  });
  if (!row) return fail(422, 'order_not_found');
  if (row.symbol !== req.symbol) return fail(422, 'order_not_found');
  if (row.status !== 'open' && row.status !== 'partiallyFilled') {
    return fail(422, 'order_gone');
  }
  if (row.reduceOnly) return fail(422, 'tpsl_reduce_only_unsupported');
  const raw = (row.raw ?? {}) as { tpslCarrier?: string };
  if (raw.tpslCarrier === 'platform') {
    return fail(422, 'tpsl_carrier_platform');
  }
  const frozen = readFrozenTpslLegs(row.raw) ?? [];
  const addsLeg = (['takeProfit', 'stopLoss'] as const).some((leg) => {
    const patch = req[leg];
    if (!patch || 'remove' in patch) return false;
    return !frozen.some((l) => l.leg === leg && l.registered !== false);
  });
  if (
    addsLeg &&
    !amendedAttachIsOrderScoped({
      exchange: req.exchange,
      positionMode: account.perpPositionMode,
      orderStatus: row.status,
    })
  ) {
    const conflict = await platformProtectionLive(
      account.id,
      req.symbol,
      row.side === 'buy' ? 'long' : 'short',
    );
    if (conflict) return fail(422, 'carrier_conflict_platform');
  }
  const anchor = Number(row.price);
  if (!(anchor > 0)) return fail(422, 'tpsl_anchor_unavailable');

  for (const leg of [req.takeProfit, req.stopLoss]) {
    if (leg && !('remove' in leg)) {
      if (!caps.conditional.triggerPriceSources.includes(leg.source)) {
        return fail(422, 'trigger_source_not_supported');
      }
    }
  }

  let tick = 0;
  try {
    tick = (
      await perpInstrumentMeta(req.exchange, req.symbol, account.simulated)
    ).tickSize;
  } catch {}

  const run = () =>
    amendLocked({
      userId,
      req: { ...req, exchange },
      row,
      credentials: resolved.credentials,
      anchor,
      tick,
      simulated: account.simulated,
    });
  if (opts.lockHeld) return run();
  let outcome:
    | { acquired: true; value: AmendPerpOrderTpslResult }
    | { acquired: false };
  try {
    outcome = await withRequiredLock(
      tpslOrderLockKey(row.id),
      AMEND_LOCK_TTL_MS,
      run,
    );
  } catch (e) {
    if (e instanceof LockUnavailableError) return fail(503, 'lock_unavailable');
    throw e;
  }
  if (!outcome.acquired) return fail(409, 'amend_in_progress');
  return outcome.value;
}

async function amendLocked(args: {
  userId: string;
  req: AmendPerpOrderTpslRequest & { exchange: PerpTradeExchange };
  row: typeof orders.$inferSelect;
  credentials: ExchangeCredentials;
  anchor: number;
  tick: number;
  simulated: boolean;
}): Promise<AmendPerpOrderTpslResult> {
  const { userId, req, row, anchor, tick } = args;
  const fresh = await db.query.orders.findFirst({
    where: eq(orders.id, row.id),
  });
  if (!fresh) return fail(422, 'order_not_found');
  if (fresh.status !== 'open' && fresh.status !== 'partiallyFilled') {
    return fail(422, 'order_gone');
  }
  const current = readFrozenTpslLegs(fresh.raw) ?? [];
  const side = fresh.side;

  const plan = (leg: 'takeProfit' | 'stopLoss') =>
    planAttachedLeg({
      leg,
      patch: leg === 'takeProfit' ? req.takeProfit : req.stopLoss,
      current,
      side,
      anchor,
      tick,
    });
  const tpPlan = plan('takeProfit');
  if (tpPlan.kind === 'reject') return fail(422, tpPlan.error);
  const slPlan = plan('stopLoss');
  if (slPlan.kind === 'reject') return fail(422, slPlan.error);
  if (tpPlan.kind === 'keep' && slPlan.kind === 'keep') {
    return fail(422, 'no_changes');
  }
  if (fresh.status === 'partiallyFilled') {
    const positionSide =
      side === 'buy' ? ('long' as const) : ('short' as const);
    const liquidationPrice = await snapshotLiquidationPrice(
      fresh.exchangeAccountId,
      req.symbol,
      positionSide,
    );
    for (const [leg, p] of [
      ['takeProfit', tpPlan],
      ['stopLoss', slPlan],
    ] as const) {
      if (p.kind !== 'set') continue;
      const price = Number(p.leg.triggerPrice);
      const refNow = await currentRefPrice(
        req.exchange,
        req.symbol,
        args.simulated,
        p.leg.source,
      );
      const up = perpLegUp(leg, side);
      if (refNow !== undefined && (up ? price <= refNow : price >= refNow)) {
        return fail(
          422,
          leg === 'takeProfit'
            ? 'tp_trigger_side_invalid'
            : 'sl_trigger_side_invalid',
        );
      }
      if (
        leg === 'stopLoss' &&
        slBeyondLiquidation({
          triggerPrice: price,
          liquidationPrice,
          side: positionSide,
        })
      ) {
        return fail(422, 'sl_beyond_liquidation');
      }
    }
  }

  const toAdapter = (p: AttachedLegPlan) =>
    p.kind === 'remove'
      ? ('remove' as const)
      : p.kind === 'set'
        ? {
            triggerPrice: p.leg.triggerPrice,
            source: p.leg.source,
            execution: p.price ? ('limit' as const) : ('market' as const),
            ...(p.price ? { price: p.price } : {}),
          }
        : undefined;
  const tpReq = toAdapter(tpPlan);
  const slReq = toAdapter(slPlan);
  const exchangeTouched = tpReq !== undefined || slReq !== undefined;

  const ref = {
    exchange: req.exchange,
    marketType: 'perp' as const,
    symbol: req.symbol,
  };
  const client = getAdapter(req.exchange).createPrivateClient(
    args.credentials,
    optionAdapterConfig(req.exchange),
  );
  const auditRows = (outcome: 'accepted' | 'ack_unknown') =>
    attachedAmendAuditRows({
      userId,
      order: fresh,
      exchangeOrderId: req.orderId,
      changes: (
        [
          ['takeProfit', tpPlan],
          ['stopLoss', slPlan],
        ] as const
      ).flatMap(([leg, p]) =>
        p.kind === 'set' || p.kind === 'remove'
          ? [
              {
                leg,
                before: current.find((l) => l.leg === leg),
                after: p.kind === 'set' ? p.leg : undefined,
              },
            ]
          : [],
      ),
      outcome,
    });
  try {
    if (exchangeTouched) {
      try {
        await withTimeout(
          client.amendAttachedTpsl?.({
            ref,
            orderId: req.orderId,
            side,
            ...(tpReq !== undefined ? { takeProfit: tpReq } : {}),
            ...(slReq !== undefined ? { stopLoss: slReq } : {}),
          }) ??
            Promise.reject(
              new UnsupportedError(
                req.exchange,
                'amendAttachedTpsl',
                'amendAttachedTpsl unavailable',
              ),
            ),
          AMEND_TIMEOUT_MS,
        );
      } catch (e) {
        const outcome = amendFailureOutcome(e);
        if (outcome) await recordPerpTpslAmendments(auditRows(outcome));
        throw e;
      }
      await recordPerpTpslAmendments(auditRows('accepted'));
    }

    let legs: PerpTpslLeg[] = [];
    for (const leg of ['takeProfit', 'stopLoss'] as const) {
      const p = leg === 'takeProfit' ? tpPlan : slPlan;
      if (p.kind === 'remove' || p.kind === 'remove_local') continue;
      if (p.kind === 'set') legs.push(p.leg);
      else {
        const kept = current.find((l) => l.leg === leg);
        if (kept) legs.push(kept);
      }
    }
    if (exchangeTouched && legs.length && client.getAttachedTpslState) {
      try {
        const state = await withTimeout(
          client.getAttachedTpslState(ref, req.orderId),
          VERIFY_TIMEOUT_MS,
        );
        legs = legs.map((l) =>
          state[l.leg] === undefined ? l : { ...l, registered: state[l.leg] },
        );
        const missing = legs.filter((l) => l.registered === false);
        if (missing.length) {
          console.error(
            `[perp-order-tpsl] exchange did not register attached tpsl order=${row.id} legs=${missing
              .map((l) => l.leg)
              .join(',')}`,
          );
        }
      } catch (e) {
        console.warn(
          `[perp-order-tpsl] tpsl verify failed order=${row.id}: ${
            e instanceof Error ? e.message : e
          }`,
        );
      }
    }
    await db
      .update(orders)
      .set({
        raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({
          tpsl: legs.length ? legs : null,
          tpslAmendedAt: Date.now(),
        })}::jsonb`,
        updatedAt: new Date(),
      })
      .where(eq(orders.id, row.id))
      .catch((e) => {
        console.warn(
          `[perp-order-tpsl] local sync failed order=${row.id}: ${e instanceof Error ? e.message : e}`,
        );
      });
    console.log(
      `[audit] perp order tpsl amended user=${userId} exchange=${req.exchange} exOrdId=${req.orderId} tp=${
        tpPlan.kind === 'set' ? tpPlan.leg.triggerPrice : tpPlan.kind
      } sl=${slPlan.kind === 'set' ? slPlan.leg.triggerPrice : slPlan.kind}`,
    );
    return { ok: true, legs };
  } catch (e) {
    if (e instanceof OrderGoneError) return fail(422, 'order_gone');
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return { ...fail(502, upstreamMsg(e)), ...amendAckUnknown(e) };
  } finally {
    await client.close().catch(() => {});
  }
}
