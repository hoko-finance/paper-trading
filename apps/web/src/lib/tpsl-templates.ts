import type {
  ConditionalSpec,
  OptionAdhocTemplateCreate,
  OptionPanelTpslSummary,
  OptionRefSource,
  PerpAdhocTemplateCreate,
  PerpRulesLowerReason,
  PerpRulesSizing,
  PerpTriggerPriceType,
  RulesStrategyShape,
  TpslTemplate,
  TpslTemplateUpsert,
} from '@hoko/schemas';
import {
  CONDITIONAL_LIMIT_TTL_MINUTES,
  isBreakevenBackstop,
  isPremiumAxisSource,
  optionAxisFavorableUp,
  PERP_SINGLE_LEG_TRIGGER_SOURCE,
  perpLegUp,
  perpRulesCover,
  perpRulesNeedLeverage,
  perpRulesNeedNotional,
  perpRulesShape,
  perpRuleTriggerSources,
  planStoredOptionStrategy,
  planStoredPerpStrategy,
} from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import {
  backstopPlanned,
  ruleListBackstopPlanned,
  stopUncoveredText,
} from '@/lib/breakeven-backstop';
import { perpSubLotStagesOf } from '@/lib/perp-sub-lot';
import {
  optionLegPnl,
  perpLegPnl,
  type TpslLegSpec,
} from '@/lib/tpsl-preview-pnl';
import {
  describeTemplate,
  optionTemplateShape,
  type PlacedSideShape,
  sideFacets,
  sizeOf,
  stageExecution,
  stageLimitMark,
} from '@/lib/tpsl-summary';
import { optionSourceLabel } from '@/lib/trigger-source-labels';

export function useTpslTemplates() {
  return useQuery({
    queryKey: ['tpsl-templates'],
    queryFn: async ({ signal }) => {
      const res = await api.templates.$get(undefined, queryInit(signal));
      if (!res.ok) throw new Error(t('tpsl-failed-load-tp-sl-strategies'));
      return res.json();
    },
  });
}

function useInvalidateTemplates() {
  const queryClient = useQueryClient();
  return () => {
    void queryClient.invalidateQueries({ queryKey: ['tpsl-templates'] });
  };
}

async function validationMessage(res: Pick<Response, 'json'>): Promise<string> {
  try {
    const body = (await res.json()) as { message?: unknown };
    if (typeof body.message === 'string' && body.message) return body.message;
  } catch {}
  return t('tpsl-validation-failed-check-strategy-settings');
}

export function useCreateTpslTemplate() {
  const invalidate = useInvalidateTemplates();
  return useMutation({
    mutationKey: ['tpsl_template_create'],
    mutationFn: async (input: TpslTemplateUpsert) => {
      const res = await api.templates.$post({ json: input });
      if (res.status === 409)
        throw new Error(t('tpsl-strategy-limit-reached-50'));
      if (res.status === 400) throw new Error(await validationMessage(res));
      if (!res.ok)
        throw new Error(t('tpsl-failed-save-strategy-please-try-again'));
      return res.json();
    },
    onSettled: invalidate,
  });
}

const ADHOC_QUOTA_MESSAGE = () => t('tpsl-custom-tp-sl-limit-reached-past');

export function useCreatePerpAdhocTemplate() {
  return useMutation({
    mutationKey: ['tpsl_template_adhoc'],
    mutationFn: async (input: PerpAdhocTemplateCreate) => {
      const res = await api.templates.adhoc.$post({ json: input });
      if (res.status === 400) throw new Error(await validationMessage(res));
      if (res.status === 409) throw new Error(ADHOC_QUOTA_MESSAGE());
      if (!res.ok) throw new Error(t('tpsl-failed-save-tp-sl-please-try'));
      return res.json();
    },
  });
}

export function useCreateOptionAdhocTemplate() {
  return useMutation({
    mutationKey: ['tpsl_template_adhoc_option'],
    mutationFn: async (input: OptionAdhocTemplateCreate) => {
      const res = await api.templates.adhoc.option.$post({ json: input });
      if (res.status === 400) throw new Error(await validationMessage(res));
      if (res.status === 409) throw new Error(ADHOC_QUOTA_MESSAGE());
      if (!res.ok) throw new Error(t('tpsl-failed-save-tp-sl-please-try'));
      return res.json();
    },
  });
}

