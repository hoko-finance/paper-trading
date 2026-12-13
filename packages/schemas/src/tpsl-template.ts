import { z } from 'zod';
import { decimal } from './common';
import {
  BREAKEVEN_BLOCKER_MESSAGE,
  checkPerpRules,
  perpRulesBreakevenBlocker,
  perpRulesLadder,
} from './rules-check';
import {
  CALLBACK_PCT_MESSAGE,
  isValidCallbackPct,
  PERP_RULES_MAX_PER_SIDE,
  type PerpTpslRule,
  perpBreakevenRule,
  perpFixedRule,
  perpTpslRules,
  perpTrailingRule,
  perpTriggerPriceType,
} from './rules-schema';
import {
  type OptionRulesLowerReason,
  type OptionTpslRule,
  optionRuleListVerdict,
  type PerpRulesLowerReason,
  perpRulesSaveRejection,
  perpRulesShape,
} from './rules-shape';

export const templateScope = z.enum(['option', 'perp']);
export const templateMode = z.enum(['novice', 'pro', 'all']);

export const triggerType = z.enum([
  'market_trigger',
  'order_trigger',
  'rr_ratio',
]);

export const templateTriggerPriceSource = z.enum([
  'premium',
  'premium_last',
  'underlying',
  'spot',
  'perp',
  'perp_mark',
]);

export const templateExecutionType = z.enum([
  'market',
  'limit',
  'staged',
  'trailing',
]);

const positiveDecimal = decimal.refine((v) => Number(v) > 0, {
  message: 'must be > 0',
});

const ratioPctDecimal = decimal.refine(
  (v) => Number(v) > 0 && Number(v) <= 100,
  { message: '平仓比例需在 0–100% 之间' },
);

export const LIMIT_OFFSET_MIN_EXCLUSIVE = -100;
export const LIMIT_OFFSET_MAX_EXCLUSIVE = 100;
export function isValidLimitOffset(v: string): boolean {
  const n = Number(v);
  return Number.isFinite(n) && Math.abs(n) < LIMIT_OFFSET_MAX_EXCLUSIVE;
}
const limitOffsetDecimal = decimal.refine(isValidLimitOffset, {
  message: '限价偏移需大于 -100% 且小于 100%',
});

export function isValidTrailingOffset(v: string): boolean {
  return isValidCallbackPct(Number(v));
}
const trailingOffsetDecimal = decimal.refine(isValidTrailingOffset, {
  message: CALLBACK_PCT_MESSAGE,
});

export function isValidSlPct(v: string): boolean {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 && n < 100;
}

export const tpslStage = z
  .object({
    value: positiveDecimal.optional(),
    triggerPrice: positiveDecimal.optional(),
    ratio: ratioPctDecimal,
    execution: z.literal('limit').optional(),
    limitOffset: limitOffsetDecimal.optional(),
  })
  .refine((s) => (s.value === undefined) !== (s.triggerPrice === undefined), {
    message: '每档要么填触发幅度、要么填触发价，且只能填一个',
  })
  .refine((s) => s.limitOffset === undefined || s.execution === 'limit', {
    message: '限价偏移只在限价执行下生效',
    path: ['limitOffset'],
  });
export type TpslStage = z.infer<typeof tpslStage>;

export const tpslRule = z.object({
  triggerType,
  triggerPriceSource: templateTriggerPriceSource.optional(),
  value: positiveDecimal.optional(),
  triggerPrice: positiveDecimal.optional(),
  execution: templateExecutionType,
  limitOffset: limitOffsetDecimal.optional(),
  stages: z.array(tpslStage).min(1).max(6).optional(),
  trailingOffset: trailingOffsetDecimal.optional(),
  trailingTail: z
    .object({
      value: positiveDecimal,
      trailingOffset: trailingOffsetDecimal,
      ratio: ratioPctDecimal,
    })
    .optional(),
});
export type TpslRule = z.infer<typeof tpslRule>;

