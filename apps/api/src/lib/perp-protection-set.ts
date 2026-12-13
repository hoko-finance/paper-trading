import { createHash } from 'node:crypto';
import { schema } from '@hoko/db';
import { getAdapter } from '@hoko/exchange-adapters';
import type {
  ConditionalAmendRequest,
  ConditionalSpec,
  ConditionalState,
  PerpProtectionLeg,
  PerpProtectionSetReceipt,
  PerpProtectionSetRequest,
  Position,
  PositionTpsl,
} from '@hoko/schemas';
import {
  isBreakevenBackstop,
  legActivationPrice,
  legEffectiveTriggerPrice,
  perpLegTriggerSource,
  slBeyondLiquidation,
} from '@hoko/schemas';
import { planLegAmend, positionProtectionGroupId } from '@hoko/tpsl-domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { cancelConditionalOrder, insertTpslLegs } from './conditional-orders';
import { db } from './db';
import { decimalString, QTY_DP } from './decimal';
import {
  closeLockKey,
  LockUnavailableError,
  lockRenewer,
  lockRenewFailureStatus,
  withRequiredLock,
} from './lock';
import {
  optionAdapterConfig,
  resolveOptionAccount,
  withTimeout,
} from './option-order';
import {
  cancelOrphanedBackstops,
  orphanedBackstops,
  type PositionScope,
  positionBackstops,
  usefulBackstopLive,
} from './perp-backstop';
import { perpBreakevenAhead } from './perp-breakeven-ahead';
import {
  isPerpTradeExchange,
  type PerpTradeExchange,
  perpInstrumentMeta,
} from './perp-order';
import {
  amendPerpPlanOrder,
  cancelPerpPlanOrder,
  placePerpPlanOrder,
} from './perp-plan';
import {
  amendPerpPositionTpsl,
  cancelPositionTpslLegs,
  currentRefPrice,
  firstCrossedLeg,
} from './perp-position-tpsl';
import {
  breakevenInEffect,
  type CurrentLeg,
  casCheck,
  classifyLegs,
  decideTargetCarrier,
  duplicateLegPrice,
  groupLayout,
  type LegOp,
  legQtyViolation,
  nativeAmendStep,
  nativeExclusions,
  nativeTargetDiff,
  newLegSpec,
  type PlatformWriteResult,
  type PositionFrame,
  type ProtectionOps,
  platformRemovalsWithoutWrite,
  regroupSpec,
  runProtectionPlan,
  type StepResult,
  validateRequest,
} from './perp-protection-set-plan';
import {
  nativeProtectionLive,
  platformCoexistsWithOrderScoped,
  platformProtectionLive,
} from './perp-tpsl-carrier-gate';
import { protectionReceiptStore } from './protection-receipts';
import {
  canonical,
  ProtectionWriteConflict,
  positionLadderRungsFor,
  positionTpFilledFor,
  reconcileBackstopsAfterRemovals,
  reconcileProtectionBackstop,
  specHistoryFields,
  withCarriedTpFill,
} from './protection-set-write';

const { conditionalOrders, perpPositions } = schema;

type Fail = {
  ok: false;
  status: 409 | 422 | 501 | 503;
  error: string;
  stale?: string[];
  gone?: string[];
};
export type PerpProtectionSetResult =
  | { ok: true; receipt: PerpProtectionSetReceipt }
  | Fail;

const fail = (
  status: Fail['status'],
  error: string,
  extra: Partial<Pick<Fail, 'stale' | 'gone'>> = {},
): Fail => ({ ok: false, status, error, ...extra });

const LOCK_TTL_MS = 30_000;
const READ_TIMEOUT_MS = 8_000;

const receipts = protectionReceiptStore<
  PerpProtectionSetRequest,
  PerpProtectionSetReceipt
>('perp:protection:receipt', 'perp-protection');

export const replayFromStored = (
  raw: string | null,
  req: PerpProtectionSetRequest,
): PerpProtectionSetResult | undefined => receipts.replayFromStored(raw, req);

export const storedReceiptOf = receipts.storedReceiptOf;

const readReceipt = (
  userId: string,
  req: PerpProtectionSetRequest,
): Promise<PerpProtectionSetResult | undefined> => receipts.read(userId, req);

const storeReceipt = receipts.store;

function platformClientRef(
  userId: string,
  idempotencyKey: string,
  ref: string,
): string {
  const digest = createHash('sha256')
    .update(`protection:${userId}:${idempotencyKey}:${ref}`)
    .digest('hex')
    .slice(0, 24);
  return `ps${digest}`;
}

type PrivateClient = ReturnType<
  ReturnType<typeof getAdapter>['createPrivateClient']
>;

const toSide = (leg: 'takeProfit' | 'stopLoss'): 'tp' | 'sl' =>
  leg === 'takeProfit' ? 'tp' : 'sl';

function platformCurrent(
  row: typeof conditionalOrders.$inferSelect,
): CurrentLeg | undefined {
  const spec = row.spec;
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return undefined;
  if (isBreakevenBackstop(spec)) return undefined;
  const trailing = Boolean(spec.trailing);
  const trigger = trailing
    ? legActivationPrice(spec)
    : legEffectiveTriggerPrice(spec, row.state);
  if (trigger === undefined) return undefined;
  const qty =
    spec.baseQty !== undefined
      ? (Number(spec.baseQty) * Number(spec.ratioPct)) / 100
      : undefined;
  return {
    key: `platform:${row.id}`,
    carrier: 'platform',
    side: spec.kind,
    id: row.id,
    triggerPrice: trigger,
    ...(qty !== undefined ? { quantity: decimalString(qty, QTY_DP) } : {}),
    ...(spec.trigger
      ? { source: perpLegTriggerSource(spec.trigger.source) }
      : {}),
    execution: spec.execution.type,
    ...(spec.execution.limitOffsetAbs !== undefined
      ? { limitOffsetAbs: spec.execution.limitOffsetAbs }
      : {}),
    ...(spec.execution.limitOffsetPct !== undefined
      ? { limitOffsetPct: spec.execution.limitOffsetPct }
      : {}),
    revision: row.revision,
    trailing,
    ...(spec.trailing
      ? {
          callback:
            spec.trailing.callbackAbs !== undefined
              ? { type: 'abs' as const, value: spec.trailing.callbackAbs }
              : {
                  type: 'pct' as const,
                  value: spec.trailing.callbackPct as string,
                },
        }
      : {}),
  };
}