export function useUpdateTpslTemplate() {
  const invalidate = useInvalidateTemplates();
  return useMutation({
    mutationKey: ['tpsl_template_update'],
    mutationFn: async (vars: {
      id: string;
      input: TpslTemplateUpsert;
      expectedVersion: number;
    }) => {
      const res = await api.templates[':id'].$put({
        param: { id: vars.id },
        json: { ...vars.input, expectedVersion: vars.expectedVersion },
      });
      if (res.status === 404)
        throw new Error(t('tpsl-strategy-no-longer-exists'));
      if (res.status === 400) throw new Error(await validationMessage(res));
      if (res.status === 409) {
        throw new Error(t('tpsl-strategy-changed-elsewhere-refresh-try-again'));
      }
      if (res.status === 428)
        throw new Error(t('tpsl-page-out-date-refresh-try-again'));
      if (!res.ok)
        throw new Error(t('tpsl-failed-save-strategy-please-try-again'));
      return res.json();
    },
    onSettled: invalidate,
  });
}

export function useDeleteTpslTemplate() {
  const invalidate = useInvalidateTemplates();
  return useMutation({
    mutationKey: ['tpsl_template_delete'],
    mutationFn: async (id: string) => {
      const res = await api.templates[':id'].$delete({ param: { id } });
      if (res.status === 404)
        throw new Error(t('tpsl-strategy-no-longer-exists'));
      if (!res.ok)
        throw new Error(t('tpsl-failed-delete-strategy-please-try-again'));
    },
    onSettled: invalidate,
  });
}

export function useSetDefaultTpslTemplate() {
  const invalidate = useInvalidateTemplates();
  return useMutation({
    mutationKey: ['tpsl_template_default'],
    mutationFn: async (id: string) => {
      const res = await api.templates[':id'].default.$post({ param: { id } });
      if (res.status === 404)
        throw new Error(t('tpsl-strategy-no-longer-exists'));
      if (!res.ok)
        throw new Error(t('tpsl-failed-set-default-strategy-please-try'));
    },
    onSettled: invalidate,
  });
}

export const PREMIUM_DECAY_WARN_HOURS = 48;

export function rulesUsePremiumSource(
  tpl: Pick<TpslTemplate, 'optionRules'>,
): boolean {
  const shape = optionTemplateShape(tpl);
  if (!shape) return false;
  return (['tp', 'sl'] as const).some(
    (side) =>
      shape[side].mode !== 'none' && isPremiumAxisSource(shape.sources[side]),
  );
}

function hoursLeftInWarnWindow(
  expiryTs: number | undefined,
): number | undefined {
  if (expiryTs === undefined) return undefined;
  const msLeft = expiryTs - Date.now();
  if (msLeft <= 0 || msLeft > PREMIUM_DECAY_WARN_HOURS * 3600e3)
    return undefined;
  return Math.ceil(msLeft / 3600e3);
}

export function premiumDecayWarning(
  expiryTs: number | undefined,
): string | undefined {
  const hours = hoursLeftInWarnWindow(expiryTs);
  if (hours === undefined) return undefined;
  return t('tpsl-contract-expires-under-hours-hours-premium', { hours });
}

export function premiumDecayInForceNotice(
  expiryTs: number | undefined,
): { badge: string; detail: string } | undefined {
  const hours = hoursLeftInWarnWindow(expiryTs);
  if (hours === undefined) return undefined;
  return {
    badge: t('tpsl-expires-hours-h-stop-may-fire', { hours }),
    detail: t('tpsl-contract-expires-under-hours-hours-premium-decays', {
      hours,
    }),
  };
}

export function summaryHasPremiumSlExposure(
  s: OptionPanelTpslSummary | undefined,
): boolean {
  if (!s) return false;
  const sl = s.currentRules?.stopLoss;
  if (!sl || !isPremiumAxisSource(sl.triggerPriceSource ?? 'premium'))
    return false;
  return (
    s.exchangeAttached === true ||
    s.legs.some(
      (l) =>
        l.kind === 'sl' && (l.status === 'pending' || l.status === 'active'),
    )
  );
}

