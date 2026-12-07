import type {
  ConditionalOrderView,
  OptionPanelPosition,
  OptionProtectionExistingOrigin,
  OptionProtectionLeg,
  OptionProtectionRemoval,
  OptionProtectionSetRequestInput,
  OptionProtectionTriggerSource,
} from '@hoko/schemas';
import {
  isBreakevenBackstop,
  isPremiumAxisSource,
  optionProtectionSetError,
  protectionBreakevenBlocker,
} from '@hoko/schemas';
import {
  armedLineOf,
  backstopFate,
  backstopPlanned,
} from './breakeven-backstop';
import {
  type BreakevenFloor,
  breakevenFloorOf,
  floorHeldAt,
  userPriceUnderFloor,
} from './breakeven-floor-hint';
import { decStr, parseOptionSymbol } from './option-format';
import type { PreviewItem, ProtectionPreview } from './perp-protection-set';
import {
  newRule,
  type PositionCtx,
  type PositionRuleDraft,
  pctFromTrigger,
  pnum,
  ruleComplete,
  triggerFromPct,
  triggerSideError,
} from './position-tpsl-rules';
import { optionSourceOfTrigger } from './trigger-source-labels';

const LEG_PREFIX = 'leg:';

export interface OptionExistingLeg {
  side: 'tp' | 'sl';
  origin: OptionProtectionExistingOrigin;
  seed: PositionRuleDraft;
  src: OptionProtectionTriggerSource;
  activationPrice?: string | undefined;
  triggerDirection?: 'risesTo' | 'fallsTo' | undefined;
  shownActivation?: string | undefined;
  effectiveTriggerPrice?: string | undefined;
  breakevenFloor?: BreakevenFloor | undefined;
  floorUserPrice?: string | undefined;
  groupId?: string | undefined;
  breakevenAfterTp?: boolean | undefined;
  refPrice?: number | undefined;
  sourceOrderId?: string | undefined;
  clamped?: boolean | undefined;
}

export type OptionReadOnlyReason =
  | 'pending'
  | 'triggered'
  | 'plan_pending'
  | 'source_open'
  | 'source_unknown'
  | 'qty_unknown'
  | 'shape_unsupported'
  | 'unreadable';

export interface OptionReadOnlyLeg {
  id: string;
  side: 'tp' | 'sl';
  view: ConditionalOrderView;
  reason: OptionReadOnlyReason;
}

export interface OptionProtectionSeed {
  drafts: PositionRuleDraft[];
  existing: Record<string, OptionExistingLeg>;
  readOnly: OptionReadOnlyLeg[];
  backstops: ConditionalOrderView[];
  breakeven: boolean;
  tpFilled: boolean;
}

export interface OptionSetCtx {
  entry: number;
  qty: number;
  isPut: boolean;
}

export function premiumCtx(c: OptionSetCtx): PositionCtx {
  return { entry: c.entry, lev: 1, qty: c.qty, long: true };
}

export function crossCtx(
  c: OptionSetCtx,
  ref: number | undefined,
): PositionCtx {
  return { entry: ref ?? 0, lev: 1, qty: c.qty, long: !c.isPut };
}

export function optionPositionLegs(
  views: readonly ConditionalOrderView[],
  p: Pick<OptionPanelPosition, 'accountId' | 'ref'>,
): ConditionalOrderView[] {
  return views.filter(
    (v) =>
      v.marketType === 'option' &&
      v.accountId === p.accountId &&
      v.exchange === p.ref.exchange &&
      v.symbol === p.ref.symbol &&
      (v.kind === 'tp' || v.kind === 'sl') &&
      (v.status === 'pending' ||
        v.status === 'active' ||
        v.status === 'triggered'),
  );
}