async function livePlatformLegs(args: {
  userId: string;
  accountId: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode?: string;
  ownClientRefs?: ReadonlySet<string>;
}): Promise<CurrentLeg[]> {
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.userId, args.userId),
      eq(conditionalOrders.exchangeAccountId, args.accountId),
      eq(conditionalOrders.symbol, args.symbol),
      eq(conditionalOrders.marketType, 'perp'),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      eq(conditionalOrders.status, 'active'),
    ),
  });
  return rows.flatMap((r) => {
    if (r.clientRef && args.ownClientRefs?.has(r.clientRef)) return [];
    const spec = r.spec as { positionSide?: string; marginMode?: string };
    if (spec.positionSide !== undefined && spec.positionSide !== args.side) {
      return [];
    }
    if (
      args.marginMode !== undefined &&
      spec.marginMode !== undefined &&
      spec.marginMode !== args.marginMode
    ) {
      return [];
    }
    const cur = platformCurrent(r);
    return cur ? [cur] : [];
  });
}

export function nativeCancelStep(
  r: { ok: true } | { ok: false; status: number; error: string },
): StepResult {
  if (r.ok) return { ok: true };
  return {
    ok: false,
    error: r.error,
    ...(r.status >= 500 ? { ackUnknown: true } : {}),
  };
}

export function attachedSidesLeft(args: {
  groups: readonly PositionTpsl[];
  symbol: string;
  positionSide: 'long' | 'short';
  orderId: string;
  sides: readonly ('tp' | 'sl')[];
}): Set<'tp' | 'sl'> {
  const live = new Set<'tp' | 'sl'>();
  for (const g of args.groups) {
    if (g.symbol !== args.symbol) continue;
    if (g.positionSide !== undefined && g.positionSide !== args.positionSide)
      continue;
    for (const l of g.legs) {
      if (l.orderId === args.orderId) live.add(toSide(l.leg));
    }
  }
  return new Set(args.sides.filter((s) => live.has(s)));
}

export function planSidesLeft(args: {
  plans: readonly { conditionalOrderId: string; status: string }[];
  planOrderId: string;
  sides: readonly ('tp' | 'sl')[];
}): Set<'tp' | 'sl'> {
  const open = args.plans.some(
    (o) => o.conditionalOrderId === args.planOrderId && o.status === 'active',
  );
  return new Set(open ? args.sides : []);
}

async function readCurrent(args: {
  client: PrivateClient;
  accountId: string;
  userId: string;
  symbol: string;
  side: 'long' | 'short';
  platformIds: readonly string[];
}): Promise<{
  current: Map<string, CurrentLeg>;
  exchangeLegsByOrder: Map<string, ('tp' | 'sl')[]>;
  platformRows: Map<string, typeof conditionalOrders.$inferSelect>;
}> {
  const current = new Map<string, CurrentLeg>();
  const exchangeLegsByOrder = new Map<string, ('tp' | 'sl')[]>();
  const groups = await withTimeout(
    args.client.getPositionTpsl?.('perp') ?? Promise.resolve([]),
    READ_TIMEOUT_MS,
  );
  for (const g of groups) {
    if (g.symbol !== args.symbol) continue;
    if (g.positionSide !== undefined && g.positionSide !== args.side) continue;
    for (const l of g.legs) {
      const side = toSide(l.leg);
      const sides = exchangeLegsByOrder.get(l.orderId) ?? [];
      sides.push(side);
      exchangeLegsByOrder.set(l.orderId, sides);
      current.set(`exchange:${l.orderId}:${side}`, {
        key: `exchange:${l.orderId}:${side}`,
        carrier: 'exchange',
        side,
        id: l.orderId,
        triggerPrice: l.triggerPrice,
        ...(l.quantity !== undefined ? { quantity: l.quantity } : {}),
        ...(l.orderPrice !== undefined ? { orderPrice: l.orderPrice } : {}),
        source: l.source,
        execution: l.execution,
      });
    }
  }
  const plans = await withTimeout(
    args.client.getOpenConditionalOrders('perp'),
    READ_TIMEOUT_MS,
  );
  for (const o of plans) {
    if (o.ref.symbol !== args.symbol) continue;
    if (o.status !== 'active' && o.status !== 'triggered') continue;
    const src = o.request.trigger.source;
    current.set(`plan:${o.conditionalOrderId}`, {
      key: `plan:${o.conditionalOrderId}`,
      carrier: 'plan',
      side: 'tp',
      id: o.conditionalOrderId,
      triggerPrice: o.request.trigger.price,
      quantity: o.request.quantity,
      ...(o.request.execution.price !== undefined
        ? { orderPrice: o.request.execution.price }
        : {}),
      ...(src === 'last' || src === 'mark' || src === 'index'
        ? { source: src }
        : {}),
      execution: o.request.execution.type,
    });
  }
  const platformRows = new Map<string, typeof conditionalOrders.$inferSelect>();
  if (args.platformIds.length) {
    const rows = await db.query.conditionalOrders.findMany({
      where: and(
        inArray(conditionalOrders.id, [...args.platformIds]),
        eq(conditionalOrders.userId, args.userId),
        eq(conditionalOrders.exchangeAccountId, args.accountId),
        eq(conditionalOrders.symbol, args.symbol),
        eq(conditionalOrders.marketType, 'perp'),
        inArray(conditionalOrders.status, ['pending', 'active']),
      ),
    });
    for (const r of rows) {
      const cur = platformCurrent(r);
      if (!cur) continue;
      current.set(cur.key, cur);
      platformRows.set(r.id, r);
    }
  }
  return { current, exchangeLegsByOrder, platformRows };
}

