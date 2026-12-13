import type {
  ExchangeId,
  PerpTpslRule,
  PerpTriggerPriceType,
  TpslTemplate,
} from '@hoko/schemas';
import { displaySymbol, perpRuleTriggerSources } from '@hoko/schemas';
import { cn, Switch, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { Info } from 'lucide-react';
import type { ReactNode } from 'react';
import { useId, useState } from 'react';
import { DisabledHint } from '@/components/hint';
import {
  MODAL_FOOT,
  MODAL_HEAD,
  MODAL_SCROLL,
  ModalSheet,
} from '@/components/modal-sheet';
import { BackstopPreviewNote } from '@/components/tpsl/breakeven-backstop';
import { PositionTpslEditor } from '@/components/tpsl/position-tpsl-editor';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  type AdhocRulesError,
  type AdhocSeeds,
  adhocBackstopPlanned,
  adhocBreakevenBlocker,
  adhocLadderBlocker,
  adhocNewRuleInit,
  adhocRulesToDrafts,
  adhocSourceGroup,
  draftsToAdhocRules,
  rebaseAdhocDrafts,
} from '@/lib/perp-adhoc-rules';
import { fmtSize, parsePerpSymbol } from '@/lib/perp-format';
import {
  PERP_RULES_LOWER_REASON_TEXT,
  usePerpPriceGrid,
} from '@/lib/perp-orders';
import type { PositionCtx, PositionRuleDraft } from '@/lib/position-tpsl-rules';
import { fmtPrice } from '@/lib/price-format';
import { useCreatePerpAdhocTemplate } from '@/lib/tpsl-templates';

export const ADHOC_ERROR_TEXT: Record<AdhocRulesError, string> = {
  ...PERP_RULES_LOWER_REASON_TEXT,
  no_anchor: t('tpsl-no-price-anchor-yet-wait-moment'),
  incomplete: t('tpsl-incomplete'),
  wrong_side: t('tpsl-trigger-price-wrong-side'),
  mixed_sources: t('tpsl-fixed-tp-fixed-sl-trailing-each-share-one-trigger'),
  bad_ratio: t('tpsl-close-size-must-above-0-no'),
  sl_too_far: t('tpsl-stop-distance-must-under-100'),
  bad_offset: t('tpsl-max-slippage-must-between-0-100'),
  breakeven_no_take_profit: t('perp-breakeven-needs-take-profit'),
  breakeven_tp_closes_all: t('perp-breakeven-tp-closes-all'),
  breakeven_ladder_tp_not_fixed: t('tpsl-ladder-tp-not-fixed'),
  breakeven_ladder_too_few_rungs: t('tpsl-ladder-too-few-rungs'),
};

export interface PerpAdhocState {
  template: TpslTemplate;
  rules: PerpTpslRule[];
  triggerPriceType: PerpTriggerPriceType;
  tpTriggerPriceType?: PerpTriggerPriceType | undefined;
  slTriggerPriceType?: PerpTriggerPriceType | undefined;
  drafts: PositionRuleDraft[];
  breakeven: boolean;
  ladder?: boolean | undefined;
}