export const LIMIT_EXEC_TTL_NOTE = t(
  'tpsl-limit-executed-leg-rests-limit-order',
  { CONDITIONAL_LIMIT_TTL_MINUTES },
);

export function rulesUseLimitExec(
  tpl: Pick<TpslTemplate, 'optionRules'>,
): boolean {
  const shape = optionTemplateShape(tpl);
  return (['tp', 'sl'] as const).some((side) => {
    const sh = shape?.[side];
    return sh?.mode === 'single'
      ? sh.rule.exec === 'limit'
      : sh?.mode === 'staged' && sh.stages.some((r) => r.exec === 'limit');
  });
}

export function perpTemplateShape(
  tpl: TpslTemplate,
  sizing: PerpRulesSizing = { leverage: 1, notional: 1 },
):
  | ({ ok: true; triggerSource: PerpTriggerPriceType } & RulesStrategyShape)
  | { ok: false; reason: PerpRulesLowerReason } {
  if (!tpl.rules) {
    return {
      ok: true,
      tp: { mode: 'none' },
      sl: { mode: 'none' },
      breakeven: false,
      triggerSource: PERP_SINGLE_LEG_TRIGGER_SOURCE,
    };
  }
  const shaped = perpRulesShape(tpl.rules, sizing);
  if (!shaped.ok) return shaped;
  return {
    ok: true,
    tp: shaped.tp,
    sl: shaped.sl,
    breakeven: shaped.breakeven,
    triggerSource: perpRuleTriggerSources(tpl).strategy,
  };
}

export function templateBreakeven(tpl: TpslTemplate): boolean {
  if (tpl.rules)
    return (
      perpTemplateShape(tpl).ok && tpl.rules.some((r) => r.kind === 'breakeven')
    );
  return optionTemplateShape(tpl)?.breakeven ?? false;
}

export function sizingBasisNotice(tpl: TpslTemplate): string | undefined {
  if (tpl.scope !== 'perp' || !tpl.rules) return undefined;
  const notes = [
    perpRulesNeedLeverage(tpl.rules)
      ? t('tpsl-roi-converted-at-order-leverage')
      : undefined,
    perpRulesNeedNotional(tpl.rules)
      ? t('tpsl-pnl-converted-at-order-size')
      : undefined,
  ].filter((n): n is string => n !== undefined);
  return notes.length ? notes.join(' ') : undefined;
}

export function slUncoveredNotice(tpl: TpslTemplate): string | undefined {
  const option = tpl.rules ? undefined : optionTemplateShape(tpl);
  const raw = tpl.rules
    ? perpRulesCover(tpl.rules, 'sl')
    : option?.sl.mode === 'staged'
      ? option.sl.stages.reduce((a, r) => a + Number(r.ratio), 0)
      : option && option.sl.mode !== 'none'
        ? 100
        : 0;
  const cover = Math.round(raw * 100) / 100;
  if (cover >= 100 - 1e-9) return undefined;
  const backstop = tpl.rules
    ? ruleListBackstopPlanned(tpl.rules)
    : backstopPlanned({
        breakeven: option?.breakeven === true,
        hasTakeProfit: option !== undefined && option.tp.mode !== 'none',
        stopCoverPct: raw,
      });
  if (!(cover > 0) && !backstop) return undefined;
  return stopUncoveredText({
    cover,
    left: Math.round((100 - cover) * 100) / 100,
    backstop,
  });
}

export const TEMPLATE_NONE_ID = 'none';
export const TEMPLATE_MANAGE_ID = '__manage';
export const TEMPLATE_ADHOC_ID = '__adhoc';

export interface TpslTemplateOption {
  id: string;
  name: string;
  desc: string;
  isDefault: boolean;
  template?: TpslTemplate;
}

export const TEMPLATE_NONE_OPTION: TpslTemplateOption = {
  id: TEMPLATE_NONE_ID,
  name: t('tpsl-no-tp-sl'),
  desc: t('tpsl-order-carries-no-tp-sl-need'),
  isDefault: false,
};

