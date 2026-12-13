import { createHash } from 'node:crypto';
import { schema } from '@hoko/db';
import type {
  AttachedTpSl,
  ConditionalOrder,
  ExchangeCredentials,
  PrivateTradingClient,
} from '@hoko/exchange-adapters';
import {
  AuthError,
  getAdapter,
  InvalidOrderError,
  OrderGoneError,
  PermissionError,
} from '@hoko/exchange-adapters';
import type {
  AttachedTpslLegPatch,
  ConditionalSpec,
  ConditionalSpecHistoryEntry,
  ConditionalState,
  PerpInflightLeg,
  PerpInflightProtectionSetReceipt,
  PerpInflightProtectionSetRequest,
  PerpPlanAttachedTpsl,
  PerpPlanOrderResult,
  PerpTpslLeg,
  ProtectionReceiptItem,
} from '@hoko/schemas';
import {
  perpInflightTargetCarrier,
  withBreakevenBackstop,
} from '@hoko/schemas';
import { LIVE_LEG_STATUSES } from '@hoko/tpsl-domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { authFailureCode } from './auth-failure';
import { insertTpslLegs } from './conditional-orders';
import { db } from './db';
import { gridDecimalString } from './decimal';
import { liveViewLegs, planAnchor } from './inflight-legs';
import {
  LockUnavailableError,
  tpslOrderLockKey,
  withRequiredLock,
} from './lock';
import {
  isUniqueViolation,
  optionAdapterConfig,
  resolveOptionAccount,
  upstreamMsg,
  withTimeout,
} from './option-order';
import {
  type InflightCurrent,
  type InflightNativeLeg,
  type InflightPlatformLeg,
  type InflightPlatformOp,
  inflightCas,
  manualFieldsAfter,
  planInflightPlatform,
  splitPlatformRows,
  validateInflight,
} from './perp-inflight-protection-plan';
import {
  InstrumentNotFound,
  isInversePerp,
  isPerpTradeExchange,
  type PerpTradeExchange,
  perpInstrumentMeta,
  readFrozenTpslLegs,
} from './perp-order';
import { amendPerpOrderTpsl } from './perp-order-tpsl';
import {
  liveConditionalOrder,
  type PerpPlanIntent,
  patchPlanSnapshot,
  planSnapshot,
} from './perp-plan';
import {
  amendFailureOutcome,
  attachedAmendAuditRows,
  planAttachedAmendAuditRows,
  recordPerpTpslAmendments,
} from './perp-tpsl-amendments';
import { openingCarrierConflict } from './perp-tpsl-carrier-gate';
import { protectionReceiptStore } from './protection-receipts';

const { conditionalOrders, orders, perpPlanOrderRequests } = schema;

type Status = 409 | 422 | 500 | 501 | 502 | 503;
export type InflightProtectionFail = {
  ok: false;
  status: Status;
  error: string;
  stale?: string[];
  gone?: string[];
};
export type InflightProtectionResult =
  | { ok: true; receipt: PerpInflightProtectionSetReceipt }
  | InflightProtectionFail;

const fail = (status: Status, error: string): InflightProtectionFail => ({
  ok: false,
  status,
  error,
});

const LOCK_TTL_MS = 30_000;
const EXCHANGE_TIMEOUT_MS = 10_000;
const VERIFY_TIMEOUT_MS = 4_000;

const receipts = protectionReceiptStore<
  PerpInflightProtectionSetRequest,
  PerpInflightProtectionSetReceipt
>('perp:inflight-protection:receipt', 'perp-inflight-protection');

export const replayInflightFromStored = receipts.replayFromStored;
export const storedInflightReceiptOf = receipts.storedReceiptOf;
export const inflightReceiptKey = receipts.key;

export function inflightClientRef(
  userId: string,
  idempotencyKey: string,
  ref: string,
): string {
  const digest = createHash('sha256')
    .update(`inflight-protection:${userId}:${idempotencyKey}:${ref}`)
    .digest('hex')
    .slice(0, 24);
  return `ip${digest}`;
}

class ClientRefTaken extends Error {}

interface Source {
  kind: 'order' | 'plan';
  ownerId: string;
  exchangeId: string;
  side: 'buy' | 'sell';
  anchor: number;
  quantity: number;
  marginMode?: 'cross' | 'isolated' | undefined;
  positionSide?: 'long' | 'short' | undefined;
  nativeAvailable: boolean;
}

class StaleWrite extends Error {
  constructor(readonly ref: string) {
    super(`stale ${ref}`);
  }
}

