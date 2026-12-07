import { createHash } from 'node:crypto';
import { type Db, schema, type Tx } from '@hoko/db';
import { getAdapter } from '@hoko/exchange-adapters';
import type {
  ConditionalAmendRequest,
  ConditionalExecution,
  ConditionalSpec,
  ConditionalState,
  OptionProtectionLeg,
  OptionProtectionSetReceipt,
  OptionProtectionSetRequest,
  OptionProtectionTriggerSource,
  OptionRefSource,
  OrderTpslAmendment,
  PerpTpslRule,
  Position,
  Ticker,
} from '@hoko/schemas';
import {
  isBreakevenBackstop,
  isPremiumAxisSource,
  legActivationPrice,
  legEffectiveTriggerPrice,
  optionProtectionSetError,
  planRulesToSpecs,
} from '@hoko/schemas';
import {
  childOrdersForLegs,
  optionExpiryTsFromSymbol,
  optionPositionProtectionGroupId,
  planLegAmend,
} from '@hoko/tpsl-domain';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  cancelConditionalOrder,
  dropCrossedAbsoluteLegs,
  fetchRefPrices,
  insertTpslLegs,
  optionTypeOf,
  refPriceOfSource,
  underlyingOf,
} from './conditional-orders';
import { db } from './db';
import {
  closeLockKey,
  LockUnavailableError,
  lockRenewer,
  lockRenewFailureStatus,
  withRequiredLock,
} from './lock';
import { cached, getPublicClient, marketEnvTag } from './market';
import {
  isOptionTradeExchange,
  OPEN_STATUSES,
  type OptionTradeExchange,
  optionAdapterConfig,
  optionInstrumentMeta,
  resolveOptionAccount,
  withTimeout,
} from './option-order';
import {
  cancelOrphanedBackstops,
  orphanedBackstops,
  type PositionScope,
  positionBackstops,
} from './perp-backstop';
import { legQtyGridError } from './perp-protection-set-plan';
import {
  type CasCurrent,
  casCheck,
  decStr,
  duplicateLegPrice,
  groupLayout,
  type LegOp,
  type PlatformWriteResult,
  type ProtectionOps,
  platformRemovalsWithoutWrite,
  runProtectionPlan,
  type StepResult,
  sameNum,
} from './protection-set-plan';
import {
  canonical,
  ProtectionWriteConflict,
  positionTpAlreadyFilled,
  positionTpFilledFor,
  reconcileBackstopsAfterRemovals,
  reconcileProtectionBackstop,
  specHistoryFields,
} from './protection-set-write';
import { redis } from './redis';
import { attributionPatchSql } from './tpsl-amend';

const { conditionalOrders, orders } = schema;

type Fail = {
  ok: false;
  status: 409 | 422 | 500 | 501 | 503;
  error: string;
  stale?: string[];
  gone?: string[];
};
export type OptionProtectionSetResult =
  | { ok: true; receipt: OptionProtectionSetReceipt }
  | Fail;

const fail = (
  status: Fail['status'],
  error: string,
  extra: Partial<Pick<Fail, 'stale' | 'gone'>> = {},
): Fail => ({ ok: false, status, error, ...extra });

const LOCK_TTL_MS = 30_000;
const READ_TIMEOUT_MS = 8_000;
const RECEIPT_TTL_S = 24 * 3600;

type ConditionalRow = typeof conditionalOrders.$inferSelect;
type Leg = OptionProtectionLeg;
type Op = LegOp<Leg>;

export function optionReceiptKey(
  userId: string,
  idempotencyKey: string,
): string {
  return `option:protection:receipt:${userId}:${idempotencyKey}`;
}

function requestDigest(req: OptionProtectionSetRequest): string {
  const { idempotencyKey: _k, ...rest } = req;
  return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
}

type StoredReceipt = { digest: string; receipt: OptionProtectionSetReceipt };

export function replayOptionReceipt(
  raw: string | null,
  req: OptionProtectionSetRequest,
): OptionProtectionSetResult | undefined {
  if (!raw) return undefined;
  const stored = JSON.parse(raw) as StoredReceipt;
  if (stored.digest !== requestDigest(req)) {
    return fail(409, 'idempotency_conflict');
  }
  return { ok: true, receipt: stored.receipt };
}

async function readReceipt(
  userId: string,
  req: OptionProtectionSetRequest,
): Promise<OptionProtectionSetResult | undefined> {
  return replayOptionReceipt(
    await redis.get(optionReceiptKey(userId, req.idempotencyKey)),
    req,
  );
}

async function storeReceipt(
  userId: string,
  req: OptionProtectionSetRequest,
  receipt: OptionProtectionSetReceipt,
): Promise<void> {
  const value: StoredReceipt = { digest: requestDigest(req), receipt };
  await redis
    .set(
      optionReceiptKey(userId, req.idempotencyKey),
      JSON.stringify(value),
      'EX',
      RECEIPT_TTL_S,
    )
    .catch((e) => {
      console.warn(
        `[option-protection] receipt store failed user=${userId}: ${e instanceof Error ? e.message : e}`,
      );
    });
}

