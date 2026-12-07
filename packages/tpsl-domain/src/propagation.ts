import type { Db, Tx } from '@hoko/db';
import { schema } from '@hoko/db';
import {
  type ConditionalSpec,
  copyStoredOptionStrategy,
  isBreakevenBackstop,
  type OptionTpslRule,
  type OrderTpslAmendment,
  optionRuleListVerdict,
  type RulesSideShape,
  type TpslRule,
} from '@hoko/schemas';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { hasInFlightChildOrders } from './child-orders';
import { hasExchangeAttachedLegs } from './coverage';
import { LegCasConflict, rebindLegsInTx } from './rebind';
import { optionExpiryTsFromSymbol } from './symbol';

const { conditionalOrders, orders, templatePropagationItems } = schema;

export interface PropagationRules {
  name?: string;
  takeProfit?: TpslRule | null;
  stopLoss?: TpslRule | null;
  breakevenAfterTp: boolean;
  optionRules?: readonly OptionTpslRule[] | null;
}

export function isSameShape(
  fromRules: PropagationRules,
  toRules: PropagationRules,
): boolean {
  const from = comparableShape(fromRules);
  const to = comparableShape(toRules);
  if (from.breakeven !== to.breakeven) return false;
  for (const side of ['tp', 'sl'] as const) {
    const a = from.sides[side];
    const b = to.sides[side];
    if (!a !== !b) return false;
    if (!a || !b) continue;
    if (a.kind !== b.kind) return false;
    if (a.source !== b.source) return false;
    if (a.ratios.length !== b.ratios.length) return false;
    for (let i = 0; i < a.ratios.length; i++) {
      if (a.ratios[i] !== b.ratios[i]) return false;
    }
  }
  return true;
}

interface ComparableSide {
  kind: string;
  source: string;
  ratios: string[];
}

function comparableShape(s: PropagationRules): {
  breakeven: boolean;
  sides: Partial<Record<'tp' | 'sl', ComparableSide>>;
} {
  const verdict = s.optionRules
    ? optionRuleListVerdict(s.optionRules)
    : undefined;
  if (!verdict?.ok) return { breakeven: false, sides: {} };
  const sideOf = (
    shape: RulesSideShape,
    source: string,
  ): ComparableSide | undefined =>
    shape.mode === 'none'
      ? undefined
      : {
          kind: shape.mode === 'single' ? shape.rule.exec : shape.mode,
          source,
          ratios:
            shape.mode === 'staged' ? shape.stages.map((st) => st.ratio) : [],
        };
  const tp = sideOf(verdict.tp, verdict.sources.tp);
  const sl = sideOf(verdict.sl, verdict.sources.sl);
  return {
    breakeven: verdict.breakeven,
    sides: { ...(tp ? { tp } : {}), ...(sl ? { sl } : {}) },
  };
}

interface LegShape {
  kind: 'tp' | 'sl';
  stageIndex?: number;
  backstop: boolean;
  trailing: boolean;
  execution?: string;
  ratioPct?: number;
}

function shapeOf(kind: 'tp' | 'sl', spec: unknown): LegShape {
  const s = (spec ?? {}) as {
    stageIndex?: number;
    trailing?: unknown;
    execution?: { type?: string };
    ratioPct?: string | number;
  };
  return {
    kind,
    ...(s.stageIndex !== undefined ? { stageIndex: s.stageIndex } : {}),
    backstop: isBreakevenBackstop(spec),
    trailing: Boolean(s.trailing),
    ...(s.execution?.type !== undefined ? { execution: s.execution.type } : {}),
    ...(s.ratioPct !== undefined && Number.isFinite(Number(s.ratioPct))
      ? { ratioPct: Number(s.ratioPct) }
      : {}),
  };
}