export function serverSourceOf(
  trigger: ConditionalOrderView['trigger'],
): OptionProtectionTriggerSource | undefined {
  const s = trigger?.source;
  if (s === 'perp' && trigger?.basis === 'mark') return 'perp_mark';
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

export function notAdoptableReason(
  v: ConditionalOrderView,
  openOrderIds: ReadonlySet<string> | undefined,
): OptionReadOnlyReason | undefined {
  if (v.status === 'pending') return 'pending';
  if (v.status !== 'active') return 'triggered';
  if (v.sourceOrderId === undefined && v.planRequestId !== undefined) {
    return 'plan_pending';
  }
  if (v.sourceOrderId !== undefined) {
    if (openOrderIds === undefined) return 'source_unknown';
    if (openOrderIds.has(v.sourceOrderId)) return 'source_open';
  }
  return undefined;
}

export function legQtyOf(v: ConditionalOrderView): number | undefined {
  const ratio = Number(v.quantity);
  const base =
    v.baseQty !== undefined ? Number(v.baseQty) : Number(v.sourceFilledQty);
  const q = (base * ratio) / 100;
  return base > 0 && ratio > 0 && Number.isFinite(q) ? q : undefined;
}

function cleanPx(v: string | undefined): string {
  if (v === undefined || v.trim() === '') return '';
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? decStr(n, 8) : v;
}

export function seedOptionProtection(args: {
  views: readonly ConditionalOrderView[];
  position: Pick<OptionPanelPosition, 'accountId' | 'ref'>;
  ctx: OptionSetCtx;
  openOrderIds: ReadonlySet<string> | undefined;
}): OptionProtectionSeed {
  const { ctx } = args;
  const drafts: PositionRuleDraft[] = [];
  const existing: Record<string, OptionExistingLeg> = {};
  const readOnly: OptionReadOnlyLeg[] = [];
  const backstops: ConditionalOrderView[] = [];
  let breakeven = false;
  for (const v of optionPositionLegs(args.views, args.position)) {
    const side = v.kind as 'tp' | 'sl';
    if (isBreakevenBackstop(v)) {
      backstops.push(v);
      continue;
    }
    const ro = (reason: OptionReadOnlyReason) =>
      readOnly.push({ id: v.id, side, view: v, reason });
    const blocked = notAdoptableReason(v, args.openOrderIds);
    if (blocked) {
      ro(blocked);
      continue;
    }
    const src = serverSourceOf(v.trigger);
    const display = optionSourceOfTrigger(v.trigger);
    if (
      src === undefined ||
      display === undefined ||
      v.revision === undefined
    ) {
      ro('unreadable');
      continue;
    }
    if (
      v.trailing?.callbackAbs !== undefined ||
      v.execution?.limitOffsetAbs !== undefined ||
      v.execution === undefined
    ) {
      ro('shape_unsupported');
      continue;
    }
    const qty = legQtyOf(v);
    if (qty === undefined) {
      ro('qty_unknown');
      continue;
    }
    const clamped = qty > ctx.qty;
    const current = decStr(qty, 8);
    const sized = decStr(Math.min(qty, ctx.qty), 8);
    const refPrice = isPremiumAxisSource(src)
      ? undefined
      : pnum(v.trigger?.refPrice) > 0
        ? pnum(v.trigger?.refPrice)
        : undefined;
    const legCtx = isPremiumAxisSource(src)
      ? premiumCtx(ctx)
      : crossCtx(ctx, refPrice);
    const id = `${LEG_PREFIX}${v.id}`;
    let seed: PositionRuleDraft;
    if (v.trailing) {
      const act = cleanPx(v.trailing.activationPrice);
      seed = newRule(side, 'trailing', {
        id,
        src: display,
        basis: 'change',
        pct: legCtx.entry > 0 ? pctFromTrigger(legCtx, 'roi', act) : '',
        cb: v.trailing.callbackPct ?? '',
        qty: current,
        exec: 'market',
        open: false,
      });
    } else {
      const trigger = cleanPx(v.trigger?.price);
      seed = newRule(side, 'fixed', {
        id,
        src: display,
        basis: 'change',
        trigger,
        pct: legCtx.entry > 0 ? pctFromTrigger(legCtx, 'change', trigger) : '',
        qty: current,
        exec: v.execution.type,
        limit: v.execution.limitOffsetPct ?? '',
        open: false,
      });
    }
    drafts.push({ ...seed, qty: sized });
    const floor = breakevenFloorOf(v);
    const floorUser = userPriceUnderFloor(v);
    existing[id] = {
      side,
      origin: {
        type: 'existing',
        carrier: 'platform',
        conditionalId: v.id,
        seen: { revision: v.revision },
      },
      seed,
      src,
      ...(v.trailing && side === 'tp'
        ? { activationPrice: v.trailing.activationPrice }
        : {}),
      ...(v.trigger?.direction
        ? { triggerDirection: v.trigger.direction }
        : {}),
      ...(v.trailing
        ? { shownActivation: cleanPx(v.trailing.activationPrice) }
        : {}),
      ...(v.effectiveTriggerPrice
        ? { effectiveTriggerPrice: v.effectiveTriggerPrice }
        : {}),
      ...(floor ? { breakevenFloor: floor } : {}),
      ...(floor && floorUser ? { floorUserPrice: floorUser } : {}),
      ...(refPrice !== undefined ? { refPrice } : {}),
      ...(v.sourceOrderId ? { sourceOrderId: v.sourceOrderId } : {}),
      ...(clamped ? { clamped: true } : {}),
      ...(v.breakevenAfterTp ? { breakevenAfterTp: true } : {}),
      ...(v.groupId ? { groupId: v.groupId } : {}),
    };
    if (side === 'sl' && v.breakevenAfterTp === true) breakeven = true;
  }
  if (
    !breakeven &&
    !drafts.some((d) => d.side === 'sl') &&
    !readOnly.some((r) => r.side === 'sl') &&
    backstops.some((b) => b.backstopRetired !== true)
  ) {
    breakeven = true;
  }
  const tpFilled = [
    ...Object.keys(existing).flatMap((k) => {
      const id = existing[k]?.origin.conditionalId;
      return id ? [id] : [];
    }),
    ...readOnly.map((r) => r.id),
    ...backstops.map((b) => b.id),
  ].some(
    (id) => args.views.find((v) => v.id === id)?.breakevenTpFilled === true,
  );
  return { drafts, existing, readOnly, backstops, breakeven, tpFilled };
}

export function templateBoundOrders(
  p: Pick<OptionPanelPosition, 'coverage'>,
  existing: Readonly<Record<string, OptionExistingLeg>>,
): string[] {
  const sources = new Set(
    Object.values(existing).flatMap((e) =>
      e.sourceOrderId ? [e.sourceOrderId] : [],
    ),
  );
  return (p.coverage?.orders ?? [])
    .filter(
      (o) =>
        sources.has(o.localOrderId) &&
        o.tpsl?.templateId !== undefined &&
        o.tpsl.templateAdhoc !== true &&
        o.tpsl.custom !== true,
    )
    .map((o) => o.localOrderId);
}

export function withLegsRemoved(
  s: {
    drafts: readonly PositionRuleDraft[];
    existing: Readonly<Record<string, OptionExistingLeg>>;
  },
  conditionalIds: readonly string[],
): { drafts: PositionRuleDraft[]; removed: string[] } {
  const gone = new Set(
    conditionalIds
      .map((id) => `${LEG_PREFIX}${id}`)
      .filter((ref) => s.existing[ref] !== undefined),
  );
  return {
    drafts: s.drafts.filter((d) => !gone.has(d.id)),
    removed: [...gone],
  };
}

export function requestSourceOf(
  rule: PositionRuleDraft,
  existing: Readonly<Record<string, OptionExistingLeg>>,
  drafts: readonly PositionRuleDraft[],
): OptionProtectionTriggerSource {
  const ex = existing[rule.id];
  if (ex) return ex.src;
  const src = rule.src as OptionProtectionTriggerSource;
  if (src === 'underlying') {
    const spotSide = drafts.some(
      (d) => d.side === rule.side && existing[d.id]?.src === 'spot',
    );
    if (spotSide) return 'spot';
  }
  return src;
}

function qtyOf(rule: PositionRuleDraft): string {
  const q = pnum(rule.qty);
  return q > 0 ? decStr(q, 8) : '';
}

function offsetOf(rule: PositionRuleDraft): string | undefined {
  const n = Math.abs(pnum(rule.limit));
  return n > 0 ? decStr(n, 8) : undefined;
}

export function optionLegOfDraft(
  rule: PositionRuleDraft,
  args: {
    existing: Readonly<Record<string, OptionExistingLeg>>;
    drafts: readonly PositionRuleDraft[];
    ctxOf: (r: PositionRuleDraft) => PositionCtx;
    priceDp: number;
  },
): OptionProtectionLeg {
  const ex = args.existing[rule.id];
  const src = requestSourceOf(rule, args.existing, args.drafts);
  let trigger: string | undefined;
  if (rule.kind === 'fixed') trigger = rule.trigger;
  else if (rule.side === 'tp') {
    trigger =
      ex?.activationPrice ??
      triggerFromPct(args.ctxOf(rule), 'roi', rule.pct, args.priceDp);
  }
  const offset = rule.kind === 'fixed' ? offsetOf(rule) : undefined;
  return {
    ref: rule.id,
    side: rule.side,
    kind: rule.kind,
    ...(trigger ? { trigger } : {}),
    ...(rule.kind === 'trailing'
      ? { callback: { type: 'pct' as const, value: rule.cb } }
      : {}),
    qty: qtyOf(rule),
    exec:
      rule.kind === 'fixed' && rule.exec === 'limit'
        ? { type: 'limit', ...(offset ? { offsetPct: offset } : {}) }
        : { type: 'market' },
    src,
    origin: ex?.origin ?? { type: 'new' },
  };
}

export function optionProtectionRequest(args: {
  p: Pick<OptionPanelPosition, 'accountId' | 'ref'>;
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, OptionExistingLeg>>;
  removed: readonly string[];
  breakeven: boolean;
  idempotencyKey: string;
  ctxOf: (r: PositionRuleDraft) => PositionCtx;
  priceDp: number;
}): OptionProtectionSetRequestInput & { accountId: string } {
  const { p } = args;
  return {
    exchange: p.ref.exchange,
    accountId: p.accountId,
    symbol: p.ref.symbol,
    legs: args.drafts.map((d) => optionLegOfDraft(d, args)),
    remove: args.removed.flatMap((id): OptionProtectionRemoval[] => {
      const ex = args.existing[id];
      if (!ex) return [];
      return [{ ref: id, side: ex.side, origin: ex.origin }];
    }),
    breakeven: args.breakeven,
    idempotencyKey: args.idempotencyKey,
  };
}

const sameNum = (a: string | undefined, b: string | undefined) => {
  const x = pnum(a);
  const y = pnum(b);
  if (Number.isNaN(x) || Number.isNaN(y))
    return Number.isNaN(x) === Number.isNaN(y);
  return Math.abs(x - y) <= Math.max(1e-12, Math.abs(y) * 1e-9);
};

export function optionDraftChanged(
  seed: PositionRuleDraft,
  rule: PositionRuleDraft,
): boolean {
  if (rule.src !== seed.src) return true;
  if (!sameNum(rule.qty, seed.qty)) return true;
  if (rule.kind === 'trailing') return !sameNum(rule.cb, seed.cb);
  if (rule.exec !== seed.exec) return true;
  if (rule.exec === 'limit' && !sameNum(rule.limit || '0', seed.limit || '0')) {
    return true;
  }
  return !sameNum(rule.trigger, seed.trigger);
}

export function optionPreviewChanges(args: {
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, OptionExistingLeg>>;
  removed: readonly string[];
  breakeven: boolean;
  backstops: readonly ConditionalOrderView[];
  positionQty: number;
  tpFilled?: boolean;
}): ProtectionPreview {
  const live = args.backstops.filter((b) => b.backstopRetired !== true);
  const pct = (d: PositionRuleDraft) =>
    args.positionQty > 0
      ? ((Number(qtyOf(d)) || 0) / args.positionQty) * 100
      : 0;
  const backstop = backstopFate({
    backstops: live,
    armedAt: armedLineOf(live),
    breakeven: args.breakeven,
    tpFilled: args.tpFilled ?? false,
    hasTakeProfit: args.drafts.some((d) => d.side === 'tp' && pct(d) > 0),
    stopPcts: args.drafts.filter((d) => d.side === 'sl').map(pct),
    writesLegs: args.drafts.length > 0,
    stopRemoved: args.removed.some((id) => {
      const ex = args.existing[id];
      return (
        ex?.side === 'sl' &&
        ex.groupId !== undefined &&
        live.some((b) => b.groupId === ex.groupId)
      );
    }),
  });
  const out: ProtectionPreview = {
    target: 'platform',
    kept: [],
    amended: [],
    canceled: [],
    placed: [],
    migrated: [],
    ...(backstop ? { backstop } : {}),
  };
  const itemOf = (d: PositionRuleDraft): PreviewItem => ({
    id: d.id,
    side: d.side,
    kind: d.kind,
    price: d.kind === 'fixed' ? d.trigger : d.cb,
  });
  for (const d of args.drafts) {
    const ex = args.existing[d.id];
    const breakevenFlip =
      ex !== undefined &&
      ex.side === 'sl' &&
      (ex.breakevenAfterTp === true) !== args.breakeven;
    if (!ex) out.placed.push({ ...itemOf(d), to: 'platform' });
    else if (optionDraftChanged(ex.seed, d) || breakevenFlip) {
      const held =
        d.kind === 'fixed'
          ? floorHeldAt(ex.breakevenFloor, d.trigger)
          : undefined;
      out.amended.push({
        ...itemOf(d),
        from: 'platform',
        ...(held ? { effective: held } : {}),
        ...(breakevenFlip ? { breakevenTo: args.breakeven } : {}),
      });
    } else out.kept.push({ ...itemOf(d), from: 'platform' });
  }
  for (const id of args.removed) {
    const ex = args.existing[id];
    if (ex) out.canceled.push({ ...itemOf(ex.seed), from: 'platform' });
  }
  return out;
}

export function optionSetProblem(args: {
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, OptionExistingLeg>>;
  breakeven: boolean;
  positionQty: number;
  tpFilled?: boolean;
  ctxOf: (r: PositionRuleDraft) => PositionCtx;
  refPriceOf: (r: PositionRuleDraft) => number | undefined;
}): string | undefined {
  const isTouched = (d: PositionRuleDraft) => {
    const ex = args.existing[d.id];
    return !ex || optionDraftChanged(ex.seed, d);
  };
  const touched = args.drafts.filter(isTouched);
  const complete = (d: PositionRuleDraft) =>
    ruleComplete(
      d.kind === 'trailing' && (d.side === 'sl' || args.existing[d.id])
        ? { ...d, pct: '0' }
        : d,
      'offsetPct',
    );
  if (!touched.every(complete)) return 'incomplete';
  if (
    touched.some((d) =>
      Boolean(triggerSideError(args.ctxOf(d), d, args.refPriceOf(d))),
    )
  ) {
    return 'wrong_side';
  }
  if (
    touched.some(
      (d) =>
        d.kind === 'trailing' &&
        d.side === 'tp' &&
        !args.existing[d.id] &&
        !(args.ctxOf(d).entry > 0),
    )
  ) {
    return 'reference_unavailable';
  }
  return optionProtectionSetError(
    {
      legs: args.drafts.map((d) => ({
        side: d.side,
        kind: d.kind,
        qty: qtyOf(d) || '0',
        src: requestSourceOf(d, args.existing, args.drafts),
        exec: { type: d.kind === 'fixed' ? d.exec : 'market' },
        touched: isTouched(d),
      })),
      breakeven: args.breakeven,
    },
    args.positionQty,
    { tpFilled: args.tpFilled ?? false },
  );
}

export function optionBreakevenBlocker(
  drafts: readonly PositionRuleDraft[],
  positionQty: number,
  tpFilled = false,
):
  | 'no_take_profit'
  | 'tp_closes_all'
  | 'breakeven_requires_premium'
  | undefined {
  const blocker = protectionBreakevenBlocker(
    drafts.map((d) => ({ side: d.side, qty: qtyOf(d) || '0' })),
    String(positionQty),
    { tpFilled },
  );
  if (blocker) return blocker;
  if (drafts.some((d) => d.side === 'sl' && !isPremiumAxisSource(d.src))) {
    return 'breakeven_requires_premium';
  }
  return undefined;
}

export function optionBackstopPlanned(
  drafts: readonly PositionRuleDraft[],
  positionQty: number,
  breakeven: boolean,
): boolean {
  if (!(positionQty > 0)) return false;
  const qty = (d: PositionRuleDraft) => Number(qtyOf(d)) || 0;
  return backstopPlanned({
    breakeven,
    hasTakeProfit: drafts.some((d) => d.side === 'tp' && qty(d) > 0),
    stopCoverPct:
      (drafts.filter((d) => d.side === 'sl').reduce((n, d) => n + qty(d), 0) /
        positionQty) *
      100,
  });
}

export function optionSetCtxOf(
  p: Pick<OptionPanelPosition, 'entryPrice' | 'quantity' | 'ref'>,
): OptionSetCtx {
  return {
    entry: Number(p.entryPrice) || 0,
    qty: Number(p.quantity) || 0,
    isPut: parseOptionSymbol(p.ref.symbol).isPut,
  };
}

export function optionTakesOverOrderLegs(st: {
  drafts: readonly PositionRuleDraft[];
  existing: Readonly<Record<string, OptionExistingLeg>>;
}): boolean {
  return st.drafts.some((d) => st.existing[d.id]?.sourceOrderId !== undefined);
}