export function toTemplateOptions(
  templates: TpslTemplate[] | undefined,
  scope: TpslTemplate['scope'],
  mode?: 'novice' | 'pro',
): TpslTemplateOption[] {
  const fit = (templates ?? []).filter(
    (tpl) =>
      tpl.scope === scope && (!mode || tpl.mode === mode || tpl.mode === 'all'),
  );
  const preferred = fit.find((tpl) => tpl.isDefault);
  return [
    TEMPLATE_NONE_OPTION,
    ...fit.map((tpl) => ({
      id: tpl.id,
      name: tpl.name,
      desc: describeTemplate(tpl),
      isDefault: tpl === preferred,
      template: tpl,
    })),
  ];
}

export function withAdhocOption(
  options: TpslTemplateOption[],
  adhoc: TpslTemplate | undefined,
): TpslTemplateOption[] {
  if (!adhoc) return options;
  return [
    ...options,
    {
      id: adhoc.id,
      name: t('tpsl-custom-order'),
      desc: describeTemplate(adhoc),
      isDefault: false,
      template: adhoc,
    },
  ];
}

export interface TpslPreviewCtx {
  anchorPremium?: number;
  optionType: 'call' | 'put';
  refPrices?: Partial<Record<OptionRefSource, number>>;
  premiumAnchorPerOrder?: boolean;
  fmtPremium: (n: number) => string;
  fmtUsd: (n: number) => string;
  premiumSize?: number;
  fmtPnl?: (n: number) => string;
}

export interface TpslPreviewRow {
  kind: 'tp' | 'sl';
  label: string;
  params: string;
  triggerLabel: string;
  trigger: string;
  pending: boolean;
  pnl?: { value: number; text: string };
  backstop?: true;
}

function backstopPreviewRows(
  specs: readonly ConditionalSpec[],
): TpslPreviewRow[] {
  if (!specs.some((s) => isBreakevenBackstop(s))) return [];
  return [
    {
      kind: 'sl',
      label: t('tpsl-breakeven-backstop'),
      params: '',
      triggerLabel: '',
      trigger: t('tpsl-breakeven-backstop-dormant'),
      pending: false,
      backstop: true,
    },
  ];
}

function skipReason(reason: string, premiumAnchorPerOrder?: boolean): string {
  const NO_REF = 'no_ref_price:';
  if (reason.startsWith(NO_REF)) {
    const src = reason.slice(NO_REF.length);
    if (isPremiumAxisSource(src) && premiumAnchorPerOrder)
      return t('tpsl-computed-per-opening-order-from-orders');
    if (isPremiumAxisSource(src))
      return t('tpsl-pending-order-price-not-settled-yet');
    return t('tpsl-pending-v0-unavailable-computed-from-live', {
      v0: optionSourceLabel(src),
    });
  }
  if (reason === 'rr_ratio_without_sl')
    return t('tpsl-pending-needs-single-step-stop-alongside');
  if (reason === 'sl_beyond_max_loss')
    return t('tpsl-nothing-rests-fall-zero-buyers-maximum');
  if (reason.startsWith('stage_') || reason.includes('beyond_zero'))
    return t('tpsl-cannot-execute-trigger-price-lte-0');
  return t('tpsl-pending-computed-from-live-prices-order');
}

function perpSkipReason(reason: string): string {
  if (reason === 'no_anchor')
    return t('tpsl-pending-order-price-market-data-not');
  if (reason === 'rr_ratio_without_sl')
    return t('tpsl-pending-needs-single-step-stop-alongside');
  if (reason === 'sl_beyond_max_loss')
    return t('tpsl-cannot-place-stop-distance-gte-100');
  if (reason.startsWith('stage_') || reason.includes('beyond_zero'))
    return t('tpsl-cannot-execute-trigger-price-lte-0');
  return t('tpsl-incomplete-parameters-check-them-strategy-page');
}

export interface TpslPerpPreviewCtx {
  perp: {
    side: 'buy' | 'sell';
    anchorPrice?: number;
    tickSize?: number;
    leverage?: number;
    quantity?: number;
  };
  fmtPrice: (n: number) => string;
  fmtPnl?: (n: number) => string;
}

