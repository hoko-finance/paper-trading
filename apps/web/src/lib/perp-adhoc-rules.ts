import type {
  BreakevenBlocker,
  LadderBlocker,
  PerpFixedRule,
  PerpRulesLowerReason,
  PerpRuleTriggerSources,
  PerpTpslRule,
  PerpTrailingRule,
  PerpTriggerPriceType,
} from '@hoko/schemas';
import {
  formatDecimal,
  PERP_RULES_DEFAULT_TRIGGER_SOURCE,
  perpRulesBreakevenBlocker,
  perpRulesLadderBlocker,
  perpRulesShape,
} from '@hoko/schemas';
import { backstopPlanned } from './breakeven-backstop';
import {
  basisQty,
  callbackValid,
  newRule,
  type PositionCtx,
  type PositionRuleDraft,
  pctFromTrigger,
  perpRuleSource,
  pnum,
  type RuleKind,
  type RuleSide,
  type RuleSource,
  roundTo,
  ruleComplete,
  ruleQty,
  triggerFromPct,
} from './position-tpsl-rules';

const PCT_DP = 4;

export type AdhocRulesError =
  | 'no_anchor'
  | 'incomplete'
  | 'wrong_side'
  | 'mixed_sources'
  | 'bad_ratio'
  | 'sl_too_far'
  | 'bad_offset'
  | 'breakeven_no_take_profit'
  | 'breakeven_tp_closes_all'
  | 'breakeven_ladder_tp_not_fixed'
  | 'breakeven_ladder_too_few_rungs'
  | PerpRulesLowerReason;

export type AdhocRulesResult =
  | {
      ok: true;
      rules: PerpTpslRule[];
      triggerPriceType: PerpTriggerPriceType;
      tpTriggerPriceType?: PerpTriggerPriceType;
      slTriggerPriceType?: PerpTriggerPriceType;
    }
  | { ok: false; reason: AdhocRulesError };

const pctStr = (n: number) => formatDecimal(roundTo(n, PCT_DP), PCT_DP);

function ratioOf(ctx: PositionCtx, r: PositionRuleDraft): number {
  if (r.qtyPct === true) return pnum(r.qty);
  const coins = ruleQty(ctx, r);
  return ctx.qty > 0 ? (coins / ctx.qty) * 100 : Number.NaN;
}

export type AdhocSourceGroup = 'tp' | 'sl' | 'trailing';
export const adhocSourceGroup = (
  r: Pick<PositionRuleDraft, 'side' | 'kind'>,
): AdhocSourceGroup => (r.kind === 'trailing' ? 'trailing' : r.side);

export function adhocNewRuleInit(
  drafts: readonly PositionRuleDraft[],
): (side: RuleSide, kind: RuleKind) => Partial<PositionRuleDraft> {
  return (side, kind) => {
    const group = adhocSourceGroup({ side, kind });
    const src = drafts.find((d) => adhocSourceGroup(d) === group)?.src;
    return { ...(src ? { src } : {}), qtyPct: true, qty: '100' };
  };
}

export type AdhocBreakevenBlocker =
  | 'breakeven_no_take_profit'
  | 'breakeven_tp_closes_all';
const ADHOC_BREAKEVEN_REASON = {
  no_take_profit: 'breakeven_no_take_profit',
  tp_closes_all: 'breakeven_tp_closes_all',
} as const satisfies Record<BreakevenBlocker, AdhocBreakevenBlocker>;

export function adhocBreakevenBlocker(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
): AdhocBreakevenBlocker | undefined {
  const blocker = perpRulesBreakevenBlocker(ruleRatios(drafts, ctx));
  return blocker ? ADHOC_BREAKEVEN_REASON[blocker] : undefined;
}

function ruleRatios(drafts: readonly PositionRuleDraft[], ctx: PositionCtx) {
  return drafts.map((d) => {
    const ratio = ratioOf(ctx, d);
    return {
      kind: d.kind,
      side: d.side,
      ratio: Number.isFinite(ratio) ? String(ratio) : '',
    };
  });
}

