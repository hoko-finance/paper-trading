import {
  absDistanceWithinBound,
  type ConditionalExecution,
  formatDecimal,
  isValidCallbackPct,
  limitOnFillSide,
  limitPriceFromOffsetPct,
  PERP_NEW_RULE_DEFAULTS,
} from '@hoko/schemas';
import { t } from '../i18n';

export type RuleSide = 'tp' | 'sl';
export type RuleKind = 'fixed' | 'trailing';
export type RuleBasis = 'roi' | 'change' | 'pnl';
export type PerpRuleSource = 'last' | 'mark' | 'index';
export type OptionRuleSource =
  | 'premium'
  | 'premium_last'
  | 'underlying'
  | 'perp'
  | 'perp_mark';
export type RuleSource = PerpRuleSource | OptionRuleSource;
export function sourceOptions(
  sources: readonly RuleSource[],
  current: RuleSource,
): readonly RuleSource[] {
  return sources.includes(current) ? sources : [...sources, current];
}
export function perpRuleSource(src: RuleSource): PerpRuleSource {
  if (src === 'last' || src === 'mark' || src === 'index') return src;
  throw new Error(`option trigger source on a perp leg: ${src}`);
}
export type RuleExec = 'market' | 'limit';

export type RuleScale = 'absolute' | 'relative';

export interface PositionRuleDraft {
  id: string;
  side: RuleSide;
  kind: RuleKind;
  basis: RuleBasis;
  src: RuleSource;
  trigger: string;
  byPrice?: boolean;
  pct: string;
  qty: string;
  qtyPct?: boolean;
  hardStopPct?: string;
  cb: string;
  cbAbs?: boolean;
  exec: RuleExec;
  limit: string;
  limitAbs?: boolean;
  limitLink?: number | undefined;
  open: boolean;
}

export interface PositionCtx {
  entry: number;
  lev: number;
  qty: number;
  long: boolean;
}

export const PRICE_RE = /^\d*(\.\d{0,8})?$/;
export const SIGNED_RE = /^-?\d*(\.\d{0,8})?$/;

export function priceRe(dp: number): RegExp {
  return new RegExp(`^\\d*(\\.\\d{0,${dp > 0 ? dp : 8}})?$`);
}

export function pnum(v: string | undefined): number {
  if (v === undefined || v.trim() === '') return Number.NaN;
  const n = Number(v);
  return Number.isFinite(n) ? n : Number.NaN;
}

const dirOf = (ctx: PositionCtx): 1 | -1 => (ctx.long ? 1 : -1);

export function roundTo(n: number, dp: number): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

export function basisQty(
  ctx: PositionCtx,
  rule: { qty?: string | undefined; qtyPct?: boolean | undefined },
): number {
  const q = ruleQty(ctx, rule);
  return q > 0 ? q : ctx.qty;
}

export function ruleQty(
  ctx: PositionCtx,
  rule: { qty?: string | undefined; qtyPct?: boolean | undefined },
): number {
  const q = pnum(rule.qty);
  if (!Number.isFinite(q)) return Number.NaN;
  return rule.qtyPct === true ? (ctx.qty * q) / 100 : q;
}

export function switchQtyMode(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'qty'> & { qtyPct?: boolean | undefined },
  qtyPct: boolean,
): { qtyPct: boolean; qty: string } {
  const held = ruleQty(ctx, rule);
  if (!Number.isFinite(held) || !(ctx.qty > 0)) {
    return { qtyPct, qty: rule.qty };
  }
  return {
    qtyPct,
    qty: qtyPct
      ? formatDecimal(roundTo((held / ctx.qty) * 100, 2), 2)
      : formatDecimal(roundTo(held, 8), 8),
  };
}

export function pctFromTrigger(
  ctx: PositionCtx,
  basis: RuleBasis,
  trigger: string,
  qty: number = ctx.qty,
): string {
  const n = pnum(trigger);
  if (!Number.isFinite(n) || !(ctx.entry > 0)) return '';
  const dir = dirOf(ctx);
  const d = (dir * (n - ctx.entry)) / ctx.entry;
  const val =
    basis === 'roi'
      ? d * ctx.lev * 100
      : basis === 'change'
        ? d * 100
        : dir * (n - ctx.entry) * qty;
  return formatDecimal(roundTo(val, 2), 2);
}

