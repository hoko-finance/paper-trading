import { z } from 'zod';
import { decimal } from './common';
import { PERP_RULES_DEFAULT_TRIGGER_SOURCE } from './tpsl-trigger-defaults';

export const perpTriggerPriceType = z.enum(['last', 'mark', 'index']);
export type PerpTriggerPriceType = z.infer<typeof perpTriggerPriceType>;

export interface PerpRuleTriggerSources {
  strategy: PerpTriggerPriceType;
  tp: PerpTriggerPriceType;
  sl: PerpTriggerPriceType;
}

export function perpRuleTriggerSources(s: {
  triggerPriceType?: string | null | undefined;
  tpTriggerPriceType?: string | null | undefined;
  slTriggerPriceType?: string | null | undefined;
}): PerpRuleTriggerSources {
  const known = (v: string | null | undefined) => {
    const r = perpTriggerPriceType.safeParse(v);
    return r.success ? r.data : undefined;
  };
  const strategy =
    known(s.triggerPriceType) ?? PERP_RULES_DEFAULT_TRIGGER_SOURCE;
  return {
    strategy,
    tp: known(s.tpTriggerPriceType) ?? strategy,
    sl: known(s.slTriggerPriceType) ?? strategy,
  };
}

export const perpRuleBasis = z.enum(['change', 'roi', 'pnl', 'price']);
export type PerpRuleBasis = z.infer<typeof perpRuleBasis>;

export const perpRuleSide = z.enum(['tp', 'sl']);
export type PerpRuleSide = z.infer<typeof perpRuleSide>;

export const perpRuleExec = z.enum(['market', 'limit']);
export type PerpRuleExec = z.infer<typeof perpRuleExec>;

export const perpCallbackMode = z.enum(['ratio', 'spread']);
export type PerpCallbackMode = z.infer<typeof perpCallbackMode>;

export const PERP_RULES_MAX_PER_SIDE = 10;
export function isValidCallbackPct(n: number): boolean {
  return Number.isFinite(n) && n > 0 && n < 100;
}
export const CALLBACK_PCT_MESSAGE = '回调幅度需大于 0 且小于 100%';

const positiveDecimal = decimal.refine((v) => Number(v) > 0, {
  message: '必须大于 0',
});
const ratioDecimal = decimal.refine((v) => Number(v) > 0 && Number(v) <= 100, {
  message: '平仓比例需在 0–100% 之间',
});
const offsetDecimal = decimal.refine((v) => Number(v) >= 0 && Number(v) < 100, {
  message: '限价偏移需在 0% 与 100% 之间（不含 100）',
});

export const perpFixedRule = z.object({
  kind: z.literal('fixed'),
  side: perpRuleSide,
  basis: perpRuleBasis,
  value: positiveDecimal,
  ratio: ratioDecimal,
  exec: perpRuleExec,
  offsetPct: offsetDecimal.optional(),
  staged: z.literal(true).optional(),
});
export type PerpFixedRule = z.infer<typeof perpFixedRule>;

export const perpTrailingRule = z.object({
  kind: z.literal('trailing'),
  side: perpRuleSide,
  actBasis: perpRuleBasis,
  act: positiveDecimal.optional(),
  cbMode: perpCallbackMode,
  cb: positiveDecimal,
  ratio: ratioDecimal,
});
export type PerpTrailingRule = z.infer<typeof perpTrailingRule>;

export const breakevenMode = z.enum(['entry', 'ladder']);
export type BreakevenMode = z.infer<typeof breakevenMode>;

export const perpBreakevenRule = z.object({
  kind: z.literal('breakeven'),
  side: z.literal('sl'),
  mode: breakevenMode.optional(),
});
export type PerpBreakevenRule = z.infer<typeof perpBreakevenRule>;

export const perpTpslRule = z.discriminatedUnion('kind', [
  perpFixedRule,
  perpTrailingRule,
  perpBreakevenRule,
]);
export type PerpTpslRule = z.infer<typeof perpTpslRule>;

export const perpTpslRules = z
  .array(perpTpslRule)
  .min(1, '至少添加一条止盈或止损规则')
  .max(PERP_RULES_MAX_PER_SIDE * 2, '规则条数超过上限');
