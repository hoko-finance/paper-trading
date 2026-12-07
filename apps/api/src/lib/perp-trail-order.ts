import { createHash } from 'node:crypto';
import { schema } from '@hoko/db';
import type {
  ConditionalSpec,
  PerpTrailOrderRequest,
  PerpTrailOrderResult,
} from '@hoko/schemas';
import {
  absDistanceWithinBound,
  alignTriggerAwayFromAnchor,
  perpLegTriggerSource,
  perpTrailOrderDigestInput,
  slBeyondLiquidation,
} from '@hoko/schemas';
import { and, eq } from 'drizzle-orm';
import { insertTpslLegs } from './conditional-orders';
import { db } from './db';
import { decimalString, gridDecimalString, QTY_DP } from './decimal';
import { cached, getPublicClient, marketEnvTag } from './market';
import { resolveOptionAccount } from './option-order';
import {
  isInversePerp,
  isPerpTradeExchange,
  perpInstrumentMeta,
} from './perp-order';
import { refPriceOf } from './perp-plan';
import { snapshotLiquidationPrice } from './perp-position-tpsl';

const { conditionalOrders, perpPositions } = schema;

type Fail = { ok: false; status: 409 | 422 | 500 | 502; error: string };
const fail = (status: Fail['status'], error: string): Fail => ({
  ok: false,
  status,
  error,
});

export type PlacePerpTrailOrderResult =
  | { ok: true; result: PerpTrailOrderResult }
  | Fail;

function derivedTrailClientRef(userId: string, key: string): string {
  const digest = createHash('sha256')
    .update(`${key}:${userId}`)
    .digest('hex')
    .slice(0, 12);
  return `tr${digest}`;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as {
    code?: string;
    message?: string;
    cause?: { code?: string };
  } | null;
  if (e?.code === '23505' || e?.cause?.code === '23505') return true;
  return (
    typeof e?.message === 'string' &&
    e.message.includes('duplicate key value violates unique constraint')
  );
}

type ConditionalRow = typeof conditionalOrders.$inferSelect;

export function resolveTrailActivation(args: {
  side: 'long' | 'short';
  current: number;
  activationPrice: string | undefined;
  tickSize: number | undefined;
}): { activation: string; activateNow: boolean } {
  if (args.activationPrice === undefined) {
    return { activation: decimalString(args.current, 12), activateNow: true };
  }
  const activateNow = activationAlreadyMet({
    side: args.side,
    refPrice: args.current,
    activationPrice: Number(args.activationPrice),
  });
  if (activateNow || args.tickSize === undefined || !(args.tickSize > 0)) {
    return { activation: args.activationPrice, activateNow };
  }
  const aligned = alignTriggerAwayFromAnchor(
    Number(args.activationPrice),
    args.current,
    args.side === 'long',
    args.tickSize,
  );
  return {
    activation:
      aligned === undefined
        ? args.activationPrice
        : gridDecimalString(aligned, args.tickSize),
    activateNow,
  };
}

export function resolveTrailHardStop(args: {
  side: 'long' | 'short';
  current: number;
  hardStopPrice: string;
  tickSize: number | undefined;
  liquidationPrice: number | undefined;
}):
  | { ok: true; hardStopPrice: string }
  | { ok: false; error: 'hard_stop_crossed' | 'sl_beyond_liquidation' } {
  const raw = Number(args.hardStopPrice);
  const crossed =
    args.side === 'long' ? raw >= args.current : raw <= args.current;
  if (crossed) return { ok: false, error: 'hard_stop_crossed' };
  if (
    slBeyondLiquidation({
      triggerPrice: raw,
      liquidationPrice: args.liquidationPrice,
      side: args.side,
    })
  ) {
    return { ok: false, error: 'sl_beyond_liquidation' };
  }
  if (args.tickSize === undefined || !(args.tickSize > 0)) {
    return { ok: true, hardStopPrice: args.hardStopPrice };
  }
  const aligned = alignTriggerAwayFromAnchor(
    raw,
    args.current,
    args.side === 'short',
    args.tickSize,
  );
  if (aligned === undefined) return { ok: false, error: 'hard_stop_crossed' };
  if (
    slBeyondLiquidation({
      triggerPrice: aligned,
      liquidationPrice: args.liquidationPrice,
      side: args.side,
    })
  ) {
    return { ok: false, error: 'sl_beyond_liquidation' };
  }
  return {
    ok: true,
    hardStopPrice: gridDecimalString(aligned, args.tickSize),
  };
}

export function activationAlreadyMet(args: {
  side: 'long' | 'short' | undefined;
  refPrice: number;
  activationPrice: number;
}): boolean {
  if (!(args.refPrice > 0) || !(args.activationPrice > 0)) return false;
  if (args.refPrice === args.activationPrice) return true;
  if (args.side === undefined) return false;
  return args.side === 'long'
    ? args.refPrice >= args.activationPrice
    : args.refPrice <= args.activationPrice;
}

