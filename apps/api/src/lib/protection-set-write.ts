import { schema, type Tx } from '@hoko/db';
import type {
  ConditionalSpec,
  ConditionalState,
  ExchangeId,
  InstrumentRef,
} from '@hoko/schemas';
import {
  breakevenBackstopArmed,
  breakevenBackstopKept,
  breakevenBackstopRebased,
  breakevenBackstopSpec,
  isBreakevenBackstop,
} from '@hoko/schemas';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { insertTpslLegs } from './conditional-orders';
import { db } from './db';
import {
  backstopTpFacts,
  cancelBackstops,
  cancelOrphanedBackstops,
  ladderFilledRungs,
  orphanedBackstops,
  type PositionScope,
  positionBackstops,
  tpFilledRows,
} from './perp-backstop';

const { conditionalOrders } = schema;

export class ProtectionWriteConflict extends Error {
  constructor(
    readonly ref: string,
    readonly reason: string,
  ) {
    super(`${ref}: ${reason}`);
  }
}

export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v)
      .sort()
      .filter((k) => (v as Record<string, unknown>)[k] !== undefined)
      .map(
        (k) =>
          `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`,
      )
      .join(',')}}`;
  }
  return JSON.stringify(v);
}

export function changedPaths(
  prev: unknown,
  next: unknown,
  prefix = '',
): string[] {
  const isObj = (v: unknown): v is Record<string, unknown> =>
    !!v && typeof v === 'object' && !Array.isArray(v);
  if (isObj(prev) && isObj(next)) {
    return [...new Set([...Object.keys(prev), ...Object.keys(next)])]
      .sort()
      .flatMap((k) =>
        changedPaths(prev[k], next[k], prefix ? `${prefix}.${k}` : k),
      );
  }
  if (canonical(prev) === canonical(next)) return [];
  return [prefix];
}

export function specHistoryFields(args: {
  columns?: readonly string[];
  planned?: readonly string[];
  prevSpec: unknown;
  nextSpec: unknown;
  prevState?: unknown;
  nextState?: unknown;
}): string[] {
  const out: string[] = [];
  const covered = (p: string) =>
    out.some((f) => f === p || p.startsWith(`${f}.`));
  const add = (p: string) => {
    if (!covered(p)) out.push(p);
  };
  for (const c of args.columns ?? []) add(c);
  for (const f of args.planned ?? []) add(f);
  for (const p of changedPaths(args.prevSpec, args.nextSpec)) add(p);
  for (const p of changedPaths(args.prevState ?? {}, args.nextState ?? {})) {
    add(`state.${p}`);
  }
  return out;
}

export async function positionTpAlreadyFilled(
  userId: string,
  priorIds: readonly string[],
): Promise<boolean> {
  return (await tpFilledRows(userId, priorIds)).size > 0;
}

export async function positionTpFilledFor(
  userId: string,
  scope: PositionScope,
  priorIds: readonly string[],
): Promise<boolean> {
  const backstops = await positionBackstops(db, scope);
  return positionTpAlreadyFilled(userId, [
    ...priorIds,
    ...backstops.map((b) => b.id),
  ]);
}

export async function positionLadderRungsFor(
  userId: string,
  scope: PositionScope,
  priorIds: readonly string[],
): Promise<string[]> {
  const backstops = await positionBackstops(db, scope);
  return ladderFilledRungs(userId, [
    ...priorIds,
    ...backstops.map((b) => b.id),
  ]);
}

export interface CarriedTpFill {
  tpFilled: boolean;
  ladderRungs?: readonly string[] | undefined;
}
export function withCarriedTpFill(
  state: ConditionalState | null | undefined,
  facts: CarriedTpFill,
): ConditionalState {
  const base: ConditionalState = { ...(state ?? {}) };
  if (!facts.tpFilled) return base;
  const rungs = [
    ...new Set([
      ...(base.ladderFilledRungs ?? []),
      ...(facts.ladderRungs ?? []),
    ]),
  ].sort((a, b) => Number(a) - Number(b));
  return {
    ...base,
    breakevenTpFilled: true,
    ...(rungs.length ? { ladderFilledRungs: rungs } : {}),
  };
}

export async function reconcileProtectionBackstop(
  tx: Tx,
  args: {
    userId: string;
    accountId: string;
    ref: Pick<InstrumentRef, 'marketType' | 'symbol'> & {
      exchange: ExchangeId;
    };
    groupId: string;
    scope: PositionScope;
    tpFilled: boolean;
    ladderRungs?: readonly string[] | undefined;
    leaving: ReadonlySet<string>;
    removed: ReadonlySet<string>;
    take: 'emptied' | 'own';
    breakeven?: boolean | undefined;
    ladder?: boolean | undefined;
    clientRef: string;
    expiryTs?: number | undefined;
    owner?: OwnerOfGroup | undefined;
  },
): Promise<void> {
  const groupLegs = await tx.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.groupId, args.groupId),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      inArray(conditionalOrders.status, ['pending', 'active']),
    ),
    columns: { spec: true },
  });
  const live = await positionBackstops(tx, args.scope);
  const orphans = new Set(
    args.take === 'emptied'
      ? (await orphanedBackstops(tx, live, args.leaving)).map((b) => b.id)
      : [],
  );
  const taken = live
    .filter((b) => b.groupId === args.groupId || orphans.has(b.id))
    .sort(
      (a, b) =>
        Number(breakevenBackstopArmed(b.spec, b.state)) -
        Number(breakevenBackstopArmed(a.spec, a.state)),
    );
  const takenSource = taken[0]?.spec;
  const desired = breakevenBackstopSpec(
    groupLegs.map((l) => l.spec),
    {
      tpFilled: args.tpFilled,
      breakeven: args.breakeven === true,
      ladder: args.ladder === true,
      ...(takenSource?.kind === 'sl' && takenSource.trigger
        ? { source: takenSource.trigger.source }
        : {}),
    },
  );
  const cancelAll = async (rows: typeof taken, reason: string) => {
    const done = await cancelBackstops(tx, rows, reason);
    if (done.length !== rows.length) {
      throw new ProtectionWriteConflict(
        'breakevenBackstop',
        'revision_conflict',
      );
    }
  };
  if (!desired) {
    const userSpecs = groupLegs.map((l) => l.spec);
    const removedStops = args.removed.size
      ? await tx.query.conditionalOrders.findMany({
          where: and(
            inArray(conditionalOrders.id, [...args.removed]),
            eq(conditionalOrders.kind, 'sl'),
          ),
          columns: { groupId: true, spec: true },
        })
      : [];
    const stopRemovedFrom = new Set(
      removedStops.flatMap((r) =>
        r.groupId && !isBreakevenBackstop(r.spec) ? [r.groupId] : [],
      ),
    );
    const kept: typeof taken = [];
    for (const b of taken) {
      const state = withCarriedTpFill(b.state, args);
      if (
        breakevenBackstopKept({
          userSpecs,
          backstop: { spec: b.spec, state },
          stopRemoved: b.groupId !== null && stopRemovedFrom.has(b.groupId),
          breakevenOff: args.breakeven === false,
          ...(await backstopTpFacts([
            ...new Set([args.groupId, ...(b.groupId ? [b.groupId] : [])]),
          ])),
        })
      ) {
        kept.push(b);
      }
    }
    const [stay, ...others] = kept;
    await cancelAll(
      taken.filter((b) => !kept.includes(b)),
      'backstop_not_needed',
    );
    await cancelAll(others, 'backstop_superseded');
    if (stay) {
      await moveBackstop(tx, {
        keep: stay,
        groupId: args.groupId,
        spec:
          stay.groupId === args.groupId
            ? stay.spec
            : breakevenBackstopRebased(stay.spec, userSpecs),
        tpFilled: args.tpFilled,
        ladderRungs: args.ladderRungs,
      });
    }
    return;
  }
  const [keep, ...rest] = taken;
  await cancelAll(rest, 'backstop_superseded');
  if (!keep) {
    await insertTpslLegs(
      tx,
      {
        userId: args.userId,
        account: { id: args.accountId },
        ref: args.ref,
        legStatus: args.owner?.legStatus ?? 'active',
        groupId: args.groupId,
        ...(args.owner?.orderId ? { orderId: args.owner.orderId } : {}),
        ...(args.owner?.planRequestId
          ? { planRequestId: args.owner.planRequestId }
          : {}),
        audit: false,
        ...(args.expiryTs !== undefined ? { expiryTs: args.expiryTs } : {}),
      },
      [
        {
          spec: desired,
          clientRef: args.clientRef,
          ...(args.tpFilled ? { state: withCarriedTpFill({}, args) } : {}),
        },
      ],
    );
    console.log(
      `[audit] breakeven backstop placed group=${args.groupId} account=${args.accountId} symbol=${args.ref.symbol} role=backstop`,
    );
    return;
  }
  await moveBackstop(tx, {
    keep,
    groupId: args.groupId,
    spec: desired,
    tpFilled: args.tpFilled,
    ladderRungs: args.ladderRungs,
  });
}

interface OwnerOfGroup {
  orderId?: string | undefined;
  planRequestId?: string | undefined;
  legStatus: 'pending' | 'active';
}

export async function reconcileBackstopsAfterRemovals(args: {
  userId: string;
  accountId: string;
  ref: Pick<InstrumentRef, 'marketType' | 'symbol'> & {
    exchange: ExchangeId;
  };
  scope: PositionScope;
  removedIds: readonly string[];
  clientRef: (groupId: string) => string;
  expiryTs?: number | undefined;
}): Promise<void> {
  if (!args.removedIds.length) return;
  let groupIds: string[];
  try {
    const removed = await db.query.conditionalOrders.findMany({
      where: and(
        inArray(conditionalOrders.id, [...args.removedIds]),
        eq(conditionalOrders.userId, args.userId),
      ),
      columns: { groupId: true },
    });
    groupIds = [
      ...new Set(removed.flatMap((r) => (r.groupId ? [r.groupId] : []))),
    ];
  } catch (e) {
    console.error(
      `[ALERT][protection-set] backstop reconcile after removal: group read failed account=${args.accountId} symbol=${args.ref.symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return;
  }
  for (const groupId of groupIds) {
    for (let attempt = 0; ; attempt++) {
      try {
        const legs = await db.query.conditionalOrders.findMany({
          where: and(
            eq(conditionalOrders.groupId, groupId),
            eq(conditionalOrders.userId, args.userId),
            inArray(conditionalOrders.kind, ['tp', 'sl']),
          ),
          columns: {
            id: true,
            status: true,
            spec: true,
            sourceOrderId: true,
            planRequestId: true,
          },
        });
        const user = legs.filter(
          (l) =>
            !isBreakevenBackstop(l.spec) &&
            (l.status === 'pending' || l.status === 'active'),
        );
        const head = user[0];
        const owner: OwnerOfGroup | undefined =
          head && (head.sourceOrderId || head.planRequestId)
            ? {
                ...(head.sourceOrderId ? { orderId: head.sourceOrderId } : {}),
                ...(head.planRequestId
                  ? { planRequestId: head.planRequestId }
                  : {}),
                legStatus: user.some((l) => l.status === 'pending')
                  ? 'pending'
                  : 'active',
              }
            : undefined;
        const tpFilled = await positionTpAlreadyFilled(
          args.userId,
          legs.map((l) => l.id),
        );
        await db.transaction((tx) =>
          reconcileProtectionBackstop(tx, {
            userId: args.userId,
            accountId: args.accountId,
            ref: args.ref,
            groupId,
            scope: args.scope,
            tpFilled,
            leaving: new Set(),
            removed: new Set(args.removedIds),
            take: 'own',
            clientRef: args.clientRef(groupId),
            expiryTs: args.expiryTs,
            owner,
          }),
        );
        break;
      } catch (e) {
        if (attempt === 0 && e instanceof ProtectionWriteConflict) continue;
        console.error(
          `[ALERT][protection-set] backstop reconcile after removal failed account=${args.accountId} symbol=${args.ref.symbol} group=${groupId}: ${e instanceof Error ? e.message : e}`,
        );
        break;
      }
    }
  }
}