export function optionClientRef(
  userId: string,
  idempotencyKey: string,
  ref: string,
): string {
  const digest = createHash('sha256')
    .update(`option-protection:${userId}:${idempotencyKey}:${ref}`)
    .digest('hex')
    .slice(0, 24);
  return `op${digest}`;
}

export interface OptionCurrentLeg extends CasCurrent {
  key: string;
  id: string;
  side: 'tp' | 'sl';
  triggerPrice: string;
  quantity?: string;
  revision: number;
  trailing: boolean;
  source: OptionProtectionTriggerSource | undefined;
  execution: 'market' | 'limit';
  limitOffsetPct?: string | undefined;
  callbackPct?: string | undefined;
  status: ConditionalRow['status'];
  row: ConditionalRow;
}

function legSourceOf(
  spec: ConditionalSpec,
): OptionProtectionTriggerSource | undefined {
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return undefined;
  const s = spec.trigger?.source;
  if (s === 'perp' && spec.trigger?.basis === 'mark') return 'perp_mark';
  if (
    s === 'premium' ||
    s === 'premium_last' ||
    s === 'underlying' ||
    s === 'spot' ||
    s === 'perp'
  ) {
    return s;
  }
  return undefined;
}

export function optionCurrentOf(
  row: ConditionalRow,
  sourceFilled?: string,
): OptionCurrentLeg | undefined {
  const spec = row.spec;
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return undefined;
  if (isBreakevenBackstop(spec)) return undefined;
  const trailing = Boolean(spec.trailing);
  const trigger = trailing
    ? legActivationPrice(spec)
    : legEffectiveTriggerPrice(spec, row.state);
  if (trigger === undefined) return undefined;
  const base =
    spec.baseQty !== undefined ? Number(spec.baseQty) : Number(sourceFilled);
  const qty = base > 0 ? (base * Number(spec.ratioPct)) / 100 : undefined;
  return {
    key: `platform:${row.id}`,
    id: row.id,
    side: spec.kind,
    triggerPrice: trigger,
    ...(qty !== undefined && Number.isFinite(qty)
      ? { quantity: decStr(qty) }
      : {}),
    revision: row.revision,
    trailing,
    source: legSourceOf(spec),
    execution: spec.execution.type,
    limitOffsetPct: spec.execution.limitOffsetPct,
    callbackPct: spec.trailing?.callbackPct,
    status: row.status,
    row,
  };
}

const positionScoped = (row: ConditionalRow) =>
  row.sourceOrderId === null && row.planRequestId === null;

export function optionTargetChanged(leg: Leg, cur: OptionCurrentLeg): boolean {
  return !positionScoped(cur.row) || optionLegEdited(leg, cur);
}

export function optionLegEdited(leg: Leg, cur: OptionCurrentLeg): boolean {
  if (cur.quantity !== undefined && !sameNum(leg.qty, cur.quantity)) {
    return true;
  }
  if (leg.kind === 'trailing') {
    if (leg.callback && !sameNum(leg.callback.value, cur.callbackPct)) {
      return true;
    }
    return leg.trigger !== undefined && !sameNum(leg.trigger, cur.triggerPrice);
  }
  if (!sameNum(leg.trigger, cur.triggerPrice)) return true;
  if (leg.exec.type !== cur.execution) return true;
  return (
    leg.exec.type === 'limit' &&
    !sameNum(leg.exec.offsetPct ?? '0', cur.limitOffsetPct ?? '0')
  );
}

export function classifyOptionLegs(
  legs: readonly Leg[],
  current: ReadonlyMap<string, OptionCurrentLeg>,
): Op[] {
  return legs.map((leg): Op => {
    const o = leg.origin;
    if (o.type === 'new') return { op: 'place', leg };
    const cur = current.get(`platform:${o.conditionalId}`);
    return {
      op: 'regroup',
      leg,
      origin: o,
      changed: cur ? optionTargetChanged(leg, cur) : true,
    };
  });
}

export function optionRemovalsOnly(
  req: Pick<OptionProtectionSetRequest, 'legs' | 'breakeven'>,
  current: ReadonlyMap<string, OptionCurrentLeg>,
  backstopLive: boolean,
): boolean {
  if (
    req.legs.length &&
    !req.legs.some((l) => l.side === 'sl') &&
    req.breakeven !== backstopLive
  ) {
    return false;
  }
  return req.legs.every((leg) => {
    if (leg.origin.type !== 'existing') return false;
    const cur = current.get(`platform:${leg.origin.conditionalId}`);
    if (!cur || optionLegEdited(leg, cur)) return false;
    if (leg.side !== 'sl') return true;
    const spec = cur.row.spec as { breakevenAfterTp?: boolean };
    return (spec.breakevenAfterTp === true) === req.breakeven;
  });
}

export function validateOptionSet(args: {
  req: OptionProtectionSetRequest;
  positionQty: number;
  current?: ReadonlyMap<string, OptionCurrentLeg>;
  tpFilled: boolean;
}): string | undefined {
  const { current } = args;
  return optionProtectionSetError(
    {
      breakeven: args.req.breakeven,
      legs: args.req.legs.map((l) => {
        const cur =
          current && l.origin.type === 'existing'
            ? current.get(`platform:${l.origin.conditionalId}`)
            : undefined;
        return { ...l, touched: !cur || optionLegEdited(l, cur) };
      }),
    },
    args.positionQty,
    { tpFilled: args.tpFilled },
  );
}