export async function setPerpInflightProtection(
  userId: string,
  req: PerpInflightProtectionSetRequest,
): Promise<InflightProtectionResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const exchange: PerpTradeExchange = req.exchange;
  try {
    const replay = await receipts.read(userId, req);
    if (replay) return replay;
  } catch {
    return fail(503, 'lock_unavailable');
  }
  const caps = getAdapter(exchange).capabilities;
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) {
    return fail(resolved.status as Status, resolved.error);
  }
  const account = resolved.row;

  let meta: Awaited<ReturnType<typeof perpInstrumentMeta>>;
  try {
    meta = await perpInstrumentMeta(exchange, req.symbol, account.simulated);
  } catch (e) {
    return e instanceof InstrumentNotFound
      ? fail(422, 'contract_not_found')
      : fail(502, upstreamMsg(e));
  }
  if (isInversePerp(meta)) return fail(422, 'inverse_contract_not_supported');

  let source: Source;
  if (req.source.type === 'order') {
    const row = await db.query.orders.findFirst({
      where: and(
        eq(orders.userId, userId),
        eq(orders.exchangeAccountId, account.id),
        eq(orders.exchange, exchange),
        eq(orders.marketType, 'perp'),
        eq(orders.exchangeOrderId, req.source.orderId),
      ),
    });
    if (!row || row.symbol !== req.symbol) return fail(422, 'order_not_found');
    const bad = orderSourceError(row);
    if (bad) return fail(422, bad);
    source = {
      kind: 'order',
      ownerId: row.id,
      exchangeId: req.source.orderId,
      side: row.side,
      anchor: Number(row.price),
      quantity: Number(row.quantity),
      marginMode: row.marginMode ?? undefined,
      positionSide: row.side === 'buy' ? 'long' : 'short',
      nativeAvailable: caps.orders.amendAttachedTpSl === true,
    };
  } else {
    const ledgers = await db.query.perpPlanOrderRequests.findMany({
      where: and(
        eq(perpPlanOrderRequests.userId, userId),
        eq(perpPlanOrderRequests.exchangeAccountId, account.id),
        eq(perpPlanOrderRequests.planOrderId, req.source.planOrderId),
      ),
    });
    const ledger = ledgers.length === 1 ? ledgers[0] : undefined;
    if (!ledger || ledger.symbol !== req.symbol) {
      return fail(422, 'order_not_found');
    }
    const bad = planSourceError(ledger);
    if (bad) return fail(422, bad);
    const intent = ledger.request as PerpPlanIntent;
    source = {
      kind: 'plan',
      ownerId: ledger.id,
      exchangeId: req.source.planOrderId,
      side: intent.side,
      anchor: planAnchor(intent),
      quantity: Number(intent.quantity),
      marginMode: intent.marginMode,
      positionSide: intent.side === 'buy' ? 'long' : 'short',
      nativeAvailable:
        caps.conditional.amendAttachedTpSl === true &&
        caps.conditional.attachedTpSl === true,
    };
  }
  if (!(source.anchor > 0)) return fail(422, 'tpsl_anchor_unavailable');

  let outcome:
    | { acquired: true; value: InflightProtectionResult }
    | { acquired: false };
  try {
    outcome = await withRequiredLock(
      tpslOrderLockKey(source.ownerId),
      LOCK_TTL_MS,
      async (): Promise<InflightProtectionResult> => {
        const replay = await receipts.read(userId, req);
        if (replay) return replay;
        const result = await runLocked({
          userId,
          req: { ...req, exchange },
          source,
          account,
          credentials: resolved.credentials,
          tick: meta.tickSize,
          minTradeSize: meta.minTradeSize,
          caps,
        });
        if (result.ok) await receipts.store(userId, req, result.receipt);
        return result;
      },
    );
  } catch (e) {
    if (e instanceof LockUnavailableError) return fail(503, 'lock_unavailable');
    throw e;
  }
  if (!outcome.acquired) return fail(409, 'amend_in_progress');
  return outcome.value;
}

function orderSourceError(row: typeof orders.$inferSelect): string | undefined {
  if (row.status === 'partiallyFilled') return 'source_partially_filled';
  if (row.status !== 'open') return 'order_gone';
  if (Number(row.filledQuantity) > 0) return 'source_partially_filled';
  if (row.reduceOnly) return 'tpsl_reduce_only_unsupported';
  if (row.type !== 'limit') return 'tpsl_anchor_unavailable';
  return undefined;
}

function planSourceError(
  ledger: typeof perpPlanOrderRequests.$inferSelect,
): string | undefined {
  if (ledger.status === 'triggered') return 'source_triggered';
  if (ledger.status !== 'placed') return 'order_gone';
  const intent = ledger.request as PerpPlanIntent | null;
  if (!intent) return 'order_not_found';
  if (intent.reduceOnly) return 'tpsl_reduce_only_unsupported';
  return undefined;
}

async function readPlatformRows(
  source: Pick<Source, 'kind' | 'ownerId'>,
): Promise<InflightPlatformLeg[]> {
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      source.kind === 'order'
        ? eq(conditionalOrders.sourceOrderId, source.ownerId)
        : eq(conditionalOrders.planRequestId, source.ownerId),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
    ),
    columns: { id: true, revision: true, status: true, spec: true },
  });
  return rows.map((r) => ({
    id: r.id,
    revision: r.revision,
    status: r.status,
    spec: r.spec,
  }));
}

function nativeOfFrozen(legs: PerpTpslLeg[] | undefined): InflightNativeLeg[] {
  return (legs ?? [])
    .filter((l) => l.carrier !== 'platform')
    .map((l) => ({
      side: l.leg === 'takeProfit' ? ('tp' as const) : ('sl' as const),
      triggerPrice: l.triggerPrice,
      ...(l.orderPrice !== undefined ? { orderPrice: l.orderPrice } : {}),
      source: l.source,
      ...(l.registered !== undefined ? { registered: l.registered } : {}),
    }));
}

