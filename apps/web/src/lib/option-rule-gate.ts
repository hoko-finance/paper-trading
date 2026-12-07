import {
  type OptionRulesLowerReason,
  type OptionTriggerPriceSource,
  optionRuleListVerdict,
  type PerpRuleSide,
  type PerpTpslRule,
  type TpslRulesUpsert,
} from '@hoko/schemas';
import { t } from '@/i18n';
import { PERP_RULES_LOWER_REASON_TEXT } from '@/lib/perp-orders';

export const OPTION_RULES_LOWER_REASON_TEXT: Record<OptionLowerReason, string> =
  {
    ...PERP_RULES_LOWER_REASON_TEXT,
    mixed_kinds: t('tpsl-fixed-trailing-rules-cannot-mixed-trailing'),
    breakeven_requires_premium: t('tpsl-break-even-requires-option-mark-price'),
    mixed_sources: t('tpsl-all-rules-same-side-must-use'),
  };

export type OptionLowerReason = OptionRulesLowerReason | 'mixed_sources';

export type OptionRulesSubmit =
  | { ok: true; rules: TpslRulesUpsert }
  | { ok: false; side: PerpRuleSide; reason: OptionLowerReason };

export function optionRulesGate(input: {
  rules: readonly PerpTpslRule[];
  sourceOf: (rule: PerpTpslRule) => OptionTriggerPriceSource;
}):
  | { ok: true }
  | { ok: false; side: PerpRuleSide; reason: OptionLowerReason } {
  const verdict = optionRuleListVerdict(input.rules, input.sourceOf);
  return verdict.ok
    ? { ok: true }
    : { ok: false, side: verdict.side, reason: verdict.reason };
}