export async function reconcileBackstopAfterLegCancel(args: {
  userId: string;
  legId: string;
}): Promise<void> {
  try {
    const row = await db.query.conditionalOrders.findFirst({
      where: and(
        eq(conditionalOrders.id, args.legId),
        eq(conditionalOrders.userId, args.userId),
      ),
      columns: {
        exchangeAccountId: true,
        exchange: true,
        marketType: true,
        symbol: true,
        kind: true,
        groupId: true,
        spec: true,
        expiresAt: true,
      },
    });
    if (
      !row?.groupId ||
      (row.kind !== 'tp' && row.kind !== 'sl') ||
      isBreakevenBackstop(row.spec)
    ) {
      return;
    }
    const spec = row.spec as {
      positionSide?: 'long' | 'short';
      marginMode?: 'cross' | 'isolated';
    };
    const marketType = row.marketType === 'option' ? 'option' : 'perp';
    const scope: PositionScope = {
      userId: args.userId,
      accountId: row.exchangeAccountId,
      symbol: row.symbol,
      side: spec.positionSide ?? 'long',
      ...(spec.marginMode ? { marginMode: spec.marginMode } : {}),
      marketType,
    };
    await cancelOrphanedBackstops(scope, { removedIds: [args.legId] });
    await reconcileBackstopsAfterRemovals({
      userId: args.userId,
      accountId: row.exchangeAccountId,
      ref: { exchange: row.exchange, marketType, symbol: row.symbol },
      scope,
      removedIds: [args.legId],
      clientRef: (g) => `leg-cancel:${args.legId}:breakevenBackstop:${g}`,
      ...(row.expiresAt ? { expiryTs: row.expiresAt.getTime() } : {}),
    });
  } catch (e) {
    console.error(
      `[ALERT][protection-set] backstop reconcile after leg cancel failed leg=${args.legId}: ${e instanceof Error ? e.message : e}`,
    );
  }
}

