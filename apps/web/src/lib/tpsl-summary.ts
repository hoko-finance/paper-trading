import type {
  OptionRuleListVerdict,
  OptionTriggerPriceSource,
  PerpTpslRule,
  PerpTriggerPriceType,
  RulesSideShape,
  TpslRule,
  TpslTemplate,
} from '@hoko/schemas';
import {
  optionRuleListVerdict,
  perpRuleTriggerSources,
  sortPerpRulesByDistance,
} from '@hoko/schemas';
import { joinList, type MessageKey, t } from '../i18n';
import { labelOf, optionSourceLabel } from './trigger-source-labels';

export const MODE_LABEL: Record<TpslTemplate['mode'], string> = {
  novice: t('tpsl-quick-view-only'),
  pro: t('tpsl-pro-view-only'),
  all: t('tpsl-shared-both-views'),
};
export const TRIGGER_LABEL: Record<TpslRule['triggerType'], string> = {
  market_trigger: t('tpsl-market-trigger'),
  order_trigger: t('tpsl-order-trigger'),
  rr_ratio: t('tpsl-risk-reward-trigger'),
};
export const EXEC_LABEL: Record<TpslRule['execution'], string> = {
  market: t('tpsl-market-execution'),
  limit: t('tpsl-limit-execution'),
  staged: t('tpsl-staged-execution'),
  trailing: t('tpsl-trailing-execution'),
};

const KIND_LABEL = {
  tp: 'perp-take-profit',
  sl: 'perp-stop-loss',
} as const satisfies Record<'tp' | 'sl', MessageKey>;

export function describeRule(
  kind: 'tp' | 'sl',
  shape: PlacedSideShape,
  slTrailsFromEntry = false,
): string {
  const sign = kind === 'tp' ? '+' : '-';
  if (shape.mode === 'trailing') {
    const tr = shape.rule;
    if (kind === 'sl' && slTrailsFromEntry)
      return t('tpsl-trailing-sl-from-entry-retrace-trailingoffset', {
        trailingOffset: tr.cb,
      });
    return (
      t('tpsl-trailing-kind-starts-after-value-favorable', {
        kind: t(KIND_LABEL[kind]),
        value: kind === 'sl' ? undefined : tr.act,
        trailingOffset: tr.cb,
      }) + (kind === 'sl' ? t('tpsl-no-stop-level-before-activation') : '')
    );
  }
  if (shape.mode === 'staged') {
    const tail = shape.tail;
    return (
      t('tpsl-staged-kind', { kind: t(KIND_LABEL[kind]) }) +
      shape.stages
        .map(
          (r) =>
            t('tpsl-sign-value-close-ratio', {
              sign,
              value: sizeOf(r),
              ratio: r.ratio,
            }) + stageLimitMark(stageExecution(r)),
        )
        .join(' / ') +
      (tail
        ? t('tpsl-trailing-tail-starts-value-favorable-direction', {
            value: kind === 'sl' ? '' : (tail.act ?? ''),
            trailingOffset: tail.cb,
            ratio: tail.ratio,
          })
        : '')
    );
  }
  return `${t(KIND_LABEL[kind])} ${sign}${sizeOf(shape.rule)}%`;
}

export type PlacedSideShape = Exclude<RulesSideShape, { mode: 'none' }>;

export function sizeOf(r: {
  basis: string;
  value: string;
}): string | undefined {
  return r.basis === 'price' ? undefined : r.value;
}

export function stageExecution(r: {
  exec: 'market' | 'limit';
  offsetPct?: string | undefined;
}): StageExecution {
  if (r.exec !== 'limit') return {};
  return r.offsetPct !== undefined
    ? { execution: 'limit', offsetPct: r.offsetPct }
    : { execution: 'limit' };
}
type StageExecution = { execution?: 'limit'; offsetPct?: string };

export function sideExecution(shape: PlacedSideShape): TpslRule['execution'] {
  return shape.mode === 'single' ? shape.rule.exec : shape.mode;
}

export function optionTemplateShape(
  tpl: Pick<TpslTemplate, 'optionRules'>,
): Extract<OptionRuleListVerdict, { ok: true }> | undefined {
  if (!tpl.optionRules) return undefined;
  const verdict = optionRuleListVerdict(tpl.optionRules);
  return verdict.ok ? verdict : undefined;
}

export function stageLimitMark(stage: StageExecution): string {
  if (stage.execution !== 'limit') return '';
  return stage.offsetPct !== undefined
    ? t('tpsl-limit-max-slippage-v0', { v0: stage.offsetPct })
    : t('tpsl-limit');
}

export function ruleFacets(
  rule: Pick<TpslRule, 'triggerType' | 'execution' | 'triggerPriceSource'>,
  scope: TpslTemplate['scope'],
) {
  const parts: string[] = [];
  if (rule.triggerType !== 'rr_ratio')
    parts.push(TRIGGER_LABEL[rule.triggerType]);
  if (rule.execution !== 'staged' && rule.execution !== 'trailing')
    parts.push(EXEC_LABEL[rule.execution]);
  if (scope === 'option')
    parts.push(
      t('tpsl-trigger-source-v0', {
        v0: optionSourceLabel(rule.triggerPriceSource ?? 'premium'),
      }),
    );
  return parts;
}

export function describeTemplate(tpl: TpslTemplate): string {
  return describeTemplateParts(tpl).join(' · ');
}