const optionRuleSource = { source: templateTriggerPriceSource.optional() };
export const optionTpslRule = z.discriminatedUnion('kind', [
  perpFixedRule.extend(optionRuleSource),
  perpTrailingRule.extend(optionRuleSource),
  perpBreakevenRule,
]);
export const optionTpslRules = z
  .array(optionTpslRule)
  .min(1, '至少添加一条止盈或止损规则')
  .max(PERP_RULES_MAX_PER_SIDE * 2, '规则条数超过上限');

export const storedOptionStrategy = z.object({
  takeProfit: tpslRule.optional(),
  stopLoss: tpslRule.optional(),
  breakevenAfterTp: z.boolean(),
  optionRules: optionTpslRules.optional(),
});
export type StoredOptionStrategy = z.infer<typeof storedOptionStrategy>;

export const tpslTemplate = z.object({
  id: z.uuid(),
  name: z.string().min(1, '请输入模板名称').max(64, '名称最长 64 个字符'),
  scope: templateScope,
  mode: templateMode,
  trailingStop: z.boolean(),
  laddered: z.boolean(),
  isDefault: z.boolean(),
  version: z.number().int(),
  triggerPriceType: perpTriggerPriceType.optional(),
  tpTriggerPriceType: perpTriggerPriceType.optional(),
  slTriggerPriceType: perpTriggerPriceType.optional(),
  rules: perpTpslRules.optional(),
  optionRules: optionTpslRules.optional(),
  adhoc: z.literal(true).optional(),
});
export type TpslTemplate = z.infer<typeof tpslTemplate>;

export const TPSL_LEGACY_FORMAT_RETIRED = 'tpsl_legacy_format_retired';

export function isRetiredSingleLegStrategy(s: {
  takeProfit?: unknown;
  stopLoss?: unknown;
  breakevenAfterTp?: boolean | null | undefined;
  rules?: unknown;
  optionRules?: unknown;
}): boolean {
  if (s.rules || s.optionRules) return false;
  return Boolean(s.takeProfit || s.stopLoss || s.breakevenAfterTp);
}

export function warnRetiredStrategy(ref: string): void {
  console.warn(
    `[tpsl] ${ref}: stored strategy is in the retired single-leg format (#1491); treated as empty, nothing planned`,
  );
}

function retiredSingleLegBody(
  tpl: {
    takeProfit?: unknown;
    stopLoss?: unknown;
    breakevenAfterTp?: boolean;
    rules?: unknown;
    optionRules?: unknown;
  },
  ctx: z.core.$RefinementCtx,
): boolean {
  const field =
    tpl.takeProfit !== undefined
      ? 'takeProfit'
      : tpl.stopLoss !== undefined
        ? 'stopLoss'
        : tpl.breakevenAfterTp === true &&
            tpl.rules === undefined &&
            tpl.optionRules === undefined
          ? 'breakevenAfterTp'
          : undefined;
  if (!field) return false;
  ctx.addIssue({
    code: 'custom',
    path: [field],
    message: '单腿止盈止损格式已停用，请刷新页面后用规则清单重新提交',
    params: { code: TPSL_LEGACY_FORMAT_RETIRED },
  });
  return true;
}

