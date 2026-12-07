import { createHash } from 'node:crypto';
import { schema } from '@hoko/db';
import {
  AuthError,
  type ConditionalOrder,
  derivedClientOrderId,
  type ExchangeCredentials,
  generateClientOrderId,
  getAdapter,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
  type PrivateTradingClient,
  UnsupportedError,
} from '@hoko/exchange-adapters';
import type {
  AmendPerpPlanOrderRequest,
  AmendPerpPlanOrderTpslRequest,
  CancelPerpPlanOrderRequest,
  ConditionalSpec,
  ExchangeId,
  InstrumentRef,
  PerpPlanAttachedTpsl,
  PerpPlanOrder,
  PerpPlanOrderRequest,
  PerpPlanOrderResult,
  PerpPlanTriggerSource,
  PerpTpslLeg,
} from '@hoko/schemas';
import {
  alignTriggerAwayFromAnchor,
  limitOnFillSide,
  perpPlanOrderDigestInput,
  tpslAnchorPrice,
} from '@hoko/schemas';
import { LIVE_LEG_STATUSES } from '@hoko/tpsl-domain';
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { authFailureCode } from './auth-failure';
import { insertTpslLegs } from './conditional-orders';
import { db } from './db';
import {
  decimalString,
  gridDecimalString,
  PRICE_DP,
  snapDecimals,
} from './decimal';
import { isDuplicateClientOrderId } from './duplicate-clordid';
import type { LockRenewFailure } from './lock';
import { cached, getPublicClient, marketEnvTag } from './market';
import { notifyProtectionLegReaped } from './notify-events';
import {
  type Fail,
  isUniqueViolation,
  marketCircuitOpen,
  optionAdapterConfig,
  resolveOptionAccount,
  upstreamMsg,
  withTimeout,
} from './option-order';
import {
  captureLeverageFailure,
  InstrumentNotFound,
  isInversePerp,
  isPerpTradeExchange,
  leverageFailure,
  leveragePosSide,
  type PerpTradeExchange,
  perpInstrumentMeta,
  readPerpLeverage,
} from './perp-order';
import { planPerpTemplateTpsl, type planPerpTpsl } from './perp-tpsl';
import {
  amendAckUnknown,
  amendFailureOutcome,
  planAttachedAmendAuditRows,
  recordPerpTpslAmendments,
} from './perp-tpsl-amendments';
import {
  type OpeningCarrierConflict,
  openingCarrierConflict,
} from './perp-tpsl-carrier-gate';
import {
  isPreWriteTimeout,
  PRE_WRITE_TIMEOUT,
  PRE_WRITE_TIMEOUT_STATUS,
  rejectedReplayStatus,
} from './pre-write-timeout';
import { redis } from './redis';
import { markMirrorPatched } from './snapshot-watermark';

const {
  conditionalOrders,
  perpPlanOrderRequests,
  perpPlanOrders,
  tpslTemplates,
} = schema;

const fail = (status: Fail['status'], error: string): Fail => ({
  ok: false,
  status,
  error,
});

class LedgerPersistFailed extends Error {
  constructor() {
    super('order_persist_failed');
    this.name = 'LedgerPersistFailed';
  }
}

const PLACE_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;

export type PlacePerpPlanOrderResult =
  | { ok: true; result: PerpPlanOrderResult }
  | Fail;

export function refPriceOf(
  ticker: { last?: string; markPrice?: string; indexPrice?: string },
  source: PerpPlanTriggerSource,
): number {
  if (source === 'index') return Number(ticker.indexPrice);
  return Number(
    source === 'mark'
      ? (ticker.markPrice ?? ticker.last)
      : (ticker.last ?? ticker.markPrice),
  );
}

function perpRef(exchange: PerpTradeExchange, symbol: string): InstrumentRef {
  return { exchange, marketType: 'perp', symbol };
}

function privateClient(
  exchange: PerpTradeExchange,
  credentials: ExchangeCredentials,
): PrivateTradingClient {
  return getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
}

export function alignTriggerAway(
  raw: number,
  refPrice: number,
  tick: number,
): number | undefined {
  if (raw === refPrice) return undefined;
  const up = raw > refPrice;
  if (!(tick > 0)) return raw;
  const aligned = alignTriggerAwayFromAnchor(raw, refPrice, up, tick);
  return aligned === undefined ? undefined : snapDecimals(aligned, tick);
}

interface PlaceOpts {
  idempotencyKey?: string;
  ocoGroupId?: string;
  expectTriggerDirection?: 'risesTo' | 'fallsTo';
  beforeSubmit?: (() => Promise<boolean>) & {
    readonly failure?: LockRenewFailure;
  };
}

export function expectedPlanDirection(
  req: Pick<PerpPlanOrderRequest, 'triggerDirection'>,
  opts: Pick<PlaceOpts, 'expectTriggerDirection'>,
): 'risesTo' | 'fallsTo' | undefined {
  return opts.expectTriggerDirection ?? req.triggerDirection;
}

