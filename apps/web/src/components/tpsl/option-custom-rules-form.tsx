import {
  type ExchangeId,
  isPremiumAxisSource,
  OPTION_LIMIT_OFFSET_PREFILL,
  type OptionUnderlying,
  PERP_RULES_MAX_STAGES,
  type TpslRulesUpsert,
} from '@hoko/schemas';
import { cn, Tooltip, TooltipContent, TooltipTrigger } from '@hoko/ui';
import { useEffect, useMemo, useRef, useState } from 'react';
import { PositionTpslEditor } from '@/components/tpsl/position-tpsl-editor';
import { useOptionCloseQtyField } from '@/hooks/use-option-close-qty-field';
import { useLiveOptionMark } from '@/hooks/use-option-market';
import { t } from '@/i18n';
import { backstopPlanned, stopUncoveredText } from '@/lib/breakeven-backstop';
import { BREAKEVEN_BLOCKER_TEXT } from '@/lib/breakeven-blocker-text';
import { snapCloseQty } from '@/lib/option-close-qty';
import {
  crossTriggerPrice,
  draftsBreakevenBlocker,
  draftsFromUpsert,
  draftsToRuleList,
  optionNewRuleInit,
  premiumSideRef,
  unnameableSource,
} from '@/lib/option-custom-rules';
import { decStr, fmtPnlNum, parseOptionSymbol } from '@/lib/option-format';
import { useOptionRefPrices } from '@/lib/option-ref-prices';
import { OPTION_RULES_LOWER_REASON_TEXT } from '@/lib/option-rule-gate';
import {
  callbackValid,
  type PositionCtx,
  type PositionRuleDraft,
  pnum,
  type RuleSource,
  ruleComplete,
  triggerSideError,
} from '@/lib/position-tpsl-rules';
import { sideCover, sideUncovered } from '@/lib/tpsl-rule-cover';
import { LIMIT_EXEC_TTL_NOTE } from '@/lib/tpsl-templates';
import {
  optionSourceLabel,
  tpslTriggerSources,
} from '@/lib/trigger-source-labels';