function nativeOfLive(o: ConditionalOrder): InflightNativeLeg[] {
  const out: InflightNativeLeg[] = [];
  for (const [side, l] of [
    ['tp', o.attached?.takeProfit],
    ['sl', o.attached?.stopLoss],
  ] as const) {
    if (!l) continue;
    out.push({
      side,
      triggerPrice: l.triggerPrice,
      ...(l.execution === 'limit' && l.price !== undefined
        ? { orderPrice: l.price }
        : {}),
      source: l.source as InflightNativeLeg['source'],
    });
  }
  return out;
}

async function runLocked(args: {
  userId: string;
  req: PerpInflightProtectionSetRequest & { exchange: PerpTradeExchange };
  source: Source;
  account: typeof schema.exchangeAccounts.$inferSelect;
  credentials: ExchangeCredentials;
  tick: number;
  minTradeSize: number;
  caps: ReturnType<typeof getAdapter>['capabilities'];
}): Promise<InflightProtectionResult> {
  const { req, source } = args;
  const client = getAdapter(req.exchange).createPrivateClient(
    args.credentials,
    optionAdapterConfig(req.exchange),
  );
  try {
    let native: InflightNativeLeg[];
    let orderRow: typeof orders.$inferSelect | undefined;
    let ledgerRow: typeof perpPlanOrderRequests.$inferSelect | undefined;
    let livePlan: ConditionalOrder | undefined;
    if (source.kind === 'order') {
      orderRow = await db.query.orders.findFirst({
        where: eq(orders.id, source.ownerId),
      });
      if (!orderRow) return fail(422, 'order_not_found');
      const bad = orderSourceError(orderRow);
      if (bad) return fail(422, bad);
      native = nativeOfFrozen(readFrozenTpslLegs(orderRow.raw));
    } else {
      ledgerRow = await db.query.perpPlanOrderRequests.findFirst({
        where: eq(perpPlanOrderRequests.id, source.ownerId),
      });
      if (!ledgerRow) return fail(422, 'order_not_found');
      const bad = planSourceError(ledgerRow);
      if (bad) return fail(422, bad);
      const live = await liveConditionalOrder(
        client,
        req.symbol,
        source.exchangeId,
      );
      if (!live.ok) return fail(502, 'plan_order_unverifiable');
      if (!live.order) return fail(422, 'order_gone');
      livePlan = live.order;
      native = nativeOfLive(live.order);
    }
    const rows = await readPlatformRows(source);
    if (rows.some((r) => r.status !== 'pending')) {
      return fail(422, 'source_partially_filled');
    }
    const split = splitPlatformRows(rows);
    const current: InflightCurrent = { native, ...split };

    const cas = inflightCas(req, current);
    if (cas.stale.length || cas.gone.length) {
      return {
        ...fail(409, 'protection_stale'),
        stale: cas.stale,
        gone: cas.gone,
      };
    }
    const invalid = validateInflight({
      req,
      side: source.side,
      anchor: source.anchor,
      orderQty: source.quantity,
      minTradeSize: args.minTradeSize,
    });
    if (invalid) return fail(422, invalid);
    const target = perpInflightTargetCarrier({
      legs: req.legs,
      breakeven: req.breakeven,
      nativeAvailable: source.nativeAvailable,
      currentPlatform: rows.length > 0,
    });
    const sources = args.caps.conditional.triggerPriceSources;
    if (target === 'native' && req.legs.some((l) => !sources.includes(l.src))) {
      return fail(422, 'trigger_source_not_supported');
    }

    if (target === 'native') {
      return source.kind === 'order'
        ? await nativeOrderBranch({ ...args, native })
        : await nativePlanBranch({
            ...args,
            client,
            native,
            live: livePlan as ConditionalOrder,
            ledger: ledgerRow as typeof perpPlanOrderRequests.$inferSelect,
          });
    }
    return await platformBranch({
      ...args,
      client,
      current,
      orderRow,
      ledgerRow,
    });
  } catch (e) {
    if (e instanceof OrderGoneError) return fail(422, 'order_gone');
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    throw e;
  } finally {
    await client.close().catch(() => {});
  }
}

const legName = (side: 'tp' | 'sl') =>
  side === 'tp' ? ('takeProfit' as const) : ('stopLoss' as const);

function nativeChanged(leg: PerpInflightLeg, cur: InflightNativeLeg): boolean {
  const price = leg.exec.type === 'limit' ? leg.exec.price : undefined;
  return (
    Number(leg.trigger) !== Number(cur.triggerPrice) ||
    (cur.source !== undefined && cur.source !== leg.src) ||
    (price === undefined) !== (cur.orderPrice === undefined) ||
    (price !== undefined && Number(price) !== Number(cur.orderPrice)) ||
    cur.registered === false
  );
}