export async function setPerpPositionProtection(
  userId: string,
  req: PerpProtectionSetRequest,
  opts: {
    wrapIo?: (io: ProtectionOps) => ProtectionOps;
  } = {},
): Promise<PerpProtectionSetResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const exchange = req.exchange;
  try {
    const replay = await readReceipt(userId, req);
    if (replay) return replay;
  } catch {
    return fail(503, 'lock_unavailable');
  }

  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return fail(422, resolved.error);
  const account = resolved.row;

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
  const first = matched[0];
  if (!first) return fail(422, 'no_position');
  const side = first.side;
  const marginMode = first.marginMode;

  const meta = await perpInstrumentMeta(
    exchange,
    req.symbol,
    account.simulated,
  ).catch(() => undefined);
  if (!meta || !(meta.tickSize > 0)) {
    return fail(422, 'instrument_meta_unavailable');
  }

  const newClient = () =>
    getAdapter(exchange).createPrivateClient(
      resolved.credentials,
      optionAdapterConfig(exchange),
    );

  const scope: PositionScope = {
    userId,
    accountId: account.id,
    symbol: req.symbol,
    side,
    marginMode,
  };
  let backstopLive: boolean;
  try {
    backstopLive = await usefulBackstopLive(scope);
  } catch (e) {
    console.warn(
      `[perp-protection] backstop read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
    );
    return fail(503, 'protection_read_unavailable');
  }
  let nativeUnavailable = false;
  if (
    decideTargetCarrier({
      legs: req.legs,
      breakeven: breakevenInEffect(req),
      backstopLive,
      nativeUnavailable: false,
    }) === 'plan' &&
    req.legs.some((l) => l.origin.type === 'new')
  ) {
    const probe = newClient();
    try {
      nativeUnavailable = (await probe.planReduceOnlySupported?.()) === false;
    } catch (e) {
      console.warn(
        `[perp-protection] plan reduceOnly check unavailable account=${account.id}: ${e instanceof Error ? e.message : e}`,
      );
    } finally {
      await probe.close?.().catch(() => {});
    }
  }
  const target = decideTargetCarrier({
    legs: req.legs,
    breakeven: breakevenInEffect(req),
    backstopLive,
    nativeUnavailable,
  });
  const closeSide = side === 'long' ? ('sell' as const) : ('buy' as const);
  const groupId = positionProtectionGroupId({
    accountId: account.id,
    symbol: req.symbol,
    positionSide: side,
    marginMode,
    idempotencyKey: req.idempotencyKey,
  });

  try {
    const outcome = await withRequiredLock(
      closeLockKey(account.id, req.symbol),
      LOCK_TTL_MS,
      async (token): Promise<PerpProtectionSetResult> => {
        const renew = lockRenewer(
          [[closeLockKey(account.id, req.symbol), token]],
          LOCK_TTL_MS,
        );
        const lockLost = () =>
          fail(lockRenewFailureStatus(renew.failure), renew.failure);
        const replay = await readReceipt(userId, req);
        if (replay) return replay;

        const client = newClient();
        try {
          let live: Position[];
          try {
            live = (
              await withTimeout(client.getPositions('perp'), READ_TIMEOUT_MS)
            ).filter(
              (p) =>
                p.ref.symbol === req.symbol &&
                p.side === side &&
                (p.marginMode === undefined || p.marginMode === marginMode),
            );
          } catch (e) {
            console.warn(
              `[perp-protection] live position read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
            );
            return fail(503, 'position_check_unavailable');
          }
          const qty = live.reduce((n, p) => n + (Number(p.quantity) || 0), 0);
          if (!(qty > 0)) return fail(422, 'position_gone');
          const avgPrice =
            live.reduce(
              (n, p) =>
                n + (Number(p.quantity) || 0) * (Number(p.entryPrice) || 0),
              0,
            ) / qty;
          if (!(avgPrice > 0)) return fail(422, 'position_gone');
          const liqs = live
            .map((p) => Number(p.liquidationPrice))
            .filter((n) => Number.isFinite(n) && n > 0);
          const liquidationPrice = liqs.length
            ? side === 'long'
              ? Math.max(...liqs)
              : Math.min(...liqs)
            : undefined;
          const pos: PositionFrame = {
            side,
            avgPrice,
            qty,
            marginMode,
            tickSize: meta.tickSize,
          };

          let tpFilled = false;
          let filledRungs: string[] = [];
          if (breakevenInEffect(req)) {
            try {
              const prior = [
                ...req.legs.flatMap((l) =>
                  l.origin.type === 'existing' &&
                  l.origin.carrier === 'platform'
                    ? [l.origin.conditionalId]
                    : [],
                ),
                ...req.remove.flatMap((r) =>
                  r.origin.carrier === 'platform'
                    ? [r.origin.conditionalId]
                    : [],
                ),
              ];
              tpFilled = await positionTpFilledFor(userId, scope, prior);
              if (tpFilled && req.breakevenMode === 'ladder') {
                filledRungs = await positionLadderRungsFor(
                  userId,
                  scope,
                  prior,
                );
              }
            } catch (e) {
              console.warn(
                `[perp-protection] tp-filled read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
              );
              return fail(503, 'protection_read_unavailable');
            }
          }
          const invalid = validateRequest({
            req,
            positionQty: qty,
            exchange,
            target,
            tpFilled,
            positionSide: side,
          });
          if (invalid) return fail(422, invalid);
          if (!(await renew())) return lockLost();

          const platformIds = [
            ...req.legs.flatMap((l) =>
              l.origin.type === 'existing' && l.origin.carrier === 'platform'
                ? [l.origin.conditionalId]
                : [],
            ),
            ...req.remove.flatMap((r) =>
              r.origin.carrier === 'platform' ? [r.origin.conditionalId] : [],
            ),
          ];
          let state: Awaited<ReturnType<typeof readCurrent>>;
          try {
            state = await readCurrent({
              client,
              accountId: account.id,
              userId,
              symbol: req.symbol,
              side,
              platformIds,
            });
          } catch (e) {
            console.warn(
              `[perp-protection] current legs read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
            );
            return fail(503, 'protection_read_unavailable');
          }
          const ops = classifyLegs(req.legs, target, state.current);
          const cas = casCheck(ops, req.remove, state.current);
          if (cas.stale.length || cas.gone.length) {
            return fail(409, 'protection_stale', cas);
          }
          const qtyInvalid = legQtyViolation(ops, state.current, meta);
          if (qtyInvalid) return fail(422, qtyInvalid);
          let others: CurrentLeg[];
          try {
            others = [
              ...[...state.current.values()].filter(
                (l) => l.carrier === 'exchange',
              ),
              ...(await livePlatformLegs({
                userId,
                accountId: account.id,
                symbol: req.symbol,
                side,
                ...(req.marginMode ? { marginMode: req.marginMode } : {}),
                ownClientRefs: new Set(
                  req.legs.map((l) =>
                    platformClientRef(userId, req.idempotencyKey, l.ref),
                  ),
                ),
              })),
            ];
          } catch (e) {
            console.warn(
              `[perp-protection] live platform legs read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
            );
            return fail(503, 'protection_read_unavailable');
          }
          const dup = duplicateLegPrice({
            ops,
            removals: req.remove,
            current: state.current,
            others,
          });
          if (dup) {
            console.log(
              `[perp-protection] duplicate_leg_price account=${account.id} symbol=${req.symbol} side=${side} leg=${dup.side} price=${dup.price}`,
            );
            return fail(422, 'duplicate_leg_price');
          }
          if (!(await renew())) return lockLost();

          const writesPlatform =
            target === 'platform' &&
            ops.some(
              (o) =>
                o.op === 'place' || o.op === 'migrate' || o.op === 'regroup',
            );
          const writesNative =
            target === 'plan' && ops.some((o) => o.op === 'place');
          if (writesPlatform) {
            try {
              if (
                await nativeProtectionLive(
                  client,
                  account.id,
                  req.symbol,
                  side,
                  closeSide,
                  {
                    ignoreOrderIds: nativeExclusions(
                      ops,
                      req.remove,
                      state.exchangeLegsByOrder,
                    ),
                    allowOrderScoped: platformCoexistsWithOrderScoped(
                      account.exchange,
                      account.perpPositionMode,
                    ),
                  },
                )
              ) {
                return fail(422, 'carrier_conflict_native');
              }
            } catch (e) {
              console.warn(
                `[perp-protection] carrier check unavailable account=${account.id}: ${e instanceof Error ? e.message : e}`,
              );
              return fail(503, 'carrier_check_unavailable');
            }
          } else if (writesNative) {
            const removed = new Set(
              req.remove.flatMap((r) =>
                r.origin.carrier === 'platform' ? [r.origin.conditionalId] : [],
              ),
            );
            let leavingBackstops: string[];
            try {
              leavingBackstops = (
                await orphanedBackstops(
                  db,
                  await positionBackstops(db, scope),
                  removed,
                )
              ).map((b) => b.id);
            } catch (e) {
              console.warn(
                `[perp-protection] backstop read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
              );
              return fail(503, 'protection_read_unavailable');
            }
            if (
              await platformProtectionLive(account.id, req.symbol, side, {
                ignoreConditionalIds: new Set([
                  ...removed,
                  ...leavingBackstops,
                ]),
              })
            ) {
              return fail(422, 'carrier_conflict_platform');
            }
          }
          if (!(await renew())) return lockLost();

          const touched = ops.filter(
            (o) =>
              o.op === 'place' ||
              o.op === 'migrate' ||
              o.op === 'amend' ||
              (o.op === 'regroup' && o.changed),
          );
          for (const o of touched) {
            if (
              o.leg.side === 'sl' &&
              o.leg.kind === 'fixed' &&
              slBeyondLiquidation({
                triggerPrice: Number(o.leg.trigger),
                liquidationPrice,
                side,
              })
            ) {
              return fail(422, 'sl_beyond_liquidation');
            }
          }
          const layout = groupLayout(
            ops
              .filter((o) => o.op !== 'keep' && o.op !== 'amend')
              .map((o) => ({
                ref: o.leg.ref,
                side: o.leg.side,
                qty: o.leg.qty,
                ...(o.leg.trigger !== undefined
                  ? { trigger: o.leg.trigger }
                  : {}),
              })),
            pos,
          );
          const builtSpecs = new Map<string, ConditionalSpec>();
          if (target === 'platform') {
            for (const o of ops) {
              if (o.op !== 'place' && o.op !== 'migrate') continue;
              const l = layout.get(o.leg.ref);
              if (!l) continue;
              const built = newLegSpec({
                leg: o.leg,
                pos,
                ratioPct: l.ratioPct,
                stageIndex: l.stageIndex,
                breakeven: req.breakeven,
                ladder: req.breakevenMode === 'ladder',
              });
              if (!built.ok) return fail(422, built.error);
              builtSpecs.set(o.leg.ref, built.spec);
            }
            const crossed = await firstCrossedLeg(
              exchange,
              req.symbol,
              account.simulated,
              [...builtSpecs.values()],
            );
            if (crossed) {
              console.warn(
                `[perp-protection] trigger already crossed account=${account.id} leg=${crossed}`,
              );
              return fail(422, 'trigger_price_crossed');
            }
            if (!(await renew())) return lockLost();
            if (tpFilled) {
              const ahead = await breakevenAheadOf({
                ops,
                platformRows: state.platformRows,
                leaving: new Set([
                  ...ops.flatMap((o) =>
                    o.op === 'regroup' ? [o.origin.conditionalId] : [],
                  ),
                  ...req.remove.flatMap((r) =>
                    r.origin.carrier === 'platform'
                      ? [r.origin.conditionalId]
                      : [],
                  ),
                ]),
                client,
                exchange,
                scope,
                pos,
                simulated: account.simulated,
                ...(req.breakevenMode === 'ladder'
                  ? { ladderFilled: filledRungs }
                  : {}),
              });
              if (ahead?.refuse) {
                console.warn(
                  `[perp-protection] breakeven line past the price account=${account.id} effective=${ahead.effective} line=${ahead.line} held=${ahead.held} price=${ahead.price}`,
                );
                return fail(
                  422,
                  ahead.refuse === 'floor'
                    ? 'breakeven_floor_crossed'
                    : 'breakeven_line_crossed',
                );
              }
              if (!(await renew())) return lockLost();
            }
          }

          const guard = async (
            f: () => Promise<StepResult>,
          ): Promise<StepResult> => {
            if (!(await renew())) return { ok: false, error: renew.failure };
            try {
              return await f();
            } catch (e) {
              console.error(
                `[ALERT][perp-protection] step threw account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
              );
              return { ok: false, error: 'internal_error' };
            }
          };
          const io: ProtectionOps = {
            placeNative: (leg, index) =>
              guard(async () => {
                const r = await placePerpPlanOrder(
                  userId,
                  {
                    exchange,
                    accountId: req.accountId,
                    symbol: req.symbol,
                    side: closeSide,
                    quantity: leg.qty,
                    triggerPrice: leg.trigger as string,
                    triggerSource: leg.src,
                    execution: leg.exec.type === 'limit' ? 'limit' : 'market',
                    ...(leg.exec.type === 'limit'
                      ? { price: leg.exec.price }
                      : {}),
                    marginMode,
                    reduceOnly: true,
                  },
                  {
                    idempotencyKey: `perp-protection:${req.idempotencyKey}:${index}`,
                    expectTriggerDirection:
                      (leg.side === 'tp') === (side === 'long')
                        ? 'risesTo'
                        : 'fallsTo',
                    beforeSubmit: renew,
                  },
                );
                return r.ok
                  ? { ok: true, id: r.result.planOrderId }
                  : {
                      ok: false,
                      error: r.error,
                      ...(r.ackUnknown ? { ackUnknown: true } : {}),
                    };
              }),
            writePlatform: (w) =>
              writePlatformLegs({
                userId,
                req,
                accountId: account.id,
                groupId,
                pos,
                layout,
                builtSpecs,
                renew,
                priorIds: [...state.platformRows.keys()],
                scope,
                ...w,
              }),
            cancelNative: (origin, sides) =>
              guard(async () => {
                let r: Awaited<
                  ReturnType<
                    typeof cancelPositionTpslLegs | typeof cancelPerpPlanOrder
                  >
                >;
                try {
                  r =
                    origin.carrier === 'exchange'
                      ? await cancelPositionTpslLegs(userId, {
                          exchange,
                          accountId: req.accountId,
                          symbol: req.symbol,
                          orderId: origin.orderId,
                          legs: sides.map((s) =>
                            s === 'tp' ? 'takeProfit' : 'stopLoss',
                          ),
                        })
                      : await cancelPerpPlanOrder(userId, {
                          exchange,
                          accountId: req.accountId,
                          symbol: req.symbol,
                          planOrderId: origin.planOrderId,
                        });
                } catch (e) {
                  console.error(
                    `[ALERT][perp-protection] native cancel threw account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
                  );
                  return {
                    ok: false,
                    error: 'internal_error',
                    ackUnknown: true,
                  };
                }
                return nativeCancelStep(r);
              }),
            nativeStillLive: async (origin, sides) => {
              try {
                if (origin.carrier === 'exchange') {
                  if (!client.getPositionTpsl) return undefined;
                  return attachedSidesLeft({
                    groups: await withTimeout(
                      client.getPositionTpsl('perp'),
                      READ_TIMEOUT_MS,
                    ),
                    symbol: req.symbol,
                    positionSide: side,
                    orderId: origin.orderId,
                    sides,
                  });
                }
                return planSidesLeft({
                  plans: await withTimeout(
                    client.getOpenConditionalOrders('perp'),
                    READ_TIMEOUT_MS,
                  ),
                  planOrderId: origin.planOrderId,
                  sides,
                });
              } catch (e) {
                console.warn(
                  `[perp-protection] native leg read-back failed account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
                );
                return undefined;
              }
            },
            cancelPlatform: (id) =>
              guard(async () => {
                const r = await cancelConditionalOrder(userId, id);
                return r.ok ? { ok: true } : { ok: false, error: r.error };
              }),
            amendNative: (leg, origin) =>
              guard(async () => {
                const d = nativeTargetDiff(leg, origin.seen);
                const price =
                  leg.exec.type === 'limit' ? leg.exec.price : undefined;
                const execution =
                  leg.exec.type === 'market' ? 'market' : 'limit';
                if (origin.carrier === 'plan') {
                  const r = await amendPerpPlanOrder(userId, {
                    exchange,
                    accountId: req.accountId,
                    symbol: req.symbol,
                    planOrderId: origin.planOrderId,
                    ...(d.trigger ? { triggerPrice: leg.trigger } : {}),
                    ...(d.quantity ? { quantity: leg.qty } : {}),
                    ...(d.execution ? { execution } : {}),
                    ...((d.execution || d.orderPrice) && price
                      ? { price }
                      : {}),
                    ...(d.source ? { triggerSource: leg.src } : {}),
                  });
                  return nativeAmendStep(r);
                }
                const tp = leg.side === 'tp';
                const r = await amendPerpPositionTpsl(userId, {
                  exchange,
                  accountId: req.accountId,
                  symbol: req.symbol,
                  orderId: origin.orderId,
                  ...(d.trigger
                    ? tp
                      ? { takeProfitTriggerPrice: leg.trigger }
                      : { stopLossTriggerPrice: leg.trigger }
                    : {}),
                  ...(d.execution
                    ? tp
                      ? { takeProfitExecution: execution }
                      : { stopLossExecution: execution }
                    : {}),
                  ...((d.execution || d.orderPrice) && price
                    ? tp
                      ? { takeProfitOrderPrice: price }
                      : { stopLossOrderPrice: price }
                    : {}),
                  ...(d.source
                    ? tp
                      ? { takeProfitTriggerSource: leg.src }
                      : { stopLossTriggerSource: leg.src }
                    : {}),
                });
                return nativeAmendStep(r);
              }),
          };
          const items = await runProtectionPlan({
            target,
            ops,
            removals: req.remove,
            io: opts.wrapIo ? opts.wrapIo(io) : io,
          });
          await cancelOrphanedBackstops(scope, {
            removedIds: req.remove.flatMap((r) =>
              r.origin.carrier === 'platform' ? [r.origin.conditionalId] : [],
            ),
          });
          await reconcileBackstopsAfterRemovals({
            userId,
            accountId: account.id,
            ref: { exchange, marketType: 'perp', symbol: req.symbol },
            scope,
            removedIds: platformRemovalsWithoutWrite({
              target,
              ops,
              removals: req.remove,
              items,
            }),
            clientRef: (g) =>
              platformClientRef(
                userId,
                req.idempotencyKey,
                `breakevenBackstop:${g}`,
              ),
          });
          const usesPlatform =
            target === 'platform' &&
            ops.some((o) => o.op !== 'keep' && o.op !== 'amend');
          const receipt: PerpProtectionSetReceipt = {
            ok: items.every((i) => i.ok),
            targetCarrier: target,
            ...(usesPlatform ? { groupId } : {}),
            items,
          };
          console.log(
            `[audit] perp protection set user=${userId} account=${account.id} symbol=${req.symbol} side=${side} target=${target} breakeven=${req.breakeven} ok=${receipt.ok} items=${items.map((i) => `${i.ref}:${i.action}:${i.ok ? 'ok' : (i.error ?? 'fail')}`).join(',')}`,
          );
          const alert = migrateUnknownAlert({
            account: account.id,
            symbol: req.symbol,
            legs: req.legs,
            items,
          });
          if (alert) console.error(alert);
          await storeReceipt(userId, req, receipt);
          return { ok: true, receipt };
        } finally {
          await client.close?.().catch(() => {});
        }
      },
    );
    if (!outcome.acquired) return fail(409, 'close_in_progress');
    return outcome.value;
  } catch (e) {
    if (e instanceof LockUnavailableError) return fail(503, 'lock_unavailable');
    throw e;
  }
}

function platformPatch(
  leg: PerpProtectionLeg,
  spec: ConditionalSpec,
  revision: number,
  side: 'long' | 'short',
  shownTrigger: string | undefined,
): ConditionalAmendRequest {
  const patch: ConditionalAmendRequest = { expectedRevision: revision };
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return patch;
  if (spec.trigger && leg.src !== perpLegTriggerSource(spec.trigger.source)) {
    patch.triggerSource = leg.src;
  }
  if (leg.kind === 'trailing' && spec.trailing) {
    const t: NonNullable<ConditionalAmendRequest['trailing']> = {};
    if (
      leg.trigger !== undefined &&
      Number(leg.trigger) !== Number(spec.trailing.activationPrice)
    ) {
      t.activationPrice = leg.trigger;
    }
    if (leg.callback?.type === 'abs') t.callbackAbs = leg.callback.value;
    if (leg.callback?.type === 'pct') t.callbackPct = leg.callback.value;
    patch.trailing = t;
    patch.execution =
      leg.exec.type === 'limit_offset'
        ? { type: 'limit', limitOffsetAbs: leg.exec.offsetAbs }
        : { type: 'market' };
    return patch;
  }
  if (leg.trigger !== undefined && spec.trigger) {
    if (Number(leg.trigger) !== Number(shownTrigger ?? spec.trigger.price)) {
      patch.triggerPrice = leg.trigger;
    }
  }
  if (leg.exec.type === 'limit') {
    const trig = Number(leg.trigger);
    const offset =
      side === 'long'
        ? trig - Number(leg.exec.price)
        : Number(leg.exec.price) - trig;
    patch.execution =
      offset > 0
        ? { type: 'limit', limitOffsetAbs: decimalString(offset, 12) }
        : { type: 'limit' };
  } else {
    patch.execution = { type: 'market' };
  }
  return patch;
}

export async function writePlatformLegs(args: {
  userId: string;
  req: PerpProtectionSetRequest;
  accountId: string;
  groupId: string;
  pos: PositionFrame;
  layout: Map<string, { ratioPct: string; stageIndex?: number }>;
  builtSpecs: Map<string, ConditionalSpec>;
  renew: () => Promise<boolean>;
  priorIds: readonly string[];
  scope: PositionScope;
  places: readonly PerpProtectionLeg[];
  replacements: readonly PerpProtectionLeg[];
  regroups: readonly Extract<LegOp, { op: 'regroup' }>[];
}): Promise<PlatformWriteResult> {
  const out: PlatformWriteResult = new Map();
  const failAll = (error: string) => {
    for (const l of [...args.places, ...args.replacements]) {
      out.set(l.ref, { ok: false, error });
    }
    for (const g of args.regroups) out.set(g.leg.ref, { ok: false, error });
    return out;
  };
  if (!(await args.renew())) return failAll('lock_lost');
  const inserts = [...args.places, ...args.replacements];
  const refs = inserts.map((l) =>
    platformClientRef(args.userId, args.req.idempotencyKey, l.ref),
  );
  try {
    const leaving = new Set([
      ...args.regroups.map((g) => g.origin.conditionalId),
      ...args.req.remove.flatMap((r) =>
        r.origin.carrier === 'platform' ? [r.origin.conditionalId] : [],
      ),
    ]);
    const tpFilled = await positionTpFilledFor(
      args.userId,
      args.scope,
      args.priorIds,
    );
    const carried = {
      tpFilled,
      ladderRungs: tpFilled
        ? await positionLadderRungsFor(args.userId, args.scope, args.priorIds)
        : [],
    };
    await db.transaction(async (tx) => {
      const existing = refs.length
        ? await tx.query.conditionalOrders.findMany({
            where: inArray(conditionalOrders.clientRef, refs),
            columns: { id: true, clientRef: true },
          })
        : [];
      const byRef = new Map(existing.map((r) => [r.clientRef, r.id]));
      const fresh: { clientRef: string; spec: ConditionalSpec }[] = [];
      for (const [i, leg] of inserts.entries()) {
        const clientRef = refs[i] as string;
        if (byRef.has(clientRef)) continue;
        const spec = args.builtSpecs.get(leg.ref);
        if (!spec) throw new Error(`spec missing for ${leg.ref}`);
        fresh.push({ clientRef, spec });
      }
      const stored = await insertTpslLegs(
        tx,
        {
          userId: args.userId,
          account: { id: args.accountId },
          ref: {
            exchange: args.req.exchange,
            marketType: 'perp',
            symbol: args.req.symbol,
          },
          legStatus: 'active',
          groupId: args.groupId,
          audit: false,
        },
        fresh.map(({ clientRef, spec }) => ({
          spec,
          clientRef,
          ...(tpFilled ? { state: withCarriedTpFill({}, carried) } : {}),
        })),
      );
      for (const r of stored) {
        if (r.clientRef) byRef.set(r.clientRef, r.id);
      }
      for (const [i, leg] of inserts.entries()) {
        const id = byRef.get(refs[i] as string);
        if (!id) throw new Error('insert returned nothing');
        out.set(leg.ref, { ok: true, id });
      }
      for (const g of args.regroups) {
        const row = await tx.query.conditionalOrders.findFirst({
          where: and(
            eq(conditionalOrders.id, g.origin.conditionalId),
            eq(conditionalOrders.userId, args.userId),
            inArray(conditionalOrders.status, ['pending', 'active']),
          ),
        });
        if (!row) throw new ProtectionWriteConflict(g.leg.ref, 'order_gone');
        let spec: ConditionalSpec = row.spec;
        let state: ConditionalState = withCarriedTpFill(row.state, carried);
        const changes: string[] = [];
        if (g.changed) {
          const planned = planLegAmend({
            spec,
            state,
            patch: platformPatch(
              g.leg,
              spec,
              row.revision,
              args.pos.side,
              legEffectiveTriggerPrice(spec, state),
            ),
            laddered: false,
            grouped: true,
            actor: 'user',
            marketType: 'perp',
          });
          if (!planned.ok && planned.error !== 'no_changes') {
            throw new ProtectionWriteConflict(g.leg.ref, planned.error);
          }
          if (planned.ok) {
            spec = planned.planned.nextSpec;
            state = planned.planned.nextState;
            changes.push(...planned.planned.fields);
          }
        }
        const l = args.layout.get(g.leg.ref);
        if (!l) throw new ProtectionWriteConflict(g.leg.ref, 'layout_missing');
        const nextSpec = regroupSpec({
          spec,
          pos: args.pos,
          ratioPct: l.ratioPct,
          stageIndex: l.stageIndex,
          breakeven: args.req.breakeven,
          ladder: args.req.breakevenMode === 'ladder',
        });
        if (
          row.groupId === args.groupId &&
          changes.length === 0 &&
          canonical(nextSpec) === canonical(row.spec)
        ) {
          out.set(g.leg.ref, { ok: true, id: row.id });
          continue;
        }
        const fields = specHistoryFields({
          columns: row.groupId === args.groupId ? [] : ['groupId'],
          planned: changes,
          prevSpec: row.spec,
          nextSpec,
          prevState: row.state ?? {},
          nextState: state,
        });
        const updated = await tx.execute(sql`
          update hoko.conditional_orders
             set spec = ${JSON.stringify(nextSpec)}::jsonb,
                 state = ${JSON.stringify(state)}::jsonb,
                 group_id = ${args.groupId}::uuid,
                 revision = revision + 1,
                 amended_at = now(),
                 spec_history = coalesce(spec_history, '[]'::jsonb) || ${JSON.stringify(
                   [
                     {
                       at: Date.now(),
                       actor: 'user',
                       reason: 'manual_amend',
                       fromRevision: row.revision,
                       fields,
                       prevSpec: row.spec,
                     },
                   ],
                 )}::jsonb,
                 updated_at = now()
           where id = ${row.id}::uuid
             and revision = ${row.revision}
             and status in ('pending','active')
          returning id`);
        if ([...updated].length === 0) {
          throw new ProtectionWriteConflict(g.leg.ref, 'revision_conflict');
        }
        out.set(g.leg.ref, { ok: true, id: row.id });
      }
      await reconcileProtectionBackstop(tx, {
        userId: args.userId,
        accountId: args.accountId,
        ref: {
          exchange: args.req.exchange,
          marketType: 'perp',
          symbol: args.req.symbol,
        },
        groupId: args.groupId,
        scope: args.scope,
        tpFilled,
        ladderRungs: carried.ladderRungs,
        leaving,
        take: 'emptied',
        breakeven: args.req.legs.length ? args.req.breakeven : undefined,
        ladder: args.req.legs.length
          ? args.req.breakevenMode === 'ladder'
          : undefined,
        removed: new Set(
          args.req.remove.flatMap((r) =>
            r.origin.carrier === 'platform' ? [r.origin.conditionalId] : [],
          ),
        ),
        clientRef: platformClientRef(
          args.userId,
          args.req.idempotencyKey,
          'breakevenBackstop',
        ),
      });
    });
  } catch (e) {
    const error =
      e instanceof ProtectionWriteConflict
        ? e.reason
        : 'platform_create_failed';
    if (!(e instanceof ProtectionWriteConflict)) {
      console.error(
        `[ALERT][perp-protection] platform write FAILED account=${args.accountId} symbol=${args.req.symbol}: ${e instanceof Error ? e.message : e}`,
      );
    }
    failAll('platform_write_rolled_back');
    if (e instanceof ProtectionWriteConflict)
      out.set(e.ref, { ok: false, error });
    else for (const k of out.keys()) out.set(k, { ok: false, error });
  }
  return out;
}

async function breakevenAheadOf(args: {
  ops: readonly LegOp[];
  platformRows: ReadonlyMap<string, typeof conditionalOrders.$inferSelect>;
  leaving: ReadonlySet<string>;
  client: Parameters<typeof perpBreakevenAhead>[0]['client'];
  exchange: PerpTradeExchange;
  scope: PositionScope;
  pos: PositionFrame;
  simulated: boolean;
  ladderFilled?: readonly string[] | undefined;
}): Promise<
  | (Awaited<ReturnType<typeof perpBreakevenAhead>> & {
      price: number | undefined;
    })
  | undefined
> {
  const stops = args.ops.filter(
    (o) => o.op !== 'keep' && o.op !== 'amend' && o.leg.side === 'sl',
  );
  if (!stops.length) return undefined;
  const heldRows = [
    ...stops.flatMap((o) => {
      if (o.op !== 'regroup') return [];
      const row = args.platformRows.get(o.origin.conditionalId);
      return row ? [{ spec: row.spec, state: row.state }] : [];
    }),
    ...(
      await orphanedBackstops(
        db,
        await positionBackstops(db, args.scope),
        args.leaving,
      )
    ).map((b) => ({ spec: b.spec, state: b.state })),
  ];
  let worst:
    | (Awaited<ReturnType<typeof perpBreakevenAhead>> & {
        price: number | undefined;
      })
    | undefined;
  for (const src of new Set(stops.map((o) => o.leg.src))) {
    const price = await currentRefPrice(
      args.exchange,
      args.scope.symbol,
      args.simulated,
      src,
    );
    const ahead = await perpBreakevenAhead({
      client: args.client,
      exchange: args.exchange,
      scope: args.scope,
      avgPrice: args.pos.avgPrice,
      tickSize: args.pos.tickSize,
      heldRows,
      price,
      ...(args.ladderFilled
        ? {
            ladderRungs: [
              ...args.ladderFilled.map((p) => ({
                price: Number(p),
                filled: true,
              })),
              ...args.ops.flatMap((o) =>
                o.leg.side === 'tp' &&
                o.leg.kind === 'fixed' &&
                o.leg.trigger !== undefined
                  ? [{ price: Number(o.leg.trigger), filled: false }]
                  : [],
              ),
            ],
          }
        : {}),
    });
    const r = { ...ahead, price };
    if (!worst || (r.refuse && !worst.refuse)) worst = r;
  }
  return worst;
}

export function migrateUnknownAlert(args: {
  account: string;
  symbol: string;
  legs: readonly PerpProtectionLeg[];
  items: readonly {
    ref: string;
    error?: string | undefined;
    id?: string | undefined;
  }[];
}): string | undefined {
  const unknown = args.items.filter((i) => i.error === 'migrate_unknown');
  if (!unknown.length) return undefined;
  const pairs = unknown.map((i) => {
    const leg = args.legs.find((l) => l.ref === i.ref);
    const o = leg?.origin;
    const native =
      o?.type === 'existing'
        ? o.carrier === 'exchange'
          ? `exchange:${o.orderId}`
          : o.carrier === 'plan'
            ? `plan:${o.planOrderId}`
            : '?'
        : '?';
    return `${i.ref}(${leg?.side ?? '?'} qty=${leg?.qty ?? '?'}) native=${native} platform=${i.id ?? '?'}`;
  });
  return `[ALERT][perp-protection] migrate_unknown account=${args.account} symbol=${args.symbol} legs=${pairs.join(';')}: the original native leg may still be live next to its platform replacement — partial legs add up (two 50% legs close the whole position); check the exchange and cancel one of each pair`;
}