function resultFrom(
  row: ConditionalRow,
  simulated: boolean,
): { ok: true; result: PerpTrailOrderResult } | Fail {
  const spec = row.spec;
  if (
    (spec.kind !== 'tp' && spec.kind !== 'sl') ||
    !spec.trailing ||
    !spec.trigger
  ) {
    return fail(500, 'internal_error');
  }
  const callback =
    spec.trailing.callbackAbs !== undefined
      ? { type: 'abs' as const, value: spec.trailing.callbackAbs }
      : { type: 'pct' as const, value: spec.trailing.callbackPct ?? '0' };
  return {
    ok: true,
    result: {
      conditionalId: row.id,
      exchange: row.exchange,
      symbol: row.symbol,
      positionSide: spec.positionSide ?? 'long',
      quantity: spec.baseQty ?? '0',
      activationPrice: spec.trailing.activationPrice,
      immediateActivation: activationAlreadyMet({
        side: spec.positionSide,
        refPrice: Number(spec.trigger.refPrice ?? 0),
        activationPrice: Number(spec.trailing.activationPrice),
      }),
      ...(spec.trailing.hardStopPrice !== undefined
        ? { hardStopPrice: spec.trailing.hardStopPrice }
        : {}),
      triggerSource: perpLegTriggerSource(spec.trigger.source),
      callback,
      execution: spec.execution.type,
      simulated,
    },
  };
}

async function replayByClientRef(
  userId: string,
  clientRef: string,
  simulated: boolean,
  requestDigest?: string,
): Promise<PlacePerpTrailOrderResult | undefined> {
  const existing = await db.query.conditionalOrders.findFirst({
    where: and(
      eq(conditionalOrders.clientRef, clientRef),
      eq(conditionalOrders.userId, userId),
    ),
  });
  if (!existing) return undefined;
  if (
    requestDigest &&
    existing.requestDigest &&
    existing.requestDigest !== requestDigest
  ) {
    return fail(409, 'idempotency_conflict');
  }
  console.log(
    `[audit] perp trail order idempotent replay user=${userId} clientRef=${clientRef} id=${existing.id}`,
  );
  return resultFrom(existing, simulated);
}