export function triggerFromPct(
  ctx: PositionCtx,
  basis: RuleBasis,
  pct: string,
  priceDp: number,
  qty: number = ctx.qty,
): string {
  const n = pnum(pct);
  if (!Number.isFinite(n) || !(ctx.entry > 0)) return '';
  const dir = dirOf(ctx);
  const price =
    basis === 'roi'
      ? ctx.entry * (1 + (dir * n) / (100 * ctx.lev))
      : basis === 'change'
        ? ctx.entry * (1 + (dir * n) / 100)
        : qty > 0
          ? ctx.entry + (dir * n) / qty
          : Number.NaN;
  if (!Number.isFinite(price) || price <= 0) return '';
  return formatDecimal(roundTo(price, priceDp), priceDp || 8);
}

export function hardStopPriceOf(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'kind' | 'hardStopPct'>,
  priceDp: number,
): string {
  if (rule.kind !== 'trailing' || !rule.hardStopPct) return '';
  return triggerFromPct(ctx, 'roi', rule.hardStopPct, priceDp);
}

export function hardStopCrossed(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'kind' | 'hardStopPct'>,
  refPrice: number | undefined,
): boolean {
  if (refPrice === undefined || !(refPrice > 0)) return false;
  const px = pnum(hardStopPriceOf(ctx, rule, 8));
  if (!Number.isFinite(px)) return false;
  return ctx.long ? px >= refPrice : px <= refPrice;
}

export function ruleRefPrice(
  rule: Pick<PositionRuleDraft, 'kind' | 'src'>,
  mark: number | undefined,
): number | undefined {
  if (mark === undefined || !(mark > 0)) return undefined;
  if (rule.kind === 'trailing' && rule.src !== 'mark') return undefined;
  return mark;
}

export function reBasis(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'trigger'> & { qty?: string | undefined },
  basis: RuleBasis,
): { basis: RuleBasis; pct: string } {
  return {
    basis,
    pct: pctFromTrigger(ctx, basis, rule.trigger, basisQty(ctx, rule)),
  };
}

export function priceKey(ctx: PositionCtx, rule: PositionRuleDraft): number {
  if (rule.kind === 'fixed') {
    const p = pnum(rule.trigger);
    if (Number.isFinite(p)) return p;
    return pnum(triggerFromPct(ctx, rule.basis, rule.pct, 8));
  }
  return pnum(triggerFromPct(ctx, 'roi', rule.pct, 8));
}

export function sortByTriggerOrder(
  ctx: PositionCtx,
  rules: PositionRuleDraft[],
  scale: RuleScale = 'absolute',
): PositionRuleDraft[] {
  const dist = (r: PositionRuleDraft) => {
    if (scale === 'relative') {
      const p =
        r.byPrice && r.kind === 'fixed'
          ? ctx.entry > 0
            ? (Math.abs(pnum(r.trigger) - ctx.entry) / ctx.entry) * 100
            : Number.NaN
          : pnum(r.pct);
      return Number.isFinite(p) ? Math.abs(p) : Number.POSITIVE_INFINITY;
    }
    const k = priceKey(ctx, r);
    return Number.isFinite(k)
      ? Math.abs(k - ctx.entry)
      : Number.POSITIVE_INFINITY;
  };
  return rules
    .map((r, i) => ({ r, i, d: dist(r) }))
    .sort((a, b) => a.d - b.d || a.i - b.i)
    .map((x) => x.r);
}

export function nativeRuleId(
  ctx: PositionCtx,
  rules: PositionRuleDraft[],
): string | undefined {
  return sortByTriggerOrder(ctx, rules).find(
    (r) => r.kind === 'fixed' && Number.isFinite(priceKey(ctx, r)),
  )?.id;
}