export function OptionCustomRulesForm({
  initial,
  onChange,
  exchange,
  symbol,
  anchor,
  bulk,
}: {
  initial?: TpslRulesUpsert;
  onChange: (rules: TpslRulesUpsert | undefined) => void;
  exchange: ExchangeId;
  symbol: string;
  anchor?:
    | {
        entry: string;
        qty: string;
        filled?: boolean | undefined;
      }
    | undefined;
  bulk?: { orders: { qty: string; entry?: string | undefined }[] } | undefined;
}) {
  const [seed] = useState(() => draftsFromUpsert(initial));
  const [rules, setRules] = useState<PositionRuleDraft[]>(seed.rules);
  const [breakeven, setBreakeven] = useState(seed.breakevenAfterTp);

  const s = parseOptionSymbol(symbol);
  const usesCross = rules.some((r) => !isPremiumAxisSource(r.src));
  const refPricesQ = useOptionRefPrices(
    exchange,
    s.asset as OptionUnderlying,
    usesCross,
  );
  const liveRefOf = (src: RuleSource): number | undefined =>
    src === 'underlying'
      ? refPricesQ.data?.underlying
      : src === 'perp'
        ? refPricesQ.data?.perp
        : src === 'perp_mark'
          ? refPricesQ.data?.perp_mark
          : undefined;

  const anchorEntry = anchor ? Number(anchor.entry) : 0;
  const anchorQty = anchor ? Number(anchor.qty) : 0;

  const orderQtys = useMemo(
    () =>
      bulk
        ? bulk.orders.map((o) => Number(o.qty))
        : anchorQty > 0
          ? [anchorQty]
          : [],
    [bulk, anchorQty],
  );
  const closeQty = useOptionCloseQtyField({
    exchange,
    symbol,
    orders: orderQtys,
    store: 'pct',
  });
  const basis = closeQty.basis;

  const bulkPnlCtx = useMemo((): PositionCtx | undefined => {
    if (!bulk?.orders.length) return undefined;
    let qty = 0;
    let notional = 0;
    for (const o of bulk.orders) {
      const q = Number(o.qty);
      const e = Number(o.entry);
      if (!(q > 0) || !(e > 0)) return undefined;
      qty += q;
      notional += q * e;
    }
    return qty > 0
      ? { entry: notional / qty, lev: 1, qty, long: true }
      : undefined;
  }, [bulk]);
  const ctxOf = (r: PositionRuleDraft): PositionCtx =>
    isPremiumAxisSource(r.src)
      ? { entry: anchorEntry, lev: 1, qty: anchorQty, long: true }
      : {
          entry: liveRefOf(r.src) ?? 0,
          lev: 1,
          qty: anchorQty,
          long: !s.isPut,
        };
  const hasFills = anchor?.filled === true;
  const liveMark = useLiveOptionMark(exchange, symbol, hasFills);
  const refPriceOf = (r: PositionRuleDraft): number | undefined =>
    isPremiumAxisSource(r.src)
      ? premiumSideRef(r.src, anchorEntry, hasFills, liveMark)
      : liveRefOf(r.src);

  const priceDp = anchor
    ? Math.max(4, (anchor.entry.split('.')[1] ?? '').length)
    : 4;

  const evaluate = (
    rs: PositionRuleDraft[],
    be: boolean,
  ): { rules?: TpslRulesUpsert; problem?: string } => {
    if (!rs.length) return {};
    const complete = (r: PositionRuleDraft) =>
      r.kind === 'trailing' && r.side === 'sl'
        ? pnum(r.qty) > 0 && callbackValid(r)
        : ruleComplete(r, 'offsetPct', 'relative');
    if (!rs.every(complete)) {
      return { problem: t('tpsl-incomplete') };
    }
    if (
      rs.some(
        (r) =>
          r.byPrice &&
          r.kind === 'fixed' &&
          triggerSideError(ctxOf(r), r, refPriceOf(r)) !== undefined,
      )
    ) {
      return { problem: t('tpsl-trigger-price-wrong-side') };
    }
    if (rs.some(unnameableSource)) {
      return {
        problem: t('tpsl-rule-uses-trigger-price-source-page'),
      };
    }
    const submitted = draftsToRuleList(rs, be);
    if (!submitted) return {};
    if (!submitted.ok) {
      return {
        problem: sideNote(
          submitted.side,
          OPTION_RULES_LOWER_REASON_TEXT[submitted.reason],
        ),
      };
    }
    const blocker = be ? draftsBreakevenBlocker(rs) : null;
    if (blocker) return { problem: BREAKEVEN_BLOCKER_TEXT[blocker] };
    return { rules: submitted.rules };
  };

  const evaluated = evaluate(rules, breakeven);
  const withDefaultRatio = (next: PositionRuleDraft[]) => {
    const known = new Set(rules.map((r) => r.id));
    return next.map((r, i) => {
      if (known.has(r.id) || r.qty !== '') return r;
      const used = next
        .filter((x, j) => x.side === r.side && j !== i)
        .reduce((a, x) => a + (Number(x.qty) || 0), 0);
      const left = Math.max(0, 100 - used);
      if (!(left > 0)) return r;
      const snapped = basis
        ? snapCloseQty(basis, 'pct', String(left))
        : undefined;
      return { ...r, qty: snapped ? snapped.pct : decStr(left, 2) };
    });
  };
  const emit = (next: PositionRuleDraft[], be = breakeven) => {
    const filled = withDefaultRatio(next);
    setRules(filled);
    setBreakeven(be);
    onChange(evaluate(filled, be).rules);
  };

  const emitted = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: prefill emitted once on mount
  useEffect(() => {
    if (emitted.current || !initial) return;
    emitted.current = true;
    onChange(evaluated.rules);
  }, []);

  const breakevenBlocked = ((): string | undefined => {
    const blocker = draftsBreakevenBlocker(rules);
    if (blocker) return BREAKEVEN_BLOCKER_TEXT[blocker];
    const sl = rules.filter((r) => r.side === 'sl');
    if (!sl.every((r) => isPremiumAxisSource(r.src))) {
      return OPTION_RULES_LOWER_REASON_TEXT.breakeven_requires_premium;
    }
    return undefined;
  })();

  const usesLimit = rules.some((r) => r.exec === 'limit');

  const coverRules = rules.map((r) => ({
    side: r.side,
    kind: r.kind,
    ratio: r.qty,
  }));
  const uncoveredOf = (side: 'tp' | 'sl') => ({
    left: sideUncovered(coverRules, side),
    cover: sideCover(coverRules, side),
  });
  const tpLeft = uncoveredOf('tp');
  const slLeft = uncoveredOf('sl');

  const crossNote = (r: PositionRuleDraft) => {
    if (isPremiumAxisSource(r.src)) {
      if (r.byPrice && r.kind === 'fixed' && !(anchorEntry > 0)) {
        return (
          <div className='text-[10.5px] text-faint'>
            {t('tpsl-when-entered-premium-price-each-opening')}
          </div>
        );
      }
      return null;
    }
    const ref = liveRefOf(r.src);
    if (ref === undefined) {
      return (
        <div className='text-[10.5px] text-faint'>
          {t('tpsl-reference-price-unavailable')}
        </div>
      );
    }
    const label = optionSourceLabel(r.src);
    if (r.kind === 'trailing' && r.side === 'sl') {
      const line = crossTriggerPrice({
        ref,
        pct: r.cb,
        kind: 'sl',
        isPut: s.isPut,
      });
      return (
        <div className='text-[10.5px] text-faint'>
          {line === undefined || line === 0
            ? t('tpsl-label-reference-price', { label, price: decStr(ref, 2) })
            : t('tpsl-label-reference-price-initial-stop-line', {
                label,
                price: decStr(ref, 2),
                line: decStr(line, 2),
              })}
        </div>
      );
    }
    if (r.byPrice && r.kind === 'fixed') {
      return (
        <div className='text-[10.5px] text-faint'>
          {t('tpsl-label-reference-price', { label, price: decStr(ref, 2) })}
        </div>
      );
    }
    const trigger = crossTriggerPrice({
      ref,
      pct: r.pct,
      kind: r.side,
      isPut: s.isPut,
    });
    if (trigger === 0) {
      return (
        <div className='text-[10.5px] text-warning'>
          {t('tpsl-distance-works-out-trigger-price-0')}
        </div>
      );
    }
    return (
      <div className='text-[10.5px] text-faint'>
        {trigger === undefined
          ? t('tpsl-label-reference-price', { label, price: decStr(ref, 2) })
          : t('tpsl-label-reference-price-trigger-trigger', {
              label,
              price: decStr(ref, 2),
              trigger: decStr(trigger, 2),
            })}
      </div>
    );
  };

  return (
    <div className='flex flex-col gap-3'>
      <PositionTpslEditor
        rules={rules}
        ctx={{ entry: anchorEntry, lev: 1, qty: anchorQty, long: true }}
        base={s.asset}
        quote={s.unit}
        priceDp={priceDp}
        exactSummaryPrice
        fmtPnl={fmtPnlNum}
        scale='relative'
        ctxOf={ctxOf}
        refPriceOf={refPriceOf}
        refLabel={t('tpsl-reference-price')}
        hidePnlOf={(r) => !isPremiumAxisSource(r.src)}
        carrierOf={() => 'platform'}
        locksOf={(r) => ({
          basis: true,
          ...(r.kind === 'trailing' ? { exec: true } : {}),
        })}
        kinds={['fixed', 'trailing']}
        addKinds={['fixed', 'trailing']}
        maxPerSide={PERP_RULES_MAX_STAGES}
        slTrailsFromEntry
        overAllocation='firstCome'
        limitMode='offsetPct'
        sources={tpslTriggerSources()}
        newRuleInit={optionNewRuleInit(rules)}
        limitPrefill={OPTION_LIMIT_OFFSET_PREFILL}
        onChange={(next) =>
          emit(
            next.map((r) =>
              r.kind === 'trailing' && r.exec !== 'market'
                ? { ...r, exec: 'market' }
                : r,
            ),
          )
        }
        noteOf={crossNote}
        sideHelp={SIDE_HELP}
        qtyField={closeQty.field}
        qtyAlloc={closeQty.alloc}
        pnlCtx={bulkPnlCtx}
      />
      {tpLeft.left > 0 ? (
        <div className='text-[11px] text-faint leading-relaxed'>
          {t('tpsl-left-has-no-take-profit-stays', {
            left: tpLeft.left,
          })}
        </div>
      ) : null}
      {slLeft.left > 0 ? (
        <div className='text-[11px] text-warning leading-relaxed'>
          {stopUncoveredText({
            cover: slLeft.cover,
            left: slLeft.left,
            backstop: backstopPlanned({
              breakeven: breakeven && !breakevenBlocked,
              hasTakeProfit: tpLeft.cover > 0,
              stopCoverPct: slLeft.cover,
            }),
          })}
        </div>
      ) : breakeven &&
        !breakevenBlocked &&
        slLeft.cover === 0 &&
        backstopPlanned({
          breakeven: true,
          hasTakeProfit: tpLeft.cover > 0,
          stopCoverPct: 0,
        }) ? (
        <div className='text-[11px] text-warning leading-relaxed'>
          {stopUncoveredText({ cover: 0, left: 100, backstop: true })}
        </div>
      ) : null}
      <BreakevenToggle
        checked={breakeven}
        blocked={breakevenBlocked}
        onChange={(v) => emit(rules, v)}
      />
      {evaluated.problem ? (
        <div className='text-[11px] text-warning leading-relaxed'>
          {evaluated.problem}
        </div>
      ) : null}
      {usesLimit ? (
        <div className='text-[11px] text-faint leading-relaxed'>
          {LIMIT_EXEC_TTL_NOTE}
        </div>
      ) : null}
    </div>
  );
}