async function nativeOrderBranch(args: {
  userId: string;
  req: PerpInflightProtectionSetRequest & { exchange: PerpTradeExchange };
  source: Source;
  native: InflightNativeLeg[];
}): Promise<InflightProtectionResult> {
  const { req, native } = args;
  const items: ProtectionReceiptItem[] = [];
  const patch: {
    takeProfit?: AttachedTpslLegPatch;
    stopLoss?: AttachedTpslLegPatch;
  } = {};
  for (const leg of req.legs) {
    const cur = native.find((n) => n.side === leg.side);
    if (cur && !nativeChanged(leg, cur)) {
      items.push(item(leg.ref, 'kept', 'exchange', args.source.exchangeId));
      continue;
    }
    patch[legName(leg.side)] = {
      triggerPrice: leg.trigger as string,
      source: leg.src,
      execution: leg.exec.type === 'limit' ? 'limit' : 'market',
      ...(leg.exec.type === 'limit' ? { price: leg.exec.price } : {}),
    };
    items.push(
      item(
        leg.ref,
        cur ? 'amended' : 'placed',
        'exchange',
        args.source.exchangeId,
      ),
    );
  }
  for (const r of req.remove) {
    patch[legName(r.side)] = { remove: true };
    items.push(item(r.ref, 'canceled', 'exchange', args.source.exchangeId));
  }
  if (patch.takeProfit === undefined && patch.stopLoss === undefined) {
    return receipt('native', args.source.ownerId, items);
  }
  const r = await amendPerpOrderTpsl(
    args.userId,
    {
      exchange: req.exchange,
      accountId: req.accountId,
      symbol: req.symbol,
      orderId: args.source.exchangeId,
      ...patch,
    },
    { lockHeld: true },
  );
  if (!r.ok) {
    if (r.status !== 502 || !r.ackUnknown) {
      return fail(r.status === 501 ? 422 : r.status, r.error);
    }
    return receipt(
      'native',
      args.source.ownerId,
      items.map((i) =>
        i.action === 'kept'
          ? i
          : { ...i, ok: false, error: r.error, ackUnknown: true },
      ),
    );
  }
  return receipt('native', args.source.ownerId, items);
}

function alignAway(raw: string, up: boolean, tick: number): string {
  if (!(tick > 0)) return raw;
  const steps = Number(raw) / tick;
  const eps = 1e-9;
  return gridDecimalString(
    (up ? Math.ceil(steps - eps) : Math.floor(steps + eps)) * tick,
    tick,
  );
}

async function nativePlanBranch(args: {
  userId: string;
  req: PerpInflightProtectionSetRequest & { exchange: PerpTradeExchange };
  source: Source;
  account: typeof schema.exchangeAccounts.$inferSelect;
  client: PrivateTradingClient;
  native: InflightNativeLeg[];
  live: ConditionalOrder;
  ledger: typeof perpPlanOrderRequests.$inferSelect;
  tick: number;
}): Promise<InflightProtectionResult> {
  const { req, source, client, native, live } = args;
  const long = source.side === 'buy';
  const items: ProtectionReceiptItem[] = [];
  const next: {
    takeProfit?: AttachedTpSl | 'remove';
    stopLoss?: AttachedTpSl | 'remove';
  } = {};
  let adds = false;
  for (const leg of req.legs) {
    const cur = native.find((n) => n.side === leg.side);
    const up = leg.side === 'tp' ? long : !long;
    const aligned = {
      ...leg,
      trigger: alignAway(leg.trigger as string, up, args.tick),
    };
    if (cur && !nativeChanged(aligned, cur)) {
      items.push(item(leg.ref, 'kept', 'exchange', source.exchangeId));
      continue;
    }
    const px = Number(aligned.trigger);
    if (up ? px <= source.anchor : px >= source.anchor) {
      return fail(
        422,
        leg.side === 'tp'
          ? 'tp_trigger_side_invalid'
          : 'sl_trigger_side_invalid',
      );
    }
    if (!cur) adds = true;
    next[legName(leg.side)] = {
      triggerPrice: aligned.trigger,
      source: leg.src,
      execution: leg.exec.type === 'limit' ? 'limit' : 'market',
      ...(leg.exec.type === 'limit' ? { price: leg.exec.price } : {}),
    };
    items.push(
      item(leg.ref, cur ? 'amended' : 'placed', 'exchange', source.exchangeId),
    );
  }
  for (const r of req.remove) {
    next[legName(r.side)] = 'remove';
    items.push(item(r.ref, 'canceled', 'exchange', source.exchangeId));
  }
  if (next.takeProfit === undefined && next.stopLoss === undefined) {
    return receipt('native', source.ownerId, items);
  }
  if (adds) {
    const conflict = await openingCarrierConflict({
      client,
      accountId: args.account.id,
      exchange: req.exchange,
      vehicle: 'plan_amend',
      positionMode: args.account.perpPositionMode,
      symbol: req.symbol,
      openSide: source.side,
      carrier: 'native',
    });
    if (conflict) {
      return fail(
        conflict === 'carrier_check_unavailable' ? 502 : 422,
        conflict,
      );
    }
  }
  const before = (side: 'tp' | 'sl') =>
    side === 'tp' ? live.attached?.takeProfit : live.attached?.stopLoss;
  const auditRows = (outcome: 'accepted' | 'ack_unknown') =>
    planAttachedAmendAuditRows({
      userId: args.userId,
      exchangeAccountId: args.account.id,
      exchange: req.exchange,
      simulated: args.account.simulated,
      symbol: req.symbol,
      positionSide: source.positionSide,
      planOrderId: source.exchangeId,
      changes: (['tp', 'sl'] as const).flatMap((side) => {
        const n = next[legName(side)];
        return n === undefined
          ? []
          : [
              {
                leg: legName(side),
                before: before(side),
                after: n === 'remove' ? undefined : n,
              },
            ];
      }),
      outcome,
    });
  try {
    await withTimeout(
      client.amendConditionalAttachedTpsl?.({
        ref: { exchange: req.exchange, marketType: 'perp', symbol: req.symbol },
        conditionalOrderId: source.exchangeId,
        side: source.side,
        ...(live.request.positionSide
          ? { positionSide: live.request.positionSide }
          : {}),
        ...next,
      }) ??
        Promise.reject(new Error('amendConditionalAttachedTpsl unavailable')),
      EXCHANGE_TIMEOUT_MS,
    );
  } catch (e) {
    const unknown = amendFailureOutcome(e);
    if (!unknown) throw e;
    await recordPerpTpslAmendments(auditRows('ack_unknown'));
    return receipt(
      'native',
      source.ownerId,
      items.map((i) =>
        i.action === 'kept'
          ? i
          : { ...i, ok: false, error: upstreamMsg(e), ackUnknown: true },
      ),
    );
  }
  await recordPerpTpslAmendments(auditRows('accepted'));
  const snap = await planSnapshot(args.account.id, source.exchangeId);
  if (snap) {
    const s = { ...snap } as Record<string, unknown>;
    for (const side of ['tp', 'sl'] as const) {
      const n = next[legName(side)];
      const key = side === 'tp' ? 'tpTriggerPrice' : 'slTriggerPrice';
      if (n === 'remove') delete s[key];
      else if (n) s[key] = n.triggerPrice;
    }
    await patchPlanSnapshot(
      args.account.id,
      source.exchangeId,
      s as unknown as typeof snap,
    );
  }
  const result = args.ledger.result as PerpPlanOrderResult | null;
  if (result?.tpsl && (result.tpsl.carrier ?? 'native') === 'native') {
    const attached = (['tp', 'sl'] as const).flatMap((side): PerpTpslLeg[] => {
      const n = next[legName(side)];
      if (n === 'remove') return [];
      const prior = result.tpsl?.attached.find((l) => l.leg === legName(side));
      if (n) {
        return [
          {
            leg: legName(side),
            triggerPrice: n.triggerPrice,
            source: n.source as PerpTpslLeg['source'],
            ...(n.price !== undefined ? { orderPrice: n.price } : {}),
            carrier: 'native',
          },
        ];
      }
      return prior ? [prior] : [];
    });
    await writeLedgerTpsl(source.ownerId, result, {
      ...result.tpsl,
      attached,
    });
  }
  return receipt('native', source.ownerId, items);
}