export function perpSubLotStages(
  tpl: TpslTemplate,
  baseQty: number,
  lotSize: number,
  minSize = 0,
): { kind: 'tp' | 'sl'; label: string; ratio: number; qty: number }[] {
  const shape = perpTemplateShape(tpl);
  if (!shape.ok) return [];
  return perpSubLotStagesOf(shape, baseQty, lotSize, minSize).map((s) => {
    const name = s.kind === 'tp' ? t('perp-take-profit') : t('perp-stop-loss');
    const label =
      s.stage === 'whole'
        ? name
        : s.stage === 'tail'
          ? t('tpsl-name-trailing-tail', { name })
          : t('tpsl-name-step-v1', { name, v1: s.stage + 1 });
    return { kind: s.kind, label, ratio: s.ratio, qty: s.qty };
  });
}

function legParams(
  shape: PlacedSideShape,
  kind: 'tp' | 'sl',
  signs: { legSign: string; favorSign: string },
  facets: string,
  stageIdx?: number,
  slTrailsFromEntry = false,
): string {
  const { legSign, favorSign } = signs;
  const staged = shape.mode === 'staged' ? shape : undefined;
  const stage = stageIdx === undefined ? undefined : staged?.stages[stageIdx];
  const tail =
    staged?.tail && stageIdx === staged.stages.length ? staged.tail : undefined;
  const trailing = shape.mode === 'trailing' ? shape : undefined;
  const actOf = (r: { act?: string | undefined }) =>
    kind === 'sl' ? undefined : r.act;
  const fromEntry =
    trailing !== undefined && kind === 'sl' && slTrailsFromEntry;
  const tailFromEntry =
    tail !== undefined && kind === 'sl' && slTrailsFromEntry;
  const priced = (r: { basis: string }) => r.basis === 'price';
  const head = tailFromEntry
    ? (tail.cbMode === 'spread'
        ? t('tpsl-trail-from-entry-retrace-abs', { cb: tail.cb })
        : t('tpsl-trail-from-entry-retrace-trailingoffset', {
            trailingOffset: tail.cb,
          })) + t('tpsl-trailing-close-ratio-suffix', { ratio: tail.ratio })
    : tail
      ? tail.cbMode === 'spread'
        ? t('tpsl-activate-favorsign-value-retrace-abs-close', {
            favorSign,
            value: actOf(tail) ?? '',
            cb: tail.cb,
            ratio: tail.ratio,
          })
        : t('tpsl-activate-favorsign-value-retrace-trailingoffset-close', {
            favorSign,
            value: actOf(tail) ?? '',
            trailingOffset: tail.cb,
            ratio: tail.ratio,
          })
      : staged
        ? stage
          ? (priced(stage)
              ? t('tpsl-trigger-price-close-ratio', {
                  price: stage.value,
                  ratio: stage.ratio,
                })
              : t('tpsl-legsign-value-close-ratio', {
                  legSign,
                  value: stage.value,
                  ratio: stage.ratio,
                })) + stageLimitMark(stageExecution(stage))
          : staged.stages
              .map(
                (s) =>
                  (priced(s)
                    ? t('tpsl-trigger-price-close-ratio-compact', {
                        price: s.value,
                        ratio: s.ratio,
                      })
                    : t('tpsl-legsign-value-close-ratio-compact', {
                        legSign,
                        value: s.value,
                        ratio: s.ratio,
                      })) + stageLimitMark(stageExecution(s)),
              )
              .join(' / ')
        : fromEntry
          ? trailing.rule.cbMode === 'spread'
            ? t('tpsl-trail-from-entry-retrace-abs', {
                cb: trailing.rule.cb,
              })
            : t('tpsl-trail-from-entry-retrace-trailingoffset', {
                trailingOffset: trailing.rule.cb,
              })
          : trailing
            ? trailing.rule.cbMode === 'spread'
              ? t('tpsl-activates-favorsign-value-retrace-abs', {
                  favorSign,
                  value: actOf(trailing.rule),
                  cb: trailing.rule.cb,
                })
              : t('tpsl-activates-favorsign-value-trailingoffset-retracement', {
                  favorSign,
                  value: actOf(trailing.rule),
                  trailingOffset: trailing.rule.cb,
                })
            : shape.mode === 'single' && priced(shape.rule)
              ? t('tpsl-trigger-price', { price: shape.rule.value })
              : `${legSign}${shape.mode === 'single' ? sizeOf(shape.rule) : undefined}%`;
  const note =
    trailing && kind === 'sl' && !fromEntry
      ? t('tpsl-no-stop-level-before-activation')
      : '';
  const ratio = trailing?.partial
    ? t('tpsl-trailing-close-ratio-suffix', { ratio: trailing.rule.ratio })
    : '';
  return `${head}${ratio}${note}${facets ? ` · ${facets}` : ''}`;
}

