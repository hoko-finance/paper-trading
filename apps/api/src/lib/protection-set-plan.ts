import type {
  PerpProtectionExistingOrigin,
  ProtectionReceiptItem,
} from '@hoko/schemas';
import { perpProtectionExistingKey } from '@hoko/schemas';

export interface ProtectionPlanLeg {
  ref: string;
  side: 'tp' | 'sl';
  qty: string;
}

export type ExistingOrigin = PerpProtectionExistingOrigin;

export type NativeOrigin = Extract<
  ExistingOrigin,
  { carrier: 'exchange' | 'plan' }
>;

export interface ProtectionPlanRemoval {
  ref: string;
  side: 'tp' | 'sl';
  origin: ExistingOrigin;
}

export function sameNum(a: string | undefined, b: string | undefined): boolean {
  if (a === undefined || b === undefined) return a === b;
  const x = Number(a);
  const y = Number(b);
  return Math.abs(x - y) <= Math.max(1e-12, Math.abs(y) * 1e-9);
}

export type LegOp<L extends ProtectionPlanLeg> =
  | { op: 'place'; leg: L }
  | { op: 'keep'; leg: L; origin: ExistingOrigin }
  | { op: 'amend'; leg: L; origin: ExistingOrigin }
  | { op: 'migrate'; leg: L; origin: ExistingOrigin }
  | {
      op: 'regroup';
      leg: L;
      origin: Extract<ExistingOrigin, { carrier: 'platform' }>;
      changed: boolean;
    };

export interface CasCurrent {
  triggerPrice: string;
  quantity?: string;
  orderPrice?: string;
  source?: string;
  revision?: number;
}

export function currentMatchesSeen(
  origin: ExistingOrigin,
  cur: CasCurrent,
): boolean {
  if (origin.carrier === 'platform') {
    return cur.revision === origin.seen.revision;
  }
  const seen = origin.seen;
  if (!sameNum(cur.triggerPrice, seen.triggerPrice)) return false;
  if (seen.quantity !== undefined && !sameNum(cur.quantity, seen.quantity)) {
    return false;
  }
  if (!sameNum(cur.orderPrice, seen.orderPrice)) return false;
  if (
    seen.source !== undefined &&
    cur.source !== undefined &&
    cur.source !== seen.source
  ) {
    return false;
  }
  return true;
}

export function casCheck<L extends ProtectionPlanLeg>(
  ops: readonly LegOp<L>[],
  removals: readonly ProtectionPlanRemoval[],
  current: ReadonlyMap<string, CasCurrent>,
): { stale: string[]; gone: string[] } {
  const stale: string[] = [];
  const gone: string[] = [];
  const check = (
    ref: string,
    side: 'tp' | 'sl',
    origin: ExistingOrigin,
    named: boolean,
  ) => {
    const cur = current.get(perpProtectionExistingKey(origin, side));
    if (!cur) {
      gone.push(ref);
      return;
    }
    if (named && !currentMatchesSeen(origin, cur)) stale.push(ref);
  };
  for (const op of ops) {
    if (op.op === 'place') continue;
    const named =
      op.op === 'amend' ||
      op.op === 'migrate' ||
      (op.op === 'regroup' && op.changed);
    check(op.leg.ref, op.leg.side, op.origin, named);
  }
  for (const r of removals) check(r.ref, r.side, r.origin, true);
  return { stale, gone };
}

export interface DuplicateCheckLeg extends ProtectionPlanLeg {
  kind: 'fixed' | 'trailing';
  trigger?: string | undefined;
  origin: { type: 'new' } | ExistingOrigin;
}

export interface DuplicateCheckOther {
  key: string;
  side: 'tp' | 'sl';
  triggerPrice: string;
  trailing?: boolean | undefined;
}

export function duplicateLegPrice<
  L extends DuplicateCheckLeg,
  O extends DuplicateCheckOther,