export function legsMatchSpecs(
  legs: { kind: 'tp' | 'sl'; spec: unknown }[],
  specs: ConditionalSpec[],
): boolean {
  const live = legs
    .filter((l) => !isBreakevenBackstop(l.spec))
    .map((l) => shapeOf(l.kind, l.spec));
  const planned = specs
    .filter(
      (s) => (s.kind === 'tp' || s.kind === 'sl') && !isBreakevenBackstop(s),
    )
    .map((s) => shapeOf(s.kind as 'tp' | 'sl', s));
  if (live.length !== planned.length) return false;
  const key = (s: LegShape) =>
    `${s.kind}:${s.stageIndex ?? ''}:${s.backstop ? 'backstop' : ''}`;
  const byKey = new Map(planned.map((s) => [key(s), s]));
  if (byKey.size !== planned.length) return false;
  for (const l of live) {
    const p = byKey.get(key(l));
    if (!p) return false;
    if (l.trailing !== p.trailing) return false;
    if (
      l.execution !== undefined &&
      p.execution !== undefined &&
      l.execution !== p.execution
    ) {
      return false;
    }
    if (
      l.ratioPct !== undefined &&
      p.ratioPct !== undefined &&
      Math.abs(l.ratioPct - p.ratioPct) > 1e-9
    ) {
      return false;
    }
  }
  return true;
}

export function inheritBaseQty(
  legs: { spec: unknown }[],
  specs: ConditionalSpec[],
): ConditionalSpec[] {
  const from = legs
    .map(
      (l) =>
        l.spec as {
          baseQty?: string;
          baseManualClosed?: string;
          baseLotId?: string;
        } | null,
    )
    .find(
      (s): s is { baseQty: string } =>
        typeof s?.baseQty === 'string' && Number(s.baseQty) > 0,
    ) as
    | { baseQty: string; baseManualClosed?: string; baseLotId?: string }
    | undefined;
  if (from === undefined) return specs;
  const basis = {
    baseQty: from.baseQty,
    ...(from.baseManualClosed !== undefined
      ? { baseManualClosed: from.baseManualClosed }
      : {}),
    ...(from.baseLotId !== undefined ? { baseLotId: from.baseLotId } : {}),
  };
  return specs.map((s) =>
    (s.kind === 'tp' || s.kind === 'sl') && s.baseQty === undefined
      ? { ...s, ...basis }
      : s,
  );
}

export function specHashOf(
  legs: {
    id: string;
    spec: unknown;
    revision?: number;
    specHistory?: unknown;
  }[],
): string {
  const canonical = legs
    .map(
      (l) =>
        `${l.id}:${userAmendCount(l.specHistory)}:${JSON.stringify(stripRescaledFields(l.spec))}`,
    )
    .sort()
    .join('|');
  let h = 0;
  for (let i = 0; i < canonical.length; i++) {
    h = (h * 31 + canonical.charCodeAt(i)) | 0;
  }
  return `${canonical.length}:${h >>> 0}`;
}

function userAmendCount(history: unknown): number {
  if (!Array.isArray(history)) return 0;
  return history.filter(
    (h) => (h as { actor?: string } | null)?.actor === 'user',
  ).length;
}

function stripRescaledFields(spec: unknown): unknown {
  if (!spec || typeof spec !== 'object') return spec;
  const {
    anchorPremium: _a,
    trigger,
    trailing,
    ...rest
  } = spec as Record<string, unknown>;
  const t = trigger as Record<string, unknown> | undefined;
  const tr = trailing as Record<string, unknown> | undefined;
  return {
    ...rest,
    ...(t
      ? {
          trigger: (() => {
            const { price: _p, refPrice: _r, ...tRest } = t;
            return tRest;
          })(),
        }
      : {}),
    ...(tr
      ? {
          trailing: (() => {
            const { activationPrice: _ap, ...trRest } = tr;
            return trRest;
          })(),
        }
      : {}),
  };
}

export type ItemOutcome = {
  status: 'succeeded' | 'failed' | 'skipped';
  error?: string;
  skippedLegs?: { conditionalOrderId: string; reason: string }[];
  persisted?: boolean;
};