const SIDE_HELP = {
  tp: t('tpsl-tp-side-rules-help'),
  sl: t('tpsl-sl-side-rules-help'),
};

function sideNote(side: 'tp' | 'sl', why: string): string {
  return t('tpsl-side-why', {
    side: side === 'tp' ? t('perp-take-profit') : t('perp-stop-loss'),
    why,
  });
}

function BreakevenToggle({
  checked,
  blocked,
  onChange,
}: {
  checked: boolean;
  blocked: string | undefined;
  onChange: (v: boolean) => void;
}) {
  const off = Boolean(blocked) && !checked;
  const label = (
    <label
      className={cn(
        'flex w-fit items-start gap-2 text-[12px]',
        off ? 'cursor-not-allowed text-faint' : 'cursor-pointer',
      )}
    >
      <input
        type='checkbox'
        checked={checked}
        disabled={off}
        onChange={(e) => onChange(e.target.checked)}
        className='mt-0.5'
      />
      <span className='min-w-0'>
        {t('tpsl-move-stop-loss-entry-price-once')}
      </span>
      {blocked ? <span className='sr-only'>{blocked}</span> : null}
    </label>
  );
  return (
    <div className='rounded-lg border border-border bg-secondary px-3 py-2.5'>
      {blocked ? (
        <Tooltip>
          <TooltipTrigger asChild>{label}</TooltipTrigger>
          <TooltipContent className='max-w-64 leading-relaxed'>
            {blocked}
          </TooltipContent>
        </Tooltip>
      ) : (
        label
      )}
    </div>
  );
}