export type AdhocLadderBlocker =
  | 'breakeven_ladder_tp_not_fixed'
  | 'breakeven_ladder_too_few_rungs';
const ADHOC_LADDER_REASON = {
  ladder_tp_not_fixed: 'breakeven_ladder_tp_not_fixed',
  ladder_too_few_rungs: 'breakeven_ladder_too_few_rungs',
} as const satisfies Record<LadderBlocker, AdhocLadderBlocker>;

export function adhocLadderBlocker(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
): AdhocLadderBlocker | undefined {
  const blocker = perpRulesLadderBlocker(ruleRatios(drafts, ctx));
  return blocker ? ADHOC_LADDER_REASON[blocker] : undefined;
}

export function adhocBackstopPlanned(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
  breakeven: boolean,
): boolean {
  const ratio = (d: PositionRuleDraft) => {
    const r = ratioOf(ctx, d);
    return Number.isFinite(r) ? r : 0;
  };
  return backstopPlanned({
    breakeven,
    hasTakeProfit: drafts.some((d) => d.side === 'tp' && ratio(d) > 0),
    stopCoverPct: drafts
      .filter((d) => d.side === 'sl')
      .reduce((n, d) => n + ratio(d), 0),
  });
}

export type AdhocCardRule = PerpFixedRule | PerpTrailingRule;

export interface AdhocSeed {
  draft: PositionRuleDraft;
  rule: AdhocCardRule;
}
export type AdhocSeeds = Readonly<Record<string, AdhocSeed>>;

export function sameAdhocTrigger(
  a: PositionRuleDraft,
  b: PositionRuleDraft,
): boolean {
  if (a.side !== b.side || a.kind !== b.kind) return false;
  if (a.kind === 'trailing')
    return (
      a.pct === b.pct &&
      a.cb === b.cb &&
      (a.cbAbs === true) === (b.cbAbs === true)
    );
  return (
    a.trigger === b.trigger &&
    a.exec === b.exec &&
    (a.exec !== 'limit' || a.limit === b.limit)
  );
}

export function sameAdhocDraft(
  a: PositionRuleDraft,
  b: PositionRuleDraft,
): boolean {
  return (
    sameAdhocTrigger(a, b) &&
    a.qty === b.qty &&
    (a.qtyPct === true) === (b.qtyPct === true)
  );
}

function changePctOf(
  basis: PerpFixedRule['basis'],
  value: number,
  ctx: PositionCtx,
  qty: number,
): number {
  if (basis === 'change') return value;
  if (basis === 'roi') return value / ctx.lev;
  return qty > 0 && ctx.entry > 0
    ? (value / (ctx.entry * qty)) * 100
    : Number.NaN;
}

export function adhocRuleToDraft(
  rule: AdhocCardRule,
  src: RuleSource,
  ctx: PositionCtx,
  priceDp: number,
  meta?: PositionRuleDraft,
): PositionRuleDraft {
  const ratio = Number(rule.ratio);
  const qtyPct = !(meta?.qtyPct === false && ctx.qty > 0);
  const qty = qtyPct
    ? formatDecimal(ratio, PCT_DP)
    : formatDecimal(roundTo((ratio * ctx.qty) / 100, 8), 8);
  const base = newRule(rule.side, rule.kind, {
    ...(meta ? { id: meta.id } : {}),
    src,
    qty,
    qtyPct,
    open: false,
  });
  const ruleCoins = (ctx.qty * ratio) / 100;
  if (rule.kind === 'trailing') {
    const act = changePctOf(rule.actBasis, Number(rule.act), ctx, ruleCoins);
    return {
      ...base,
      basis: 'roi',
      pct: Number.isFinite(act) ? String(roundTo(act * ctx.lev, 2)) : '',
      cb: rule.cb,
      cbAbs: rule.cbMode === 'spread',
    };
  }
  const change = changePctOf(rule.basis, Number(rule.value), ctx, ruleCoins);
  const signed = rule.side === 'tp' ? change : -change;
  const trigger = Number.isFinite(signed)
    ? triggerFromPct(ctx, 'change', String(signed), priceDp)
    : '';
  const basis = meta?.basis ?? 'change';
  const draft: PositionRuleDraft = {
    ...base,
    basis,
    trigger,
    exec: rule.exec,
    limit: rule.offsetPct ?? '',
  };
  return {
    ...draft,
    pct: pctFromTrigger(ctx, basis, trigger, basisQty(ctx, draft)),
  };
}