export interface OptionPriceFrame {
  optionType: 'call' | 'put';
  avgPremium: number;
  qty: number;
  refPrices: Partial<Record<OptionRefSource, string>>;
  currentPremium: Partial<Record<'premium' | 'premium_last', string>>;
}

export function currentOfSource(
  src: OptionProtectionTriggerSource,
  frame: Pick<OptionPriceFrame, 'refPrices' | 'currentPremium'>,
): number | undefined {
  const raw = isPremiumAxisSource(src)
    ? frame.currentPremium[src]
    : frame.refPrices[src];
  const n = Number(raw);
  return n > 0 ? n : undefined;
}

export function optionLegRules(
  leg: Leg,
  ref: number,
  favorableUp: boolean,
): PerpTpslRule[] | { error: string } {
  if (leg.kind === 'fixed') {
    return [
      {
        kind: 'fixed',
        side: leg.side,
        basis: 'price',
        value: leg.trigger as string,
        ratio: '100',
        exec: leg.exec.type,
        ...(leg.exec.type === 'limit' && Number(leg.exec.offsetPct ?? 0) > 0
          ? { offsetPct: leg.exec.offsetPct as string }
          : {}),
      },
    ];
  }
  const cb = leg.callback?.value as string;
  if (leg.side === 'sl') {
    return [
      {
        kind: 'trailing',
        side: 'sl',
        actBasis: 'change',
        cbMode: 'ratio',
        cb,
        ratio: '100',
      },
    ];
  }
  const act = (Number(leg.trigger) / ref - 1) * 100 * (favorableUp ? 1 : -1);
  if (!(act > 0)) return { error: 'activation_not_favorable' };
  return [
    {
      kind: 'trailing',
      side: 'tp',
      actBasis: 'change',
      act: decStr(act),
      cbMode: 'ratio',
      cb,
      ratio: '100',
    },
  ];
}

export function newOptionLegSpec(args: {
  leg: Leg;
  frame: OptionPriceFrame;
  ratioPct: string;
  stageIndex?: number | undefined;
  breakeven: boolean;
}):
  | { ok: true; spec: ConditionalSpec }
  | { ok: false; status: 422 | 503; error: string } {
  const { leg, frame } = args;
  const premiumAxis = isPremiumAxisSource(leg.src);
  const anchorPremium = decStr(frame.avgPremium);
  const ref = premiumAxis
    ? frame.avgPremium
    : Number(frame.refPrices[leg.src as OptionRefSource]);
  if (!(ref > 0)) {
    return { ok: false, status: 503, error: 'trigger_reference_unavailable' };
  }
  const favorableUp = premiumAxis || frame.optionType === 'call';
  const rules = optionLegRules(leg, ref, favorableUp);
  if ('error' in rules) return { ok: false, status: 422, error: rules.error };
  const planned = planRulesToSpecs(rules, {
    market: 'option',
    optionType: frame.optionType,
    source: leg.src,
    anchorPremium,
    refPrices: frame.refPrices,
    currentPremium: frame.currentPremium,
  });
  if (!planned.ok) return { ok: false, status: 422, error: planned.reason };
  const skip = planned.skipped[0];
  if (skip) {
    return skip.reason.startsWith('no_ref_price')
      ? { ok: false, status: 503, error: 'trigger_reference_unavailable' }
      : { ok: false, status: 422, error: skip.reason };
  }
  const spec = planned.specs[0];
  if (!spec || (spec.kind !== 'tp' && spec.kind !== 'sl')) {
    return { ok: false, status: 422, error: 'leg_unplannable' };
  }
  const { stageIndex: _planned, ...rest } = spec;
  const base = {
    ...rest,
    ratioPct: args.ratioPct,
    ...(args.stageIndex !== undefined ? { stageIndex: args.stageIndex } : {}),
    baseQty: decStr(frame.qty),
  };
  if (base.trailing && leg.side === 'tp' && leg.trigger !== undefined) {
    base.trailing = { ...base.trailing, activationPrice: leg.trigger };
  }
  if (base.kind === 'sl') {
    return {
      ok: true,
      spec: {
        ...base,
        kind: 'sl',
        ...(args.breakeven ? { breakevenAfterTp: true } : {}),
      },
    };
  }
  return { ok: true, spec: { ...base, kind: 'tp' } };
}

export function optionRegroupSpec(args: {
  spec: ConditionalSpec;
  ratioPct: string;
  stageIndex?: number | undefined;
  baseQty: number;
  avgPremium: number;
  breakeven: boolean;
}): ConditionalSpec {
  const s = args.spec;
  if (s.kind !== 'tp' && s.kind !== 'sl') return s;
  const {
    baseLotId: _lot,
    baseManualClosed: _manual,
    stageIndex: _stage,
    positionSide: _side,
    marginMode: _mode,
    ...rest
  } = s;
  const next = {
    ...rest,
    ratioPct: args.ratioPct,
    ...(args.stageIndex !== undefined ? { stageIndex: args.stageIndex } : {}),
    anchorPremium: decStr(args.avgPremium),
    baseQty: decStr(args.baseQty),
  };
  if (next.kind === 'sl') return { ...next, breakevenAfterTp: args.breakeven };
  return next;
}