async function platformBranch(args: {
  userId: string;
  req: PerpInflightProtectionSetRequest & { exchange: PerpTradeExchange };
  source: Source;
  account: typeof schema.exchangeAccounts.$inferSelect;
  client: PrivateTradingClient;
  current: InflightCurrent;
  orderRow: typeof orders.$inferSelect | undefined;
  ledgerRow: typeof perpPlanOrderRequests.$inferSelect | undefined;
  tick: number;
}): Promise<InflightProtectionResult> {
  const { req, source, current, client } = args;
  const planned = planInflightPlatform({
    req,
    frame: {
      side: source.positionSide ?? 'long',
      anchor: source.anchor,
      marginMode: source.marginMode,
      tickSize: args.tick,
    },
    platform: current.platform,
  });
  if (!planned.ok) return fail(422, planned.error);
  const ops = planned.ops;
  const inserts = ops.filter(
    (o): o is Extract<InflightPlatformOp, { op: 'place' | 'migrate' }> =>
      o.op === 'place' || o.op === 'migrate',
  );
  const nativeOff = current.native.filter((n) =>
    [...req.legs, ...req.remove].some(
      (l) =>
        l.side === n.side &&
        l.origin.type === 'existing' &&
        l.origin.carrier === 'native',
    ),
  );
  const exchangeOff = nativeOff.filter((n) => n.registered !== false);

  if (inserts.length) {
    const conflict = await openingCarrierConflict({
      client,
      accountId: args.account.id,
      exchange: req.exchange,
      vehicle: source.kind === 'order' ? 'order_amend' : 'plan_amend',
      positionMode: args.account.perpPositionMode,
      symbol: req.symbol,
      openSide: source.side,
      carrier: 'platform',
    });
    if (conflict) {
      return fail(
        conflict === 'carrier_check_unavailable' ? 502 : 422,
        conflict,
      );
    }
  }

  const finalSpecs: ConditionalSpec[] = ops.map((o) =>
    o.op === 'keep' ? o.row.spec : o.spec,
  );
  const breakeven =
    req.legs.length > 0 ? req.breakeven : current.backstops.length > 0;
  const withBackstop = withBreakevenBackstop(finalSpecs, {
    breakeven,
    ...(req.legs.length > 0 ? { ladder: req.breakevenMode === 'ladder' } : {}),
  });
  const backstopSpec = withBackstop.find((s) => !finalSpecs.includes(s));

  const removedPlatform = req.remove.flatMap((r) =>
    r.origin.type === 'existing' && r.origin.carrier === 'platform'
      ? [
          {
            ref: r.ref,
            id: r.origin.conditionalId,
            revision: r.origin.seen.revision,
          },
        ]
      : [],
  );

  let inserted: { ref: string; id: string }[] = [];
  try {
    inserted = await db.transaction(async (tx) => {
      for (const o of ops) {
        if (o.op === 'keep') {
          const hit = await tx.execute(sql`
            update hoko.conditional_orders set revision = revision
             where id = ${o.row.id}::uuid and revision = ${o.row.revision}
               and status = 'pending'
            returning id`);
          if (![...hit].length) throw new StaleWrite(o.leg.ref);
          continue;
        }
        if (o.op !== 'amend') continue;
        const entry: ConditionalSpecHistoryEntry = {
          at: Date.now(),
          actor: 'user',
          reason: 'manual_amend',
          fromRevision: o.row.revision,
          fields: o.fields,
          prevSpec: o.row.spec,
        };
        const prior = await tx.query.conditionalOrders.findFirst({
          where: eq(conditionalOrders.id, o.row.id),
          columns: { state: true },
        });
        const state: ConditionalState = {
          ...(prior?.state ?? {}),
          manualOverrideFields: manualFieldsAfter(
            prior?.state?.manualOverrideFields,
            o.fields,
          ),
        };
        const hit = await tx.execute(sql`
          update hoko.conditional_orders
             set spec = ${JSON.stringify(o.spec)}::jsonb,
                 state = ${JSON.stringify(state)}::jsonb,
                 revision = revision + 1,
                 amended_at = now(),
                 spec_history = coalesce(spec_history, '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb,
                 updated_at = now()
           where id = ${o.row.id}::uuid and revision = ${o.row.revision}
             and status = 'pending'
          returning id`);
        if (![...hit].length) throw new StaleWrite(o.leg.ref);
      }
      for (const r of removedPlatform) {
        const hit = await tx.execute(sql`
          update hoko.conditional_orders
             set status = 'canceled', error = 'protection_set_removed',
                 revision = revision + 1, updated_at = now()
           where id = ${r.id}::uuid and revision = ${r.revision}
             and status = 'pending'
          returning id`);
        if (![...hit].length) throw new StaleWrite(r.ref);
      }
      const [prevBackstop, ...extra] = current.backstops;
      for (const b of backstopSpec ? extra : current.backstops) {
        await tx.execute(sql`
          update hoko.conditional_orders
             set status = 'canceled', error = 'protection_set_removed',
                 revision = revision + 1, updated_at = now()
           where id = ${b.id}::uuid and revision = ${b.revision}
             and status = 'pending'`);
      }
      if (backstopSpec && prevBackstop) {
        await tx.execute(sql`
          update hoko.conditional_orders
             set spec = ${JSON.stringify(backstopSpec)}::jsonb,
                 revision = revision + 1, updated_at = now()
           where id = ${prevBackstop.id}::uuid
             and revision = ${prevBackstop.revision} and status = 'pending'`);
      }
      const key = req.idempotencyKey;
      const toInsert = [
        ...inserts.map((o) => ({
          spec: o.spec,
          ...(key
            ? { clientRef: inflightClientRef(args.userId, key, o.leg.ref) }
            : {}),
        })),
        ...(backstopSpec && !prevBackstop ? [{ spec: backstopSpec }] : []),
      ];
      if (!toInsert.length) return [];
      const created = await insertTpslLegs(
        tx,
        {
          userId: args.userId,
          account: args.account,
          ref: {
            exchange: req.exchange,
            marketType: 'perp',
            symbol: req.symbol,
          },
          orderId: source.ownerId,
          ...(source.kind === 'plan' ? { planRequestId: source.ownerId } : {}),
          groupId: source.ownerId,
          audit: false,
        },
        toInsert,
      ).catch((e: unknown) => {
        if (key && isUniqueViolation(e)) throw new ClientRefTaken();
        throw e;
      });
      return inserts.map((o, i) => ({
        ref: o.leg.ref,
        id: (created[i] as { id: string }).id,
      }));
    });
  } catch (e) {
    if (e instanceof StaleWrite) {
      return { ...fail(409, 'protection_stale'), stale: [e.ref], gone: [] };
    }
    if (e instanceof ClientRefTaken) {
      console.warn(
        `[perp-inflight-protection] client_ref taken, key reused user=${args.userId} source=${source.kind}:${source.exchangeId}`,
      );
      return fail(409, 'idempotency_conflict');
    }
    throw e;
  }
  const insertedId = new Map(inserted.map((r) => [r.ref, r.id]));
  console.log(
    `[audit] perp inflight protection user=${args.userId} source=${source.kind}:${source.exchangeId} ops=${ops.map((o) => `${o.op}:${o.leg.ref}`).join(',')} removed=${req.remove.map((r) => r.ref).join(',')} nativeOff=${nativeOff.map((n) => n.side).join(',')}`,
  );

  let migration: 'none' | 'done' | 'failed' | 'unknown' = 'none';
  let migrationError: string | undefined;
  if (exchangeOff.length) {
    const off = await removeNativeLegs({
      ...args,
      sides: exchangeOff.map((n) => n.side),
    });
    migration = off.state;
    migrationError = off.error;
    if (off.state === 'failed') {
      await revertInserted(
        [...insertedId.values()],
        source,
        off.error ?? 'migrate_failed',
      );
    }
    if (off.state === 'unknown') {
      console.error(
        `[ALERT][perp-inflight-protection] native removal outcome unknown, platform legs kept source=${source.kind}:${source.exchangeId} sides=${exchangeOff.map((n) => n.side).join(',')}`,
      );
    }
  } else if (nativeOff.length) {
    migration = 'done';
  }

  const failedMigration = migration === 'failed';
  const unknownMigration = migration === 'unknown';
  const items: ProtectionReceiptItem[] = ops.map((o) => {
    switch (o.op) {
      case 'keep':
        return item(o.leg.ref, 'kept', 'platform', o.row.id);
      case 'amend':
        return item(o.leg.ref, 'amended', 'platform', o.row.id);
      default: {
        const id = insertedId.get(o.leg.ref);
        const action = o.op === 'place' ? 'placed' : 'migrated';
        if (failedMigration) {
          return {
            ...item(o.leg.ref, action, 'platform', id),
            ok: false,
            error: 'migrate_failed',
          };
        }
        if (unknownMigration && o.op === 'migrate') {
          return {
            ...item(o.leg.ref, action, 'platform', id),
            ok: false,
            error: 'migrate_unknown',
            ackUnknown: true,
          };
        }
        return item(o.leg.ref, action, 'platform', id);
      }
    }
  });
  for (const r of req.remove) {
    const isNative =
      r.origin.type === 'existing' && r.origin.carrier === 'native';
    const base = item(
      r.ref,
      'canceled',
      isNative ? 'exchange' : 'platform',
      isNative
        ? source.exchangeId
        : r.origin.carrier === 'platform'
          ? r.origin.conditionalId
          : undefined,
    );
    if (isNative && failedMigration) {
      items.push({
        ...base,
        ok: false,
        error: migrationError ?? 'migrate_failed',
      });
    } else if (isNative && unknownMigration) {
      items.push({
        ...base,
        ok: false,
        error: 'migrate_unknown',
        ackUnknown: true,
      });
    } else {
      items.push(base);
    }
  }

  if (!failedMigration) {
    await writeBackPlatform({
      source,
      orderRow: args.orderRow,
      ledgerRow: args.ledgerRow,
      accountId: args.account.id,
    });
  }
  return receipt('platform', source.ownerId, items);
}