export function usedQty(rules: PositionRuleDraft[], ctx: PositionCtx): number {
  return roundTo(
    rules.reduce((a, r) => {
      const q = ruleQty(ctx, r);
      return a + (Number.isFinite(q) ? q : 0);
    }, 0),
    8,
  );
}

export function overAllocated(used: number, held: number): boolean {
  return used > held + 1e-9;
}

export function rulePnl(
  ctx: PositionCtx,
  rule: PositionRuleDraft,
  limitMode: LimitMode = 'price',
): { pnl: number; roi: number } | undefined {
  if (rule.kind !== 'fixed') return undefined;
  const trig = pnum(rule.trigger);
  const q = ruleQty(ctx, rule);
  const exit =
    rule.exec === 'limit' ? exitPriceOf(ctx, rule, limitMode, trig) : trig;
  if (!Number.isFinite(trig) || !Number.isFinite(q) || !(q > 0)) {
    return undefined;
  }
  if (!Number.isFinite(exit)) return undefined;
  const pnl = dirOf(ctx) * (exit - ctx.entry) * q;
  const margin = (q * ctx.entry) / (ctx.lev > 0 ? ctx.lev : 1);
  return { pnl, roi: margin > 0 ? (pnl / margin) * 100 : 0 };
}

export type LimitMode = 'price' | 'offsetPct' | 'offsetAbs';

function exitPriceOf(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'limit'>,
  limitMode: LimitMode,
  trigger: number,
): number {
  if (limitMode === 'price')
    return rule.limit.trim() === '' ? trigger : pnum(rule.limit);
  if (!Number.isFinite(trigger)) return Number.NaN;
  const off = pnum(rule.limit);
  if (limitMode === 'offsetAbs') {
    const mag = Number.isFinite(off) ? Math.abs(off) : 0;
    return ctx.long ? trigger - mag : trigger + mag;
  }
  return limitPriceFromOffsetPct({
    triggerPrice: trigger,
    offsetPct: Number.isFinite(off) ? off : 0,
    closeSide: ctx.long ? 'sell' : 'buy',
  });
}

export const LIMIT_BAND = 0.05;

export function limitBound(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'trigger' | 'limit' | 'exec'>,
): { bound: number; bad: boolean; wrongSide: boolean } | undefined {
  const trig = pnum(rule.trigger);
  if (!Number.isFinite(trig) || rule.exec !== 'limit') return undefined;
  const bound = ctx.long ? trig * (1 - LIMIT_BAND) : trig * (1 + LIMIT_BAND);
  const lim = pnum(rule.limit);
  const bad = Number.isFinite(lim) && (ctx.long ? lim < bound : lim > bound);
  const wrongSide =
    Number.isFinite(lim) &&
    !limitOnFillSide(ctx.long ? 'long' : 'short', trig, lim);
  return { bound, bad: bad || wrongSide, wrongSide };
}

export function limitSideProblem(
  ctx: PositionCtx,
  rule: Pick<
    PositionRuleDraft,
    'side' | 'kind' | 'trigger' | 'limit' | 'exec' | 'limitAbs'
  >,
): string | undefined {
  if (rule.kind !== 'fixed' || rule.limitAbs) return undefined;
  const b = limitBound(ctx, rule);
  if (!b?.wrongSide) return undefined;
  return t(
    ctx.long
      ? 'tpsl-limit-above-trigger-wont-fill'
      : 'tpsl-limit-below-trigger-wont-fill',
    {
      leg: rule.side === 'tp' ? t('perp-take-profit') : t('perp-stop-loss'),
      trigger: rule.trigger,
      limit: rule.limit,
    },
  );
}