export const tpslTemplateUpsert = tpslTemplate
  .omit({
    id: true,
    version: true,
    trailingStop: true,
    laddered: true,
    adhoc: true,
  })
  .extend({
    takeProfit: tpslRule.optional(),
    stopLoss: tpslRule.optional(),
    breakevenAfterTp: z.boolean(),
  })
  .superRefine((tpl, ctx) => {
    if (retiredSingleLegBody(tpl, ctx)) return;
    if (tpl.optionRules !== undefined) {
      const fail = (path: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: [path], message });
      if (tpl.scope !== 'option')
        fail('optionRules', '期权规则清单只用于期权策略');
      if (
        tpl.rules !== undefined ||
        tpl.triggerPriceType !== undefined ||
        tpl.tpTriggerPriceType !== undefined ||
        tpl.slTriggerPriceType !== undefined
      )
        fail('rules', '期权规则清单与永续规则清单不能同时提供');
      if (tpl.breakevenAfterTp)
        fail('breakevenAfterTp', '规则清单里的保本是一条规则，不用策略级开关');
      checkOptionRules(tpl.optionRules, ctx, { absolutePrices: false });
      return;
    }
    if (
      tpl.rules === undefined &&
      (tpl.tpTriggerPriceType !== undefined ||
        tpl.slTriggerPriceType !== undefined)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['rules'],
        message: '按侧触发价类型只随永续规则清单提供',
      });
    }
    if (tpl.rules !== undefined) {
      if (tpl.scope !== 'perp') {
        ctx.addIssue({
          code: 'custom',
          path: ['rules'],
          message: '规则清单只用于永续合约策略',
        });
      }
      if (tpl.breakevenAfterTp) {
        ctx.addIssue({
          code: 'custom',
          path: ['breakevenAfterTp'],
          message: '规则清单里的保本是一条规则，不用策略级开关',
        });
      }
      if (tpl.triggerPriceType === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['triggerPriceType'],
          message: '请选择触发价类型',
        });
      }
      let issues = 0;
      checkPerpRules(tpl.rules, {
        ...ctx,
        addIssue: (issue) => {
          issues++;
          ctx.addIssue(issue);
        },
      } as typeof ctx);
      if (issues === 0) {
        const reason = perpRulesSaveRejection(tpl.rules);
        if (reason)
          ctx.addIssue({
            code: 'custom',
            path: ['rules'],
            message: PERP_RULES_LOWER_REASON_MESSAGE[reason],
          });
      }
      return;
    }
    ctx.addIssue({
      code: 'custom',
      path: ['rules'],
      message: '至少添加一条止盈或止损规则',
    });
  });
export type TpslTemplateUpsert = z.infer<typeof tpslTemplateUpsert>;

const tpslRulesShape = z.object({
  takeProfit: tpslRule.optional(),
  stopLoss: tpslRule.optional(),
  breakevenAfterTp: z.boolean(),
  optionRules: optionTpslRules.optional(),
});

function checkRulesUpsert(
  tpl: z.infer<typeof tpslRulesShape>,
  ctx: z.core.$RefinementCtx,
) {
  if (retiredSingleLegBody(tpl, ctx)) return;
  if (tpl.optionRules === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['optionRules'],
      message: '至少添加一条止盈或止损规则',
    });
    return;
  }
  if (tpl.breakevenAfterTp) {
    ctx.addIssue({
      code: 'custom',
      path: ['breakevenAfterTp'],
      message: '规则清单里的保本是一条规则，不用策略级开关',
    });
  }
  checkOptionRules(tpl.optionRules, ctx, { absolutePrices: true });
}

export const tpslRulesUpsert = tpslRulesShape.superRefine(checkRulesUpsert);
export type TpslRulesUpsert = z.infer<typeof tpslRulesUpsert>;

function checkOptionRules(
  rules: readonly OptionTpslRule[],
  ctx: z.core.$RefinementCtx,
  opts: { absolutePrices: boolean },
) {
  const path = ['optionRules'];
  let issues = 0;
  const issue = (message: string) => {
    issues++;
    ctx.addIssue({ code: 'custom', path, message });
  };
  for (const r of rules) {
    if (r.kind === 'fixed') {
      if (r.basis === 'price' && !opts.absolutePrices)
        issue('策略模板不支持按价格触发（价位只对具体一笔有意义），请改用幅度');
      if (r.offsetPct !== undefined && r.exec !== 'limit')
        issue('限价偏移只在限价执行下生效');
    } else if (r.kind === 'trailing') {
      if (r.side === 'tp' && r.act === undefined)
        issue('移动止盈需填写激活条件');
      if (r.cbMode === 'ratio' && !isValidCallbackPct(Number(r.cb)))
        issue(CALLBACK_PCT_MESSAGE);
    }
  }
  for (const side of ['tp', 'sl'] as const) {
    if (rules.filter((r) => r.side === side).length > PERP_RULES_MAX_PER_SIDE)
      issue(
        `${side === 'tp' ? '止盈' : '止损'}规则最多 ${PERP_RULES_MAX_PER_SIDE} 条`,
      );
  }
  if (rules.filter((r) => r.kind === 'breakeven').length > 1)
    issue('保本规则一份策略最多一条');
  if (perpRulesLadder(rules)) issue('按档位移动止损目前只支持永续合约');
  if (issues) return;
  const verdict = optionRuleListVerdict(rules);
  if (!verdict.ok) {
    issue(OPTION_RULES_LOWER_REASON_MESSAGE[verdict.reason]);
    return;
  }
  const sl = verdict.sl;
  if (sl.mode === 'single' && sl.rule.basis !== 'price') {
    if (!isValidSlPct(sl.rule.value))
      issue('止损幅度需小于 100%（≥100% 的触发价 ≤0，永远不可能触发）');
  } else if (
    sl.mode === 'staged' &&
    sl.stages.some((st) => st.basis !== 'price' && !isValidSlPct(st.value))
  ) {
    issue('止损各档触发幅度需小于 100%');
  }
  if (verdict.breakeven) {
    const blocker = perpRulesBreakevenBlocker(rules);
    if (blocker) issue(BREAKEVEN_BLOCKER_MESSAGE[blocker]);
  }
}

