import type { z } from 'zod';
import {
  CALLBACK_PCT_MESSAGE,
  isValidCallbackPct,
  PERP_RULES_MAX_PER_SIDE,
  type PerpRuleSide,
  type PerpTpslRule,
} from './rules-schema';

export function perpRulesCover(
  rules: readonly PerpTpslRule[],
  side: PerpRuleSide,
): number {
  return rules.reduce(
    (sum, r) =>
      r.side === side && r.kind !== 'breakeven' ? sum + Number(r.ratio) : sum,
    0,
  );
}

export type BreakevenBlocker = 'no_take_profit' | 'tp_closes_all';

export function breakevenBlocker(
  legs: readonly { side: PerpRuleSide; qty: string }[],
  total: string,
  opts: {
    tpFilled?: boolean;
  } = {},
): BreakevenBlocker | null {
  if (opts.tpFilled) return null;
  const tps = legs.filter((l) => l.side === 'tp');
  if (tps.length === 0) return 'no_take_profit';
  if (tps.length >= 2) return null;
  const tpTotal = tps.reduce((s, l) => s + Number(l.qty), 0);
  return tpTotal < Number(total) ? null : 'tp_closes_all';
}

export function perpRulesBreakevenBlocker(
  rules: readonly {
    kind: PerpTpslRule['kind'];
    side: PerpRuleSide;
    ratio?: string;
  }[],
): BreakevenBlocker | null {
  return breakevenBlocker(
    rules.flatMap((r) =>
      r.kind === 'breakeven'
        ? []
        : [
            {
              side: r.side,
              qty: r.ratio === undefined || r.ratio === '' ? '0' : r.ratio,
            },
          ],
    ),
    '100',
  );
}

export const BREAKEVEN_BLOCKER_MESSAGE: Record<BreakevenBlocker, string> = {
  no_take_profit: '保本止损依赖首次止盈成交，需先启用止盈',
  tp_closes_all: '止盈会一次平完，没有剩余仓位可保',
};

export function checkPerpRules(
  rules: readonly PerpTpslRule[],
  ctx: z.core.$RefinementCtx,
  path: PropertyKey[] = ['rules'],
): void {
  const issue = (message: string, sub: PropertyKey[] = []) =>
    ctx.addIssue({ code: 'custom', path: [...path, ...sub], message });
  const sideLabel = (side: PerpRuleSide) => (side === 'tp' ? '止盈' : '止损');

  rules.forEach((r, i) => {
    if (r.kind === 'fixed') {
      if (r.basis === 'price')
        issue('永续规则清单不支持按价格触发，请改用涨跌幅', [i, 'basis']);
      if (
        r.side === 'sl' &&
        r.basis !== 'pnl' &&
        r.basis !== 'price' &&
        Number(r.value) >= 100
      )
        issue('止损幅度需小于 100%（触发价会 ≤ 0）', [i, 'value']);
      if (r.offsetPct !== undefined && r.exec !== 'limit')
        issue('限价偏移只在限价执行下生效', [i, 'offsetPct']);
    } else if (r.kind === 'trailing') {
      if (r.side === 'tp' && r.act === undefined)
        issue('移动止盈需填写激活条件', [i, 'act']);
      const cb = Number(r.cb);
      if (r.cbMode === 'ratio' && !isValidCallbackPct(cb))
        issue(CALLBACK_PCT_MESSAGE, [i, 'cb']);
    }
  });

  for (const side of ['tp', 'sl'] as const) {
    const n = rules.filter((r) => r.side === side).length;
    if (n > PERP_RULES_MAX_PER_SIDE)
      issue(`${sideLabel(side)}规则最多 ${PERP_RULES_MAX_PER_SIDE} 条`);
  }

  const breakevens = rules.filter((r) => r.kind === 'breakeven');
  if (breakevens.length > 1) issue('保本规则一份策略最多一条');
  if (breakevens.length > 0) {
    const blocker = perpRulesBreakevenBlocker(rules);
    if (blocker) issue(BREAKEVEN_BLOCKER_MESSAGE[blocker]);
  }
}

export function perpRuleDistance(r: PerpTpslRule): number {
  if (r.kind === 'breakeven') return Number.POSITIVE_INFINITY;
  const n = Number(r.kind === 'trailing' ? (r.act ?? '') : r.value);
  if (!Number.isFinite(n) || n <= 0) return r.kind === 'trailing' ? 1e8 : 0;
  return n;
}
export function sortPerpRulesByDistance<T extends PerpTpslRule>(
  rules: readonly T[],
): T[] {
  return rules
    .slice()
    .sort((a, b) => perpRuleDistance(a) - perpRuleDistance(b));
}