function fmtLegPnl(
  value: number | undefined,
  fmt: ((n: number) => string) | undefined,
): { value: number; text: string } | undefined {
  return value !== undefined && fmt ? { value, text: fmt(value) } : undefined;
}

export function previewTpslLegs(
  tpl: TpslTemplate,
  ctx: TpslPreviewCtx | TpslPerpPreviewCtx,
): TpslPreviewRow[] {
  if ('perp' in ctx)
    return tpl.scope === 'perp' ? previewPerpLegs(tpl, ctx) : [];
  if (tpl.scope !== 'option') return [];
  const shape = optionTemplateShape(tpl);
  const deferred: { leg: 'takeProfit' | 'stopLoss' }[] = [];
  if (shape && shape.tp.mode !== 'none') deferred.push({ leg: 'takeProfit' });
  if (shape && shape.sl.mode !== 'none') deferred.push({ leg: 'stopLoss' });
  if (!shape || !deferred.length || !tpl.optionRules) return [];

  const { specs, skipped } = planStoredOptionStrategy(
    { breakevenAfterTp: false, optionRules: tpl.optionRules },
    {
      anchorPremium: String(ctx.anchorPremium ?? 0),
      optionType: ctx.optionType,
      refPrices: Object.fromEntries(
        Object.entries(ctx.refPrices ?? {})
          .filter(([, v]) => typeof v === 'number' && v > 0)
          .map(([k, v]) => [k, String(v)]),
      ),
    },
    { legs: deferred.map((d) => d.leg) },
  );

  const rows: TpslPreviewRow[] = [];
  for (const leg of deferred) {
    const kind = leg.leg === 'takeProfit' ? ('tp' as const) : ('sl' as const);
    const rule = shape[kind];
    if (rule.mode === 'none') continue;
    const source = shape.sources[kind];
    const name = kind === 'tp' ? t('perp-take-profit') : t('perp-stop-loss');
    const favorableUp = optionAxisFavorableUp(source, ctx.optionType);
    const favorSign = favorableUp ? '+' : '-';
    const legSign =
      kind === 'tp' ? favorSign : favorableUp ? '-' : ('+' as const);
    const facets = sideFacets(rule, source, tpl.scope).join(' · ');
    const legSpecs = specs.filter(
      (s): s is TpslLegSpec =>
        s.kind === kind && s.trigger !== undefined && !isBreakevenBackstop(s),
    );
    const fmtPrice = (price: string, specSource: string) =>
      isPremiumAxisSource(specSource)
        ? ctx.fmtPremium(Number(price))
        : ctx.fmtUsd(Number(price));
    const paramsOf = (stageIdx?: number) =>
      legParams(rule, kind, { legSign, favorSign }, facets, stageIdx, true);

    if (!legSpecs.length) {
      const reason = skipped.find((s) => s.leg === leg.leg)?.reason ?? '';
      rows.push({
        kind,
        label: name,
        params: paramsOf(),
        triggerLabel: '',
        trigger: skipReason(reason, ctx.premiumAnchorPerOrder),
        pending: true,
      });
      continue;
    }

    for (const spec of legSpecs) {
      const pnl = fmtLegPnl(optionLegPnl(spec, ctx), ctx.fmtPnl);
      rows.push({
        kind,
        label:
          spec.stageIndex !== undefined
            ? spec.trailing
              ? t('tpsl-name-trailing-tail', { name })
              : t('tpsl-name-step-v1', { name, v1: spec.stageIndex + 1 })
            : name,
        params: paramsOf(spec.stageIndex),
        triggerLabel: spec.trailing?.hardStopPrice
          ? t('tpsl-initial-stop-line')
          : spec.trailing
            ? t('tpsl-activation-price')
            : t('positions-trigger-price'),
        trigger: fmtPrice(
          spec.trailing?.hardStopPrice ??
            spec.trailing?.activationPrice ??
            spec.trigger.price ??
            '',
          spec.trigger.source,
        ),
        pending: false,
        ...(pnl ? { pnl } : {}),
      });
    }
  }
  rows.push(...backstopPreviewRows(specs));
  return rows;
}