export function deriveTemplateFlags(input: {
  rules?: readonly PerpTpslRule[] | null;
  optionRules?: readonly PerpTpslRule[] | null;
}): { trailingStop: boolean; laddered: boolean } {
  const list = input.rules ?? input.optionRules ?? [];
  const fixedOn = (side: 'tp' | 'sl') =>
    list.filter((r) => r.side === side && r.kind === 'fixed').length;
  return {
    trailingStop: list.some((r) => r.kind === 'trailing'),
    laddered:
      fixedOn('tp') >= 2 ||
      fixedOn('sl') >= 2 ||
      list.some((r) => r.kind === 'fixed' && r.staged === true),
  };
}

export const PERP_RULES_LOWER_REASON_MESSAGE: Record<
  PerpRulesLowerReason,
  string
> = {
  basis_unsupported: '这种触发口径暂不能下单，请改用涨跌幅',
  spread_callback_unsupported: '价差回撤暂不能下单，请改用比例回撤',
  multiple_trailing: '同一侧多条移动规则暂不能下单',
  partial_ratio: '单独一条移动规则须平掉 100%',
  staged_limit_unsupported: '分批的止损规则须为市价执行',
  too_many_stages: '分批最多 6 条固定规则',
  duplicate_trigger: '分批各条的触发幅度不能相同',
  sizing_required:
    '收益率 / 盈亏额口径要按下单的杠杆与数量折算，这里请改用涨跌幅',
};

export const OPTION_RULES_LOWER_REASON_MESSAGE: Record<
  OptionRulesLowerReason | 'mixed_sources',
  string
> = {
  ...PERP_RULES_LOWER_REASON_MESSAGE,
  mixed_kinds: '止损侧的固定规则与移动规则暂不能混排',
  breakeven_requires_premium:
    '保本止损要求止损腿用权利金触发源：标的/现货/永续源的触发价与保本价没有可比性',
  mixed_sources: '同一侧的规则须使用同一个触发价格源',
};

export const perpAdhocTemplateCreate = z
  .object({
    rules: perpTpslRules,
    triggerPriceType: perpTriggerPriceType,
    tpTriggerPriceType: perpTriggerPriceType.optional(),
    slTriggerPriceType: perpTriggerPriceType.optional(),
  })
  .strict()
  .superRefine((v, ctx) => {
    checkPerpRules(v.rules, ctx);
    const shaped = perpRulesShape(v.rules);
    if (!shaped.ok) {
      ctx.addIssue({
        code: 'custom',
        path: ['rules'],
        message: PERP_RULES_LOWER_REASON_MESSAGE[shaped.reason],
      });
    }
  });
export type PerpAdhocTemplateCreate = z.infer<typeof perpAdhocTemplateCreate>;

export const optionAdhocTemplateCreate = tpslRulesShape
  .strict()
  .superRefine(checkRulesUpsert);
export type OptionAdhocTemplateCreate = TpslRulesUpsert;

export const adhocTemplateReapResult = z.object({
  reaped: z.number().int().nonnegative(),
  ids: z.array(z.string()),
  more: z.boolean(),
});
export type AdhocTemplateReapResult = z.infer<typeof adhocTemplateReapResult>;