async function removeNativeLegs(args: {
  userId: string;
  req: PerpInflightProtectionSetRequest & { exchange: PerpTradeExchange };
  source: Source;
  account: typeof schema.exchangeAccounts.$inferSelect;
  client: PrivateTradingClient;
  orderRow: typeof orders.$inferSelect | undefined;
  sides: ('tp' | 'sl')[];
}): Promise<{ state: 'done' | 'failed' | 'unknown'; error?: string }> {
  const { req, source, client, sides } = args;
  const ref = {
    exchange: req.exchange,
    marketType: 'perp' as const,
    symbol: req.symbol,
  };
  const removal = Object.fromEntries(
    sides.map((s) => [legName(s), 'remove' as const]),
  );
  const stillThere = async (): Promise<boolean | undefined> => {
    try {
      if (source.kind === 'order') {
        const st = await withTimeout(
          client.getAttachedTpslState?.(ref, source.exchangeId) ??
            Promise.reject(new Error('unreadable')),
          VERIFY_TIMEOUT_MS,
        );
        const reads = sides.map((s) => st[legName(s)]);
        if (reads.some((v) => v === true)) return true;
        return reads.every((v) => v === false) ? false : undefined;
      }
      const live = await liveConditionalOrder(
        client,
        req.symbol,
        source.exchangeId,
      );
      if (!live.ok) return undefined;
      if (!live.order) return true;
      return sides.some((s) =>
        s === 'tp'
          ? live.order?.attached?.takeProfit
          : live.order?.attached?.stopLoss,
      );
    } catch {
      return undefined;
    }
  };
  const frozen = args.orderRow
    ? (readFrozenTpslLegs(args.orderRow.raw) ?? [])
    : [];
  const audit = (outcome: 'accepted' | 'ack_unknown') =>
    source.kind === 'order' && args.orderRow
      ? attachedAmendAuditRows({
          userId: args.userId,
          order: args.orderRow,
          exchangeOrderId: source.exchangeId,
          changes: sides.map((s) => ({
            leg: legName(s),
            before: frozen.find((l) => l.leg === legName(s)),
            after: undefined,
          })),
          outcome,
        })
      : [];
  try {
    const unsupported = (what: string) =>
      Promise.reject(new InvalidOrderError(req.exchange, 'UNKNOWN', what));
    if (source.kind === 'order') {
      await withTimeout(
        client.amendAttachedTpsl?.({
          ref,
          orderId: source.exchangeId,
          side: source.side,
          ...removal,
        }) ?? unsupported('amend_attached_not_supported'),
        EXCHANGE_TIMEOUT_MS,
      );
    } else {
      await withTimeout(
        client.amendConditionalAttachedTpsl?.({
          ref,
          conditionalOrderId: source.exchangeId,
          side: source.side,
          ...removal,
        }) ?? unsupported('plan_tpsl_amend_not_supported'),
        EXCHANGE_TIMEOUT_MS,
      );
    }
  } catch (e) {
    if (!amendFailureOutcome(e)) {
      console.warn(
        `[perp-inflight-protection] native removal rejected source=${source.kind}:${source.exchangeId}: ${upstreamMsg(e)}`,
      );
      return {
        state: 'failed',
        error:
          e instanceof OrderGoneError
            ? 'order_gone'
            : e instanceof InvalidOrderError
              ? e.reason
              : 'migrate_failed',
      };
    }
    await recordPerpTpslAmendments(audit('ack_unknown'));
    const there = await stillThere();
    if (there === false) return { state: 'done' };
    if (there === true) return { state: 'failed', error: 'migrate_failed' };
    return { state: 'unknown', error: 'migrate_unknown' };
  }
  await recordPerpTpslAmendments(audit('accepted'));
  if ((await stillThere()) === true) {
    return { state: 'failed', error: 'migrate_failed' };
  }
  return { state: 'done' };
}

