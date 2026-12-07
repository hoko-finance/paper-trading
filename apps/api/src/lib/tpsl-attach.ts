import {
  type NoviceOrderTpslDeferred,
  type OptionTriggerPriceSource,
  optionRuleListVerdict,
  type RulesSideShape,
  type StoredOptionStrategyRead,
} from '@hoko/schemas';

export interface TpslPlan {
  deferred: NoviceOrderTpslDeferred[];
}

type DeferredReason = NoviceOrderTpslDeferred['reason'];

function legReason(
  leg: 'takeProfit' | 'stopLoss',
  shape: Exclude<RulesSideShape, { mode: 'none' }>,
  source: OptionTriggerPriceSource,
): DeferredReason | undefined {
  if (source === 'premium_last') return 'premium_last_source';
  if (source !== 'premium') return 'cross_instrument_source';
  if (shape.mode === 'staged') return 'staged_execution';
  if (shape.mode === 'trailing') return 'trailing_execution';
  const rule = shape.rule;
  if (rule.basis === 'price') return 'absolute_trigger_price';
  const pct = Number(rule.value);
  if (!(pct > 0)) throw new Error(`invalid tpsl trigger value: ${rule.value}`);
  if (leg === 'stopLoss' && pct >= 100) return 'sl_beyond_max_loss';
  if (rule.exec === 'market') return 'market_execution';
  return undefined;
}

export function planOptionTpsl(
  strategy: StoredOptionStrategyRead,
  entryPremium: string,
): TpslPlan {
  const entry = Number(entryPremium);
  if (!(entry > 0)) throw new Error(`invalid entry premium: ${entryPremium}`);
  if (!strategy.optionRules) return { deferred: [] };
  const verdict = optionRuleListVerdict(strategy.optionRules);
  if (!verdict.ok) {
    console.error(
      `[ALERT][tpsl] stored option rule list refused (${verdict.side}: ${verdict.reason})`,
    );
    return { deferred: [] };
  }

  const planned: { leg: 'takeProfit' | 'stopLoss'; own?: DeferredReason }[] =
    [];
  for (const leg of ['takeProfit', 'stopLoss'] as const) {
    const side = leg === 'takeProfit' ? 'tp' : 'sl';
    const shape = verdict[side];
    if (shape.mode === 'none') continue;
    planned.push({ leg, own: legReason(leg, shape, verdict.sources[side]) });
  }

  const anyOwn = planned.some((p) => p.own);
  const fallback: DeferredReason = verdict.breakeven
    ? 'breakeven_requires_platform'
    : anyOwn
      ? 'carrier_exclusive'
      : 'native_attach_unsupported';
  return {
    deferred: planned.map((p) => ({ leg: p.leg, reason: p.own ?? fallback })),
  };
}