export interface PropagationDeps {
  withLocks<T>(
    args: { accountId: string; symbol: string; localOrderId: string },
    fn: () => Promise<T>,
  ): Promise<{ acquired: boolean; value?: T }>;
  planLegs(args: {
    order: typeof orders.$inferSelect;
    rules: PropagationRules;
    anchorPremium: string;
  }): Promise<{
    specs: ConditionalSpec[];
    skipped?: { leg: 'takeProfit' | 'stopLoss'; reason: string }[];
    keepExisting?: {
      kind: 'tp' | 'sl';
      stageIndex?: number;
      reason: string;
    }[];
  }>;
  newClientOrderId(): string;
}

export async function applyPropagationItem(
  db: Db,
  deps: PropagationDeps,
  args: {
    runId: string;
    localOrderId: string;
    toVersion: number;
    targetRules: PropagationRules;
    frozenMode: 'amend' | 'rebind';
    sourceSpecHash?: string | null;
    itemId?: string;
    fence?: { leaseToken: string; epoch: number };
  },
): Promise<ItemOutcome> {
  const order = await db.query.orders.findFirst({
    where: eq(orders.id, args.localOrderId),
  });
  if (!order) return { status: 'failed', error: 'order_not_found' };
  if (hasExchangeAttachedLegs(order)) {
    return { status: 'skipped', error: 'exchange_attached_tpsl' };
  }
  if (
    order.tpsl?.amendments?.some(
      (a) => a.kind === 'template_edited_sync' && a.runId === args.runId,
    )
  ) {
    return { status: 'succeeded' };
  }
  if (await hasInFlightChildOrders(db, args.localOrderId)) {
    return { status: 'skipped', error: 'tpsl_legs_in_flight' };
  }

  const anchorPremium =
    Number(order.filledQuantity) > 0 && Number(order.avgFillPrice) > 0
      ? (order.avgFillPrice as string)
      : (order.price ?? '');
  if (!(Number(anchorPremium) > 0)) {
    return { status: 'failed', error: 'anchor_unavailable' };
  }
  const plannedRaw = await deps.planLegs({
    order,
    rules: args.targetRules,
    anchorPremium,
  });
  if (!plannedRaw.specs.length) {
    return { status: 'failed', error: 'template_invalid' };
  }
  const planSkipped = plannedRaw.skipped ?? [];
  if (args.frozenMode === 'rebind' && planSkipped.length) {
    return {
      status: 'failed',
      error: `leg_unplannable:${planSkipped.map((s) => s.leg).join(',')}`,
    };
  }
  const locked = await deps.withLocks(
    {
      accountId: order.exchangeAccountId,
      symbol: order.symbol,
      localOrderId: order.id,
    },
    () =>
      db.transaction(async (tx) => {
        if (args.fence) {
          const alive = await tx.execute(sql`
            select 1 from hoko.template_propagations
             where id = ${args.runId}::uuid
               and lease_token = ${args.fence.leaseToken}
               and epoch = ${args.fence.epoch}
               and status = 'running'
             limit 1
               for share`);
          if (![...alive].length) {
            return { status: 'skipped', error: 'lease_lost' } as ItemOutcome;
          }
        }
        const live = await tx.execute(sql`
          select id, spec, state, spec_history, revision, status, kind,
                 group_id
            from hoko.conditional_orders
           where source_order_id = ${order.id}::uuid
             and kind in ('tp','sl')
             and status in ('pending','active')
           for update`);
        const legs = [...live].map((r) => {
          const row = r as Record<string, unknown>;
          return {
            id: String(row.id),
            spec: row.spec,
            state: (row.state ?? null) as LegRuntimeState | null,
            specHistory: row.spec_history,
            revision: Number(row.revision),
            kind: String(row.kind) as 'tp' | 'sl',
            status: String(row.status),
            groupId: row.group_id ? String(row.group_id) : null,
          };
        });
        const planned = {
          ...plannedRaw,
          specs: inheritBaseQty(legs, plannedRaw.specs),
        };
        const keepExisting = effectiveKeepExisting(
          plannedRaw.keepExisting ?? [],
          legs,
          planned.specs,
        );
        const keepReasonOf = (spec: ConditionalSpec): string | undefined =>
          keepExisting.find(
            (k) =>
              k.kind === spec.kind &&
              (k.stageIndex ?? -1) === (stageIndexOf(spec) ?? -1),
          )?.reason;
        const triggering = await tx.execute(sql`
          select 1 from hoko.conditional_orders
           where source_order_id = ${order.id}::uuid
             and kind in ('tp','sl')
             and status = 'triggered'
           limit 1`);
        if ([...triggering].length) {
          return {
            status: 'failed',
            error: 'tpsl_legs_triggering',
          } as ItemOutcome;
        }
        if (args.sourceSpecHash && specHashOf(legs) !== args.sourceSpecHash) {
          if (args.itemId) {
            await tx
              .update(templatePropagationItems)
              .set({
                status: 'skipped',
                error: 'source_changed',
                updatedAt: new Date(),
              })
              .where(eq(templatePropagationItems.id, args.itemId));
          }
          return {
            status: 'skipped',
            error: 'source_changed',
            persisted: Boolean(args.itemId),
          } as ItemOutcome;
        }

        const mode: 'amend' | 'rebind' =
          args.frozenMode === 'rebind' || !legsMatchSpecs(legs, planned.specs)
            ? 'rebind'
            : 'amend';
        if (mode === 'rebind' && planSkipped.length) {
          return {
            status: 'failed',
            error: `leg_unplannable:${planSkipped.map((s) => s.leg).join(',')}`,
          } as ItemOutcome;
        }
        if (mode === 'rebind' && keepExisting.length) {
          return {
            status: 'failed',
            error: `keep_existing:${keepExisting.map((k) => k.reason).join(',')}`,
          } as ItemOutcome;
        }
        const skippedLegs: { conditionalOrderId: string; reason: string }[] =
          [];
        if (mode === 'amend') {
          for (const s of planSkipped) {
            skippedLegs.push({
              conditionalOrderId: s.leg === 'takeProfit' ? 'tp' : 'sl',
              reason: `unplannable:${s.reason}`,
            });
          }
          for (const spec of planned.specs) {
            if (isBreakevenBackstop(spec)) continue;
            const target = legs.find(
              (l) =>
                l.kind === spec.kind &&
                stageIndexOf(l.spec) === stageIndexOf(spec) &&
                isBreakevenBackstop(l.spec) === isBreakevenBackstop(spec),
            );
            if (!target) {
              skippedLegs.push({
                conditionalOrderId: `${spec.kind}${stageIndexOf(spec) ?? ''}`,
                reason: 'leg_missing',
              });
              continue;
            }
            const specTrailing = Boolean(
              (spec as { trailing?: unknown }).trailing,
            );
            if (target.state?.trailingActivated && specTrailing) {
              skippedLegs.push({
                conditionalOrderId: target.id,
                reason: 'trailing_activated',
              });
              continue;
            }
            const keepReason = keepReasonOf(spec);
            if (keepReason) {
              skippedLegs.push({
                conditionalOrderId: target.id,
                reason: keepReason,
              });
              continue;
            }
            const [updated] = await tx
              .update(conditionalOrders)
              .set({
                spec,
                revision: target.revision + 1,
                amendedAt: new Date(),
                specHistory: sql`coalesce(${conditionalOrders.specHistory}, '[]'::jsonb) || ${JSON.stringify(
                  [
                    {
                      at: Date.now(),
                      actor: 'system',
                      reason: 'template_edited',
                      fromRevision: target.revision,
                      prevSpec: target.spec,
                      runId: args.runId,
                    },
                  ],
                )}::jsonb`,
                updatedAt: new Date(),
              })
              .where(
                and(
                  eq(conditionalOrders.id, target.id),
                  eq(conditionalOrders.revision, target.revision),
                  inArray(conditionalOrders.status, ['pending', 'active']),
                ),
              )
              .returning({ id: conditionalOrders.id });
            if (!updated) {
              skippedLegs.push({
                conditionalOrderId: target.id,
                reason: 'revision_moved',
              });
            }
          }
          await reconcileBackstopInTx(tx, {
            order,
            legs,
            next: planned.specs.find((sp) => isBreakevenBackstop(sp)),
            runId: args.runId,
            newClientOrderId: deps.newClientOrderId,
            skippedLegs,
          });
        } else {
          const expiryTs = optionExpiryTsFromSymbol(order.symbol);
          try {
            await rebindLegsInTx(tx, {
              order,
              legs,
              specs: planned.specs,
              groupId: crypto.randomUUID(),
              cancelReason: 'template_edited_sync',
              legStatus:
                Number(order.filledQuantity) > 0 ? 'active' : 'pending',
              ...(expiryTs ? { expiresAt: new Date(expiryTs) } : {}),
              newClientOrderId: deps.newClientOrderId,
            });
          } catch (e) {
            if (e instanceof LegCasConflict) {
              throw new PropagationConflict('legs_in_flight');
            }
            throw e;
          }
        }

        const amendment: OrderTpslAmendment = {
          at: Date.now(),
          kind: 'template_edited_sync',
          actor: 'system',
          runId: args.runId,
          ...(order.templateVersion !== null
            ? { fromVersion: order.templateVersion }
            : {}),
          toVersion: args.toVersion,
          ...(skippedLegs.length ? { reason: 'partial_legs' } : {}),
        };
        const currentTemplate = order.templateId
          ? JSON.stringify({ id: order.templateId, version: args.toVersion })
          : undefined;
        const backfill =
          !order.tpsl && order.templateId
            ? JSON.stringify({
                templateId: order.templateId,
                templateVersion: args.toVersion,
                ...(args.targetRules.name
                  ? { name: args.targetRules.name }
                  : {}),
                rules: copyStoredOptionStrategy(args.targetRules),
                anchorPremium,
                origin: 'post_attach',
                anchorSource:
                  Number(order.filledQuantity) > 0 &&
                  Number(order.avgFillPrice) > 0
                    ? 'avg_fill'
                    : 'order_price',
                currentTemplate: {
                  id: order.templateId,
                  version: args.toVersion,
                },
                attached: [],
                deferred: planned.specs
                  .filter((sp) => !isBreakevenBackstop(sp))
                  .map((sp) => ({
                    leg: sp.kind === 'tp' ? 'takeProfit' : 'stopLoss',
                    reason: 'post_attach',
                  })),
                amendments: [amendment],
              })
            : undefined;
        await tx.execute(sql`
          update hoko.orders
             set template_version = ${args.toVersion},
                 tpsl = case when tpsl is null then ${backfill ? sql`${backfill}::jsonb` : sql`tpsl`} else
                   jsonb_set(
                     ${currentTemplate ? sql`jsonb_set(tpsl, '{currentTemplate}', ${currentTemplate}::jsonb, true)` : sql`tpsl`},
                     '{amendments}',
                     coalesce(tpsl->'amendments', '[]'::jsonb) || ${JSON.stringify([amendment])}::jsonb,
                     true
                   )
                 end,
                 updated_at = now()
           where id = ${order.id}::uuid`);

        const outcome = {
          status: 'succeeded' as const,
          ...(skippedLegs.length ? { skippedLegs } : {}),
          persisted: Boolean(args.itemId),
        };
        if (args.itemId) {
          await tx
            .update(templatePropagationItems)
            .set({
              status: 'succeeded',
              ...(skippedLegs.length ? { skippedLegs } : {}),
              error: null,
              updatedAt: new Date(),
            })
            .where(eq(templatePropagationItems.id, args.itemId));
        }
        return outcome as ItemOutcome;
      }),
  );
  if (!locked.acquired) {
    return { status: 'failed', error: 'close_locked' };
  }
  return locked.value as ItemOutcome;
}