async function revertInserted(
  ids: string[],
  source: Pick<Source, 'kind' | 'exchangeId'>,
  reason: string,
): Promise<void> {
  if (!ids.length) return;
  const rows = await db
    .update(conditionalOrders)
    .set({
      status: 'canceled',
      error: `migrate_reverted:${reason}`.slice(0, 200),
      revision: sql`${conditionalOrders.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(conditionalOrders.id, ids),
        inArray(conditionalOrders.status, ['pending', 'active']),
      ),
    )
    .returning({ id: conditionalOrders.id });
  if (rows.length < ids.length) {
    const done = new Set(rows.map((r) => r.id));
    console.error(
      `[ALERT][perp-inflight-protection] could not revert platform legs after a failed migration source=${source.kind}:${source.exchangeId} legs=${ids.filter((i) => !done.has(i)).join(',')} — native legs are still on the exchange`,
    );
  }
}

async function writeBackPlatform(args: {
  source: Source;
  orderRow: typeof orders.$inferSelect | undefined;
  ledgerRow: typeof perpPlanOrderRequests.$inferSelect | undefined;
  accountId: string;
}): Promise<void> {
  const rows = await readPlatformRows(args.source);
  const legs = liveViewLegs(rows);
  try {
    if (args.source.kind === 'order' && args.orderRow) {
      await db
        .update(orders)
        .set({
          raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({
            tpsl: legs.length ? legs : null,
            tpslCarrier: legs.length ? 'platform' : null,
            tpslAmendedAt: Date.now(),
          })}::jsonb`,
          updatedAt: new Date(),
        })
        .where(eq(orders.id, args.orderRow.id));
      return;
    }
    if (args.ledgerRow) {
      const result = args.ledgerRow.result as PerpPlanOrderResult | null;
      const tpsl: PerpPlanAttachedTpsl | undefined = legs.length
        ? {
            ...(result?.tpsl?.templateId
              ? {
                  templateId: result.tpsl.templateId,
                  ...(result.tpsl.templateVersion !== undefined
                    ? { templateVersion: result.tpsl.templateVersion }
                    : {}),
                }
              : {}),
            carrier: 'platform',
            attached: legs,
          }
        : undefined;
      if (result) await writeLedgerTpsl(args.ledgerRow.id, result, tpsl);
      const snap = await planSnapshot(args.accountId, args.source.exchangeId);
      if (snap) {
        const {
          tpsl: _old,
          tpTriggerPrice: _tp,
          slTriggerPrice: _sl,
          tpslMissing: _m,
          ...rest
        } = snap;
        await patchPlanSnapshot(args.accountId, args.source.exchangeId, {
          ...rest,
          ...(tpsl ? { tpsl } : {}),
        });
      }
    }
  } catch (e) {
    console.warn(
      `[perp-inflight-protection] write-back failed source=${args.source.kind}:${args.source.exchangeId}: ${e instanceof Error ? e.message : e}`,
    );
  }
}

async function writeLedgerTpsl(
  ledgerId: string,
  result: PerpPlanOrderResult,
  tpsl: PerpPlanAttachedTpsl | undefined,
): Promise<void> {
  const { tpsl: _old, ...rest } = result;
  await db
    .update(perpPlanOrderRequests)
    .set({ result: tpsl ? { ...rest, tpsl } : rest })
    .where(eq(perpPlanOrderRequests.id, ledgerId))
    .catch((e) => {
      console.warn(
        `[perp-inflight-protection] ledger tpsl write failed ledger=${ledgerId}: ${e instanceof Error ? e.message : e}`,
      );
    });
}

function item(
  ref: string,
  action: ProtectionReceiptItem['action'],
  carrier: 'exchange' | 'platform',
  id: string | undefined,
): ProtectionReceiptItem {
  return { ref, action, ok: true, carrier, ...(id ? { id } : {}) };
}

function receipt(
  targetCarrier: 'native' | 'platform',
  groupId: string,
  items: ProtectionReceiptItem[],
): InflightProtectionResult {
  return {
    ok: true,
    receipt: {
      ok: items.every((i) => i.ok),
      targetCarrier,
      groupId,
      items,
    },
  };
}