export function adhocRulesToDrafts(
  rules: readonly PerpTpslRule[],
  sources: PerpRuleTriggerSources,
  ctx: PositionCtx,
  priceDp: number,
  metas?: readonly PositionRuleDraft[],
): { drafts: PositionRuleDraft[]; seeds: AdhocSeeds } {
  const cards = rules.filter((r): r is AdhocCardRule => r.kind !== 'breakeven');
  const aligned = metas?.length === cards.length ? metas : undefined;
  const drafts: PositionRuleDraft[] = [];
  const seeds: Record<string, AdhocSeed> = {};
  cards.forEach((rule, i) => {
    const src =
      rule.kind === 'trailing' ? sources.strategy : sources[rule.side];
    const draft = adhocRuleToDraft(rule, src, ctx, priceDp, aligned?.[i]);
    drafts.push(draft);
    seeds[draft.id] = { draft, rule };
  });
  return { drafts, seeds };
}

export function rebaseAdhocDrafts(
  drafts: readonly PositionRuleDraft[],
  seeds: AdhocSeeds,
  from: PositionCtx,
  to: PositionCtx,
  priceDp: number,
): { drafts: PositionRuleDraft[]; seeds: AdhocSeeds } {
  const nextSeeds: Record<string, AdhocSeed> = {};
  const next = drafts.map((r) => {
    const seed = seeds[r.id];
    if (seed && sameAdhocTrigger(r, seed.draft)) {
      const draft = adhocRuleToDraft(seed.rule, r.src, to, priceDp, r);
      nextSeeds[r.id] = { draft, rule: seed.rule };
      return sameAdhocDraft(r, seed.draft)
        ? { ...draft, open: r.open }
        : { ...draft, open: r.open, qty: r.qty, qtyPct: r.qtyPct };
    }
    if (seed)
      nextSeeds[r.id] = {
        draft: adhocRuleToDraft(seed.rule, r.src, to, priceDp, seed.draft),
        rule: seed.rule,
      };
    if (r.kind === 'trailing') {
      const act = pnum(r.pct);
      return Number.isFinite(act) && from.lev > 0
        ? { ...r, pct: String(roundTo((act / from.lev) * to.lev, 2)) }
        : r;
    }
    const trig = pnum(r.trigger);
    if (!(trig > 0) || !(from.entry > 0) || !(to.entry > 0)) return r;
    const favorable = ((from.long ? 1 : -1) * (trig - from.entry)) / from.entry;
    const trigger = triggerFromPct(
      to,
      'change',
      String(favorable * 100),
      priceDp,
    );
    return {
      ...r,
      trigger,
      pct: pctFromTrigger(to, r.basis, trigger, basisQty(to, r)),
    };
  });
  return { drafts: next, seeds: nextSeeds };
}