export function limitFollowingTrigger(
  rule: Pick<
    PositionRuleDraft,
    'kind' | 'exec' | 'limit' | 'trigger' | 'limitLink' | 'limitAbs'
  >,
  trigger: string,
  priceDp: number,
): Partial<Pick<PositionRuleDraft, 'limit' | 'limitLink'>> | undefined {
  if (rule.kind !== 'fixed' || rule.exec !== 'limit' || rule.limitAbs) {
    return undefined;
  }
  const from = pnum(rule.trigger);
  const lim = pnum(rule.limit);
  const link = rule.limitLink ?? (from > 0 && lim > 0 ? lim - from : undefined);
  if (link === undefined) return undefined;
  const to = pnum(trigger);
  if (!(to > 0) || !(to + link > 0)) return { limitLink: link };
  return { limit: gridStr(to + link, priceDp), limitLink: link };
}

export function limitOffsetValid(
  rule: { limit: string; limitAbs?: boolean | undefined },
  bound?: LimitAbsBound | undefined,
): boolean {
  if (rule.limit.trim() === '') return true;
  const n = pnum(rule.limit);
  if (!Number.isFinite(n)) return false;
  if (rule.limitAbs !== true) return Math.abs(n) < 100;
  if (!(n > 0)) return false;
  return (
    bound === undefined || absDistanceWithinBound({ distance: n, ...bound })
  );
}

export interface LimitAbsBound {
  reference: number;
  lineBelow: boolean;
}

export function limitAbsBound(
  rule: Pick<PositionRuleDraft, 'kind' | 'trigger'>,
  long: boolean,
  activationPrice?: string | undefined,
): LimitAbsBound {
  let reference = 0;
  if (rule.kind === 'trailing') {
    const a = Number(activationPrice);
    if (activationPrice !== undefined && Number.isFinite(a)) reference = a;
  } else {
    const trig = pnum(rule.trigger);
    if (Number.isFinite(trig)) reference = trig;
  }
  return { reference, lineBelow: long };
}

const num0 = (v: string | undefined): number => {
  const n = pnum(v);
  return Number.isFinite(n) ? n : 0;
};

export function executionOfDraft(rule: {
  exec: RuleExec;
  limit: string;
  limitAbs?: boolean | undefined;
}): ConditionalExecution {
  if (rule.exec !== 'limit') return { type: 'market' };
  if (rule.limit.trim() === '') return { type: 'limit' };
  return {
    type: 'limit',
    ...(rule.limitAbs === true
      ? { limitOffsetAbs: rule.limit }
      : { limitOffsetPct: rule.limit }),
  };
}

export function conditionalExecutionPatch(
  cur: ConditionalExecution | undefined,
  rule: { exec: RuleExec; limit: string; limitAbs?: boolean | undefined },
): ConditionalExecution | undefined {
  const next = executionOfDraft(rule);
  if (
    cur?.type === 'limit' &&
    next.type === 'limit' &&
    (cur.limitOffsetAbs !== undefined) !== (rule.limitAbs === true)
  ) {
    return undefined;
  }
  const same =
    (cur?.type ?? 'market') === next.type &&
    num0(cur?.limitOffsetPct) === num0(next.limitOffsetPct) &&
    num0(cur?.limitOffsetAbs) === num0(next.limitOffsetAbs);
  return same ? undefined : next;
}

export function execAmendable(cur: ConditionalExecution | undefined): boolean {
  return cur !== undefined;
}

export function callbackValid(rule: {
  cb: string;
  cbAbs?: boolean | undefined;
}): boolean {
  const cb = pnum(rule.cb);
  return rule.cbAbs === true ? cb > 0 : isValidCallbackPct(cb);
}

export function ruleComplete(
  rule: PositionRuleDraft,
  limitMode: LimitMode = 'price',
  scale: RuleScale = 'absolute',
): boolean {
  const q = pnum(rule.qty);
  if (!(q > 0)) return false;
  if (rule.kind === 'trailing') {
    return Number.isFinite(pnum(rule.pct)) && callbackValid(rule);
  }
  const filled =
    scale === 'relative' && !rule.byPrice
      ? pnum(rule.pct) > 0
      : pnum(rule.trigger) > 0;
  if (!filled) return false;
  if (rule.exec === 'limit') {
    const ok =
      limitMode === 'price'
        ? rule.limit.trim() === '' || pnum(rule.limit) > 0
        : limitOffsetValid(rule, limitAbsBound(rule, true));
    if (!ok) return false;
  }
  return true;
}