export function optionPatch(
  leg: Leg,
  spec: ConditionalSpec,
  revision: number,
  shownTrigger: string | undefined,
): ConditionalAmendRequest {
  const patch: ConditionalAmendRequest = { expectedRevision: revision };
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return patch;
  if (leg.kind === 'trailing' && spec.trailing) {
    const t: NonNullable<ConditionalAmendRequest['trailing']> = {};
    if (
      leg.trigger !== undefined &&
      !sameNum(leg.trigger, legActivationPrice(spec))
    ) {
      t.activationPrice = leg.trigger;
    }
    if (
      leg.callback &&
      !sameNum(leg.callback.value, spec.trailing.callbackPct)
    ) {
      t.callbackPct = leg.callback.value;
    }
    if (Object.keys(t).length) patch.trailing = t;
    return patch;
  }
  if (
    leg.trigger !== undefined &&
    !sameNum(leg.trigger, shownTrigger ?? spec.trigger?.price)
  ) {
    patch.triggerPrice = leg.trigger;
  }
  const exec: ConditionalExecution =
    leg.exec.type === 'limit'
      ? {
          type: 'limit',
          ...(leg.exec.offsetPct !== undefined && Number(leg.exec.offsetPct) > 0
            ? { limitOffsetPct: leg.exec.offsetPct }
            : {}),
        }
      : { type: 'market' };
  if (
    exec.type !== spec.execution.type ||
    !sameNum(exec.limitOffsetPct ?? '0', spec.execution.limitOffsetPct ?? '0')
  ) {
    patch.execution = exec;
  }
  return patch;
}

export function optionGroupLayout(
  legs: readonly Leg[],
  qty: number,
  sideRef: (side: 'tp' | 'sl') => number,
): Map<string, { ratioPct: string; stageIndex?: number }> {
  const out = new Map<string, { ratioPct: string; stageIndex?: number }>();
  for (const side of ['tp', 'sl'] as const) {
    const layout = groupLayout(
      legs
        .filter((l) => l.side === side)
        .map((l) => ({
          ref: l.ref,
          side: l.side,
          qty: l.qty,
          ...(l.kind === 'fixed' && l.trigger !== undefined
            ? { trigger: l.trigger }
            : {}),
        })),
      { qty, avgPrice: sideRef(side) },
    );
    for (const [k, v] of layout) out.set(k, v);
  }
  return out;
}

async function detachSourceOrders(
  handle: Db | Tx,
  bySource: ReadonlyMap<string, readonly string[]>,
): Promise<void> {
  for (const [orderId, legIds] of bySource) {
    const amendment: OrderTpslAmendment = {
      at: Date.now(),
      kind: 'template_rebound',
      actor: 'user',
      to: 'custom',
      legIds: [...legIds],
      reason: 'position_protection',
    };
    await handle
      .update(orders)
      .set({
        templateId: null,
        templateVersion: null,
        tpsl: attributionPatchSql(
          { currentTemplate: 'custom', currentRules: undefined },
          amendment,
        ),
        updatedAt: new Date(),
      })
      .where(eq(orders.id, orderId));
  }
}

type PrivateClient = ReturnType<
  ReturnType<typeof getAdapter>['createPrivateClient']
>;