export async function placePerpPlanOrder(
  userId: string,
  req: PerpPlanOrderRequest,
  opts: PlaceOpts = {},
): Promise<PlacePerpPlanOrderResult> {
  const { exchange, symbol } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (req.execution === 'limit' && !(Number(req.price) > 0)) {
    return fail(422, 'limit_price_required');
  }
  if (!(Number(req.triggerPrice) > 0)) {
    return fail(422, 'trigger_price_required');
  }
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  if (opts.idempotencyKey) {
    const clOrdId = derivedClientOrderId(userId, opts.idempotencyKey);
    const existing = await db.query.perpPlanOrderRequests.findFirst({
      where: and(
        eq(perpPlanOrderRequests.clientOrderId, clOrdId),
        eq(perpPlanOrderRequests.userId, userId),
      ),
    });
    if (existing) {
      return replayPerpPlanOrder(
        userId,
        clOrdId,
        createHash('sha256')
          .update(perpPlanOrderDigestInput(req))
          .digest('hex'),
      );
    }
  }

  if (await marketCircuitOpen(exchange)) {
    return fail(422, 'exchange_market_unavailable');
  }

  const ref = perpRef(exchange, symbol);
  let meta: Awaited<ReturnType<typeof perpInstrumentMeta>>;
  try {
    meta = await perpInstrumentMeta(exchange, symbol, account.simulated);
  } catch (e) {
    if (e instanceof InstrumentNotFound) return fail(422, 'contract_not_found');
    return fail(502, upstreamMsg(e));
  }
  if (isInversePerp(meta)) return fail(422, 'inverse_contract_not_supported');
  const qty = Number(req.quantity);
  if (!(qty > 0)) return fail(422, 'invalid_quantity');
  if (meta.minTradeSize > 0 && qty < meta.minTradeSize) {
    return fail(422, 'MIN_SIZE_NOT_MET');
  }
  if (
    req.leverage !== undefined &&
    meta.maxLeverage > 0 &&
    req.leverage > meta.maxLeverage
  ) {
    return fail(422, 'LEVERAGE_EXCEEDED');
  }

  const caps = getAdapter(exchange).capabilities;
  if (!caps.conditional.triggerPriceSources.includes(req.triggerSource)) {
    return fail(422, 'trigger_source_not_supported');
  }

  let triggerPrice = req.triggerPrice;
  let triggerDirection: 'risesTo' | 'fallsTo' =
    req.side === 'buy' ? 'risesTo' : 'fallsTo';
  const expectDirection = expectedPlanDirection(req, opts);
  if (meta.tickSize > 0 || expectDirection) {
    let refPrice: number;
    try {
      const ticker = await cached(
        `perp:mark:${exchange}${marketEnvTag(exchange, account.simulated)}:${symbol}`,
        1_500,
        () =>
          getPublicClient(exchange, { simulated: account.simulated }).getTicker(
            ref,
          ),
      );
      refPrice = refPriceOf(ticker, req.triggerSource);
    } catch {
      return fail(422, 'trigger_ref_price_unavailable');
    }
    if (!(refPrice > 0)) return fail(422, 'trigger_ref_price_unavailable');
    let aligned = Number(req.triggerPrice);
    if (meta.tickSize > 0) {
      const a = alignTriggerAway(aligned, refPrice, meta.tickSize);
      if (a === undefined) return fail(422, 'trigger_price_at_market');
      aligned = a;
      triggerPrice = gridDecimalString(aligned, meta.tickSize);
    } else if (aligned === refPrice) {
      return fail(422, 'trigger_price_at_market');
    }
    triggerDirection = aligned > refPrice ? 'risesTo' : 'fallsTo';
    if (expectDirection && expectDirection !== triggerDirection) {
      return fail(422, 'trigger_price_crossed');
    }
  }

  let template: typeof tpslTemplates.$inferSelect | undefined;
  let tpslPlan: ReturnType<typeof planPerpTpsl> | undefined;
  let platformSpecs: ConditionalSpec[] | undefined;
  let platformLegs: PerpTpslLeg[] | undefined;
  if (req.templateId) {
    const found = await db.query.tpslTemplates.findFirst({
      where: and(
        eq(tpslTemplates.id, req.templateId),
        eq(tpslTemplates.userId, userId),
      ),
    });
    if (!found || found.deletedAt) return fail(422, 'template_not_found');
    if (found.scope !== 'perp') return fail(422, 'template_scope_mismatch');
    const anchor = decimalString(
      tpslAnchorPrice(
        req.side,
        req.execution === 'limit' ? Number(req.price) : undefined,
        Number(triggerPrice),
      ),
      PRICE_DP,
    );
    const planned = await planPerpTemplateTpsl({
      template: found,
      side: req.side,
      qty,
      anchorPrice: anchor,
      tickSize: meta.tickSize,
      marginMode: req.marginMode,
      nativeAvailable: caps.conditional.attachedTpSl === true,
      leverage: {
        known: req.leverage,
        side: leveragePosSide(req),
        read: () =>
          readPerpLeverage(exchange, credentials, ref, req.marginMode),
      },
    });
    if (!planned.ok) return fail(planned.status, planned.reason);
    template = found;
    tpslPlan = planned.tpslPlan;
    platformSpecs = planned.platformSpecs;
    platformLegs = planned.platformLegs;
  }

  if (platformSpecs && tpslPlan?.ok) {
    console.error(
      `[ALERT][perp-plan] tpsl carrier invariant violated template=${template?.id} user=${userId} symbol=${symbol}`,
    );
    return fail(422, 'tpsl_carrier_conflict');
  }

  if (template) {
    const probe = privateClient(exchange, credentials);
    let carrierConflict: OpeningCarrierConflict | undefined;
    try {
      carrierConflict = await openingCarrierConflict({
        client: probe,
        accountId: account.id,
        exchange,
        vehicle: 'plan',
        positionMode: account.perpPositionMode,
        symbol,
        openSide: req.side,
        carrier: platformSpecs ? 'platform' : 'native',
      });
    } finally {
      await probe.close().catch(() => {});
    }
    if (carrierConflict) {
      return fail(
        carrierConflict === 'carrier_check_unavailable' ? 502 : 422,
        carrierConflict,
      );
    }
  }

  const clientOrderId = opts.idempotencyKey
    ? derivedClientOrderId(userId, opts.idempotencyKey)
    : generateClientOrderId();
  const requestDigest = createHash('sha256')
    .update(perpPlanOrderDigestInput(req))
    .digest('hex');

  const intent: PerpPlanIntent = {
    symbol,
    side: req.side,
    quantity: req.quantity,
    triggerPrice,
    triggerSource: req.triggerSource,
    execution: req.execution,
    ...(req.execution === 'limit' && req.price ? { price: req.price } : {}),
    reduceOnly: req.reduceOnly ?? false,
    marginMode: req.marginMode,
    triggerDirection,
  };
  let ledgerId: string | undefined;
  try {
    const row = await db.transaction(async (tx) => {
      const [ledger] = await tx
        .insert(perpPlanOrderRequests)
        .values({
          userId,
          exchangeAccountId: account.id,
          exchange,
          symbol,
          clientOrderId,
          requestDigest,
          request: intent,
          ...(opts.ocoGroupId ? { ocoGroupId: opts.ocoGroupId } : {}),
        })
        .returning();
      if (!ledger) throw new LedgerPersistFailed();
      if (platformSpecs && template) {
        await insertTpslLegs(
          tx,
          {
            userId,
            account,
            ref,
            orderId: ledger.id,
            planRequestId: ledger.id,
          },
          platformSpecs,
        );
      }
      return ledger;
    });
    ledgerId = row.id;
  } catch (err) {
    if (err instanceof LedgerPersistFailed)
      return fail(502, 'order_persist_failed');
    if (!isUniqueViolation(err)) throw err;
    return replayPerpPlanOrder(userId, clientOrderId, requestDigest);
  }

  const client = privateClient(exchange, credentials);
  try {
    if (req.leverage !== undefined) {
      try {
        await withTimeout(
          client.setLeverage(
            ref,
            req.leverage,
            req.marginMode,
            req.side === 'buy' ? 'long' : 'short',
          ),
          READ_TIMEOUT_MS,
        );
      } catch (e) {
        console.warn(
          `[perp-plan] set leverage failed account=${account.id} symbol=${symbol}: ${e instanceof Error ? e.message : e}`,
        );
        const { status, reason } = leverageFailure(e);
        captureLeverageFailure(e, {
          reason,
          exchange,
          symbol,
          marginMode: req.marginMode,
          leverage: req.leverage,
        });
        await settleLedger(ledgerId, 'rejected', { error: reason });
        await cancelPlanPlatformLegs([ledgerId], 'plan_rejected');
        return fail(status, reason);
      }
    }

    if (opts.beforeSubmit) {
      const open = await opts.beforeSubmit().catch((e: unknown) => {
        console.warn(
          `[perp-plan] beforeSubmit failed clOrdId=${clientOrderId}: ${e instanceof Error ? e.message : e}`,
        );
        return false;
      });
      if (!open) {
        const reason = opts.beforeSubmit.failure ?? 'lock_lost';
        await settleLedger(ledgerId, 'rejected', { error: reason });
        await cancelPlanPlatformLegs([ledgerId], 'plan_rejected');
        return fail(409, reason);
      }
    }

    const placed = await withTimeout(
      client.placeConditionalOrder({
        ref,
        side: req.side,
        quantity: req.quantity,
        trigger: {
          source: req.triggerSource,
          price: triggerPrice,
          direction: triggerDirection,
        },
        execution: {
          type: req.execution,
          ...(req.execution === 'limit' ? { price: req.price } : {}),
        },
        marginMode: req.marginMode,
        ...(req.reduceOnly ? { reduceOnly: true } : {}),
        ...(tpslPlan?.ok && tpslPlan.plan.legs.length
          ? { attached: tpslPlan.plan.attached }
          : {}),
        clientOrderId,
      }),
      PLACE_TIMEOUT_MS,
    );

    if (template) {
      await db
        .update(tpslTemplates)
        .set({ lastUsedAt: new Date() })
        .where(eq(tpslTemplates.id, template.id))
        .catch((e) => {
          console.warn(
            `[perp-plan] template lastUsedAt update failed id=${template.id}: ${e instanceof Error ? e.message : e}`,
          );
        });
    }
    console.log(
      `[audit] perp plan order placed user=${userId} exchange=${exchange} planOrdId=${placed.conditionalOrderId} clOrdId=${clientOrderId} symbol=${symbol} side=${req.side} qty=${req.quantity} trigger=${triggerPrice}@${req.triggerSource} exec=${req.execution} lev=${req.leverage ?? '-'} mode=${req.marginMode} reduceOnly=${req.reduceOnly ?? false} simulated=${account.simulated}`,
    );

    let tpslResult: PerpPlanOrderResult['tpsl'];
    if (template && platformLegs) {
      tpslResult = {
        templateId: template.id,
        templateVersion: template.version,
        carrier: 'platform',
        attached: platformLegs.map((l) => ({ ...l, registered: true })),
      };
    } else if (template && tpslPlan?.ok) {
      tpslResult = {
        templateId: template.id,
        templateVersion: template.version,
        carrier: 'native',
        attached: tpslPlan.plan.legs,
      };
    }

    const result: PerpPlanOrderResult = {
      planOrderId: placed.conditionalOrderId,
      clientOrderId,
      exchange,
      symbol,
      side: req.side,
      quantity: req.quantity,
      triggerPrice,
      triggerSource: req.triggerSource,
      execution: req.execution,
      ...(req.execution === 'limit' && req.price ? { price: req.price } : {}),
      reduceOnly: req.reduceOnly ?? false,
      marginMode: req.marginMode,
      ...(req.leverage !== undefined ? { leverage: req.leverage } : {}),
      simulated: account.simulated,
      ...(tpslResult ? { tpsl: tpslResult } : {}),
    };
    await settleLedger(ledgerId, 'placed', { result });
    await seedPlanSnapshot(
      { id: account.id, userId, exchange },
      result,
      intent,
    );
    return { ok: true, result };
  } catch (err) {
    console.warn(
      `[perp-plan] place failed user=${userId} clOrdId=${clientOrderId} error=${err instanceof Error ? `${err.name}: ${err.message}` : err}`,
    );
    const duplicate = isDuplicateClientOrderId(err);
    const rejected =
      !duplicate &&
      (err instanceof InvalidOrderError ||
        err instanceof AuthError ||
        err instanceof PermissionError);
    if (rejected) {
      const reason =
        err instanceof InvalidOrderError
          ? err.reason
          : err instanceof AuthError
            ? authFailureCode(err)
            : 'trade_permission_missing';
      await settleLedger(ledgerId, 'rejected', { error: reason });
      await cancelPlanPlatformLegs(ledgerId ? [ledgerId] : [], 'plan_rejected');
      return fail(422, reason);
    }
    if (isPreWriteTimeout(err)) {
      await settleLedger(ledgerId, 'rejected', { error: PRE_WRITE_TIMEOUT });
      await cancelPlanPlatformLegs(ledgerId ? [ledgerId] : [], 'plan_rejected');
      return fail(PRE_WRITE_TIMEOUT_STATUS, PRE_WRITE_TIMEOUT);
    }
    await settleLedger(ledgerId, 'ack_unknown', {
      error: err instanceof Error ? `${err.name}: ${err.message}` : String(err),
    });
    return { ...fail(502, upstreamMsg(err)), ackUnknown: true };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function cancelPlanPlatformLegs(
  ledgerIds: string[],
  reason: 'plan_rejected' | 'plan_canceled',
): Promise<number> {
  if (!ledgerIds.length) return 0;
  try {
    const rows = await db
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: reason,
        revision: sql`${conditionalOrders.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          inArray(conditionalOrders.planRequestId, ledgerIds),
          eq(conditionalOrders.status, 'pending'),
          isNull(conditionalOrders.sourceOrderId),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (rows.length) {
      console.log(
        `[audit] plan platform legs canceled reason=${reason} ledgers=${ledgerIds.join(',')} legs=${rows.length}`,
      );
    }
    return rows.length;
  } catch (e) {
    console.warn(
      `[perp-plan] cancel platform legs failed ledgers=${ledgerIds.join(',')}: ${e instanceof Error ? e.message : e}`,
    );
    return 0;
  }
}

async function ledgerIdsOfPlanOrder(
  exchangeAccountId: string,
  planOrderId: string,
): Promise<string[]> {
  const rows = await db.query.perpPlanOrderRequests
    .findMany({
      where: and(
        eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
        eq(perpPlanOrderRequests.planOrderId, planOrderId),
      ),
      columns: { id: true },
    })
    .catch(() => []);
  return rows.map((r) => r.id);
}

async function hasLivePlanPlatformLegs(ledgerId: string): Promise<boolean> {
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.planRequestId, ledgerId),
      inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
    ),
    columns: { id: true },
    limit: 1,
  });
  return rows.length > 0;
}

async function settleLedger(
  ledgerId: string | undefined,
  status: 'placed' | 'rejected' | 'ack_unknown',
  patch: { result?: PerpPlanOrderResult; error?: string },
): Promise<void> {
  if (!ledgerId) return;
  await db
    .update(perpPlanOrderRequests)
    .set({
      status,
      ...(patch.result
        ? {
            result: patch.result,
            planOrderId: patch.result.planOrderId,
          }
        : {}),
      ...(patch.error ? { error: patch.error } : {}),
      updatedAt: new Date(),
    })
    .where(eq(perpPlanOrderRequests.id, ledgerId))
    .catch((e) => {
      console.warn(
        `[perp-plan] ledger settle failed id=${ledgerId} status=${status}: ${e instanceof Error ? e.message : e}`,
      );
    });
}

async function replayPerpPlanOrder(
  userId: string,
  clientOrderId: string,
  requestDigest: string,
): Promise<PlacePerpPlanOrderResult> {
  const existing = await db.query.perpPlanOrderRequests.findFirst({
    where: and(
      eq(perpPlanOrderRequests.clientOrderId, clientOrderId),
      eq(perpPlanOrderRequests.userId, userId),
    ),
  });
  if (!existing) return fail(502, 'order_persist_failed');
  if (existing.requestDigest !== requestDigest) {
    console.warn(
      `[perp-plan] idempotency conflict user=${userId} clOrdId=${clientOrderId} ledger=${existing.id}`,
    );
    return fail(409, 'idempotency_conflict');
  }
  console.log(
    `[audit] perp plan idempotent replay user=${userId} ledger=${existing.id} status=${existing.status}`,
  );
  if (existing.status === 'placed' && existing.result) {
    return { ok: true, result: existing.result as PerpPlanOrderResult };
  }
  if (existing.status === 'rejected') {
    return fail(
      rejectedReplayStatus(existing.error),
      existing.error ?? 'order_rejected',
    );
  }
  return { ...fail(502, 'plan_order_ack_unknown'), ackUnknown: true };
}

export interface PerpPlanIntent {
  symbol: string;
  side: 'buy' | 'sell';
  quantity: string;
  triggerPrice: string;
  triggerSource: PerpPlanTriggerSource;
  execution: 'market' | 'limit';
  price?: string;
  reduceOnly: boolean;
  marginMode: 'cross' | 'isolated';
  triggerDirection?: 'risesTo' | 'fallsTo';
}

export function sameDecimal(
  a: string | undefined,
  b: string | undefined,
): boolean {
  const x = Number(a);
  const y = Number(b);
  if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
  if (x === y) return true;
  return Math.abs(x - y) <= Math.max(Math.abs(x), Math.abs(y)) * 1e-9;
}

export function planIntentMatches(
  intent: PerpPlanIntent,
  o: ConditionalOrder,
): boolean {
  return (
    intent.symbol === o.ref.symbol &&
    sameDecimal(intent.quantity, o.request.quantity) &&
    sameDecimal(intent.triggerPrice, o.request.trigger.price)
  );
}

export interface PlanLedgerEntry {
  clientOrderId: string;
  side?: 'buy' | 'sell';
  reduceOnly?: boolean;
  marginMode?: 'cross' | 'isolated';
  leverage?: number;
  ackUnknown: boolean;
  declaredTpsl?: ('takeProfit' | 'stopLoss')[];
  platformTpsl?: PerpPlanAttachedTpsl;
  ocoGroupId?: string;
  triggerDirection?: 'risesTo' | 'fallsTo';
}

export interface PlanLedger {
  claim(o: ConditionalOrder): PlanLedgerEntry | undefined;
}

export async function resolvePlanLedger(
  account: { id: string; userId: string },
  open: ConditionalOrder[],
): Promise<PlanLedger> {
  const clientIds = [
    ...new Set(
      open.map((o) => o.clientOrderId).filter((id): id is string => !!id),
    ),
  ];
  const planIds = [
    ...new Set(
      open.map((o) => o.conditionalOrderId).filter((id): id is string => !!id),
    ),
  ];
  const keys: SQL[] = [
    ...(clientIds.length
      ? [inArray(perpPlanOrderRequests.clientOrderId, clientIds)]
      : []),
    ...(planIds.length
      ? [inArray(perpPlanOrderRequests.planOrderId, planIds)]
      : []),
    eq(perpPlanOrderRequests.status, 'ack_unknown'),
  ];
  const rows = await db.query.perpPlanOrderRequests.findMany({
    where: and(
      eq(perpPlanOrderRequests.userId, account.userId),
      eq(perpPlanOrderRequests.exchangeAccountId, account.id),
      or(...keys),
    ),
  });
  return indexPlanLedger(rows);
}

export function indexPlanLedger(
  rows: {
    clientOrderId: string;
    planOrderId: string | null;
    status: string;
    result: unknown;
    request?: unknown;
    ocoGroupId?: string | null;
  }[],
): PlanLedger {
  const byClientId = new Map<string, PlanLedgerEntry>();
  const byPlanId = new Map<string, PlanLedgerEntry>();
  const unresolved: { intent: PerpPlanIntent; entry: PlanLedgerEntry }[] = [];
  for (const r of rows) {
    const result = r.result as PerpPlanOrderResult | null;
    const intent = (r.request ?? null) as PerpPlanIntent | null;
    const ackUnknown = r.status === 'ack_unknown';
    const fields = result
      ? {
          side: result.side,
          reduceOnly: result.reduceOnly,
          ...(result.marginMode ? { marginMode: result.marginMode } : {}),
          ...(result.leverage !== undefined
            ? { leverage: result.leverage }
            : {}),
        }
      : intent
        ? {
            side: intent.side,
            reduceOnly: intent.reduceOnly,
            ...(intent.marginMode ? { marginMode: intent.marginMode } : {}),
          }
        : {};
    const declared =
      result?.tpsl && (result.tpsl.carrier ?? 'native') === 'native'
        ? result.tpsl.attached.map((l) => l.leg)
        : undefined;
    const platformTpsl =
      result?.tpsl && result.tpsl.carrier === 'platform'
        ? result.tpsl
        : undefined;
    const entry: PlanLedgerEntry = {
      clientOrderId: r.clientOrderId,
      ...fields,
      ...(declared?.length ? { declaredTpsl: declared } : {}),
      ...(platformTpsl ? { platformTpsl } : {}),
      ...(r.ocoGroupId ? { ocoGroupId: r.ocoGroupId } : {}),
      ...(intent?.triggerDirection
        ? { triggerDirection: intent.triggerDirection }
        : {}),
      ackUnknown,
    };
    byClientId.set(r.clientOrderId, entry);
    if (r.planOrderId) byPlanId.set(r.planOrderId, entry);
    if (ackUnknown && !r.planOrderId && intent) {
      unresolved.push({ intent, entry });
    }
  }
  const consumed = new Set<PlanLedgerEntry>();
  return {
    claim: (o) => {
      const byKey =
        (o.clientOrderId ? byClientId.get(o.clientOrderId) : undefined) ??
        byPlanId.get(o.conditionalOrderId);
      if (byKey) return byKey;
      const hits = unresolved.filter(
        (u) => !consumed.has(u.entry) && planIntentMatches(u.intent, o),
      );
      if (hits.length !== 1) return undefined;
      const hit = hits[0] as (typeof unresolved)[number];
      consumed.add(hit.entry);
      console.log(
        `[perp-sync] plan order claimed by intent clOrdId=${hit.entry.clientOrderId} planOrdId=${o.conditionalOrderId} symbol=${o.ref.symbol}`,
      );
      return hit.entry;
    },
  };
}

export async function confirmPlanOrderAcked(
  acked: { clientOrderId: string; planOrderId: string }[],
): Promise<void> {
  if (acked.length === 0) return;
  let confirmed = 0;
  for (const { clientOrderId, planOrderId } of acked) {
    try {
      const updated = await db
        .update(perpPlanOrderRequests)
        .set({ status: 'placed', planOrderId, updatedAt: new Date() })
        .where(
          and(
            eq(perpPlanOrderRequests.clientOrderId, clientOrderId),
            eq(perpPlanOrderRequests.status, 'ack_unknown'),
          ),
        )
        .returning({ id: perpPlanOrderRequests.id });
      confirmed += updated.length;
    } catch (e) {
      console.warn(
        `[perp-sync] confirm ack_unknown plan order failed clOrdId=${clientOrderId}: ${e instanceof Error ? e.message : e}`,
      );
    }
  }
  if (confirmed) {
    console.log(
      `[perp-sync] confirmed ${confirmed} ack_unknown plan order(s) as placed (found live on exchange)`,
    );
  }
}

export function toPerpPlanOrder(
  exchange: ExchangeId,
  o: ConditionalOrder,
  local:
    | {
        side?: 'buy' | 'sell';
        reduceOnly?: boolean;
        marginMode?: 'cross' | 'isolated';
        leverage?: number;
        declaredTpsl?: ('takeProfit' | 'stopLoss')[];
        platformTpsl?: PerpPlanAttachedTpsl;
        ocoGroupId?: string;
        triggerDirection?: 'risesTo' | 'fallsTo';
      }
    | undefined,
): PerpPlanOrder {
  const unknown = new Set(o.unknownFields ?? []);
  const side = unknown.has('side') ? local?.side : o.request.side;
  const reduceOnly = unknown.has('reduceOnly')
    ? local?.reduceOnly
    : (o.request.reduceOnly ?? false);
  return {
    planOrderId: o.conditionalOrderId,
    ...(o.clientOrderId ? { clientOrderId: o.clientOrderId } : {}),
    exchange,
    symbol: o.ref.symbol,
    ...(side ? { side } : {}),
    quantity: o.request.quantity,
    triggerPrice: o.request.trigger.price,
    triggerSource: o.request.trigger.source,
    execution: o.request.execution.type,
    ...(o.request.execution.price ? { price: o.request.execution.price } : {}),
    ...(reduceOnly !== undefined ? { reduceOnly } : {}),
    ...(local?.marginMode ? { marginMode: local.marginMode } : {}),
    ...(local?.leverage !== undefined ? { leverage: local.leverage } : {}),
    ...(o.attached?.takeProfit
      ? { tpTriggerPrice: o.attached.takeProfit.triggerPrice }
      : {}),
    ...(o.attached?.stopLoss
      ? { slTriggerPrice: o.attached.stopLoss.triggerPrice }
      : {}),
    ...(local?.declaredTpsl?.length
      ? (() => {
          const missing = local.declaredTpsl.filter((leg) =>
            leg === 'takeProfit'
              ? !o.attached?.takeProfit
              : !o.attached?.stopLoss,
          );
          return missing.length ? { tpslMissing: missing } : {};
        })()
      : {}),
    ...(o.paused ? { paused: true } : {}),
    ...(o.createdTs ? { createdTs: o.createdTs } : {}),
    ...(local?.ocoGroupId ? { ocoGroupId: local.ocoGroupId } : {}),
    ...(local?.triggerDirection
      ? { triggerDirection: local.triggerDirection }
      : {}),
    ...(local?.platformTpsl ? { tpsl: local.platformTpsl } : {}),
  };
}

const OCO_REAP_GRACE_MS = 60_000;

function planRequestPositionSide(
  request: unknown,
): 'long' | 'short' | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const side = (request as { side?: unknown }).side;
  if (side === 'sell') return 'long';
  if (side === 'buy') return 'short';
  return undefined;
}

const PLAN_GONE_UNKNOWN_ALERT_MS = 10 * 60_000;

const planGoneSince = new Map<string, number>();

export interface OrphanPlanLegCandidate {
  id: string;
  planOrderId: string;
  symbol: string;
}

export async function orphanPlanLegCandidates(
  exchangeAccountId: string,
  livePlanOrderIds: ReadonlySet<string>,
  now = Date.now(),
): Promise<{ gone: OrphanPlanLegCandidate[]; stillLive: string[] }> {
  const rows = await db
    .selectDistinct({
      id: perpPlanOrderRequests.id,
      planOrderId: perpPlanOrderRequests.planOrderId,
      symbol: perpPlanOrderRequests.symbol,
      createdAt: perpPlanOrderRequests.createdAt,
    })
    .from(perpPlanOrderRequests)
    .innerJoin(
      conditionalOrders,
      eq(conditionalOrders.planRequestId, perpPlanOrderRequests.id),
    )
    .where(
      and(
        eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
        eq(perpPlanOrderRequests.status, 'placed'),
        isNotNull(perpPlanOrderRequests.planOrderId),
        eq(conditionalOrders.status, 'pending'),
        isNull(conditionalOrders.sourceOrderId),
      ),
    );
  const cutoff = now - OCO_REAP_GRACE_MS;
  const gone: OrphanPlanLegCandidate[] = [];
  const stillLive: string[] = [];
  for (const r of rows) {
    if (!r.planOrderId) continue;
    if (livePlanOrderIds.has(r.planOrderId)) {
      stillLive.push(r.id);
    } else if (r.createdAt.getTime() < cutoff) {
      gone.push({ id: r.id, planOrderId: r.planOrderId, symbol: r.symbol });
    }
  }
  return { gone, stillLive };
}

export function orphanPlanLegAction(
  state: 'triggered' | 'canceled' | 'live' | 'unknown',
): 'cancel' | 'ignore' | 'alert' | 'awaitClaim' {
  switch (state) {
    case 'canceled':
      return 'cancel';
    case 'triggered':
      return 'awaitClaim';
    case 'live':
      return 'ignore';
    default:
      return 'alert';
  }
}

export async function reapOrphanedPlanLegs(args: {
  account: { id: string; userId: string; exchange: ExchangeId };
  credentials: ExchangeCredentials;
  livePlanOrderIds: ReadonlySet<string>;
}): Promise<number> {
  const { account } = args;
  if (!isPerpTradeExchange(account.exchange)) return 0;
  await alertStuckUnackedPlanLegs(account.id);
  const { gone, stillLive } = await orphanPlanLegCandidates(
    account.id,
    args.livePlanOrderIds,
  );
  for (const id of stillLive) {
    planGoneSince.delete(id);
    planTriggeredUnclaimedSince.delete(id);
  }
  if (gone.length === 0) return 0;

  const client = privateClient(
    account.exchange as PerpTradeExchange,
    args.credentials,
  );
  let canceled = 0;
  try {
    if (!client.getConditionalOrderState) {
      for (const r of gone) alertIfGoneTooLong(r.id, account.id, r.symbol);
      return 0;
    }
    for (const r of gone) {
      const ref = perpRef(account.exchange as PerpTradeExchange, r.symbol);
      const state = await withTimeout(
        client.getConditionalOrderState(ref, r.planOrderId),
        READ_TIMEOUT_MS,
      ).catch((e) => {
        console.warn(
          `[perp-sync] orphan plan leg state unavailable planOrdId=${r.planOrderId}: ${e instanceof Error ? e.message : e}`,
        );
        return 'unknown' as const;
      });
      switch (orphanPlanLegAction(state)) {
        case 'cancel':
          canceled += await cancelPlanPlatformLegs([r.id], 'plan_canceled');
          planGoneSince.delete(r.id);
          planTriggeredUnclaimedSince.delete(r.id);
          break;
        case 'ignore':
          planGoneSince.delete(r.id);
          planTriggeredUnclaimedSince.delete(r.id);
          break;
        case 'awaitClaim':
          planGoneSince.delete(r.id);
          alertIfTriggeredUnclaimed(r.id, account.id, r.symbol);
          break;
        default:
          alertIfGoneTooLong(r.id, account.id, r.symbol);
      }
    }
    return canceled;
  } finally {
    await client.close().catch(() => {});
  }
}

function alertIfGoneTooLong(
  ledgerId: string,
  accountId: string,
  symbol: string,
): void {
  const now = Date.now();
  const since = planGoneSince.get(ledgerId) ?? now;
  planGoneSince.set(ledgerId, since);
  if (now - since <= PLAN_GONE_UNKNOWN_ALERT_MS) return;
  console.error(
    `[ALERT][perp-sync] plan order gone from exchange but outcome unknown planRequest=${ledgerId} account=${accountId} symbol=${symbol} ageSec=${Math.round((now - since) / 1000)} —— 平台腿仍 pending，载体互斥闸门会挡住该方向的补挂`,
  );
}

const PLAN_TRIGGERED_UNCLAIMED_ALERT_MS = 3 * 60_000;
const planTriggeredUnclaimedSince = new Map<string, number>();

function alertIfTriggeredUnclaimed(
  ledgerId: string,
  accountId: string,
  symbol: string,
): void {
  const now = Date.now();
  const since = planTriggeredUnclaimedSince.get(ledgerId) ?? now;
  planTriggeredUnclaimedSince.set(ledgerId, since);
  if (now - since <= PLAN_TRIGGERED_UNCLAIMED_ALERT_MS) return;
  console.error(
    `[ALERT][perp-sync] plan order TRIGGERED on exchange but child order not claimed planRequest=${ledgerId} account=${accountId} symbol=${symbol} ageSec=${Math.round((now - since) / 1000)} —— 仓位可能已开出且没有保护：平台腿仍 pending，认领未把子单认回（意图匹配不唯一 / 挂出后一分钟内触发），需人工核对`,
  );
}

const PLAN_UNACKED_ALERT_MS = 10 * 60_000;
const unackedAlerted = new Set<string>();

export interface UnackedPlanLegCandidate {
  id: string;
  status: string;
  symbol: string;
  createdAt: Date;
}

export async function unackedPlanLegCandidates(
  exchangeAccountId: string,
  now = Date.now(),
): Promise<UnackedPlanLegCandidate[]> {
  return db
    .selectDistinct({
      id: perpPlanOrderRequests.id,
      status: perpPlanOrderRequests.status,
      symbol: perpPlanOrderRequests.symbol,
      createdAt: perpPlanOrderRequests.createdAt,
    })
    .from(perpPlanOrderRequests)
    .innerJoin(
      conditionalOrders,
      eq(conditionalOrders.planRequestId, perpPlanOrderRequests.id),
    )
    .where(
      and(
        eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
        inArray(perpPlanOrderRequests.status, ['pending', 'ack_unknown']),
        eq(conditionalOrders.status, 'pending'),
        isNull(conditionalOrders.sourceOrderId),
        lt(
          perpPlanOrderRequests.createdAt,
          new Date(now - PLAN_UNACKED_ALERT_MS),
        ),
      ),
    );
}

async function alertStuckUnackedPlanLegs(accountId: string): Promise<void> {
  let rows: UnackedPlanLegCandidate[];
  try {
    rows = await unackedPlanLegCandidates(accountId);
  } catch (e) {
    console.warn(
      `[perp-sync] unacked plan leg scan failed account=${accountId}: ${e instanceof Error ? e.message : e}`,
    );
    return;
  }
  for (const r of rows) {
    if (unackedAlerted.has(r.id)) continue;
    unackedAlerted.add(r.id);
    console.error(
      `[ALERT][perp-sync] plan order ledger stuck in ${r.status} with platform legs pending planRequest=${r.id} account=${accountId} symbol=${r.symbol} ageSec=${Math.round((Date.now() - r.createdAt.getTime()) / 1000)} —— 单是否挂上未知，腿不会自动收口；载体互斥闸门会挡住该方向的补挂，需人工核对（用户可在止盈止损栏手动撤腿）`,
    );
  }
}

export async function reapSpentOcoGroups(args: {
  account: { id: string; userId: string; exchange: ExchangeId };
  credentials: ExchangeCredentials;
  livePlanOrderIds: ReadonlySet<string>;
  positionQty: ReadonlyMap<string, number>;
}): Promise<number> {
  const { account } = args;
  if (!isPerpTradeExchange(account.exchange)) return 0;
  const rows = await db.query.perpPlanOrderRequests.findMany({
    where: and(
      eq(perpPlanOrderRequests.exchangeAccountId, account.id),
      isNotNull(perpPlanOrderRequests.ocoGroupId),
    ),
    columns: {
      id: true,
      ocoGroupId: true,
      planOrderId: true,
      symbol: true,
      status: true,
      createdAt: true,
      request: true,
    },
  });
  if (rows.length === 0) return 0;

  const byGroup = new Map<string, typeof rows>();
  for (const r of rows) {
    if (!r.ocoGroupId) continue;
    const list = byGroup.get(r.ocoGroupId) ?? [];
    list.push(r);
    byGroup.set(r.ocoGroupId, list);
  }

  const cutoff = Date.now() - OCO_REAP_GRACE_MS;
  const survivors: { id: string; symbol: string; planOrderId: string }[] = [];
  const settledGroups: string[] = [];
  let client: PrivateTradingClient | undefined;
  const clientOf = () => {
    client ??= privateClient(
      account.exchange as PerpTradeExchange,
      args.credentials,
    );
    return client;
  };
  const verdictOf = async (
    symbol: string,
    gone: { planOrderId: string | null }[],
  ): Promise<'triggered' | 'canceled' | 'unknown'> => {
    const c = clientOf();
    if (!c.getConditionalOrderState) return 'unknown';
    const ref = perpRef(account.exchange as PerpTradeExchange, symbol);
    const states = await Promise.all(
      gone.map((l) =>
        l.planOrderId
          ? withTimeout(
              c.getConditionalOrderState?.(ref, l.planOrderId) ??
                Promise.resolve('unknown' as const),
              READ_TIMEOUT_MS,
            ).catch((e) => {
              console.warn(
                `[perp-sync] oco leg state unavailable planOrdId=${l.planOrderId}: ${e instanceof Error ? e.message : e}`,
              );
              return 'unknown' as const;
            })
          : Promise.resolve('unknown' as const),
      ),
    );
    if (states.includes('triggered')) return 'triggered';
    if (states.length > 0 && states.every((st) => st === 'canceled')) {
      return 'canceled';
    }
    return 'unknown';
  };
  try {
    for (const [groupId, legs] of byGroup) {
      const triggered = legs.filter((l) => l.status === 'triggered');
      const placed = legs.filter((l) => l.status === 'placed' && l.planOrderId);
      if (placed.length + triggered.length !== legs.length) continue;
      if (legs.some((l) => l.createdAt.getTime() > cutoff)) continue;
      const live = placed.filter(
        (l) => l.planOrderId && args.livePlanOrderIds.has(l.planOrderId),
      );
      if (triggered.length === 0 && live.length === placed.length) continue;
      if (live.length === 0) {
        settledGroups.push(groupId);
        continue;
      }

      const symbol = legs[0]?.symbol ?? '';
      const positionSide = legs
        .map((l) => planRequestPositionSide(l.request))
        .find((v): v is 'long' | 'short' => Boolean(v));
      const remainingPosition = positionSide
        ? (args.positionQty.get(`${symbol}:${positionSide}`) ?? 0)
        : (args.positionQty.get(`${symbol}:long`) ?? 0) +
          (args.positionQty.get(`${symbol}:short`) ?? 0);
      if (remainingPosition > 0) {
        const gone = placed.filter(
          (l) => !(l.planOrderId && args.livePlanOrderIds.has(l.planOrderId)),
        );
        const verdict =
          triggered.length > 0 ? 'triggered' : await verdictOf(symbol, gone);
        if (verdict === 'canceled') {
          console.log(
            `[audit] oco group dissolved (exchange says leg canceled) account=${account.id} symbol=${symbol} group=${groupId} side=${positionSide ?? 'any'} positionQty=${remainingPosition}; sibling legs kept`,
          );
          settledGroups.push(groupId);
          continue;
        }
        if (verdict !== 'triggered') {
          console.log(
            `[audit] oco group kept (no trigger evidence yet) account=${account.id} symbol=${symbol} group=${groupId} side=${positionSide ?? 'any'} positionQty=${remainingPosition}; re-evaluate next round`,
          );
          continue;
        }
        console.log(
          `[audit] oco leg triggered (exchange state) account=${account.id} symbol=${symbol} group=${groupId}; position ${remainingPosition} remains (other lots), canceling ${live.length} sibling(s)`,
        );
      }
      settledGroups.push(groupId);

      for (const l of live) {
        if (l.planOrderId) {
          survivors.push({
            id: l.id,
            symbol: l.symbol,
            planOrderId: l.planOrderId,
          });
        }
      }
    }
    if (settledGroups.length === 0) return 0;

    let canceled = 0;
    if (survivors.length) {
      const trading = clientOf();
      for (const s of survivors) {
        try {
          await withTimeout(
            trading.cancelConditionalOrder(
              perpRef(account.exchange as PerpTradeExchange, s.symbol),
              s.planOrderId,
            ),
            READ_TIMEOUT_MS,
          );
          canceled += 1;
          console.log(
            `[audit] oco sibling canceled account=${account.id} symbol=${s.symbol} planOrdId=${s.planOrderId}`,
          );
        } catch (e) {
          if (e instanceof OrderGoneError) continue;
          console.warn(
            `[perp-sync] oco sibling cancel failed planOrdId=${s.planOrderId}: ${e instanceof Error ? e.message : e}`,
          );
        }
        await dropPlanSnapshot(account.id, s.planOrderId);
      }
    }
    await db
      .update(perpPlanOrderRequests)
      .set({ ocoGroupId: null, updatedAt: new Date() })
      .where(
        and(
          eq(perpPlanOrderRequests.exchangeAccountId, account.id),
          inArray(perpPlanOrderRequests.ocoGroupId, settledGroups),
        ),
      );
    return canceled;
  } finally {
    await client?.close().catch(() => {});
  }
}
const POSITIONLESS_CONFIRM_MS = 90_000;

export function positionlessSinceKey(ledgerId: string): string {
  return `perp-sync:positionless:${ledgerId}`;
}

const POSITIONLESS_PRUNE_MS = 60 * 60_000;

const POSITIONLESS_REDIS_TIMEOUT_MS = 2_000;

const positionlessSinceLocal = new Map<string, number>();

const positionSeenAt = new Map<string, number>();

export function positionlessStreakStart(args: {
  shared: number | undefined;
  positionSeenAt: number | undefined;
}): { since: number | undefined; dirty: boolean } {
  const { shared, positionSeenAt: seen } = args;
  if (shared === undefined) return { since: undefined, dirty: false };
  if (seen !== undefined && seen > shared) {
    return { since: undefined, dirty: true };
  }
  return { since: shared, dirty: false };
}

export function parsePositionlessClock(
  ids: readonly string[],
  vals: readonly (string | null)[],
): Map<string, number> {
  const out = new Map<string, number>();
  ids.forEach((id, i) => {
    const raw = vals[i];
    if (typeof raw !== 'string' || raw === '') return;
    const v = Number(raw);
    if (Number.isFinite(v) && v > 0) out.set(id, v);
  });
  return out;
}

interface PositionlessClock {
  since(id: string): number | undefined;
  mark(id: string, at: number, restart?: boolean): Promise<void>;
  clear(id: string): Promise<void>;
  degraded: boolean;
}

export function positionlessResetClears(args: {
  since: number | undefined;
  dirty: boolean;
  degraded: boolean;
}): boolean {
  return args.degraded || args.since !== undefined || args.dirty;
}

async function clearPositionlessClock(id: string): Promise<void> {
  try {
    await withTimeout(
      redis.del(positionlessSinceKey(id)),
      POSITIONLESS_REDIS_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(
      `[perp-sync] positionless clock clear failed planRequest=${id}: ${e instanceof Error ? e.message : e}`,
    );
  }
  positionlessSinceLocal.delete(id);
}

async function positionlessClock(
  ids: string[],
  now: number,
): Promise<PositionlessClock> {
  for (const [id, at] of positionSeenAt) {
    if (now - at > POSITIONLESS_PRUNE_MS) positionSeenAt.delete(id);
  }
  for (const [id, at] of positionlessSinceLocal) {
    if (now - at > POSITIONLESS_PRUNE_MS) positionlessSinceLocal.delete(id);
  }
  let shared: Map<string, number> | undefined;
  try {
    const vals = await withTimeout(
      redis.mget(...ids.map(positionlessSinceKey)),
      POSITIONLESS_REDIS_TIMEOUT_MS,
    );
    shared = parsePositionlessClock(ids, vals);
  } catch (e) {
    console.warn(
      `[perp-sync] positionless clock read failed, falling back to in-process timing: ${e instanceof Error ? e.message : e}`,
    );
  }
  if (!shared) {
    return {
      since: (id) => positionlessSinceLocal.get(id),
      mark: async (id, at) => {
        positionlessSinceLocal.set(id, at);
      },
      clear: clearPositionlessClock,
      degraded: true,
    };
  }
  const snapshot = shared;
  return {
    since: (id) => snapshot.get(id),
    mark: async (id, at, restart) => {
      const key = positionlessSinceKey(id);
      try {
        await withTimeout(
          restart
            ? redis.set(key, String(at), 'PX', POSITIONLESS_PRUNE_MS)
            : redis.set(key, String(at), 'PX', POSITIONLESS_PRUNE_MS, 'NX'),
          POSITIONLESS_REDIS_TIMEOUT_MS,
        );
      } catch (e) {
        console.warn(
          `[perp-sync] positionless clock mark failed planRequest=${id}: ${e instanceof Error ? e.message : e}`,
        );
      }
    },
    clear: clearPositionlessClock,
    degraded: false,
  };
}

export interface PositionlessLegCandidate {
  id: string;
  planOrderId: string;
  symbol: string;
  positionSide: 'long' | 'short' | undefined;
  marginMode: 'cross' | 'isolated' | undefined;
  triggerPrice: string | undefined;
}

export async function positionlessProtectionCandidates(
  exchangeAccountId: string,
  livePlanOrderIds: ReadonlySet<string>,
  now = Date.now(),
): Promise<PositionlessLegCandidate[]> {
  const live = [...livePlanOrderIds];
  if (live.length === 0) return [];
  const rows = await db.query.perpPlanOrderRequests.findMany({
    where: and(
      eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
      eq(perpPlanOrderRequests.status, 'placed'),
      inArray(perpPlanOrderRequests.planOrderId, live),
      lt(perpPlanOrderRequests.createdAt, new Date(now - OCO_REAP_GRACE_MS)),
    ),
    columns: { id: true, planOrderId: true, symbol: true, request: true },
  });
  const out: PositionlessLegCandidate[] = [];
  for (const r of rows) {
    if (!r.planOrderId) continue;
    if (!planRequestReduceOnly(r.request)) continue;
    out.push({
      id: r.id,
      planOrderId: r.planOrderId,
      symbol: r.symbol,
      positionSide: planRequestPositionSide(r.request),
      marginMode: planRequestMarginMode(r.request),
      triggerPrice: planRequestTriggerPrice(r.request),
    });
  }
  return out;
}

function planRequestMarginMode(
  request: unknown,
): 'cross' | 'isolated' | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const mode = (request as { marginMode?: unknown }).marginMode;
  return mode === 'cross' || mode === 'isolated' ? mode : undefined;
}

function planRequestReduceOnly(request: unknown): boolean {
  if (!request || typeof request !== 'object') return false;
  return (request as { reduceOnly?: unknown }).reduceOnly === true;
}

function planRequestTriggerPrice(request: unknown): string | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const px = (request as { triggerPrice?: unknown }).triggerPrice;
  return typeof px === 'string' && px ? px : undefined;
}

export function positionlessLegAction(args: {
  positionQty: number;
  positionlessForMs: number | undefined;
}): 'cancel' | 'observe' | 'reset' {
  if (args.positionQty > 0) return 'reset';
  if (args.positionlessForMs === undefined) return 'observe';
  return args.positionlessForMs >= POSITIONLESS_CONFIRM_MS
    ? 'cancel'
    : 'observe';
}

export async function positionlessConfirmed<
  C extends {
    id: string;
    symbol: string;
    positionSide?: 'long' | 'short' | undefined;
  },
>(
  candidates: readonly C[],
  positionQty: ReadonlyMap<string, number>,
  now: number,
): Promise<C[]> {
  if (!candidates.length) return [];
  const clock = await positionlessClock(
    candidates.map((c) => c.id),
    now,
  );
  const doomed: C[] = [];
  for (const c of candidates) {
    const qty = c.positionSide
      ? (positionQty.get(`${c.symbol}:${c.positionSide}`) ?? 0)
      : (positionQty.get(`${c.symbol}:long`) ?? 0) +
        (positionQty.get(`${c.symbol}:short`) ?? 0);
    const { since, dirty } = positionlessStreakStart({
      shared: clock.since(c.id),
      positionSeenAt: positionSeenAt.get(c.id),
    });
    switch (
      positionlessLegAction({
        positionQty: qty,
        positionlessForMs: since === undefined ? undefined : now - since,
      })
    ) {
      case 'reset':
        positionSeenAt.set(c.id, now);
        if (
          positionlessResetClears({ since, dirty, degraded: clock.degraded })
        ) {
          await clock.clear(c.id);
        }
        break;
      case 'observe':
        if (since === undefined) await clock.mark(c.id, now, dirty);
        break;
      default:
        doomed.push(c);
    }
  }
  return doomed;
}

export async function forgetPositionless(id: string): Promise<void> {
  await clearPositionlessClock(id);
  positionSeenAt.delete(id);
}

export async function reapPositionlessProtectionLegs(args: {
  account: {
    id: string;
    userId: string;
    exchange: ExchangeId;
    simulated: boolean;
  };
  credentials: ExchangeCredentials;
  livePlanOrderIds: ReadonlySet<string>;
  positionQty: ReadonlyMap<string, number>;
}): Promise<number> {
  const { account } = args;
  if (!isPerpTradeExchange(account.exchange)) return 0;
  const now = Date.now();
  const candidates = await positionlessProtectionCandidates(
    account.id,
    args.livePlanOrderIds,
    now,
  );
  if (candidates.length === 0) return 0;
  const doomed = await positionlessConfirmed(candidates, args.positionQty, now);
  if (doomed.length === 0) return 0;

  const client = privateClient(
    account.exchange as PerpTradeExchange,
    args.credentials,
  );
  let canceled = 0;
  try {
    for (const c of doomed) {
      let justCanceled = false;
      try {
        await withTimeout(
          client.cancelConditionalOrder(
            perpRef(account.exchange as PerpTradeExchange, c.symbol),
            c.planOrderId,
          ),
          READ_TIMEOUT_MS,
        );
        justCanceled = true;
        canceled += 1;
        console.log(
          `[audit] positionless protection leg canceled account=${account.id} symbol=${c.symbol} side=${c.positionSide ?? 'any'} planOrdId=${c.planOrderId}`,
        );
      } catch (e) {
        if (!(e instanceof OrderGoneError)) {
          console.warn(
            `[perp-sync] positionless leg cancel failed planOrdId=${c.planOrderId}: ${e instanceof Error ? e.message : e}`,
          );
          continue;
        }
      }
      if (justCanceled) {
        await notifyProtectionLegReaped({
          userId: account.userId,
          exchangeAccountId: account.id,
          exchange: account.exchange,
          simulated: account.simulated,
          symbol: c.symbol,
          planOrderId: c.planOrderId,
          positionSide: c.positionSide,
          marginMode: c.marginMode,
          triggerPrice: c.triggerPrice,
        });
      }
      await forgetPositionless(c.id);
      await db
        .update(perpPlanOrderRequests)
        .set({ ocoGroupId: null, updatedAt: new Date() })
        .where(eq(perpPlanOrderRequests.id, c.id))
        .catch(() => {});
      await dropPlanSnapshot(account.id, c.planOrderId);
    }
    return canceled;
  } finally {
    await client.close().catch(() => {});
  }
}

export async function cancelPlanLegsAfterPositionClosed(args: {
  credentials: ExchangeCredentials;
  account: { id: string; exchange: ExchangeId };
  symbol: string;
  positionSide: 'long' | 'short';
  marginMode?: 'cross' | 'isolated' | undefined;
}): Promise<number> {
  const { account } = args;
  if (!isPerpTradeExchange(account.exchange)) return 0;
  const rows = await db.query.perpPlanOrderRequests
    .findMany({
      where: and(
        eq(perpPlanOrderRequests.exchangeAccountId, account.id),
        eq(perpPlanOrderRequests.symbol, args.symbol),
        eq(perpPlanOrderRequests.status, 'placed'),
      ),
      columns: { id: true, planOrderId: true, request: true },
    })
    .catch((e) => {
      console.warn(
        `[perp] plan legs after full close: ledger read failed account=${account.id} symbol=${args.symbol}, left to the sync reaper: ${e instanceof Error ? e.message : e}`,
      );
      return [];
    });
  const doomed = closedSidePlanLegs(rows, args);
  if (doomed.length === 0) return 0;
  const client = privateClient(
    account.exchange as PerpTradeExchange,
    args.credentials,
  );
  let canceled = 0;
  const cancelOne = async (c: { id: string; planOrderId: string }) => {
    try {
      await withTimeout(
        client.cancelConditionalOrder(
          perpRef(account.exchange as PerpTradeExchange, args.symbol),
          c.planOrderId,
        ),
        READ_TIMEOUT_MS,
      );
      canceled += 1;
      console.log(
        `[audit] plan leg canceled after full close account=${account.id} symbol=${args.symbol} side=${args.positionSide} planOrdId=${c.planOrderId}`,
      );
    } catch (e) {
      if (!(e instanceof OrderGoneError)) {
        console.warn(
          `[perp] plan leg cancel after full close failed planOrdId=${c.planOrderId}, left to the sync reaper: ${e instanceof Error ? e.message : e}`,
        );
        return;
      }
    }
    await forgetPositionless(c.id).catch(() => {});
    await db
      .update(perpPlanOrderRequests)
      .set({ ocoGroupId: null, updatedAt: new Date() })
      .where(eq(perpPlanOrderRequests.id, c.id))
      .catch(() => {});
    await dropPlanSnapshot(account.id, c.planOrderId).catch(() => {});
  };
  try {
    await Promise.all(doomed.map(cancelOne));
  } finally {
    await client.close().catch(() => {});
  }
  return canceled;
}

export function closedSidePlanLegs(
  rows: readonly {
    id: string;
    planOrderId: string | null;
    request: unknown;
  }[],
  closed: {
    positionSide: 'long' | 'short';
    marginMode?: 'cross' | 'isolated' | undefined;
  },
): { id: string; planOrderId: string }[] {
  const out: { id: string; planOrderId: string }[] = [];
  for (const r of rows) {
    if (!r.planOrderId) continue;
    if (!planRequestReduceOnly(r.request)) continue;
    if (planRequestPositionSide(r.request) !== closed.positionSide) continue;
    const mode = planRequestMarginMode(r.request);
    if (mode && closed.marginMode && mode !== closed.marginMode) continue;
    out.push({ id: r.id, planOrderId: r.planOrderId });
  }
  return out;
}

export type PerpPlanMutationResult = { ok: true } | Fail;

export type PerpPlanCancelResult =
  | { ok: true; ocoSiblingsKept?: number }
  | Fail;

async function dissolveOcoGroup(
  exchangeAccountId: string,
  planOrderId: string,
): Promise<number> {
  try {
    const row = await db.query.perpPlanOrderRequests.findFirst({
      where: and(
        eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
        eq(perpPlanOrderRequests.planOrderId, planOrderId),
      ),
      columns: { ocoGroupId: true },
    });
    const groupId = row?.ocoGroupId;
    if (!groupId) return 0;
    const siblings = await db.query.perpPlanOrderRequests.findMany({
      where: and(
        eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
        eq(perpPlanOrderRequests.ocoGroupId, groupId),
      ),
      columns: { planOrderId: true },
    });
    await db
      .update(perpPlanOrderRequests)
      .set({ ocoGroupId: null, updatedAt: new Date() })
      .where(
        and(
          eq(perpPlanOrderRequests.exchangeAccountId, exchangeAccountId),
          eq(perpPlanOrderRequests.ocoGroupId, groupId),
        ),
      );
    const kept = siblings.filter(
      (s) => s.planOrderId && s.planOrderId !== planOrderId,
    ).length;
    console.log(
      `[audit] oco group dissolved by cancel account=${exchangeAccountId} group=${groupId} canceled=${planOrderId} siblingsKept=${kept}`,
    );
    return kept;
  } catch (e) {
    console.warn(
      `[perp] oco dissolve failed planOrdId=${planOrderId}: ${e instanceof Error ? e.message : e}`,
    );
    return 0;
  }
}

export async function planSnapshot(
  exchangeAccountId: string,
  planOrderId: string,
): Promise<PerpPlanOrder | undefined> {
  const row = await db.query.perpPlanOrders.findFirst({
    where: and(
      eq(perpPlanOrders.exchangeAccountId, exchangeAccountId),
      eq(perpPlanOrders.planOrderId, planOrderId),
    ),
  });
  return row?.data;
}

async function livePlanOrder(
  exchange: PerpTradeExchange,
  credentials: ExchangeCredentials,
  symbol: string,
  planOrderId: string,
): Promise<{ ok: true; order: PerpPlanOrder | undefined } | { ok: false }> {
  const client = privateClient(exchange, credentials);
  try {
    const list = await withTimeout(
      client.getOpenConditionalOrders('perp'),
      READ_TIMEOUT_MS,
    );
    const found = list.find(
      (o) => o.conditionalOrderId === planOrderId && o.ref.symbol === symbol,
    );
    if (!found) return { ok: true, order: undefined };
    return {
      ok: true,
      order: {
        planOrderId,
        symbol,
        exchange: found.ref.exchange,
        quantity: found.request.quantity,
        triggerPrice: found.request.trigger.price,
        triggerSource: found.request.trigger.source,
        execution: found.request.execution.type,
        ...(found.request.execution.price !== undefined
          ? { price: found.request.execution.price }
          : {}),
      } as PerpPlanOrder,
    };
  } catch {
    return { ok: false };
  } finally {
    await client.close().catch(() => {});
  }
}

export async function patchPlanSnapshot(
  exchangeAccountId: string,
  planOrderId: string,
  next: PerpPlanOrder,
): Promise<void> {
  markMirrorPatched('plan', exchangeAccountId);
  await db
    .update(perpPlanOrders)
    .set({ data: next })
    .where(
      and(
        eq(perpPlanOrders.exchangeAccountId, exchangeAccountId),
        eq(perpPlanOrders.planOrderId, planOrderId),
      ),
    )
    .catch((e) => {
      console.warn(
        `[perp-plan] patch snapshot failed planOrdId=${planOrderId}: ${e instanceof Error ? e.message : e}`,
      );
    });
}

export const sameStep = (a: number, b: number, step: number): boolean =>
  Math.abs(a - b) < (step > 0 ? step / 2 : 1e-9);

export function amendedPlanIntent(
  intent: PerpPlanIntent | null,
  changes: {
    triggerPrice?: string;
    price?: string;
    quantity?: string;
    execution?: 'market' | 'limit';
    triggerSource?: PerpPlanTriggerSource;
    triggerDirection?: 'risesTo' | 'fallsTo';
  },
): PerpPlanIntent | null {
  if (!intent) return null;
  const next: PerpPlanIntent = { ...intent, ...changes };
  if (changes.execution !== 'market') return next;
  const { price: _dropped, ...withoutPrice } = next;
  return withoutPrice;
}

export function planAmendLimitSide(args: {
  side: 'buy' | 'sell' | undefined;
  reduceOnly: boolean | undefined;
  execution: 'market' | 'limit';
  triggerPrice: string | undefined;
  price: string | undefined;
  changed: boolean;
}): boolean {
  if (!args.changed || args.reduceOnly !== true || !args.side) return true;
  if (args.execution !== 'limit') return true;
  if (args.triggerPrice === undefined || args.price === undefined) return true;
  return limitOnFillSide(
    args.side === 'sell' ? 'long' : 'short',
    Number(args.triggerPrice),
    Number(args.price),
  );
}

export async function amendPerpPlanOrder(
  userId: string,
  req: AmendPerpPlanOrderRequest,
): Promise<{ ok: true; triggerPrice?: string } | Fail> {
  const { exchange, symbol } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (!getAdapter(exchange).capabilities.conditional.amend) {
    return fail(422, 'amend_not_supported');
  }
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const account = resolved.row;

  const snapshot = await planSnapshot(account.id, req.planOrderId);
  const ledgerRow = await db.query.perpPlanOrderRequests.findFirst({
    where: and(
      eq(perpPlanOrderRequests.exchangeAccountId, account.id),
      eq(perpPlanOrderRequests.planOrderId, req.planOrderId),
    ),
    columns: { id: true, request: true, status: true },
  });
  if (!snapshot && !ledgerRow) return fail(422, 'order_gone');
  if (ledgerRow && (await hasLivePlanPlatformLegs(ledgerRow.id))) {
    return fail(422, 'plan_amend_with_platform_tpsl');
  }
  const liveRead = await livePlanOrder(
    exchange,
    resolved.credentials,
    symbol,
    req.planOrderId,
  );
  const live = liveRead.ok ? liveRead.order : undefined;
  if (!snapshot) {
    if (!liveRead.ok) return fail(502, 'plan_order_unverifiable');
    if (!liveRead.order) return fail(422, 'order_gone');
  }
  const current = live ?? snapshot;
  if (!current) return fail(422, 'order_gone');
  if (!live) {
    console.warn(
      `[perp-plan] amend falling back to local snapshot planOrdId=${req.planOrderId}（交易所实时读不到，不变字段可能陈旧）`,
    );
  }

  let meta: Awaited<ReturnType<typeof perpInstrumentMeta>>;
  try {
    meta = await perpInstrumentMeta(exchange, symbol, account.simulated);
  } catch (e) {
    if (e instanceof InstrumentNotFound) return fail(422, 'contract_not_found');
    return fail(502, upstreamMsg(e));
  }
  if (isInversePerp(meta)) return fail(422, 'inverse_contract_not_supported');

  let newQuantity: string | undefined;
  if (req.quantity !== undefined) {
    const qty = Number(req.quantity);
    if (!(qty > 0)) return fail(422, 'invalid_quantity');
    if (meta.minTradeSize > 0 && qty < meta.minTradeSize) {
      return fail(422, 'MIN_SIZE_NOT_MET');
    }
    if (!sameStep(qty, Number(current.quantity), meta.lotSize)) {
      newQuantity = req.quantity;
    }
  }

  let newExecution: 'market' | 'limit' | undefined;
  if (req.execution !== undefined && req.execution !== current.execution) {
    newExecution = req.execution;
  }
  const execTarget = newExecution ?? current.execution;

  let newTriggerSource: 'last' | 'mark' | 'index' | undefined;
  if (
    req.triggerSource !== undefined &&
    req.triggerSource !== current.triggerSource
  ) {
    newTriggerSource = req.triggerSource;
  }

  let newPrice: string | undefined;
  if (req.price !== undefined) {
    if (execTarget === 'limit' && Number(req.price) > 0) {
      if (
        newExecution === 'limit' ||
        !sameStep(Number(req.price), Number(current.price), meta.tickSize)
      ) {
        newPrice = req.price;
      }
    } else if (execTarget === 'market') {
      return fail(422, 'plan_execution_not_amendable');
    }
  } else if (newExecution === 'limit') {
    return fail(422, 'plan_limit_price_required');
  }

  let newTriggerPrice: string | undefined;
  let triggerDirection: 'risesTo' | 'fallsTo' | undefined;
  const amendIntent = (ledgerRow?.request ?? null) as PerpPlanIntent | null;
  const triggerPriceToCheck =
    req.triggerPrice ??
    (newTriggerSource !== undefined ? current.triggerPrice : undefined);
  if (triggerPriceToCheck !== undefined) {
    let aligned = Number(triggerPriceToCheck);
    if (meta.tickSize > 0 || amendIntent?.triggerDirection) {
      let refPrice: number;
      try {
        const ticker = await cached(
          `perp:mark:${exchange}${marketEnvTag(exchange, account.simulated)}:${symbol}`,
          1_500,
          () =>
            getPublicClient(exchange, {
              simulated: account.simulated,
            }).getTicker(perpRef(exchange, symbol)),
        );
        refPrice = refPriceOf(
          ticker,
          newTriggerSource ?? current.triggerSource,
        );
      } catch {
        return fail(422, 'trigger_ref_price_unavailable');
      }
      if (!(refPrice > 0)) return fail(422, 'trigger_ref_price_unavailable');
      if (meta.tickSize > 0) {
        const a = alignTriggerAway(
          Number(triggerPriceToCheck),
          refPrice,
          meta.tickSize,
        );
        if (a === undefined) return fail(422, 'trigger_price_at_market');
        aligned = a;
      } else if (aligned === refPrice) {
        return fail(422, 'trigger_price_at_market');
      }
      triggerDirection = aligned > refPrice ? 'risesTo' : 'fallsTo';
    }
    const crossed =
      triggerDirection &&
      amendIntent?.triggerDirection &&
      amendIntent.triggerDirection !== triggerDirection;
    if (req.triggerPrice !== undefined) {
      const next = gridDecimalString(aligned, meta.tickSize);
      if (!sameStep(aligned, Number(current.triggerPrice), meta.tickSize)) {
        newTriggerPrice = next;
        if (crossed) return fail(422, 'trigger_price_crossed');
      }
    } else if (crossed) {
      return fail(422, 'trigger_price_crossed');
    }
  }

  if (
    !planAmendLimitSide({
      side: current.side ?? amendIntent?.side,
      reduceOnly: current.reduceOnly ?? amendIntent?.reduceOnly,
      execution: execTarget,
      triggerPrice:
        newTriggerPrice !== undefined ? req.triggerPrice : current.triggerPrice,
      price: newPrice ?? current.price,
      changed:
        newTriggerPrice !== undefined ||
        newPrice !== undefined ||
        newExecution !== undefined,
    })
  ) {
    return fail(422, 'limit_price_beyond_trigger');
  }

  if (
    newTriggerPrice === undefined &&
    newPrice === undefined &&
    newQuantity === undefined &&
    newExecution === undefined &&
    newTriggerSource === undefined
  ) {
    return fail(422, 'no_changes');
  }

  const client = privateClient(exchange, resolved.credentials);
  const echoPrice =
    execTarget === 'limit' && newPrice === undefined && current.price
      ? current.price
      : undefined;
  try {
    await withTimeout(
      client.amendConditionalOrder?.({
        ref: perpRef(exchange, symbol),
        conditionalOrderId: req.planOrderId,
        quantity: current.quantity,
        execution: current.execution,
        ...(newExecution !== undefined ? { newExecution } : {}),
        ...(newTriggerSource !== undefined ? { newTriggerSource } : {}),
        ...(newTriggerPrice !== undefined ? { newTriggerPrice } : {}),
        ...(newPrice !== undefined
          ? { newPrice }
          : echoPrice !== undefined
            ? { newPrice: echoPrice }
            : {}),
        ...(newQuantity !== undefined ? { newQuantity } : {}),
        ...(triggerDirection ? { triggerDirection } : {}),
      }) ?? Promise.reject(new Error('amendConditionalOrder unavailable')),
      PLACE_TIMEOUT_MS,
    );
    const patchBase = snapshot ? { ...snapshot, ...(live ?? {}) } : current;
    await patchPlanSnapshot(account.id, req.planOrderId, {
      ...patchBase,
      ...(newTriggerPrice !== undefined
        ? { triggerPrice: newTriggerPrice }
        : {}),
      ...(newPrice !== undefined ? { price: newPrice } : {}),
      ...(newQuantity !== undefined ? { quantity: newQuantity } : {}),
      ...(newExecution !== undefined
        ? newExecution === 'market'
          ? { execution: 'market' as const, price: undefined }
          : { execution: 'limit' as const }
        : {}),
      ...(newTriggerSource !== undefined
        ? { triggerSource: newTriggerSource }
        : {}),
    });
    if (ledgerRow) {
      const nextIntent = amendedPlanIntent(amendIntent, {
        ...(newTriggerPrice !== undefined
          ? { triggerPrice: newTriggerPrice }
          : {}),
        ...(newPrice !== undefined ? { price: newPrice } : {}),
        ...(newQuantity !== undefined ? { quantity: newQuantity } : {}),
        ...(newExecution !== undefined ? { execution: newExecution } : {}),
        ...(newTriggerSource !== undefined
          ? { triggerSource: newTriggerSource }
          : {}),
        ...(newTriggerPrice !== undefined && triggerDirection
          ? { triggerDirection }
          : {}),
      });
      if (nextIntent) {
        await db
          .update(perpPlanOrderRequests)
          .set({ request: nextIntent, updatedAt: new Date() })
          .where(eq(perpPlanOrderRequests.id, ledgerRow.id))
          .catch((e) => {
            console.warn(
              `[perp-plan] patch ledger intent failed planOrdId=${req.planOrderId}: ${e instanceof Error ? e.message : e}`,
            );
          });
      }
    }
    console.log(
      `[audit] perp plan order amended user=${userId} exchange=${exchange} planOrdId=${req.planOrderId} symbol=${symbol} trigger=${newTriggerPrice ?? '-'} px=${newPrice ?? '-'} qty=${newQuantity ?? '-'} exec=${newExecution ?? '-'} src=${newTriggerSource ?? '-'}`,
    );
    return {
      ok: true,
      ...(newTriggerPrice !== undefined
        ? { triggerPrice: newTriggerPrice }
        : {}),
    };
  } catch (e) {
    if (e instanceof OrderGoneError) {
      await dropPlanSnapshot(account.id, req.planOrderId);
      return fail(422, 'order_gone');
    }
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

export async function liveConditionalOrder(
  client: PrivateTradingClient,
  symbol: string,
  planOrderId: string,
): Promise<{ ok: true; order: ConditionalOrder | undefined } | { ok: false }> {
  try {
    const list = await withTimeout(
      client.getOpenConditionalOrders('perp'),
      READ_TIMEOUT_MS,
    );
    return {
      ok: true,
      order: list.find(
        (o) => o.conditionalOrderId === planOrderId && o.ref.symbol === symbol,
      ),
    };
  } catch {
    return { ok: false };
  }
}

export async function amendPerpPlanOrderTpsl(
  userId: string,
  req: AmendPerpPlanOrderTpslRequest,
): Promise<PerpPlanMutationResult> {
  const { exchange, symbol } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (!getAdapter(exchange).capabilities.conditional.amendAttachedTpSl) {
    return fail(422, 'plan_tpsl_amend_not_supported');
  }
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const account = resolved.row;

  const legLedgerIds = await ledgerIdsOfPlanOrder(account.id, req.planOrderId);
  for (const id of legLedgerIds) {
    if (await hasLivePlanPlatformLegs(id)) {
      return fail(422, 'tpsl_carrier_mismatch');
    }
  }

  const client = privateClient(exchange, resolved.credentials);
  try {
    const liveRead = await liveConditionalOrder(
      client,
      symbol,
      req.planOrderId,
    );
    if (!liveRead.ok) return fail(502, 'plan_order_unverifiable');
    const live = liveRead.order;
    if (!live) return fail(422, 'order_gone');

    const tp = live.attached?.takeProfit;
    const sl = live.attached?.stopLoss;
    const newLegSource =
      tp?.source ?? sl?.source ?? live.request.trigger.source;
    const legOf = (
      cur: typeof tp,
      wanted: string | undefined,
    ): typeof tp | undefined =>
      cur ??
      (wanted === undefined
        ? undefined
        : {
            triggerPrice: wanted,
            source: newLegSource,
            execution: 'market' as const,
          });

    let meta: Awaited<ReturnType<typeof perpInstrumentMeta>>;
    try {
      meta = await perpInstrumentMeta(exchange, symbol, account.simulated);
    } catch (e) {
      if (e instanceof InstrumentNotFound) {
        return fail(422, 'contract_not_found');
      }
      return fail(502, upstreamMsg(e));
    }
    if (isInversePerp(meta)) return fail(422, 'inverse_contract_not_supported');

    const side = live.request.side;
    const long = live.request.reduceOnly ? side === 'sell' : side === 'buy';
    const anchor = tpslAnchorPrice(
      side,
      live.request.execution.type === 'limit'
        ? Number(live.request.execution.price)
        : undefined,
      Number(live.request.trigger.price),
    );

    const tick = meta.tickSize;
    const alignLeg = (raw: string, up: boolean): string => {
      if (!(tick > 0)) return raw;
      const eps = 1e-9;
      const steps = Number(raw) / tick;
      return gridDecimalString(
        (up ? Math.ceil(steps - eps) : Math.floor(steps + eps)) * tick,
        tick,
      );
    };
    const tpNext =
      req.takeProfitTriggerPrice === undefined
        ? undefined
        : alignLeg(req.takeProfitTriggerPrice, long);
    const slNext =
      req.stopLossTriggerPrice === undefined
        ? undefined
        : alignLeg(req.stopLossTriggerPrice, !long);
    if (anchor > 0) {
      if (tpNext !== undefined && Number(tpNext) > anchor !== long) {
        return fail(422, 'tp_trigger_side_invalid');
      }
      if (slNext !== undefined && Number(slNext) < anchor !== long) {
        return fail(422, 'sl_trigger_side_invalid');
      }
    }

    const unchanged = (next: string, cur: string | undefined) =>
      tick > 0
        ? sameStep(Number(next), Number(cur), tick)
        : Number(next) === Number(cur);
    const tpChanged =
      tpNext !== undefined && (!tp || !unchanged(tpNext, tp.triggerPrice));
    const slChanged =
      slNext !== undefined && (!sl || !unchanged(slNext, sl.triggerPrice));
    if (!tpChanged && !slChanged) return fail(422, 'no_changes');

    const legPayload = (leg: typeof tp, next: string | undefined) =>
      leg
        ? { ...leg, ...(next !== undefined ? { triggerPrice: next } : {}) }
        : undefined;
    if ((!tp && tpNext !== undefined) || (!sl && slNext !== undefined)) {
      const conflict = await openingCarrierConflict({
        client,
        accountId: account.id,
        exchange,
        vehicle: 'plan_amend',
        positionMode: account.perpPositionMode,
        symbol,
        openSide: long ? 'buy' : 'sell',
        carrier: 'native',
      });
      if (conflict) return fail(422, conflict);
    }
    const tpPayload = legPayload(legOf(tp, tpNext), tpNext);
    const slPayload = legPayload(legOf(sl, slNext), slNext);

    const auditRows = (outcome: 'accepted' | 'ack_unknown') =>
      planAttachedAmendAuditRows({
        userId,
        exchangeAccountId: account.id,
        exchange,
        simulated: account.simulated,
        symbol,
        positionSide: long ? 'long' : 'short',
        planOrderId: req.planOrderId,
        changes: [
          ...(tpChanged && tpPayload
            ? [{ leg: 'takeProfit' as const, before: tp, after: tpPayload }]
            : []),
          ...(slChanged && slPayload
            ? [{ leg: 'stopLoss' as const, before: sl, after: slPayload }]
            : []),
        ],
        outcome,
      });
    try {
      await withTimeout(
        client.amendConditionalAttachedTpsl?.({
          ref: perpRef(exchange, symbol),
          conditionalOrderId: req.planOrderId,
          side,
          ...(live.request.reduceOnly ? { reduceOnly: true } : {}),
          ...(live.request.positionSide
            ? { positionSide: live.request.positionSide }
            : {}),
          ...(tpPayload ? { takeProfit: tpPayload } : {}),
          ...(slPayload ? { stopLoss: slPayload } : {}),
        }) ??
          Promise.reject(
            new UnsupportedError(
              exchange,
              'amendConditionalAttachedTpsl',
              'amendConditionalAttachedTpsl unavailable',
            ),
          ),
        PLACE_TIMEOUT_MS,
      );
    } catch (e) {
      const outcome = amendFailureOutcome(e);
      if (outcome) {
        await recordPerpTpslAmendments(auditRows(outcome));
        return { ...fail(502, upstreamMsg(e)), ackUnknown: true };
      }
      throw e;
    }
    await recordPerpTpslAmendments(auditRows('accepted'));

    const snapshot = await planSnapshot(account.id, req.planOrderId);
    if (snapshot) {
      await patchPlanSnapshot(account.id, req.planOrderId, {
        ...snapshot,
        ...(tpChanged && tpNext !== undefined
          ? { tpTriggerPrice: tpNext }
          : {}),
        ...(slChanged && slNext !== undefined
          ? { slTriggerPrice: slNext }
          : {}),
      });
    }
    console.log(
      `[audit] perp plan order attached tpsl amended user=${userId} exchange=${exchange} planOrdId=${req.planOrderId} symbol=${symbol} tp=${tpChanged ? tpNext : '-'} sl=${slChanged ? slNext : '-'}`,
    );
    return { ok: true };
  } catch (e) {
    if (e instanceof OrderGoneError) {
      await dropPlanSnapshot(account.id, req.planOrderId);
      return fail(422, 'order_gone');
    }
    if (e instanceof UnsupportedError) {
      return fail(422, 'plan_tpsl_amend_not_supported');
    }
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return fail(502, upstreamMsg(e));
  } finally {
    await client.close().catch(() => {});
  }
}

export async function cancelPerpPlanOrder(
  userId: string,
  req: CancelPerpPlanOrderRequest,
): Promise<PerpPlanCancelResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveOptionAccount(
    userId,
    req.exchange,
    req.accountId,
  );
  if ('ok' in resolved) return resolved;
  const client = privateClient(req.exchange, resolved.credentials);
  try {
    return await cancelPlanOrderWithClient({
      client,
      userId,
      exchangeAccountId: resolved.row.id,
      exchange: req.exchange,
      symbol: req.symbol,
      planOrderId: req.planOrderId,
    });
  } finally {
    await client.close().catch(() => {});
  }
}

export async function cancelPlanOrderWithClient(args: {
  client: PrivateTradingClient;
  userId: string;
  exchangeAccountId: string;
  exchange: PerpTradeExchange;
  symbol: string;
  planOrderId: string;
}): Promise<PerpPlanCancelResult> {
  const { client, userId, exchangeAccountId, exchange, symbol, planOrderId } =
    args;
  try {
    await withTimeout(
      client.cancelConditionalOrder(perpRef(exchange, symbol), planOrderId),
      READ_TIMEOUT_MS,
    );
    await dropPlanSnapshot(exchangeAccountId, planOrderId);
    const ocoSiblingsKept = await dissolveOcoGroup(
      exchangeAccountId,
      planOrderId,
    );
    await cancelPlanPlatformLegs(
      await ledgerIdsOfPlanOrder(exchangeAccountId, planOrderId),
      'plan_canceled',
    );
    console.log(
      `[audit] perp plan order canceled user=${userId} exchange=${exchange} planOrdId=${planOrderId} symbol=${symbol}`,
    );
    return ocoSiblingsKept > 0 ? { ok: true, ocoSiblingsKept } : { ok: true };
  } catch (e) {
    if (e instanceof OrderGoneError) {
      await dropPlanSnapshot(exchangeAccountId, planOrderId);
      return fail(422, 'order_gone');
    }
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return fail(502, upstreamMsg(e));
  }
}

export function planSnapshotSeedRow(
  account: { id: string; userId: string; exchange: ExchangeId },
  result: PerpPlanOrderResult,
  intent: PerpPlanIntent,
  now = Date.now(),
): typeof perpPlanOrders.$inferInsert {
  const nativeLegs =
    result.tpsl && (result.tpsl.carrier ?? 'native') === 'native'
      ? result.tpsl.attached
      : undefined;
  const tp = nativeLegs?.find((l) => l.leg === 'takeProfit');
  const sl = nativeLegs?.find((l) => l.leg === 'stopLoss');
  const data: PerpPlanOrder = {
    planOrderId: result.planOrderId,
    clientOrderId: result.clientOrderId,
    exchange: account.exchange,
    symbol: result.symbol,
    side: result.side,
    quantity: result.quantity,
    triggerPrice: result.triggerPrice,
    triggerSource: result.triggerSource,
    execution: result.execution,
    ...(result.price ? { price: result.price } : {}),
    reduceOnly: result.reduceOnly,
    marginMode: result.marginMode,
    ...(result.leverage !== undefined ? { leverage: result.leverage } : {}),
    ...(tp ? { tpTriggerPrice: tp.triggerPrice } : {}),
    ...(sl ? { slTriggerPrice: sl.triggerPrice } : {}),
    createdTs: now,
    ...(intent.triggerDirection
      ? { triggerDirection: intent.triggerDirection }
      : {}),
    ...(result.tpsl?.carrier === 'platform' ? { tpsl: result.tpsl } : {}),
  };
  return {
    userId: account.userId,
    exchangeAccountId: account.id,
    exchange: account.exchange,
    symbol: result.symbol,
    planOrderId: result.planOrderId,
    clientOrderId: result.clientOrderId,
    simulated: result.simulated,
    data,
    exchangeCreatedAt: new Date(now),
    syncedAt: new Date(now),
  };
}

export async function seedPlanSnapshot(
  account: { id: string; userId: string; exchange: ExchangeId },
  result: PerpPlanOrderResult,
  intent: PerpPlanIntent,
): Promise<void> {
  try {
    markMirrorPatched('plan', account.id);
    await db
      .insert(perpPlanOrders)
      .values(planSnapshotSeedRow(account, result, intent))
      .onConflictDoNothing();
  } catch (e) {
    console.warn(
      `[perp-plan] seed plan snapshot failed planOrdId=${result.planOrderId}: ${e instanceof Error ? e.message : e}`,
    );
  }
}

async function dropPlanSnapshot(
  exchangeAccountId: string,
  planOrderId: string,
): Promise<void> {
  markMirrorPatched('plan', exchangeAccountId);
  await db
    .delete(perpPlanOrders)
    .where(
      and(
        eq(perpPlanOrders.exchangeAccountId, exchangeAccountId),
        eq(perpPlanOrders.planOrderId, planOrderId),
      ),
    )
    .catch((e) => {
      console.warn(
        `[perp-plan] drop snapshot failed planOrdId=${planOrderId}: ${e instanceof Error ? e.message : e}`,
      );
    });
}