export function triggerSideError(
  ctx: PositionCtx,
  rule: Pick<PositionRuleDraft, 'side' | 'kind' | 'trigger'>,
  refPrice: number | undefined,
): 'tp' | 'sl' | undefined {
  if (rule.kind !== 'fixed' || !(refPrice !== undefined && refPrice > 0)) {
    return undefined;
  }
  const n = pnum(rule.trigger);
  if (!(n > 0)) return undefined;
  const above = n > refPrice;
  if (rule.side === 'tp' && above !== ctx.long) return 'tp';
  if (rule.side === 'sl' && above === ctx.long) return 'sl';
  return undefined;
}

export interface PriceGrid {
  snapPx: (v: string) => number;
  priceDp: number;
}

export interface AttachedLegSeed {
  triggerPrice: string;
  source: PerpRuleSource;
  orderPrice?: string | undefined;
}

function gridStr(n: number, dp: number): string {
  const s = n.toFixed(dp > 0 ? dp : 8);
  return s.includes('.') ? s.replace(/0+$/, '').replace(/\.$/, '') : s;
}

export function sameAsSeed(
  rule: PositionRuleDraft,
  seed: AttachedLegSeed | undefined,
  grid: PriceGrid,
): boolean {
  if (!seed) return false;
  if (!ruleComplete(rule)) return false;
  const trig = grid.snapPx(rule.trigger);
  const exec = seed.orderPrice ? 'limit' : 'market';
  return (
    Number(seed.triggerPrice) === trig &&
    seed.source === rule.src &&
    exec === rule.exec &&
    (rule.exec !== 'limit' ||
      Number(seed.orderPrice) === grid.snapPx(limitOrderPrice(rule)))
  );
}

export type AttachedLegPatchDraft =
  | { remove: true }
  | {
      triggerPrice: string;
      source: PerpRuleSource;
      execution: RuleExec;
      price?: string;
    };

export function attachedLegPatch(
  rule: PositionRuleDraft | undefined,
  seed: AttachedLegSeed | undefined,
  grid: PriceGrid,
): AttachedLegPatchDraft | undefined {
  if (!rule) return seed ? { remove: true } : undefined;
  if (!ruleComplete(rule)) return undefined;
  if (sameAsSeed(rule, seed, grid)) return undefined;
  const price =
    rule.exec === 'limit'
      ? gridStr(grid.snapPx(limitOrderPrice(rule)), grid.priceDp)
      : undefined;
  return {
    triggerPrice: gridStr(grid.snapPx(rule.trigger), grid.priceDp),
    source: perpRuleSource(rule.src),
    execution: rule.exec,
    ...(price ? { price } : {}),
  };
}

let seq = 0;
export function patchRuleDraft(
  r: PositionRuleDraft,
  patch: Partial<PositionRuleDraft>,
  limitPrefill?: string | undefined,
): PositionRuleDraft {
  const next = { ...r, ...patch };
  if (patch.exec !== undefined && patch.exec !== r.exec) {
    next.limitLink = undefined;
  }
  return limitPrefill &&
    patch.exec === 'limit' &&
    r.exec !== 'limit' &&
    next.limit.trim() === ''
    ? { ...next, limit: limitPrefill }
    : next;
}

export function limitOrderPrice(
  rule: Pick<PositionRuleDraft, 'limit' | 'trigger'>,
): string {
  return rule.limit.trim() === '' ? rule.trigger : rule.limit;
}

export function newRule(
  side: RuleSide,
  kind: RuleKind,
  init: Partial<PositionRuleDraft> = {},
): PositionRuleDraft {
  seq += 1;
  const preset = PERP_NEW_RULE_DEFAULTS[side][kind];
  return {
    id: `r${Date.now().toString(36)}${seq}`,
    side,
    kind,
    basis: 'roi',
    src: preset.src,
    trigger: '',
    pct: '',
    qty: '',
    cb: '',
    exec: preset.exec,
    limit: '',
    open: true,
    ...init,
  };
}