export function describeTemplateParts(tpl: TpslTemplate): string[] {
  if (tpl.rules) return describePerpRuleParts(tpl.rules, tpl);
  const shape = optionTemplateShape(tpl);
  const sideOf = (side: 'tp' | 'sl') => {
    const sh = shape?.[side];
    return sh && sh.mode !== 'none'
      ? { shape: sh, facets: sideFacets(sh, shape.sources[side], tpl.scope) }
      : undefined;
  };
  const tp = sideOf('tp');
  const sl = sideOf('sl');
  const tpFacets = tp?.facets ?? null;
  const slFacets = sl?.facets ?? null;
  const shared =
    !tpFacets ||
    !slFacets ||
    (tpFacets.length === slFacets.length &&
      tpFacets.every((v, i) => v === slFacets[i]));
  const seg = (text: string, facets: string[] | null) =>
    shared || !facets?.length
      ? text
      : t('tpsl-text-v1', { text, v1: joinList(facets) });

  const parts: string[] = [];
  if (tp) parts.push(seg(describeRule('tp', tp.shape), tpFacets));
  if (sl) parts.push(seg(describeRule('sl', sl.shape, true), slFacets));
  if (shape?.breakeven)
    parts.push(
      shape.breakevenLadder
        ? t('tpsl-break-even-ladder-stop')
        : t('tpsl-break-even-stop-after-first-take'),
    );
  if (shared) parts.push(...(tpFacets ?? slFacets ?? []));
  return parts;
}

export function sideFacets(
  shape: PlacedSideShape,
  source: OptionTriggerPriceSource | undefined,
  scope: TpslTemplate['scope'],
): string[] {
  const facets = ruleFacets(
    {
      triggerType: 'market_trigger',
      execution: sideExecution(shape),
      ...(source !== undefined ? { triggerPriceSource: source } : {}),
    },
    scope,
  );
  const slip =
    shape.mode === 'single' && shape.rule.exec === 'limit'
      ? shape.rule.offsetPct
      : undefined;
  if (slip === undefined) return facets;
  const at = facets.indexOf(EXEC_LABEL.limit);
  facets.splice(at + 1, 0, t('tpsl-max-slippage-v0', { v0: slip }));
  return facets;
}

export const TRIGGER_PRICE_TYPE_LABEL: Record<PerpTriggerPriceType, string> = {
  last: labelOf({ source: 'last' }),
  mark: labelOf({ source: 'mark' }),
  index: labelOf({ source: 'index' }),
};

function describePerpRule(r: PerpTpslRule): string {
  if (r.kind === 'breakeven')
    return r.mode === 'ladder'
      ? t('tpsl-break-even-ladder-short')
      : t('tpsl-break-even-after-first-take-profit');
  if (r.kind === 'trailing' && r.side === 'sl') {
    return t('tpsl-trailing-from-entry-retrace-cb-cbunit', {
      cb: r.cb,
      cbUnit: r.cbMode === 'spread' ? ' USDT' : '%',
      ratio: r.ratio,
    });
  }
  if (r.kind === 'trailing') {
    return t('tpsl-trailing-activate-act-unit-favour-retrace', {
      act: r.act,
      unit: r.actBasis === 'pnl' ? ' USDT' : '%',
      cb: r.cb,
      cbUnit: r.cbMode === 'spread' ? ' USDT' : '%',
      ratio: r.ratio,
    });
  }
  const head =
    r.basis === 'pnl'
      ? t('tpsl-pnl-value-usdt', { value: r.value })
      : `${r.side === 'tp' ? '+' : '-'}${r.value}%${r.basis === 'roi' ? t('tpsl-return-paren') : ''}`;
  return (
    t('tpsl-head-close-ratio', { head, ratio: r.ratio }) +
    stageLimitMark(stageExecution(r))
  );
}

export function describePerpRules(
  rules: PerpTpslRule[],
  types: PerpRuleTriggerTypes,
): string {
  return describePerpRuleParts(rules, types).join(' · ');
}

type PerpRuleTriggerTypes = {
  triggerPriceType?: PerpTriggerPriceType | undefined;
  tpTriggerPriceType?: PerpTriggerPriceType | undefined;
  slTriggerPriceType?: PerpTriggerPriceType | undefined;
};

export function describePerpRuleParts(
  rules: PerpTpslRule[],
  types: PerpRuleTriggerTypes,
): string[] {
  const sources = perpRuleTriggerSources(types);
  const sideTypes = (side: 'tp' | 'sl') => [
    ...new Set(
      rules
        .filter((r) => r.side === side && r.kind !== 'breakeven')
        .map((r) => (r.kind === 'trailing' ? sources.strategy : sources[side])),
    ),
  ];
  const all = new Set([...sideTypes('tp'), ...sideTypes('sl')]);
  const names = (ts: PerpTriggerPriceType[]) =>
    ts.map((x) => TRIGGER_PRICE_TYPE_LABEL[x]).join(' / ');
  const label = (ts: PerpTriggerPriceType[]) =>
    t('tpsl-trigger-price-v0', { v0: names(ts) });
  const parts: string[] = [];
  for (const side of ['tp', 'sl'] as const) {
    const own = sortPerpRulesByDistance(rules.filter((r) => r.side === side));
    if (!own.length) continue;
    const ts = sideTypes(side);
    parts.push(
      `${side === 'tp' ? t('perp-take-profit') : t('perp-stop-loss')} ${own.map(describePerpRule).join(' / ')}${all.size > 1 && ts.length ? t('tpsl-side-trigger-price-paren', { v0: names(ts) }) : ''}`,
    );
  }
  if (all.size <= 1 && types.triggerPriceType)
    parts.push(label([[...all][0] ?? sources.strategy]));
  return parts;
}

export function confirmTpslRows(
  tpl: TpslTemplate | undefined,
): [string, string][] {
  if (!tpl) return [[t('tpsl-tp-sl'), t('tpsl-not-set')]];
  return [
    [t('tpsl-tp-sl'), tpl.adhoc ? t('order-custom') : tpl.name],
    ...describeTemplateParts(tpl).map((seg): [string, string] => ['', seg]),
  ];
}