async function moveBackstop(
  tx: Tx,
  args: {
    keep: Awaited<ReturnType<typeof positionBackstops>>[number];
    groupId: string;
    spec: ConditionalSpec;
    tpFilled: boolean;
    ladderRungs?: readonly string[] | undefined;
  },
): Promise<void> {
  const { keep } = args;
  const desired = args.spec;
  const state = withCarriedTpFill(keep.state, args);
  if (
    keep.groupId === args.groupId &&
    canonical(keep.spec) === canonical(desired) &&
    canonical(keep.state ?? {}) === canonical(state)
  ) {
    return;
  }
  const updated = await tx.execute(sql`
    update hoko.conditional_orders
       set spec = ${JSON.stringify(desired)}::jsonb,
           state = ${JSON.stringify(state)}::jsonb,
           group_id = ${args.groupId}::uuid,
           revision = revision + 1,
           spec_history = coalesce(spec_history, '[]'::jsonb) || ${JSON.stringify(
             [
               {
                 at: Date.now(),
                 actor: 'system',
                 reason: 'manual_amend',
                 fromRevision: keep.revision,
                 fields: specHistoryFields({
                   columns: keep.groupId === args.groupId ? [] : ['groupId'],
                   prevSpec: keep.spec,
                   nextSpec: desired,
                   prevState: keep.state ?? {},
                   nextState: state,
                 }),
                 prevSpec: keep.spec,
               },
             ],
           )}::jsonb,
           updated_at = now()
     where id = ${keep.id}::uuid
       and revision = ${keep.revision}
       and status in ('pending','active')
    returning id`);
  if ([...updated].length === 0) {
    throw new ProtectionWriteConflict('breakevenBackstop', 'revision_conflict');
  }
  console.log(
    `[audit] breakeven backstop regrouped id=${keep.id} group=${args.groupId} armed=${breakevenBackstopArmed(desired, state)} role=backstop`,
  );
}