async function liveTicker(
  exchange: OptionTradeExchange,
  symbol: string,
  simulated: boolean,
): Promise<Ticker | undefined> {
  try {
    const tag = marketEnvTag(exchange, simulated);
    return await withTimeout(
      cached(`tkr:${exchange}${tag}:${symbol}`, 3_000, () =>
        getPublicClient(exchange, { simulated }).getTicker({
          exchange,
          marketType: 'option',
          symbol,
        }),
      ),
      READ_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(
      `[option-protection] ticker unavailable ${exchange}/${symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return undefined;
  }
}

export async function setOptionPositionProtection(
  userId: string,
  req: OptionProtectionSetRequest,
): Promise<OptionProtectionSetResult> {
  if (!isOptionTradeExchange(req.exchange)) {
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
  if ('ok' in resolved) {
    return fail(resolved.status === 500 ? 500 : 422, resolved.error);
  }
  const account = resolved.row;

  const expiryTs = optionExpiryTsFromSymbol(req.symbol);
  if (expiryTs === undefined) return fail(422, 'contract_expiry_unknown');
  if (expiryTs <= Date.now()) return fail(422, 'contract_expired');

  let meta: { lotSize: number; minTradeSize: number } | undefined;
  try {
    meta = await optionInstrumentMeta(exchange, req.symbol, account.simulated);
  } catch {
    meta = undefined;
  }

  const groupId = optionPositionProtectionGroupId({
    accountId: account.id,
    symbol: req.symbol,
    idempotencyKey: req.idempotencyKey,
  });
  const scope: PositionScope = {
    userId,
    accountId: account.id,
    symbol: req.symbol,
    side: 'long',
    marketType: 'option',
  };

  try {
    const outcome = await withRequiredLock(
      closeLockKey(account.id, req.symbol),
      LOCK_TTL_MS,
      async (token): Promise<OptionProtectionSetResult> => {
        const renew = lockRenewer(
          [[closeLockKey(account.id, req.symbol), token]],
          LOCK_TTL_MS,
        );
        const lockLost = () =>
          fail(lockRenewFailureStatus(renew.failure), renew.failure);
        const replay = await readReceipt(userId, req);
        if (replay) return replay;

        const client: PrivateClient = getAdapter(exchange).createPrivateClient(
          resolved.credentials,
          optionAdapterConfig(exchange),
        );
        try {
          let position: { qty: number; avgPremium: number } | undefined;
          if (req.legs.length > 0) {
            let mine: Position[] | undefined;
            try {
              mine = (
                await withTimeout(
                  client.getPositions('option'),
                  READ_TIMEOUT_MS,
                )
              ).filter((p) => p.ref.symbol === req.symbol);
            } catch (e) {
              console.warn(
                `[option-protection] live position read failed account=${account.id}: ${e instanceof Error ? e.message : e}`,
              );
            }
            if (mine) {
              const longs = mine.filter(
                (p) => p.side === 'long' && Number(p.quantity) > 0,
              );
              const qty = longs.reduce((n, p) => n + Number(p.quantity), 0);
              if (!(qty > 0)) {
                return fail(
                  422,
                  mine.some((p) => p.side === 'short' && Number(p.quantity) > 0)
                    ? 'short_position_unsupported'
                    : 'position_gone',
                );
              }
              const avgPremium =
                longs.reduce(
                  (n, p) =>
                    n + Number(p.quantity) * (Number(p.entryPrice) || 0),
                  0,
                ) / qty;
              if (!(avgPremium > 0)) return fail(422, 'anchor_unavailable');
              position = { qty, avgPremium };
            }
          }

          if (!(await renew())) return lockLost();

          const named = [
            ...req.legs.flatMap((l) =>
              l.origin.type === 'existing' ? [l.origin.conditionalId] : [],
            ),
            ...req.remove.map((r) => r.origin.conditionalId),
          ];
          const rows = named.length
            ? await db.query.conditionalOrders.findMany({
                where: and(
                  inArray(conditionalOrders.id, named),
                  eq(conditionalOrders.userId, userId),
                  eq(conditionalOrders.exchangeAccountId, account.id),
                  eq(conditionalOrders.symbol, req.symbol),
                  eq(conditionalOrders.marketType, 'option'),
                  inArray(conditionalOrders.kind, ['tp', 'sl']),
                  inArray(conditionalOrders.status, [
                    'pending',
                    'active',
                    'triggered',
                  ]),
                ),
              })
            : [];
          const sourceIds = [
            ...new Set(
              rows.flatMap((r) => (r.sourceOrderId ? [r.sourceOrderId] : [])),
            ),
          ];
          const sources = sourceIds.length
            ? await db.query.orders.findMany({
                where: inArray(orders.id, sourceIds),
                columns: { id: true, status: true, filledQuantity: true },
              })
            : [];
          const sourceById = new Map(sources.map((o) => [o.id, o]));
          const current = new Map<string, OptionCurrentLeg>();
          for (const r of rows) {
            const cur = optionCurrentOf(
              r,
              r.sourceOrderId
                ? sourceById.get(r.sourceOrderId)?.filledQuantity
                : undefined,
            );
            if (cur) current.set(cur.key, cur);
          }
          const ops = classifyOptionLegs(req.legs, current);
          const cas = casCheck(ops, req.remove, current);
          for (const r of req.remove) {
            if (
              current.get(`platform:${r.origin.conditionalId}`)?.status ===
                'triggered' &&
              !cas.gone.includes(r.ref)
            ) {
              cas.gone.push(r.ref);
            }
          }
          if (cas.stale.length || cas.gone.length) {
            return fail(409, 'protection_stale', cas);
          }

          const cancelPlatform = async (id: string): Promise<StepResult> => {
            if (!(await renew())) return { ok: false, error: renew.failure };
            try {
              const row = current.get(`platform:${id}`)?.row;
              if (row?.sourceOrderId) {
                await detachSourceOrders(
                  db,
                  new Map([[row.sourceOrderId, [id]]]),
                );
              }
              const r = await cancelConditionalOrder(userId, id);
              return r.ok ? { ok: true } : { ok: false, error: r.error };
            } catch (e) {
              console.error(
                `[ALERT][option-protection] cancel threw account=${account.id} leg=${id}: ${e instanceof Error ? e.message : e}`,
              );
              return { ok: false, error: 'internal_error' };
            }
          };
          const refuse = async (): Promise<StepResult> => ({
            ok: false,
            error: 'carrier_unsupported',
          });
          const settle = async (
            planOps: readonly Op[],
            writePlatform: ProtectionOps<Leg>['writePlatform'],
          ): Promise<OptionProtectionSetResult> => {
            const items = await runProtectionPlan({
              target: 'platform',
              ops: planOps,
              removals: req.remove,
              io: {
                placeNative: refuse,
                cancelNative: refuse,
                amendNative: refuse,
                writePlatform,
                cancelPlatform,
              },
            });
            await cancelOrphanedBackstops(scope, {
              removedIds: req.remove.map((r) => r.origin.conditionalId),
            });
            await reconcileBackstopsAfterRemovals({
              userId,
              accountId: account.id,
              ref: {
                exchange,
                marketType: 'option',
                symbol: req.symbol,
              },
              scope,
              removedIds: platformRemovalsWithoutWrite({
                target: 'platform',
                ops: planOps,
                removals: req.remove,
                items,
              }),
              clientRef: (g) =>
                optionClientRef(
                  userId,
                  req.idempotencyKey,
                  `breakevenBackstop:${g}`,
                ),
              expiryTs,
            });
            const receipt: OptionProtectionSetReceipt = {
              ok: items.every((i) => i.ok),
              targetCarrier: 'platform',
              ...(planOps.some((o) => o.op !== 'keep') ? { groupId } : {}),
              items,
            };
            console.log(
              `[audit] option protection set user=${userId} account=${account.id} symbol=${req.symbol} breakeven=${req.breakeven} ok=${receipt.ok} items=${items.map((i) => `${i.ref}:${i.action}:${i.ok ? 'ok' : (i.error ?? 'fail')}`).join(',')}`,
            );
            await storeReceipt(userId, req, receipt);
            return { ok: true, receipt };
          };

          if (!position) {
            if (
              !optionRemovalsOnly(
                req,
                current,
                (await positionBackstops(db, scope)).length > 0,
              )
            ) {
              return fail(503, 'position_check_unavailable');
            }
            console.log(
              `[option-protection] removals only without a live position account=${account.id} symbol=${req.symbol} remove=${req.remove.length}`,
            );
            return settle(
              ops.map(
                (o): Op =>
                  o.op === 'regroup'
                    ? { op: 'keep', leg: o.leg, origin: o.origin }
                    : o,
              ),
              async () => new Map(),
            );
          }
          const { qty, avgPremium } = position;
          if (!meta) return fail(422, 'instrument_meta_unavailable');
          const grid = meta;

          const tpFilled = req.breakeven
            ? await positionTpFilledFor(
                userId,
                scope,
                rows.map((r) => r.id),
              )
            : false;
          const invalid = validateOptionSet({
            req,
            positionQty: qty,
            current,
            tpFilled,
          });
          if (invalid) return fail(422, invalid);

          const regroups = ops.filter(
            (o): o is Extract<Op, { op: 'regroup' }> => o.op === 'regroup',
          );
          const children = await childOrdersForLegs(
            db,
            regroups.map((g) => g.origin.conditionalId),
          );
          const inFlight = new Set(children.map((c) => c.conditionalOrderId));
          for (const g of regroups) {
            const cur = current.get(`platform:${g.origin.conditionalId}`);
            if (!cur)
              return fail(409, 'protection_stale', { gone: [g.leg.ref] });
            const source = cur.row.sourceOrderId
              ? sourceById.get(cur.row.sourceOrderId)
              : undefined;
            const adoptable =
              cur.status === 'active' &&
              !inFlight.has(cur.id) &&
              !(
                cur.row.sourceOrderId === null && cur.row.planRequestId !== null
              ) &&
              !(
                source &&
                (OPEN_STATUSES as readonly string[]).includes(source.status)
              );
            if (!adoptable) {
              console.log(
                `[option-protection] leg_not_adoptable account=${account.id} leg=${cur.id} status=${cur.status} inFlight=${inFlight.has(cur.id)} source=${source?.status ?? '-'}`,
              );
              return fail(422, 'leg_not_adoptable');
            }
            if (g.leg.kind !== (cur.trailing ? 'trailing' : 'fixed')) {
              return fail(422, 'leg_kind_not_amendable');
            }
            if (g.leg.src !== cur.source) {
              return fail(422, 'trigger_source_not_amendable');
            }
          }

          for (const op of ops) {
            const cur =
              op.op === 'regroup'
                ? current.get(`platform:${op.origin.conditionalId}`)
                : undefined;
            const setByRequest =
              op.op === 'place' ||
              cur?.quantity === undefined ||
              !sameNum(op.leg.qty, cur.quantity);
            if (!setByRequest) continue;
            const err = legQtyGridError(Number(op.leg.qty), grid);
            if (err) return fail(422, err);
          }

          const ownRefs = new Set(
            ops.flatMap((o) =>
              o.op === 'place'
                ? [optionClientRef(userId, req.idempotencyKey, o.leg.ref)]
                : [],
            ),
          );
          const others = (
            await db.query.conditionalOrders.findMany({
              where: and(
                eq(conditionalOrders.userId, userId),
                eq(conditionalOrders.exchangeAccountId, account.id),
                eq(conditionalOrders.symbol, req.symbol),
                eq(conditionalOrders.marketType, 'option'),
                inArray(conditionalOrders.kind, ['tp', 'sl']),
                eq(conditionalOrders.status, 'active'),
              ),
            })
          ).flatMap((r) => {
            if (r.clientRef && ownRefs.has(r.clientRef)) return [];
            const cur = optionCurrentOf(r);
            return cur ? [cur] : [];
          });
          const dup = duplicateLegPrice({
            ops,
            removals: req.remove,
            current,
            others,
          });
          if (dup) {
            console.log(
              `[option-protection] duplicate_leg_price account=${account.id} symbol=${req.symbol} leg=${dup.side} price=${dup.price}`,
            );
            return fail(422, 'duplicate_leg_price');
          }
          if (!(await renew())) return lockLost();

          const needs = new Set<OptionRefSource>(
            req.legs.flatMap((l) =>
              isPremiumAxisSource(l.src) ? [] : [l.src as OptionRefSource],
            ),
          );
          const premiumLegs = req.legs.some((l) => isPremiumAxisSource(l.src));
          const [refPrices, ticker] = await Promise.all([
            needs.size
              ? fetchRefPrices(
                  exchange,
                  account.simulated,
                  underlyingOf(req.symbol),
                  needs,
                )
              : Promise.resolve({}),
            premiumLegs
              ? liveTicker(exchange, req.symbol, account.simulated)
              : Promise.resolve(undefined),
          ]);
          const currentPremium: OptionPriceFrame['currentPremium'] = {};
          if (ticker) {
            for (const src of ['premium', 'premium_last'] as const) {
              const v = refPriceOfSource(src, ticker);
              if (v !== undefined) currentPremium[src] = String(v);
            }
          }
          const frame: OptionPriceFrame = {
            optionType: optionTypeOf(req.symbol),
            avgPremium,
            qty,
            refPrices,
            currentPremium,
          };
          const judged = ops.filter(
            (o) => o.op === 'place' || (o.op === 'regroup' && o.changed),
          );
          if (
            judged.some((o) => currentOfSource(o.leg.src, frame) === undefined)
          ) {
            return fail(503, 'trigger_reference_unavailable');
          }
          if (!(await renew())) return lockLost();

          const sideRef = (side: 'tp' | 'sl') => {
            const src = req.legs.find((l) => l.side === side)?.src;
            const now = src ? currentOfSource(src, frame) : undefined;
            if (now !== undefined) return now;
            if (!src || isPremiumAxisSource(src)) return avgPremium;
            const kept = req.legs.find(
              (l) => l.side === side && l.origin.type === 'existing',
            );
            const row =
              kept && kept.origin.type === 'existing'
                ? current.get(`platform:${kept.origin.conditionalId}`)?.row
                : undefined;
            const spec = row?.spec;
            return spec && (spec.kind === 'tp' || spec.kind === 'sl')
              ? Number(spec.trigger?.refPrice ?? avgPremium)
              : avgPremium;
          };
          const layout = optionGroupLayout(req.legs, qty, sideRef);
          const builtSpecs = new Map<string, ConditionalSpec>();
          for (const o of ops) {
            if (o.op !== 'place') continue;
            const l = layout.get(o.leg.ref);
            if (!l) continue;
            const built = newOptionLegSpec({
              leg: o.leg,
              frame,
              ratioPct: l.ratioPct,
              stageIndex: l.stageIndex,
              breakeven: req.breakeven,
            });
            if (!built.ok) return fail(built.status, built.error);
            builtSpecs.set(o.leg.ref, built.spec);
          }
          if (ticker) {
            const t = ticker;
            const crossed = dropCrossedAbsoluteLegs(
              [...builtSpecs.values()],
              (src) => refPriceOfSource(src, t),
            );
            const reason = crossed.skipped[0]?.reason;
            if (reason) {
              return fail(
                422,
                reason.startsWith('hard_stop')
                  ? 'hard_stop_crossed'
                  : 'trigger_price_crossed',
              );
            }
          }
          if (!(await renew())) return lockLost();

          return settle(ops, (w) =>
            writeOptionPlatformLegs({
              userId,
              req,
              accountId: account.id,
              groupId,
              frame,
              expiryTs,
              layout,
              builtSpecs,
              renew,
              priorIds: rows.map((r) => r.id),
              scope,
              current,
              ...w,
            }),
          );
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

export async function writeOptionPlatformLegs(args: {
  userId: string;
  req: OptionProtectionSetRequest;
  accountId: string;
  groupId: string;
  frame: OptionPriceFrame;
  expiryTs: number;
  layout: Map<string, { ratioPct: string; stageIndex?: number }>;
  builtSpecs: Map<string, ConditionalSpec>;
  renew: () => Promise<boolean>;
  priorIds: readonly string[];
  scope: PositionScope;
  current: ReadonlyMap<string, OptionCurrentLeg>;
  places: readonly Leg[];
  replacements: readonly Leg[];
  regroups: readonly Extract<Op, { op: 'regroup' }>[];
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
  if (args.replacements.length) return failAll('carrier_unsupported');
  const refs = args.places.map((l) =>
    optionClientRef(args.userId, args.req.idempotencyKey, l.ref),
  );
  try {
    const leaving = new Set([
      ...args.regroups.map((g) => g.origin.conditionalId),
      ...args.req.remove.map((r) => r.origin.conditionalId),
    ]);
    const takenBackstops = await orphanedBackstops(
      db,
      await positionBackstops(db, args.scope),
      leaving,
    );
    const tpFilled = await positionTpAlreadyFilled(args.userId, [
      ...args.priorIds,
      ...takenBackstops.map((b) => b.id),
    ]);
    await db.transaction(async (tx) => {
      const existing = refs.length
        ? await tx.query.conditionalOrders.findMany({
            where: inArray(conditionalOrders.clientRef, refs),
            columns: { id: true, clientRef: true },
          })
        : [];
      const byRef = new Map(existing.map((r) => [r.clientRef, r.id]));
      const fresh: { clientRef: string; spec: ConditionalSpec }[] = [];
      for (const [i, leg] of args.places.entries()) {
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
            marketType: 'option',
            symbol: args.req.symbol,
          },
          legStatus: 'active',
          groupId: args.groupId,
          expiryTs: args.expiryTs,
          audit: false,
        },
        fresh.map(({ clientRef, spec }) => ({
          spec,
          clientRef,
          ...(tpFilled ? { state: { breakevenTpFilled: true } } : {}),
        })),
      );
      for (const r of stored) {
        if (r.clientRef) byRef.set(r.clientRef, r.id);
      }
      for (const [i, leg] of args.places.entries()) {
        const id = byRef.get(refs[i] as string);
        if (!id) throw new Error('insert returned nothing');
        out.set(leg.ref, { ok: true, id });
      }

      const adoptedBySource = new Map<string, string[]>();
      for (const g of args.regroups) {
        const row = await tx.query.conditionalOrders.findFirst({
          where: and(
            eq(conditionalOrders.id, g.origin.conditionalId),
            eq(conditionalOrders.userId, args.userId),
            eq(conditionalOrders.status, 'active'),
          ),
        });
        if (!row) throw new ProtectionWriteConflict(g.leg.ref, 'order_gone');
        let spec: ConditionalSpec = row.spec;
        let state: ConditionalState = {
          ...(row.state ?? {}),
          ...(tpFilled ? { breakevenTpFilled: true } : {}),
        };
        const changes: string[] = [];
        if (g.changed) {
          const cur = args.current.get(`platform:${row.id}`);
          const refPrice = cur?.source
            ? currentOfSource(cur.source, args.frame)
            : undefined;
          const planned = planLegAmend({
            spec,
            state,
            patch: optionPatch(
              g.leg,
              spec,
              row.revision,
              legEffectiveTriggerPrice(spec, state),
            ),
            laddered: false,
            grouped: true,
            actor: 'user',
            marketType: 'option',
            ...(refPrice !== undefined ? { refPrice } : {}),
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
        const nextSpec = optionRegroupSpec({
          spec,
          ratioPct: l.ratioPct,
          stageIndex: l.stageIndex,
          baseQty: args.frame.qty,
          avgPremium: args.frame.avgPremium,
          breakeven: args.req.breakeven,
        });
        const adopting = !positionScoped(row);
        if (
          !adopting &&
          row.groupId === args.groupId &&
          changes.length === 0 &&
          canonical(nextSpec) === canonical(row.spec)
        ) {
          out.set(g.leg.ref, { ok: true, id: row.id });
          continue;
        }
        const fields = specHistoryFields({
          columns: [
            ...(row.groupId === args.groupId ? [] : ['groupId']),
            ...(adopting ? ['scope'] : []),
          ],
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
                 source_order_id = null,
                 plan_request_id = null,
                 expires_at = ${new Date(args.expiryTs).toISOString()}::timestamptz,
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
             and status = 'active'
          returning id`);
        if ([...updated].length === 0) {
          throw new ProtectionWriteConflict(g.leg.ref, 'revision_conflict');
        }
        if (row.sourceOrderId) {
          const ids = adoptedBySource.get(row.sourceOrderId) ?? [];
          ids.push(row.id);
          adoptedBySource.set(row.sourceOrderId, ids);
        }
        out.set(g.leg.ref, { ok: true, id: row.id });
      }
      await detachSourceOrders(tx, adoptedBySource);
      await reconcileProtectionBackstop(tx, {
        userId: args.userId,
        accountId: args.accountId,
        ref: {
          exchange: args.req.exchange,
          marketType: 'option',
          symbol: args.req.symbol,
        },
        groupId: args.groupId,
        scope: args.scope,
        tpFilled,
        leaving,
        take: 'emptied',
        breakeven: args.req.legs.length ? args.req.breakeven : undefined,
        removed: new Set(args.req.remove.map((r) => r.origin.conditionalId)),
        clientRef: optionClientRef(
          args.userId,
          args.req.idempotencyKey,
          'breakevenBackstop',
        ),
        expiryTs: args.expiryTs,
      });
    });
  } catch (e) {
    const error =
      e instanceof ProtectionWriteConflict
        ? e.reason
        : 'platform_create_failed';
    if (!(e instanceof ProtectionWriteConflict)) {
      console.error(
        `[ALERT][option-protection] platform write FAILED account=${args.accountId} symbol=${args.req.symbol}: ${e instanceof Error ? e.message : e}`,
      );
    }
    failAll('platform_write_rolled_back');
    if (e instanceof ProtectionWriteConflict) {
      out.set(e.ref, { ok: false, error });
    } else for (const k of out.keys()) out.set(k, { ok: false, error });
  }
  return out;
}