>(args: {
  ops: readonly LegOp<L>[];
  removals: readonly ProtectionPlanRemoval[];
  current: ReadonlyMap<string, { triggerPrice: string }>;
  others: readonly O[];
}): { side: 'tp' | 'sl'; price: string } | undefined {
  const named = new Set<string>();
  const legs: { side: 'tp' | 'sl'; price: string; touched: boolean }[] = [];
  for (const op of args.ops) {
    if (op.leg.origin.type === 'existing') {
      named.add(perpProtectionExistingKey(op.leg.origin, op.leg.side));
    }
    if (op.leg.kind !== 'fixed' || op.leg.trigger === undefined) continue;
    const price = op.leg.trigger;
    let touched: boolean;
    switch (op.op) {
      case 'place':
      case 'migrate':
        touched = true;
        break;
      case 'keep':
        touched = false;
        break;
      case 'amend':
        touched =
          op.origin.carrier !== 'platform' &&
          !sameNum(price, op.origin.seen.triggerPrice);
        break;
      case 'regroup': {
        const cur = args.current.get(
          perpProtectionExistingKey(op.origin, op.leg.side),
        );
        touched = !cur || !sameNum(price, cur.triggerPrice);
        break;
      }
    }
    legs.push({ side: op.leg.side, price, touched });
  }
  for (const r of args.removals) {
    named.add(perpProtectionExistingKey(r.origin, r.side));
  }
  for (const o of args.others) {
    if (o.trailing || named.has(o.key)) continue;
    legs.push({ side: o.side, price: o.triggerPrice, touched: false });
  }
  for (const [i, a] of legs.entries()) {
    for (const b of legs.slice(i + 1)) {
      if (
        a.side === b.side &&
        (a.touched || b.touched) &&
        sameNum(a.price, b.price)
      ) {
        return { side: a.side, price: a.price };
      }
    }
  }
  return undefined;
}

export function decStr(n: number, dp = 12): string {
  return Number(n.toFixed(dp)).toString();
}

export function groupLayout(
  legs: readonly {
    ref: string;
    side: 'tp' | 'sl';
    qty: string;
    trigger?: string;
  }[],
  pos: { qty: number; avgPrice: number },
): Map<string, { ratioPct: string; stageIndex?: number }> {
  const out = new Map<string, { ratioPct: string; stageIndex?: number }>();
  const ratioOf = (qty: string) => {
    const r = (Number(qty) / pos.qty) * 100;
    return r >= 100 - 1e-9 ? 100 : r;
  };
  for (const kind of ['tp', 'sl'] as const) {
    const same = legs.filter((l) => l.side === kind);
    const partial = same
      .filter((l) => ratioOf(l.qty) < 100)
      .sort((a, b) => {
        const da =
          a.trigger === undefined
            ? Number.POSITIVE_INFINITY
            : Math.abs(Number(a.trigger) - pos.avgPrice);
        const dbb =
          b.trigger === undefined
            ? Number.POSITIVE_INFINITY
            : Math.abs(Number(b.trigger) - pos.avgPrice);
        return da - dbb;
      });
    for (const l of same) {
      const r = ratioOf(l.qty);
      const idx = partial.indexOf(l);
      out.set(l.ref, {
        ratioPct: r === 100 ? '100' : decStr(r, 12),
        ...(idx >= 0 ? { stageIndex: idx } : {}),
      });
    }
  }
  return out;
}

export interface StepResult {
  ok: boolean;
  error?: string;
  ackUnknown?: boolean;
  id?: string;
}

export type PlatformWriteResult = Map<string, StepResult>;

export interface ProtectionOps<L extends ProtectionPlanLeg> {
  placeNative(leg: L, index: number): Promise<StepResult>;
  writePlatform(args: {
    places: readonly L[];
    replacements: readonly L[];
    regroups: readonly Extract<LegOp<L>, { op: 'regroup' }>[];
  }): Promise<PlatformWriteResult>;
  cancelNative(
    origin: NativeOrigin,
    sides: readonly ('tp' | 'sl')[],
  ): Promise<StepResult>;
  cancelPlatform(conditionalId: string): Promise<StepResult>;
  amendNative(leg: L, origin: NativeOrigin): Promise<StepResult>;
  nativeStillLive?(
    origin: NativeOrigin,
    sides: readonly ('tp' | 'sl')[],
  ): Promise<ReadonlySet<'tp' | 'sl'> | undefined>;
}

function amendShrinks<L extends ProtectionPlanLeg>(
  op: Extract<LegOp<L>, { op: 'amend' }>,
): boolean {
  if (op.origin.carrier === 'platform') return false;
  const seen = op.origin.seen.quantity;
  if (seen === undefined) return false;
  return Number(op.leg.qty) < Number(seen) && !sameNum(op.leg.qty, seen);
}

