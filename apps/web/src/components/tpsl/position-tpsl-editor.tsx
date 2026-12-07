import { cn } from '@hoko/ui';
import type { ReactNode } from 'react';
import { InfoTip } from '@/components/stat-row';
import {
  PositionTpslRuleCard,
  type QtyField,
  type RuleCarrier,
  type RuleFacts,
  type RuleLocks,
} from '@/components/tpsl/position-tpsl-rule-card';
import { t } from '@/i18n';
import {
  type LimitMode,
  nativeRuleId,
  newRule,
  overAllocated,
  type PositionCtx,
  type PositionRuleDraft,
  patchRuleDraft,
  type RuleExec,
  type RuleKind,
  type RuleScale,
  type RuleSide,
  type RuleSource,
  sortByTriggerOrder,
  usedQty,
} from '@/lib/position-tpsl-rules';

export function PositionTpslEditor({
  rules,
  ctx,
  base,
  quote,
  priceDp,
  exactSummaryPrice,
  fmtPnl,
  refPrice,
  refLabel,
  ctxOf,
  refPriceOf,
  refLabelOf,
  hidePnlOf,
  carrierOf,
  locksOf,
  kinds = ['fixed', 'trailing'],
  addKinds = kinds,
  sources,
  execs,
  limitMode,
  scale = 'absolute',
  allowQtyPct,
  allowHardStop,
  slTrailsFromEntry,
  overAllocation = 'drop',
  factsOf,
  maxPerSide = 10,
  sides = ['tp', 'sl'],
  newRuleInit,
  limitPrefill,
  onChange,
  noteOf,
  footnote,
  sideHelp,
  qtyField,
  qtyAlloc,
  pnlCtx,
}: {
  rules: PositionRuleDraft[];
  ctx: PositionCtx;
  base: string;
  quote: string;
  priceDp: number;
  exactSummaryPrice?: boolean | undefined;
  fmtPnl?: ((n: number) => string) | undefined;
  refPrice?: number | undefined;
  refLabel?: string | undefined;
  ctxOf?: ((rule: PositionRuleDraft) => PositionCtx) | undefined;
  refPriceOf?: ((rule: PositionRuleDraft) => number | undefined) | undefined;
  refLabelOf?: ((rule: PositionRuleDraft) => string | undefined) | undefined;
  hidePnlOf?: ((rule: PositionRuleDraft) => boolean) | undefined;
  carrierOf?: (rule: PositionRuleDraft) => RuleCarrier | undefined;
  locksOf?: (rule: PositionRuleDraft) => RuleLocks;
  kinds?: RuleKind[];
  addKinds?: RuleKind[];
  sources?: RuleSource[];
  execs?: RuleExec[];
  limitMode?: LimitMode;
  scale?: RuleScale;
  allowQtyPct?: boolean;
  allowHardStop?: boolean;
  slTrailsFromEntry?: boolean;
  overAllocation?: 'drop' | 'firstCome';
  factsOf?: ((rule: PositionRuleDraft) => RuleFacts) | undefined;
  maxPerSide?: number;
  sides?: RuleSide[];
  limitPrefill?: string | undefined;
  newRuleInit?:
    | Partial<PositionRuleDraft>
    | ((side: RuleSide, kind: RuleKind) => Partial<PositionRuleDraft>)
    | undefined;
  onChange: (rules: PositionRuleDraft[]) => void;
  noteOf?: (rule: PositionRuleDraft) => ReactNode;
  footnote?: ReactNode | false;
  sideHelp?: Partial<Record<RuleSide, string>> | undefined;
  qtyField?: QtyField | undefined;
  qtyAlloc?:
    | ((rules: PositionRuleDraft[]) => { used: string; cap: string })
    | undefined;
  pnlCtx?: PositionCtx | undefined;
}) {
  const set = (id: string, patch: Partial<PositionRuleDraft>) =>
    onChange(
      rules.map((r) =>
        r.id === id ? patchRuleDraft(r, patch, limitPrefill) : r,
      ),
    );
  const remove = (id: string) => onChange(rules.filter((r) => r.id !== id));
  const add = (side: RuleSide, kind: RuleKind) =>
    onChange([
      ...rules,
      newRule(
        side,
        kind,
        typeof newRuleInit === 'function'
          ? newRuleInit(side, kind)
          : (newRuleInit ?? {}),
      ),
    ]);

  return (
    <div className='flex flex-col gap-4'>
      {sides.map((side) => {
        const isTp = side === 'tp';
        const mine = rules.filter((r) => r.side === side);
        const ordered = sortByTriggerOrder(ctx, mine, scale);
        const native = nativeRuleId(ctx, mine);
        const used = usedQty(mine, ctx);
        const cap = scale === 'relative' ? 100 : ctx.qty;
        const capUnit = scale === 'relative' ? '%' : base;
        const over = overAllocated(used, cap);
        const full = mine.length >= maxPerSide;
        const alloc = qtyAlloc
          ? qtyAlloc(mine)
          : { used: String(used), cap: `${cap} ${capUnit}` };
        return (
          <section key={side} className='flex flex-col gap-2.5'>
            <div className='flex items-center justify-between gap-3'>
              <div className='flex items-center gap-2'>
                <span
                  className={cn(
                    'rounded px-1.75 py-0.75 font-semibold text-[10.5px]',
                    isTp ? 'bg-up-muted text-up' : 'bg-down-muted text-down',
                  )}
                >
                  {isTp ? t('perp-take-profit') : t('perp-stop-loss')}
                </span>
                <span className='font-mono text-[11px] text-faint'>
                  {t('tpsl-n-rule', { n: mine.length })}
                </span>
                {sideHelp?.[side] ? (
                  <InfoTip text={sideHelp[side]} icon='help' />
                ) : null}
              </div>
              <div className='flex min-w-0 flex-1 items-center justify-end gap-2 sm:min-w-50'>
                <span className='whitespace-nowrap text-[11px] text-faint'>
                  {t('tpsl-allocated')}
                </span>
                <div className='h-1 min-w-0 max-w-40 flex-1 overflow-hidden rounded-sm bg-border'>
                  <div
                    className={cn(
                      'h-full rounded-sm',
                      over ? 'bg-warning' : isTp ? 'bg-up' : 'bg-down',
                    )}
                    style={{
                      width: `${cap > 0 ? Math.min(100, (used / cap) * 100) : 0}%`,
                    }}
                  />
                </div>
                <span
                  className={cn(
                    'whitespace-nowrap font-mono text-[11px]',
                    over ? 'text-warning' : 'text-faint',
                  )}
                >
                  {alloc.used} / {alloc.cap}
                </span>
              </div>
            </div>
            {over ? (
              <div className='text-[10.5px] text-warning'>
                {overAllocation === 'firstCome'
                  ? t('tpsl-allocation-exceeds-position-legs-execute-first')
                  : scale === 'relative'
                    ? t('tpsl-allocated-share-exceeds-100-excess-not')
                    : t('tpsl-allocated-size-exceeds-position-excess-not')}
              </div>
            ) : null}

            {mine.length === 0 ? (
              <div className='rounded-lg border border-border border-dashed p-3.5 text-center text-[11.5px] text-faint'>
                {isTp
                  ? t('tpsl-no-take-profit')
                  : t('tpsl-no-stop-loss-position-has-no')}
              </div>
            ) : null}

            {ordered.map((r, i) => (
              <PositionTpslRuleCard
                key={r.id}
                rule={r}
                index={i + 1}
                ctx={ctxOf?.(r) ?? ctx}
                base={base}
                quote={quote}
                priceDp={priceDp}
                {...(exactSummaryPrice ? { exactSummaryPrice } : {})}
                fmtPnl={fmtPnl}
                refPrice={refPriceOf ? refPriceOf(r) : refPrice}
                refLabel={refLabelOf?.(r) ?? refLabel}
                carrier={
                  carrierOf
                    ? carrierOf(r)
                    : r.id === native
                      ? 'exchange'
                      : 'platform'
                }
                locks={locksOf?.(r) ?? {}}
                kinds={kinds}
                {...(sources ? { sources } : {})}
                {...(execs ? { execs } : {})}
                {...(limitMode ? { limitMode } : {})}
                scale={scale}
                {...(allowQtyPct ? { allowQtyPct } : {})}
                {...(allowHardStop ? { allowHardStop } : {})}
                {...(slTrailsFromEntry ? { slTrailsFromEntry } : {})}
                {...factsOf?.(r)}
                note={noteOf?.(r)}
                hidePnl={hidePnlOf?.(r)}
                qtyField={qtyField}
                pnlCtx={pnlCtx}
                onChange={(patch) => set(r.id, patch)}
                onToggle={() => set(r.id, { open: !r.open })}
                onRemove={locksOf?.(r).remove ? undefined : () => remove(r.id)}
              />
            ))}

            {addKinds.length ? (
              <div className='flex gap-2'>
                {addKinds.includes('fixed') ? (
                  <button
                    type='button'
                    disabled={full}
                    onClick={() => add(side, 'fixed')}
                    className={cn(
                      'tap-h min-w-0 flex-1 basis-0 whitespace-nowrap rounded-md border border-input border-dashed py-2 text-[11.5px] disabled:opacity-40',
                      isTp ? 'text-up' : 'text-down',
                    )}
                  >
                    {isTp
                      ? t('tpsl-fixed-take-profit')
                      : t('tpsl-fixed-stop-loss')}
                  </button>
                ) : null}
                {addKinds.includes('trailing') ? (
                  <button
                    type='button'
                    disabled={full}
                    onClick={() => add(side, 'trailing')}
                    className='tap-h min-w-0 flex-1 basis-0 whitespace-nowrap rounded-md border border-input border-dashed py-2 text-[11.5px] text-muted-foreground disabled:opacity-40'
                  >
                    {isTp
                      ? t('tpsl-trailing-take-profit')
                      : t('tpsl-trailing-stop-loss')}
                  </button>
                ) : null}
              </div>
            ) : null}
          </section>
        );
      })}
      {footnote ? (
        <div className='text-[10.5px] text-faint leading-relaxed'>
          {footnote}
        </div>
      ) : null}
    </div>
  );
}