export function draftsToAdhocRules(
  drafts: readonly PositionRuleDraft[],
  ctx: PositionCtx,
  breakeven = false,
  seeds?: AdhocSeeds,
  ladder = false,
): AdhocRulesResult {
  if (!(ctx.entry > 0) || !(ctx.lev > 0))
    return { ok: false, reason: 'no_anchor' };
  if (drafts.length === 0) return { ok: false, reason: 'incomplete' };
  const groups = new Map<AdhocSourceGroup, Set<PerpTriggerPriceType>>();
  for (const r of drafts) {
    const g = adhocSourceGroup(r);
    const set = groups.get(g) ?? new Set();
    set.add(perpRuleSource(r.src));
    groups.set(g, set);
  }
  if ([...groups.values()].some((set) => set.size > 1))
    return { ok: false, reason: 'mixed_sources' };
  const groupSrc = (g: AdhocSourceGroup) => [...(groups.get(g) ?? [])][0];
  const dir = ctx.long ? 1 : -1;
  const rules: PerpTpslRule[] = [];
  for (const r of drafts) {
    const seed = seeds?.[r.id];
    if (seed && sameAdhocDraft(r, seed.draft)) {
      rules.push(seed.rule);
      continue;
    }
    const fromEntry = r.kind === 'trailing' && r.side === 'sl';
    if (
      fromEntry
        ? !(pnum(r.qty) > 0) || !callbackValid(r)
        : !ruleComplete(r, 'offsetPct')
    )
      return { ok: false, reason: 'incomplete' };
    const ratio = ratioOf(ctx, r);
    if (!(ratio > 0) || ratio > 100 + 1e-6)
      return { ok: false, reason: 'bad_ratio' };
    const ratioS = pctStr(Math.min(100, ratio));
    if (seed && sameAdhocTrigger(r, seed.draft)) {
      rules.push({ ...seed.rule, ratio: ratioS });
      continue;
    }
    if (r.kind === 'trailing') {
      const act = pnum(r.pct) / ctx.lev;
      if (!fromEntry && !(act > 0)) return { ok: false, reason: 'wrong_side' };
      if (r.cbAbs === true)
        return { ok: false, reason: 'spread_callback_unsupported' };
      rules.push({
        kind: 'trailing',
        side: r.side,
        actBasis: 'change',
        ...(fromEntry ? {} : { act: pctStr(act) }),
        cbMode: 'ratio',
        cb: r.cb,
        ratio: ratioS,
      });
      continue;
    }
    const favorable = (dir * (pnum(r.trigger) - ctx.entry)) / ctx.entry;
    const value = (r.side === 'tp' ? favorable : -favorable) * 100;
    if (!(value > 0)) return { ok: false, reason: 'wrong_side' };
    if (r.side === 'sl' && value >= 100)
      return { ok: false, reason: 'sl_too_far' };
    const offset = pnum(r.limit);
    if (
      r.exec === 'limit' &&
      Number.isFinite(offset) &&
      !(offset >= 0 && offset < 100)
    )
      return { ok: false, reason: 'bad_offset' };
    rules.push({
      kind: 'fixed',
      side: r.side,
      basis: 'change',
      value: pctStr(value),
      ratio: ratioS,
      exec: r.exec,
      ...(r.exec === 'limit' && Number.isFinite(offset)
        ? { offsetPct: pctStr(offset) }
        : {}),
    });
  }
  if (breakeven) {
    const blocker = adhocBreakevenBlocker(drafts, ctx);
    if (blocker) return { ok: false, reason: blocker };
    if (ladder) {
      const l = adhocLadderBlocker(drafts, ctx);
      if (l) return { ok: false, reason: l };
      rules.push({ kind: 'breakeven', side: 'sl', mode: 'ladder' });
    } else rules.push({ kind: 'breakeven', side: 'sl' });
  }
  const triggerPriceType =
    groupSrc('trailing') ?? PERP_RULES_DEFAULT_TRIGGER_SOURCE;
  const tp = groupSrc('tp');
  const sl = groupSrc('sl');
  const shaped = perpRulesShape(rules);
  if (!shaped.ok) return shaped;
  return {
    ok: true,
    rules,
    triggerPriceType,
    ...(tp ? { tpTriggerPriceType: tp } : {}),
    ...(sl ? { slTriggerPriceType: sl } : {}),
  };
}