function previewPerpLegs(
  tpl: TpslTemplate,
  ctx: TpslPerpPreviewCtx,
): TpslPreviewRow[] {
  const { quantity, leverage } = ctx.perp;
  const anchor = ctx.perp.anchorPrice;
  const sizing = {
    leverage,
    ...(anchor && quantity ? { notional: anchor * quantity } : {}),
  };
  const shape = perpTemplateShape(tpl, sizing);
  if (!shape.ok) return [];
  const legs: ('takeProfit' | 'stopLoss')[] = [];
  if (shape.tp.mode !== 'none') legs.push('takeProfit');
  if (shape.sl.mode !== 'none') legs.push('stopLoss');
  if (!legs.length) return [];

  const { side, anchorPrice, tickSize } = ctx.perp;
  const planned = planStoredPerpStrategy(
    tpl,
    {
      market: 'perp',
      side,
      anchorPrice: String(anchorPrice && anchorPrice > 0 ? anchorPrice : 0),
      ...(tickSize && tickSize > 0 ? { tickSize } : {}),
    },
    { sizing },
  );
  if (!planned.ok) return [];
  const { specs, skipped } = planned;

  const rows: TpslPreviewRow[] = [];
  const favorSign = side === 'buy' ? '+' : '-';
  for (const leg of legs) {
    const kind = leg === 'takeProfit' ? ('tp' as const) : ('sl' as const);
    const rule = shape[kind];
    if (rule.mode === 'none') continue;
    const name = kind === 'tp' ? t('perp-take-profit') : t('perp-stop-loss');
    const legSign = perpLegUp(leg, side) ? '+' : '-';
    const facets = sideFacets(rule, undefined, tpl.scope).join(' · ');
    const legSpecs = specs.filter(
      (s): s is TpslLegSpec =>
        s.kind === kind && s.trigger !== undefined && !isBreakevenBackstop(s),
    );
    const paramsOf = (stageIdx?: number) =>
      legParams(rule, kind, { legSign, favorSign }, facets, stageIdx, true);

    if (!legSpecs.length) {
      const reason = skipped.find((s) => s.leg === leg)?.reason ?? '';
      rows.push({
        kind,
        label: name,
        params: paramsOf(),
        triggerLabel: '',
        trigger: perpSkipReason(reason),
        pending: true,
      });
      continue;
    }
    for (const spec of legSpecs) {
      const pnl = fmtLegPnl(perpLegPnl(spec, ctx.perp), ctx.fmtPnl);
      rows.push({
        kind,
        label:
          spec.stageIndex !== undefined && rule.mode === 'staged'
            ? spec.trailing
              ? t('tpsl-name-trailing-tail', { name })
              : t('tpsl-name-step-v1', { name, v1: spec.stageIndex + 1 })
            : name,
        params: paramsOf(spec.stageIndex),
        triggerLabel: spec.trailing?.hardStopPrice
          ? t('tpsl-initial-stop-line')
          : spec.trailing
            ? t('tpsl-activation-price')
            : t('positions-trigger-price'),
        trigger: ctx.fmtPrice(
          Number(
            spec.trailing?.hardStopPrice ??
              spec.trailing?.activationPrice ??
              spec.trigger.price,
          ),
        ),
        pending: false,
        ...(pnl ? { pnl } : {}),
      });
    }
  }
  rows.push(...backstopPreviewRows(specs));
  return rows;
}