function nativeCancelKey(o: NativeOrigin): string {
  return o.carrier === 'exchange'
    ? `exchange:${o.orderId}`
    : `plan:${o.planOrderId}`;
}

export async function runProtectionPlan<L extends ProtectionPlanLeg>(args: {
  target: 'plan' | 'platform';
  ops: readonly LegOp<L>[];
  removals: readonly ProtectionPlanRemoval[];
  io: ProtectionOps<L>;
}): Promise<ProtectionReceiptItem[]> {
  const { target, ops, removals, io } = args;
  const items = new Map<string, ProtectionReceiptItem>();
  let failed = false;
  const note = (item: ProtectionReceiptItem) => {
    items.set(item.ref, item);
    if (!item.ok) failed = true;
  };

  for (const op of ops) {
    if (op.op !== 'keep') continue;
    note({
      ref: op.leg.ref,
      action: 'kept',
      ok: true,
      carrier: op.origin.carrier,
      id:
        op.origin.carrier === 'exchange'
          ? op.origin.orderId
          : op.origin.carrier === 'plan'
            ? op.origin.planOrderId
            : op.origin.conditionalId,
    });
  }

  const places = ops.filter(
    (o): o is Extract<LegOp<L>, { op: 'place' }> => o.op === 'place',
  );
  const migrates = ops.filter(
    (o): o is Extract<LegOp<L>, { op: 'migrate' }> => o.op === 'migrate',
  );
  const regroups = ops.filter(
    (o): o is Extract<LegOp<L>, { op: 'regroup' }> => o.op === 'regroup',
  );
  const replaced = new Map<string, string>();
  if (target === 'platform') {
    if (places.length || migrates.length || regroups.length) {
      const res = await io.writePlatform({
        places: places.map((p) => p.leg),
        replacements: migrates.map((m) => m.leg),
        regroups,
      });
      for (const p of places) {
        const r = res.get(p.leg.ref) ?? { ok: false, error: 'not_written' };
        note({
          ref: p.leg.ref,
          action: 'placed',
          ok: r.ok,
          carrier: 'platform',
          ...(r.id ? { id: r.id } : {}),
          ...(r.error ? { error: r.error } : {}),
        });
      }
      for (const g of regroups) {
        const r = res.get(g.leg.ref) ?? { ok: false, error: 'not_written' };
        note({
          ref: g.leg.ref,
          action: g.changed ? 'amended' : 'kept',
          ok: r.ok,
          carrier: 'platform',
          id: g.origin.conditionalId,
          ...(r.error ? { error: r.error } : {}),
        });
      }
      for (const m of migrates) {
        const r = res.get(m.leg.ref);
        if (r?.ok && r.id) replaced.set(m.leg.ref, r.id);
        else {
          note({
            ref: m.leg.ref,
            action: 'migrated',
            ok: false,
            error: r?.error ?? 'not_written',
          });
        }
      }
    }
  } else {
    for (const [i, p] of places.entries()) {
      const r = await io.placeNative(p.leg, i);
      note({
        ref: p.leg.ref,
        action: 'placed',
        ok: r.ok,
        carrier: 'plan',
        ...(r.id ? { id: r.id } : {}),
        ...(r.error ? { error: r.error } : {}),
        ...(r.ackUnknown ? { ackUnknown: true } : {}),
      });
    }
  }

  const byOrder = new Map<
    string,
    { origin: NativeOrigin; legs: Extract<LegOp<L>, { op: 'migrate' }>[] }
  >();
  for (const m of migrates) {
    if (!replaced.has(m.leg.ref)) continue;
    const o = m.origin as NativeOrigin;
    const k = nativeCancelKey(o);
    const g = byOrder.get(k) ?? { origin: o, legs: [] };
    g.legs.push(m);
    byOrder.set(k, g);
  }
  for (const g of byOrder.values()) {
    const r = await io.cancelNative(
      g.origin,
      g.legs.map((l) => l.leg.side),
    );
    if (r.ok || r.error === 'order_gone') {
      for (const m of g.legs) {
        note({
          ref: m.leg.ref,
          action: 'migrated',
          ok: true,
          carrier: 'platform',
          id: replaced.get(m.leg.ref) as string,
        });
      }
      continue;
    }
    let stillLive: ReadonlySet<'tp' | 'sl'> | undefined = new Set(
      g.legs.map((l) => l.leg.side),
    );
    if (r.ackUnknown) {
      stillLive = io.nativeStillLive
        ? await io.nativeStillLive(
            g.origin,
            g.legs.map((l) => l.leg.side),
          )
        : undefined;
      if (stillLive && stillLive.size > 0) {
        const live = stillLive;
        const again = await io.cancelNative(
          g.origin,
          g.legs.flatMap((l) => (live.has(l.leg.side) ? [l.leg.side] : [])),
        );
        stillLive =
          again.ok || again.error === 'order_gone' ? new Set() : undefined;
      }
    }
    for (const m of g.legs) {
      const rid = replaced.get(m.leg.ref) as string;
      if (stillLive === undefined) {
        note({
          ref: m.leg.ref,
          action: 'migrated',
          ok: false,
          error: 'migrate_unknown',
          ackUnknown: true,
          carrier: 'platform',
          id: rid,
        });
        continue;
      }
      if (!stillLive.has(m.leg.side)) {
        note({
          ref: m.leg.ref,
          action: 'migrated',
          ok: true,
          carrier: 'platform',
          id: rid,
        });
        continue;
      }
      const back = await io.cancelPlatform(rid);
      note({
        ref: m.leg.ref,
        action: 'migrated',
        ok: false,
        error: back.ok ? 'migrate_failed' : 'migrate_failed_replacement_live',
        ...(back.ok ? {} : { id: rid }),
      });
    }
  }

  for (const op of ops) {
    if (op.op !== 'amend') continue;
    if (failed && amendShrinks(op)) {
      note({
        ref: op.leg.ref,
        action: 'amended',
        ok: false,
        carrier: op.origin.carrier,
        error: 'skipped_after_failure',
      });
      continue;
    }
    const r = await io.amendNative(op.leg, op.origin as NativeOrigin);
    note({
      ref: op.leg.ref,
      action: 'amended',
      ok: r.ok,
      carrier: op.origin.carrier,
      ...(r.error ? { error: r.error } : {}),
      ...(r.ackUnknown ? { ackUnknown: true } : {}),
    });
  }

  const nativeRemovals = new Map<
    string,
    { origin: NativeOrigin; refs: ProtectionPlanRemoval[] }
  >();
  for (const r of removals) {
    if (failed) {
      note({
        ref: r.ref,
        action: 'canceled',
        ok: false,
        error: 'skipped_after_failure',
      });
      continue;
    }
    if (r.origin.carrier === 'platform') {
      const res = await io.cancelPlatform(r.origin.conditionalId);
      note({
        ref: r.ref,
        action: 'canceled',
        ok: res.ok,
        carrier: 'platform',
        ...(res.error ? { error: res.error } : {}),
      });
      continue;
    }
    const o = r.origin as NativeOrigin;
    const k = nativeCancelKey(o);
    const g = nativeRemovals.get(k) ?? { origin: o, refs: [] };
    g.refs.push(r);
    nativeRemovals.set(k, g);
  }
  for (const g of nativeRemovals.values()) {
    const res = await io.cancelNative(
      g.origin,
      g.refs.map((r) => r.side),
    );
    const ok = res.ok || res.error === 'order_gone';
    for (const r of g.refs) {
      note({
        ref: r.ref,
        action: 'canceled',
        ok,
        carrier: r.origin.carrier,
        ...(!ok && res.error ? { error: res.error } : {}),
      });
    }
  }

  const order = [...ops.map((o) => o.leg.ref), ...removals.map((r) => r.ref)];
  return order.flatMap((ref) => {
    const it = items.get(ref);
    return it ? [it] : [];
  });
}

export function platformRemovalsWithoutWrite<
  L extends ProtectionPlanLeg,
>(args: {
  target: 'plan' | 'platform';
  ops: readonly LegOp<L>[];
  removals: readonly ProtectionPlanRemoval[];
  items: readonly ProtectionReceiptItem[];
}): string[] {
  const wrote =
    args.target === 'platform' &&
    args.ops.some(
      (o) => o.op === 'place' || o.op === 'migrate' || o.op === 'regroup',
    );
  if (wrote) return [];
  const done = new Set(
    args.items.filter((i) => i.ok && i.action === 'canceled').map((i) => i.ref),
  );
  return args.removals.flatMap((r) =>
    r.origin.carrier === 'platform' && done.has(r.ref)
      ? [r.origin.conditionalId]
      : [],
  );
}