export async function placePerpTrailOrder(
  userId: string,
  req: PerpTrailOrderRequest,
  opts: { idempotencyKey?: string } = {},
): Promise<PlacePerpTrailOrderResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(422, 'exchange_not_supported');
  }
  const resolved = await resolveOptionAccount(
    userId,
    req.exchange,
    req.accountId,
  );
  if ('ok' in resolved) return fail(422, resolved.error);
  const account = resolved.row;

  const clientRef = opts.idempotencyKey
    ? derivedTrailClientRef(userId, opts.idempotencyKey)
    : undefined;
  const requestDigest = opts.idempotencyKey
    ? createHash('sha256').update(perpTrailOrderDigestInput(req)).digest('hex')
    : undefined;
  if (clientRef) {
    const replay = await replayByClientRef(
      userId,
      clientRef,
      account.simulated,
      requestDigest,
    );
    if (replay) return replay;
  }

  const snapshots = await db.query.perpPositions.findMany({
    where: and(
      eq(perpPositions.exchangeAccountId, account.id),
      eq(perpPositions.symbol, req.symbol),
    ),
  });
  const matched = snapshots.filter(
    (s) =>
      (req.positionSide === undefined || s.side === req.positionSide) &&
      (req.marginMode === undefined || s.marginMode === req.marginMode),
  );
  if (matched.length === 0) return fail(422, 'no_position');
  if (new Set(matched.map((s) => s.side)).size > 1) {
    return fail(422, 'position_side_required');
  }
  if (new Set(matched.map((s) => s.marginMode)).size > 1) {
    return fail(422, 'margin_mode_required');
  }
  const side = matched[0]?.side;
  if (!side) return fail(422, 'no_position');
  const marginMode = matched[0]?.marginMode;
  const totalBaseQty = matched.reduce(
    (n, s) => n + (Number((s.data as { quantity?: string }).quantity) || 0),
    0,
  );
  if (!(totalBaseQty > 0)) return fail(422, 'no_position');
  const qty = Math.min(
    req.quantity !== undefined ? Number(req.quantity) : totalBaseQty,
    totalBaseQty,
  );
  if (!(qty > 0)) return fail(422, 'invalid_quantity');

  let grid: { tickSize: number; lotSize: number } | undefined;
  try {
    const meta = await perpInstrumentMeta(
      req.exchange,
      req.symbol,
      account.simulated,
    );
    if (isInversePerp(meta)) {
      return fail(422, 'inverse_contract_not_supported');
    }
    grid = { tickSize: meta.tickSize, lotSize: meta.lotSize };
  } catch {}
  const qtyAligned =
    grid && grid.lotSize > 0
      ? Math.floor(qty / grid.lotSize + 1e-9) * grid.lotSize
      : qty;
  if (!(qtyAligned > 0)) return fail(422, 'invalid_quantity');

  let current: number;
  try {
    const ticker = await cached(
      `perp:mark:${req.exchange}${marketEnvTag(req.exchange, account.simulated)}:${req.symbol}`,
      1_500,
      () =>
        getPublicClient(req.exchange, {
          simulated: account.simulated,
        }).getTicker({
          exchange: req.exchange,
          marketType: 'perp',
          symbol: req.symbol,
        }),
    );
    current = refPriceOf(ticker, req.triggerSource);
  } catch {
    return fail(502, 'reference_price_unavailable');
  }
  if (!(current > 0)) return fail(502, 'reference_price_unavailable');
  const { activation, activateNow } = resolveTrailActivation({
    side,
    current,
    activationPrice: req.activationPrice,
    tickSize: grid?.tickSize,
  });

  let hardStopPrice: string | undefined;
  if (req.hardStopPrice !== undefined) {
    const hs = resolveTrailHardStop({
      side,
      current,
      hardStopPrice: req.hardStopPrice,
      tickSize: grid?.tickSize,
      liquidationPrice: await snapshotLiquidationPrice(
        account.id,
        req.symbol,
        side,
      ),
    });
    if (!hs.ok) return fail(422, hs.error);
    hardStopPrice = hs.hardStopPrice;
  }

  const absBound = {
    reference: Number(activation),
    lineBelow: side === 'long',
  };
  if (
    req.callback.type === 'abs' &&
    !absDistanceWithinBound({
      distance: Number(req.callback.value),
      ...absBound,
    })
  ) {
    return fail(422, 'callback_abs_too_large');
  }
  if (
    req.limitOffsetAbs !== undefined &&
    !absDistanceWithinBound({
      distance: Number(req.limitOffsetAbs),
      ...absBound,
    })
  ) {
    return fail(422, 'limit_offset_abs_too_large');
  }

  const direction =
    side === 'long' ? ('risesTo' as const) : ('fallsTo' as const);
  const legKind = req.kind ?? 'sl';
  const spec: ConditionalSpec = {
    kind: legKind,
    trigger: {
      source: req.triggerSource,
      direction,
      refPrice: decimalString(current, 12),
    },
    execution: {
      type: req.execution,
      ...(req.execution === 'limit' && req.limitOffsetPct !== undefined
        ? { limitOffsetPct: req.limitOffsetPct }
        : {}),
      ...(req.execution === 'limit' && req.limitOffsetAbs !== undefined
        ? { limitOffsetAbs: req.limitOffsetAbs }
        : {}),
    },
    ratioPct: '100',
    trailing: {
      activationPrice: activation,
      ...(req.callback.type === 'abs'
        ? { callbackAbs: req.callback.value }
        : { callbackPct: req.callback.value }),
      ...(hardStopPrice !== undefined ? { hardStopPrice } : {}),
    },
    anchorPremium: decimalString(current, 12),
    positionSide: side,
    ...(marginMode ? { marginMode } : {}),
    baseQty: decimalString(qtyAligned, QTY_DP),
  };

  let row: ConditionalRow | undefined;
  try {
    [row] = await insertTpslLegs(
      db,
      {
        userId,
        account,
        ref: { exchange: req.exchange, marketType: 'perp', symbol: req.symbol },
        legStatus: 'active',
        groupId: null,
        audit: false,
      },
      [
        {
          spec,
          ...(activateNow
            ? {
                state: {
                  trailingActivated: true,
                  trailingExtreme: decimalString(current, 12),
                },
              }
            : {}),
          ...(clientRef ? { clientRef } : {}),
          ...(requestDigest ? { requestDigest } : {}),
        },
      ],
    );
  } catch (err) {
    if (isUniqueViolation(err) && clientRef) {
      const replay = await replayByClientRef(
        userId,
        clientRef,
        account.simulated,
        requestDigest,
      );
      if (replay) return replay;
    }
    console.error(
      `[ALERT][perp-trail] create FAILED user=${userId} symbol=${req.symbol}: ${err instanceof Error ? err.message : err}`,
    );
    return fail(500, 'internal_error');
  }
  if (!row) return fail(500, 'internal_error');
  console.log(
    `[audit] perp trail order created user=${userId} id=${row.id} symbol=${req.symbol} side=${side} qty=${decimalString(qty, QTY_DP)} activation=${activation}${activateNow ? '(immediate)' : ''}${hardStopPrice !== undefined ? ` hardStop=${hardStopPrice}` : ''} callback=${req.callback.type}:${req.callback.value} execution=${req.execution} simulated=${account.simulated}`,
  );
  return resultFrom(row, account.simulated);
}