type LegRuntimeState = {
  trailingActivated?: boolean;
  [k: string]: unknown;
};

export function effectiveKeepExisting<
  K extends { kind: 'tp' | 'sl'; stageIndex?: number; reason: string },
>(
  keep: readonly K[],
  legs: readonly { kind: 'tp' | 'sl'; spec: unknown }[],
  specs: readonly ConditionalSpec[],
): K[] {
  const lineOf = (spec: unknown): number | undefined => {
    const hs = (spec as { trailing?: { hardStopPrice?: string } } | null)
      ?.trailing?.hardStopPrice;
    return hs === undefined ? undefined : Number(hs);
  };
  return keep.filter((k) => {
    const at = k.stageIndex ?? -1;
    const spec = specs.find(
      (s) => s.kind === k.kind && (stageIndexOf(s) ?? -1) === at,
    );
    const leg = legs.find(
      (l) => l.kind === k.kind && (stageIndexOf(l.spec) ?? -1) === at,
    );
    const next = lineOf(spec);
    const prev = lineOf(leg?.spec);
    return !(next !== undefined && prev !== undefined && prev === next);
  });
}

async function reconcileBackstopInTx(
  tx: Tx,
  args: {
    order: typeof orders.$inferSelect;
    legs: readonly {
      id: string;
      spec: unknown;
      revision: number;
      status: string;
      groupId: string | null;
    }[];
    next: ConditionalSpec | undefined;
    runId: string;
    newClientOrderId: () => string;
    skippedLegs: { conditionalOrderId: string; reason: string }[];
  },
): Promise<void> {
  const live = args.legs.filter((l) => isBreakevenBackstop(l.spec));
  const [keep, ...extra] = args.next ? live : [];
  const drop = args.next ? extra : live;
  for (const l of drop) {
    const [gone] = await tx
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: 'template_edited_sync',
        revision: l.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, l.id),
          eq(conditionalOrders.revision, l.revision),
          inArray(conditionalOrders.status, ['pending', 'active']),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (!gone) {
      args.skippedLegs.push({
        conditionalOrderId: l.id,
        reason: 'revision_moved',
      });
    }
  }
  if (!args.next) return;
  if (keep) {
    const [updated] = await tx
      .update(conditionalOrders)
      .set({
        spec: args.next,
        revision: keep.revision + 1,
        amendedAt: new Date(),
        specHistory: sql`coalesce(${conditionalOrders.specHistory}, '[]'::jsonb) || ${JSON.stringify(
          [
            {
              at: Date.now(),
              actor: 'system',
              reason: 'template_edited',
              fromRevision: keep.revision,
              prevSpec: keep.spec,
              runId: args.runId,
            },
          ],
        )}::jsonb`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, keep.id),
          eq(conditionalOrders.revision, keep.revision),
          inArray(conditionalOrders.status, ['pending', 'active']),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (!updated) {
      args.skippedLegs.push({
        conditionalOrderId: keep.id,
        reason: 'revision_moved',
      });
    }
    return;
  }
  const user = args.legs.filter((l) => !isBreakevenBackstop(l.spec));
  const expiryTs = optionExpiryTsFromSymbol(args.order.symbol);
  await tx.insert(conditionalOrders).values({
    userId: args.order.userId,
    exchangeAccountId: args.order.exchangeAccountId,
    exchange: args.order.exchange,
    marketType: 'option',
    symbol: args.order.symbol,
    kind: 'sl',
    status: user.some((l) => l.status === 'active') ? 'active' : 'pending',
    sourceOrderId: args.order.id,
    groupId: user.find((l) => l.groupId)?.groupId ?? args.order.id,
    clientOrderId: args.newClientOrderId(),
    spec: args.next,
    ...(expiryTs ? { expiresAt: new Date(expiryTs) } : {}),
  });
}

function stageIndexOf(spec: unknown): number | undefined {
  const s = spec as { stageIndex?: number } | null;
  return s?.stageIndex;
}

export class PropagationConflict extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'PropagationConflict';
  }
}

export function nextRunStatus(counts: {
  pending: number;
  failed: number;
}): 'done' | 'partial' {
  return counts.pending === 0 && counts.failed === 0 ? 'done' : 'partial';
}