export function PerpAdhocTpslDialog({
  exchange,
  symbol,
  tick,
  anchor,
  anchorLabel,
  leverage,
  qty,
  side,
  sideToggle,
  initial,
  onConfirm,
  onClose,
}: {
  exchange: ExchangeId | undefined;
  symbol: string;
  tick: string | undefined;
  anchor: number;
  anchorLabel: string;
  leverage: number;
  qty: number;
  side: 'buy' | 'sell';
  sideToggle: ReactNode;
  initial: PerpAdhocState | undefined;
  onConfirm: (state: PerpAdhocState) => void;
  onClose: () => void;
}) {
  const { base, quote } = parsePerpSymbol(symbol);
  const { priceDp } = usePerpPriceGrid(exchange, symbol, tick);
  const create = useCreatePerpAdhocTemplate();
  const ctx: PositionCtx = {
    entry: anchor,
    lev: leverage > 0 ? leverage : 1,
    qty,
    long: side === 'buy',
  };
  const [draftState, setDraftState] = useState<{
    rules: PositionRuleDraft[];
    seeds: AdhocSeeds;
    base: PositionCtx | undefined;
  }>(() => ({ rules: [], seeds: {}, base: undefined }));
  const { rules, seeds } = draftState;
  if (anchor > 0 && draftState.base === undefined) {
    const seeded = initial
      ? adhocRulesToDrafts(
          initial.rules,
          perpRuleTriggerSources(initial),
          ctx,
          priceDp,
          initial.drafts,
        )
      : { drafts: [], seeds: {} };
    setDraftState({ rules: seeded.drafts, seeds: seeded.seeds, base: ctx });
  } else if (
    anchor > 0 &&
    draftState.base !== undefined &&
    (draftState.base.long !== ctx.long || draftState.base.lev !== ctx.lev)
  ) {
    const next = rebaseAdhocDrafts(
      rules,
      seeds,
      { ...draftState.base, entry: anchor, qty },
      ctx,
      priceDp,
    );
    setDraftState({ rules: next.drafts, seeds: next.seeds, base: ctx });
  }
  const setRules = (next: PositionRuleDraft[]) =>
    setDraftState((s) => ({ ...s, rules: next }));
  const [breakeven, setBreakeven] = useState(initial?.breakeven ?? false);
  const breakevenBlocker = adhocBreakevenBlocker(rules, ctx);
  const [ladder, setLadder] = useState(initial?.ladder ?? false);
  const ladderBlocker = adhocLadderBlocker(rules, ctx);

  const onChange = (next: PositionRuleDraft[]) => {
    const changed = next.find((r) => {
      const prev = rules.find((p) => p.id === r.id);
      return prev !== undefined && prev.src !== r.src;
    });
    const group = changed ? adhocSourceGroup(changed) : undefined;
    setRules(
      changed
        ? next.map((r) =>
            adhocSourceGroup(r) === group ? { ...r, src: changed.src } : r,
          )
        : next,
    );
  };

  const result = draftsToAdhocRules(rules, ctx, breakeven, seeds, ladder);
  const roiFrozen = rules.some(
    (r) => r.kind === 'trailing' || r.basis === 'roi',
  );
  const problem =
    rules.length === 0
      ? t('tpsl-add-least-one-take-profit-stop')
      : result.ok
        ? undefined
        : ADHOC_ERROR_TEXT[result.reason];
  const canSubmit = result.ok && !create.isPending;

  const submit = () => {
    if (!result.ok || create.isPending) return;
    create.mutate(
      {
        rules: result.rules,
        triggerPriceType: result.triggerPriceType,
        ...(result.tpTriggerPriceType
          ? { tpTriggerPriceType: result.tpTriggerPriceType }
          : {}),
        ...(result.slTriggerPriceType
          ? { slTriggerPriceType: result.slTriggerPriceType }
          : {}),
      },
      {
        onSuccess: (tpl) =>
          onConfirm({
            template: tpl,
            rules: result.rules,
            triggerPriceType: result.triggerPriceType,
            tpTriggerPriceType: result.tpTriggerPriceType,
            slTriggerPriceType: result.slTriggerPriceType,
            drafts: rules.map((r) => ({ ...r, open: false })),
            breakeven,
            ...(breakeven && ladder ? { ladder: true } : {}),
          }),
      },
    );
  };

  return (
    <ModalSheet
      onClose={onClose}
      closable={!create.isPending}
      className='md:w-125'
    >
      <div className={MODAL_HEAD}>
        <div className='mb-1 font-bold text-base'>{t('tpsl-custom-tp-sl')}</div>
        <div className='mb-3 text-[12px] text-muted-foreground'>
          {t('tpsl-applies-order-only-not-saved-strategy')}
        </div>
        <div className='mb-3 flex flex-col gap-1.5'>
          <div className='flex items-center justify-between gap-3'>
            <span className='font-semibold text-[13px]'>
              {displaySymbol(symbol)}
              {leverage > 0 ? ` · ${leverage}x` : ''}
            </span>
            <span className='w-28'>{sideToggle}</span>
          </div>
          {(
            [
              [anchorLabel, anchor > 0 ? fmtPrice(anchor, tick) : '—'],
              [
                t('perp-order-size-col'),
                qty > 0 ? `${fmtSize(String(qty))} ${base}` : '—',
              ],
            ] as const
          ).map(([k, v]) => (
            <div key={k} className='flex items-baseline justify-between gap-3'>
              <span className='text-[11.5px] text-muted-foreground'>{k}</span>
              <span className='font-mono text-[11.5px]'>{v}</span>
            </div>
          ))}
        </div>
      </div>
      <div className={MODAL_SCROLL}>
        {anchor > 0 ? (
          <PositionTpslEditor
            rules={rules}
            ctx={ctx}
            base={base}
            quote={quote}
            priceDp={priceDp}
            refPrice={anchor}
            refLabel={anchorLabel}
            carrierOf={() => undefined}
            overAllocation='firstCome'
            limitMode='offsetPct'
            allowQtyPct
            slTrailsFromEntry
            newRuleInit={adhocNewRuleInit(rules)}
            onChange={onChange}
            footnote={false}
          />
        ) : (
          <div className='rounded-md border border-input p-3 text-[11px] text-faint leading-relaxed'>
            {ADHOC_ERROR_TEXT.no_anchor}
          </div>
        )}
        {anchor > 0 ? (
          <div className='mt-4 flex flex-col gap-1'>
            <AdhocBreakevenToggle
              checked={breakeven}
              blocker={breakevenBlocker}
              onChange={setBreakeven}
            />
            {breakeven && !breakevenBlocker ? (
              <AdhocLadderToggle
                checked={ladder}
                blocker={ladderBlocker}
                onChange={setLadder}
              />
            ) : null}
            {!breakevenBlocker &&
            adhocBackstopPlanned(rules, ctx, breakeven) ? (
              <BackstopPreviewNote
                className='pl-5.5'
                noStop={!rules.some((r) => r.side === 'sl')}
              />
            ) : null}
            <div className='mt-3 text-[10.5px] text-faint leading-relaxed'>
              {tNodes('tpsl-confirm-triggers-saved-change-from-v0', {
                v0: <b>{anchorLabel}</b>,
                v1: fmtPrice(anchor, tick),
              })}
            </div>
            {roiFrozen ? (
              <div className='text-[10.5px] text-faint leading-relaxed'>
                {t('tpsl-roi-values-including-trailing-activation-converted', {
                  lev: ctx.lev,
                })}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className={MODAL_FOOT}>
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={onClose}
            disabled={create.isPending}
            className='basis-24 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-cancel')}
          </button>
          <DisabledHint
            text={create.isPending ? undefined : problem}
            className='flex-1'
          >
            <button
              type='button'
              onClick={submit}
              disabled={!canSubmit}
              className='w-full rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-108 disabled:opacity-60'
            >
              {create.isPending
                ? t('tpsl-saving')
                : (problem ?? t('tpsl-confirm'))}
            </button>
          </DisabledHint>
        </div>
        {create.isError ? (
          <div className='mt-2 text-[10.5px] text-destructive leading-relaxed'>
            {create.error.message}
          </div>
        ) : null}
      </div>
    </ModalSheet>
  );
}

function AdhocLadderToggle({
  checked,
  blocker,
  onChange,
}: {
  checked: boolean;
  blocker: ReturnType<typeof adhocLadderBlocker>;
  onChange: (checked: boolean) => void;
}) {
  const id = useId();
  return (
    <div className='flex flex-col gap-0.5 pl-5.5'>
      <div className='flex items-center gap-2 text-xs'>
        <Switch
          id={id}
          checked={checked}
          disabled={!checked && blocker !== undefined}
          onCheckedChange={onChange}
        />
        <label
          htmlFor={id}
          className={cn(
            blocker && !checked
              ? 'cursor-not-allowed text-faint'
              : 'cursor-pointer',
          )}
        >
          {t('tpsl-ladder-switch')}
        </label>
        <Tooltip>
          <TooltipTrigger asChild>
            <Info
              className='size-3.5 text-faint'
              aria-label={t('tpsl-ladder-tip')}
            />
          </TooltipTrigger>
          <TooltipContent className='max-w-64 leading-relaxed'>
            {t('tpsl-ladder-tip')}
          </TooltipContent>
        </Tooltip>
      </div>
      {blocker ? (
        <span
          className={cn(
            'text-[10.5px] leading-relaxed',
            checked ? 'text-warning' : 'text-faint',
          )}
        >
          {ADHOC_ERROR_TEXT[blocker]}
        </span>
      ) : null}
    </div>
  );
}

export function AdhocBreakevenToggle({
  checked,
  blocker,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  blocker: ReturnType<typeof adhocBreakevenBlocker>;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <label
          className={cn(
            'flex pointer-coarse:min-h-9 w-fit items-center gap-2 py-0.5 text-xs',
            disabled || (blocker && !checked)
              ? 'cursor-not-allowed text-faint'
              : 'cursor-pointer',
          )}
        >
          <input
            type='checkbox'
            checked={checked}
            disabled={disabled || (!checked && blocker !== undefined)}
            onChange={(e) => onChange(e.target.checked)}
            className='size-3.5 accent-primary'
          />
          {t('tpsl-after-first-take-profit-fills-move-stop')}
        </label>
      </TooltipTrigger>
      <TooltipContent className='max-w-64 leading-relaxed'>
        <span className='flex flex-col gap-1'>
          {blocker ? <span>{ADHOC_ERROR_TEXT[blocker]}</span> : null}
          <span>{t('tpsl-break-even-price-entry-price-adjusted')}</span>
        </span>
      </TooltipContent>
    </Tooltip>
  );
}
