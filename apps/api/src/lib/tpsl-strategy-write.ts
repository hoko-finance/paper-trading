import {
  deriveTemplateFlags,
  normalizeRuleOffsets,
  type OptionTpslRule,
  optionStrategyOfRules,
  type PerpTpslRule,
  type PerpTriggerPriceType,
  type StoredOptionStrategy,
  TPSL_LEGACY_FORMAT_RETIRED,
  type TpslRule,
  type TpslRulesUpsert,
  type TpslTemplateUpsert,
} from '@hoko/schemas';
import { HTTPException } from 'hono/http-exception';

export interface TemplateStrategyColumns {
  takeProfit: TpslRule | null;
  stopLoss: TpslRule | null;
  breakevenAfterTp: boolean;
  rules: PerpTpslRule[] | OptionTpslRule[] | null;
  triggerPriceType: PerpTriggerPriceType | null;
  tpTriggerPriceType: PerpTriggerPriceType | null;
  slTriggerPriceType: PerpTriggerPriceType | null;
  trailingStop: boolean;
  laddered: boolean;
}

function retired(): never {
  throw new HTTPException(400, {
    res: Response.json({ error: TPSL_LEGACY_FORMAT_RETIRED }, { status: 400 }),
  });
}

export function templateStrategyColumns(
  input: TpslTemplateUpsert,
): TemplateStrategyColumns {
  if (input.scope === 'option') {
    if (!input.optionRules) retired();
    const optionRules = optionStrategyOfRules(input.optionRules).optionRules;
    return {
      takeProfit: null,
      stopLoss: null,
      breakevenAfterTp: false,
      rules: optionRules ?? null,
      triggerPriceType: null,
      tpTriggerPriceType: null,
      slTriggerPriceType: null,
      ...deriveTemplateFlags({ optionRules }),
    };
  }
  if (!input.rules || !input.triggerPriceType) retired();
  const rules = normalizeRuleOffsets(input.rules);
  return {
    takeProfit: null,
    stopLoss: null,
    breakevenAfterTp: false,
    rules,
    triggerPriceType: input.triggerPriceType,
    tpTriggerPriceType: input.tpTriggerPriceType ?? null,
    slTriggerPriceType: input.slTriggerPriceType ?? null,
    ...deriveTemplateFlags({ rules }),
  };
}

export function customStrategyOf(input: TpslRulesUpsert): StoredOptionStrategy {
  if (!input.optionRules) retired();
  return optionStrategyOfRules(input.optionRules);
}
