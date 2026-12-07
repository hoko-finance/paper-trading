import { absDistanceCeiling, isPremiumAxisSource } from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@hoko/ui';
import { Info, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { ActionHint, Hint } from '@/components/hint';
import { TriggerSourceSelect } from '@/components/trigger-source-select';
import { t } from '@/i18n';
import {
  basisQty,
  callbackValid,
  hardStopCrossed,
  hardStopPriceOf,
  type LimitMode,
  limitAbsBound,
  limitBound,
  limitFollowingTrigger,
  limitOffsetValid,
  type PositionCtx,
  type PositionRuleDraft,
  PRICE_RE,
  pctFromTrigger,
  pnum,
  priceRe,
  type RuleBasis,
  type RuleExec,
  type RuleKind,
  type RuleScale,
  type RuleSource,
  reBasis,
  roundTo,
  rulePnl,
  ruleQty,
  SIGNED_RE,
  sourceOptions,
  switchQtyMode,
  triggerFromPct,
  triggerSideError,
} from '@/lib/position-tpsl-rules';
import { decimalsOf, fmtPrice, fmtPriceExact } from '@/lib/price-format';
import { labelOf, tipOf } from '@/lib/trigger-source-labels';

export type RuleCarrier = 'exchange' | 'platform' | 'plan';

export type QtyField<U extends string = string> = {
  unit: U;
  units: { value: U; label: string }[];
  onUnit: (u: U) => void;
  re: RegExp;
  text: (stored: string) => string;
  label: (stored: string) => string;
  snap: (raw: string) => { value: string; note?: string } | undefined;
  note?: ((stored: string) => string | undefined) | undefined;
};

export interface RuleFacts {
  anchored?: boolean | undefined;
  triggerDirection?: 'risesTo' | 'fallsTo' | undefined;
  activationPrice?: string | undefined;
}

export interface RuleLocks {
  kind?: boolean;
  src?: boolean;
  basis?: boolean;
  trigger?: boolean;
  qty?: boolean;
  exec?: boolean;
  limit?: boolean;
  cb?: boolean;
  hardStop?: boolean;
  remove?: boolean;
}

const BASIS_LABEL: Record<RuleBasis, () => string> = {
  roi: () => t('tpsl-return'),
  change: () => t('tpsl-change'),
  pnl: () => t('tpsl-pnl'),
};

function SignedPctInput({
  value,
  side,
  locked,
  onChange,
}: {
  value: string;
  side: PositionRuleDraft['side'];
  locked?: boolean;
  onChange: (v: string) => void;
}) {
  const [minusCleared, setMinusCleared] = useState(false);
  const shown =
    side === 'sl' && value === '' && !minusCleared && !locked ? '-' : value;
  return (
    <input
      inputMode='decimal'
      value={shown}
      placeholder='—'
      readOnly={locked}
      onFocus={(e) => {
        const el = e.currentTarget;
        requestAnimationFrame(() => {
          if (el.value === '-') el.setSelectionRange(1, 1);
        });
      }}
      onChange={(e) => {
        let next = e.target.value;
        const trailing = shown === '-' && /^(\d*(\.\d{0,8})?)-$/.exec(next);
        if (trailing) next = `-${trailing[1]}`;
        if (!SIGNED_RE.test(next)) return;
        setMinusCleared(next === '');
        onChange(next);
      }}
      className='mx-1.5 w-full min-w-0 bg-transparent text-right font-mono text-[13px] outline-none placeholder:text-faint'
    />
  );
}

function Field({
  label,
  value,
  onChange,
  prefix,
  suffix,
  placeholder,
  invalid,
  locked,
  re = PRICE_RE,
  className,
  lead,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  prefix?: string;
  suffix?: string;
  placeholder?: string;
  invalid?: boolean;
  locked?: boolean;
  re?: RegExp;
  className?: string;
  lead?: ReactNode;
}) {
  return (
    <label
      className={cn(
        'flex h-9 min-w-0 items-center gap-1.5 rounded-md border bg-background px-3 sm:h-10',
        invalid
          ? 'border-destructive'
          : 'border-input focus-within:border-primary',
        locked && 'opacity-70',
        className,
      )}
    >
      {lead ?? <span className='shrink-0 text-[11px] text-faint'>{label}</span>}
      {prefix ? (
        <span className='-mr-1.5 ml-auto shrink-0 font-mono text-[13px] text-muted-foreground'>
          {prefix}
        </span>
      ) : null}
      <input
        inputMode='decimal'
        value={value}
        placeholder={placeholder ?? '—'}
        readOnly={locked}
        aria-label={lead ? label : undefined}
        style={
          prefix
            ? {
                width: `${Math.max((value || (placeholder ?? '—')).length, 1) + 0.25}ch`,
              }
            : undefined
        }
        onChange={(e) => {
          if (re.test(e.target.value)) onChange(e.target.value);
        }}
        className={cn(
          'min-w-0 bg-transparent text-right font-mono text-[13px] outline-none placeholder:text-faint',
          prefix ? 'max-w-full' : 'w-full',
        )}
      />
      {suffix ? (
        <span className='shrink-0 text-[10.5px] text-faint'>{suffix}</span>
      ) : null}
    </label>
  );
}

function Chips<T extends string>({
  value,
  options,
  onChange,
  locked,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  locked?: boolean;
}) {
  return (
    <div className='flex gap-1'>
      {options.map((o) => (
        <button
          key={o.value}
          type='button'
          disabled={locked && o.value !== value}
          onClick={() => onChange(o.value)}
          className={cn(
            'rounded px-2 py-1 text-[11px] leading-none',
            o.value === value
              ? 'bg-primary/15 text-primary'
              : 'bg-secondary text-muted-foreground hover:text-foreground',
            'disabled:opacity-40',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

const INLINE_SELECT_CLS =
  'inline-flex h-6 w-auto min-h-0 gap-0.5 rounded-none border-0 border-b border-dashed border-faint/60 bg-transparent px-0.5 py-0 text-[11.5px] text-muted-foreground shadow-none hover:border-primary focus-visible:border-primary focus-visible:ring-0 disabled:opacity-60 pointer-coarse:min-h-0 [&_svg]:size-3';

function RelTriggerModeSelect({
  byPrice,
  locked,
  onChange,
}: {
  byPrice: boolean;
  locked?: boolean | undefined;
  onChange: (byPrice: boolean) => void;
}) {
  return (
    <InlineSelect
      value={byPrice ? 'price' : 'pct'}
      locked={locked}
      options={[
        { value: 'pct', label: t('tpsl-by-distance-mode') },
        { value: 'price', label: t('tpsl-price') },
      ]}
      onChange={(v) => {
        const next = v === 'price';
        if (next !== byPrice) onChange(next);
      }}
      className='-ml-0.5 shrink-0'
    />
  );
}

function InlineSelect<T extends string>({
  value,
  options,
  onChange,
  locked,
  className,
}: {
  value: T;
  options: { value: T; label: string }[];
  onChange: (v: T) => void;
  locked?: boolean;
  className?: string;
}) {
  return (
    <Select
      value={value}
      onValueChange={(v) => onChange(v as T)}
      disabled={locked}
    >
      <SelectTrigger className={cn(INLINE_SELECT_CLS, className)}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align='start'>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value} className='text-[12px]'>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function PositionTpslRuleCard({
  rule,
  index,
  ctx,
  base,
  quote,
  priceDp,
  exactSummaryPrice = false,
  fmtPnl,
  refPrice,
  refLabel,
  carrier,
  locks = {},
  kinds = ['fixed', 'trailing'],
  sources = ['last', 'mark', 'index'],
  execs = ['market', 'limit'],
  limitMode = 'price',
  scale = 'absolute',
  allowQtyPct = false,
  allowHardStop = false,
  slTrailsFromEntry = false,
  anchored = true,
  triggerDirection,
  activationPrice,
  limitExecNote,
  note,
  hidePnl,
  qtyField,
  pnlCtx,
  onChange,
  onToggle,
  onRemove,
}: {
  rule: PositionRuleDraft;
  index: number;
  ctx: PositionCtx;
  base: string;
  quote: string;
  priceDp: number;
  exactSummaryPrice?: boolean;
  fmtPnl?: ((n: number) => string) | undefined;
  refPrice?: number | undefined;
  refLabel?: string | undefined;
  carrier?: RuleCarrier | undefined;
  locks?: RuleLocks;
  kinds?: RuleKind[];
  sources?: RuleSource[];
  execs?: RuleExec[];
  limitMode?: LimitMode;
  scale?: RuleScale;
  allowQtyPct?: boolean;
  allowHardStop?: boolean;
  slTrailsFromEntry?: boolean;
  anchored?: boolean;
  triggerDirection?: 'risesTo' | 'fallsTo' | undefined;
  activationPrice?: string | undefined;
  limitExecNote?: ReactNode;
  note?: ReactNode;
  hidePnl?: boolean | undefined;
  qtyField?: QtyField | undefined;
  pnlCtx?: PositionCtx | undefined;
  onChange: (patch: Partial<PositionRuleDraft>) => void;
  onToggle: () => void;
  onRemove?: (() => void) | undefined;
}) {
  const [qtyDraft, setQtyDraft] = useState<string | null>(null);
  const [qtyNote, setQtyNote] = useState<string | undefined>();
  const isTp = rule.side === 'tp';
  const isTrail = rule.kind === 'trailing';
  const fromEntry = slTrailsFromEntry && isTrail && !isTp;
  const isRel = scale === 'relative';
  const showHardStop = allowHardStop && isTrail && !isRel && anchored;
  const hardStopPx = showHardStop ? hardStopPriceOf(ctx, rule, priceDp) : '';
  const hardStopBad = showHardStop && hardStopCrossed(ctx, rule, refPrice);
  const trig = pnum(rule.trigger);
  const qtyIsPct = isRel || rule.qtyPct === true;
  const qtyCap = qtyIsPct ? 100 : ctx.qty;
  const qtyModes = allowQtyPct && !isRel && ctx.qty > 0;
  const qtyBase = ruleQty(ctx, rule);
  const qtyOver = pnum(rule.qty) > qtyCap + 1e-9;
  const qtyPatch = (next: {
    qty: string;
    qtyPct?: boolean;
  }): Partial<PositionRuleDraft> => ({
    ...next,
    ...(rule.basis === 'pnl' && rule.kind === 'fixed'
      ? {
          pct: pctFromTrigger(
            ctx,
            'pnl',
            rule.trigger,
            basisQty(ctx, {
              qty: next.qty,
              qtyPct: next.qtyPct ?? rule.qtyPct,
            }),
          ),
        }
      : {}),
  });
  const relSignedPct =
    !isTp && !isTrail && rule.pct !== '' ? `-${rule.pct}` : rule.pct;
  const relByPrice = isRel && !isTrail && rule.byPrice === true;
  const pctx = pnlCtx ?? ctx;
  const relPnlRule = isRel
    ? {
        ...rule,
        trigger: relByPrice
          ? rule.trigger
          : triggerFromPct(pctx, 'change', relSignedPct, priceDp),
        qty: String((pctx.qty * pnum(rule.qty)) / 100),
      }
    : rule;
  const relPctOf = (trigger: string): string => {
    const n = pnum(trigger);
    if (!(ctx.entry > 0) || !(n > 0)) return '';
    return String(roundTo((Math.abs(n - ctx.entry) / ctx.entry) * 100, 2));
  };
  const pnl =
    anchored && !hidePnl ? rulePnl(pctx, relPnlRule, limitMode) : undefined;
  const isOffset = limitMode !== 'price';
  const isAbs = limitMode === 'offsetAbs';
  const isLimitOffset = isOffset && rule.exec === 'limit';
  const bound = isOffset ? undefined : limitBound(ctx, rule);
  const followLimit = (trigger: string) =>
    isOffset ? undefined : limitFollowingTrigger(rule, trigger, priceDp);
  const absBound = limitAbsBound(rule, ctx.long, activationPrice);
  const absCeiling = absDistanceCeiling(absBound) ?? 0;
  const limitInputRe = !isOffset || isAbs ? priceRe(priceDp) : PRICE_RE;
  const offsetBad =
    isOffset && rule.exec === 'limit' && !limitOffsetValid(rule, absBound);
  const sideErr =
    anchored && (!isRel || relByPrice)
      ? triggerSideError(ctx, rule, refPrice)
      : undefined;
  const srcName = labelOf({ source: rule.src });
  const srcOptions = sourceOptions(sources, rule.src);
  const premiumAxis = isPremiumAxisSource(rule.src);
  const relDir = isTrail
    ? premiumAxis
      ? t('tpsl-rises')
      : t('tpsl-moves-favorably')
    : premiumAxis
      ? isTp
        ? t('tpsl-rises')
        : t('tpsl-falls')
      : isTp
        ? t('tpsl-moves-favorably')
        : t('tpsl-moves-adversely');
  const summaryQty = rule.qtyPct
    ? Number.isFinite(qtyBase)
      ? String(roundTo(qtyBase, 8))
      : '—'
    : rule.qty || '—';
  const limitNoteParts: ReactNode[] = [
    isOffset
      ? isAbs
        ? t('tpsl-max-slippage-limit-offset-abs', { quote })
        : t('tpsl-max-slippage-limit-offset-pct')
      : null,
    anchored ? t('tpsl-roe-change-pnl-next-trigger') : null,
    limitExecNote ?? null,
  ].filter((x) => x !== null);
  const limitNote = limitNoteParts.length ? (
    <span className='flex flex-col gap-1'>
      {limitNoteParts.map((x, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: fixed three parts, stable order
        <span key={i}>{x}</span>
      ))}
    </span>
  ) : undefined;
  const fmtN = (n: number, d: number) =>
    Number.isFinite(n)
      ? n.toLocaleString('en-US', {
          minimumFractionDigits: d,
          maximumFractionDigits: d,
        })
      : '—';

  const relQtyLabel = qtyField
    ? qtyField.label(rule.qty)
    : rule.qty
      ? `${rule.qty}%`
      : '—';
  const absQtyArgs = qtyField
    ? { qty: qtyField.label(rule.qty), base: '' }
    : { qty: summaryQty, base };
  const fromEntrySummary = t('tpsl-trail-from-entry-retrace-cb-close', {
    cb: rule.cb ? `${rule.cb}${rule.cbAbs ? ` ${quote}` : '%'}` : '—',
    ...(isRel ? { qty: relQtyLabel, base: '' } : absQtyArgs),
  });
  const relSummary = fromEntry
    ? fromEntrySummary
    : isTrail
      ? rule.pct === ''
        ? isTp
          ? t('tpsl-trailing-take-profit-enter-activation-distance')
          : t('tpsl-trailing-stop-loss-enter-activation-distance')
        : t('tpsl-src-dir-act-then-track-close', {
            src: srcName,
            dir: relDir,
            act: rule.pct,
            cb: rule.cb || '—',
            qty: relQtyLabel,
          })
      : relByPrice
        ? rule.trigger === ''
          ? isTp
            ? t('tpsl-fixed-tp-trigger-price-only')
            : t('tpsl-fixed-sl-trigger-price-only')
          : t('tpsl-rule-line-close-pct', {
              src: srcName,
              op: isTp === ctx.long ? '≥' : '≤',
              price: exactSummaryPrice
                ? fmtPriceExact(rule.trigger)
                : fmtPrice(
                    rule.trigger,
                    String(10 ** -Math.min(priceDp, decimalsOf(rule.trigger))),
                  ),
              exec:
                rule.exec === 'limit' ? t('order-limit') : t('order-market'),
              qty: relQtyLabel,
            })
        : rule.pct === ''
          ? isTp
            ? t('tpsl-fixed-take-profit-enter-distance')
            : t('tpsl-fixed-stop-loss-enter-distance')
          : t('tpsl-src-dir-pct-exec-close-qty', {
              src: srcName,
              dir: relDir,
              pct: rule.pct,
              exec:
                rule.exec === 'limit' ? t('order-limit') : t('order-market'),
              qty: relQtyLabel,
            });
  const absSummary = fromEntry
    ? fromEntrySummary
    : isTrail
      ? rule.pct === ''
        ? isTp
          ? t('tpsl-trailing-take-profit-enter-activation-roe')
          : t('tpsl-trailing-stop-loss-enter-activation-roe')
        : anchored
          ? `${t('tpsl-track-after-act-roe-close-qty', {
              act: rule.pct,
              cb: rule.cb ? `${rule.cb}${rule.cbAbs ? ` ${quote}` : '%'}` : '—',
              ...absQtyArgs,
            })}${
              hardStopPx
                ? t('tpsl-hard-stop-price', {
                    price: fmtPrice(hardStopPx, String(10 ** -priceDp)),
                  })
                : ''
            }`
          : t('tpsl-close-qty-base-cb-pullback-activates', {
              cb: rule.cb ? `${rule.cb}${rule.cbAbs ? ` ${quote}` : '%'}` : '—',
              ...absQtyArgs,
              src: srcName,
              act: activationPrice ?? '—',
            })
      : rule.trigger === ''
        ? isTp
          ? t('tpsl-fixed-take-profit-enter-trigger-price')
          : t('tpsl-fixed-stop-loss-enter-trigger-price')
        : t('tpsl-src-op-price-exec-close-qty', {
            src: srcName,
            op: triggerDirection
              ? triggerDirection === 'risesTo'
                ? '≥'
                : '≤'
              : isTp === ctx.long
                ? '≥'
                : '≤',
            price: exactSummaryPrice
              ? fmtPriceExact(rule.trigger)
              : fmtPrice(rule.trigger, String(10 ** -priceDp)),
            exec: rule.exec === 'limit' ? t('order-limit') : t('order-market'),
            ...absQtyArgs,
          });
  const summary = isRel ? relSummary : absSummary;
  const summaryFaint = isRel
    ? relByPrice
      ? rule.trigger === ''
      : rule.pct === ''
    : isTrail
      ? anchored && rule.pct === ''
      : rule.trigger === '';

  const carrierTip =
    carrier === 'exchange'
      ? t('tpsl-carrier-exchange-tip')
      : carrier === 'platform'
        ? t('tpsl-carrier-platform-tip')
        : undefined;
  const carrierBadge = carrier ? (
    <span
      className={cn(
        'shrink-0 whitespace-nowrap rounded px-1.5 py-0.5 text-[10px]',
        carrier === 'exchange'
          ? 'bg-up-muted text-up'
          : carrier === 'platform'
            ? 'bg-warning/15 text-warning'
            : 'bg-secondary text-muted-foreground',
        carrierTip && 'cursor-help',
      )}
    >
      {carrier === 'exchange'
        ? t('tpsl-exchange')
        : carrier === 'platform'
          ? t('perp-hoko-monitored')
          : t('order-trigger-order')}
    </span>
  ) : null;
  const carrierTag =
    carrierBadge && carrierTip ? (
      <Tooltip>
        <TooltipTrigger asChild>{carrierBadge}</TooltipTrigger>
        <TooltipContent className='max-w-64 leading-relaxed'>
          {carrierTip}
        </TooltipContent>
      </Tooltip>
    ) : (
      carrierBadge
    );

  return (
    <div className='overflow-hidden rounded-lg border border-border bg-secondary'>
      <div className='flex items-center gap-2 px-3 py-2.5'>
        <span className='w-3.5 shrink-0 font-mono text-[11px] text-faint'>
          {index}
        </span>
        <button
          type='button'
          onClick={onToggle}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 text-left text-[12px] leading-snug',
            summaryFaint ? 'text-faint' : 'text-foreground',
          )}
        >
          <span className='shrink-0 text-[10px] text-faint'>
            {rule.open ? '▾' : '▸'}
          </span>
          <span className='min-w-0'>{summary}</span>
        </button>
        {carrierTag}
        {onRemove ? (
          <ActionHint text={t('tpsl-delete')}>
            <button
              type='button'
              aria-label={t('tpsl-delete')}
              disabled={locks.remove}
              onClick={onRemove}
              className='tap-area flex size-6 shrink-0 items-center justify-center rounded text-faint hover:bg-destructive/10 hover:text-destructive disabled:opacity-40'
            >
              <Trash2 className='size-3.5' />
            </button>
          </ActionHint>
        ) : null}
      </div>

      {rule.open ? (
        <div className='flex flex-col gap-2.5 border-border border-t p-3'>
          <div className='flex items-center justify-between gap-2.5'>
            <Chips
              value={rule.kind}
              locked={locks.kind || kinds.length < 2}
              options={kinds.map((k) => ({
                value: k,
                label:
                  k === 'fixed' ? t('tpsl-fixed-mode') : t('tpsl-trailing'),
              }))}
              onChange={(kind) =>
                onChange({
                  kind,
                  ...(isRel
                    ? {}
                    : kind === 'trailing'
                      ? {
                          basis: 'roi',
                          pct: pctFromTrigger(ctx, 'roi', rule.trigger),
                        }
                      : {
                          pct: pctFromTrigger(
                            ctx,
                            rule.basis,
                            rule.trigger,
                            basisQty(ctx, rule),
                          ),
                        }),
                })
              }
            />
            <TriggerSourceSelect
              value={rule.src}
              disabled={locks.src}
              options={srcOptions.map((s) => ({
                value: s,
                label: labelOf({ source: s }),
                tip: tipOf({ source: s }),
              }))}
              onChange={(src) => onChange({ src })}
              ariaLabel={t('tpsl-trigger-price-source')}
              triggerClassName={INLINE_SELECT_CLS}
              contentAlign='start'
              itemClassName='text-[12px]'
            />
          </div>

          {isTrail ? (
            <div className='grid grid-cols-[1.2fr_1fr] gap-2'>
              {fromEntry ? (
                <Field
                  label={t('tpsl-trails-from')}
                  value={t('positions-entry-price-short')}
                  locked
                  onChange={() => undefined}
                />
              ) : isRel ? (
                <Field
                  label={t('tpsl-activation-distance')}
                  value={rule.pct}
                  placeholder='60'
                  suffix='%'
                  locked={locks.trigger}
                  onChange={(pct) => onChange({ pct })}
                />
              ) : anchored ? (
                <Field
                  label={t('tpsl-activation-roe')}
                  value={rule.pct}
                  placeholder='60'
                  suffix='%'
                  re={SIGNED_RE}
                  locked={locks.trigger}
                  onChange={(pct) => onChange({ pct })}
                />
              ) : (
                <Field
                  label={t('tpsl-activation-price')}
                  value={activationPrice ?? ''}
                  locked
                  onChange={() => undefined}
                />
              )}
              <Field
                label={t('tpsl-callback-pullback')}
                value={rule.cb}
                placeholder={rule.cbAbs ? '300' : '5'}
                suffix={rule.cbAbs ? quote : '%'}
                locked={locks.cb}
                invalid={rule.cb !== '' && !callbackValid(rule)}
                onChange={(cb) => onChange({ cb })}
              />
              {showHardStop ? (
                <>
                  <Field
                    label={t('tpsl-hard-stop-roe')}
                    value={rule.hardStopPct ?? ''}
                    placeholder='-20'
                    suffix='%'
                    re={SIGNED_RE}
                    locked={locks.hardStop}
                    invalid={hardStopBad}
                    onChange={(hardStopPct) => onChange({ hardStopPct })}
                  />
                  <div
                    className={cn(
                      'self-center text-[11px] leading-snug',
                      hardStopBad ? 'text-destructive' : 'text-faint',
                    )}
                  >
                    {hardStopBad
                      ? t('tpsl-already-past-current-price-placing-would')
                      : hardStopPx
                        ? t('tpsl-price-active-before-after-activation', {
                            price: fmtPrice(hardStopPx, String(10 ** -priceDp)),
                          })
                        : t('tpsl-optional-stop-also-holds-before-activation')}
                  </div>
                </>
              ) : null}
            </div>
          ) : isRel ? (
            relByPrice ? (
              <Field
                label={t('positions-trigger-price')}
                lead={
                  <RelTriggerModeSelect
                    byPrice
                    locked={locks.trigger}
                    onChange={() =>
                      onChange({
                        byPrice: false,
                        pct: relPctOf(rule.trigger),
                        trigger: '',
                      })
                    }
                  />
                }
                value={rule.trigger}
                invalid={Boolean(sideErr)}
                locked={locks.trigger}
                re={priceRe(priceDp)}
                onChange={(trigger) =>
                  onChange({
                    trigger,
                    pct: relPctOf(trigger),
                    ...followLimit(trigger),
                  })
                }
              />
            ) : (
              <Field
                label={t('tpsl-trigger-distance')}
                lead={
                  <RelTriggerModeSelect
                    byPrice={false}
                    locked={locks.trigger}
                    onChange={() =>
                      onChange({
                        byPrice: true,
                        trigger: triggerFromPct(
                          ctx,
                          'change',
                          relSignedPct,
                          priceDp,
                        ),
                      })
                    }
                  />
                }
                value={rule.pct}
                prefix={rule.side === 'sl' ? '−' : undefined}
                placeholder='30'
                suffix='%'
                locked={locks.trigger}
                onChange={(pct) => onChange({ pct })}
              />
            )
          ) : (
            <div
              className={cn(
                'grid gap-2',
                anchored ? 'grid-cols-[1.2fr_1fr]' : 'grid-cols-1',
              )}
            >
              <Field
                label={t('positions-trigger-price')}
                value={rule.trigger}
                invalid={Boolean(sideErr)}
                locked={locks.trigger}
                re={priceRe(priceDp)}
                onChange={(trigger) =>
                  onChange({
                    trigger,
                    pct: pctFromTrigger(
                      ctx,
                      rule.basis,
                      trigger,
                      basisQty(ctx, rule),
                    ),
                    ...followLimit(trigger),
                  })
                }
              />
              {anchored ? (
                <div
                  className={cn(
                    'flex h-9 min-w-0 items-center rounded-md border border-input bg-background focus-within:border-primary sm:h-10',
                    locks.trigger && 'opacity-70',
                  )}
                >
                  <InlineSelect
                    value={rule.basis}
                    locked={locks.basis}
                    options={(['roi', 'change', 'pnl'] as const).map((b) => ({
                      value: b,
                      label: BASIS_LABEL[b](),
                    }))}
                    onChange={(basis) => onChange(reBasis(ctx, rule, basis))}
                    className='ml-0.5 border-input border-r border-b-0 border-solid bg-transparent px-1 py-0 text-[11px] text-muted-foreground'
                  />
                  <SignedPctInput
                    value={rule.pct}
                    side={rule.side}
                    locked={locks.trigger}
                    onChange={(pct) => {
                      const trigger = triggerFromPct(
                        ctx,
                        rule.basis,
                        pct,
                        priceDp,
                        basisQty(ctx, rule),
                      );
                      onChange({ pct, trigger, ...followLimit(trigger) });
                    }}
                  />
                  <span className='shrink-0 pr-2.5 text-[10.5px] text-faint'>
                    {rule.basis === 'pnl' ? quote : '%'}
                  </span>
                </div>
              ) : null}
            </div>
          )}

          <div
            className={cn(
              'grid gap-2',
              isAbs ? 'grid-cols-[0.85fr_1.15fr]' : 'grid-cols-[1.2fr_1fr]',
            )}
          >
            {qtyField ? (
              <div
                className={cn(
                  'flex h-9 min-w-0 items-center rounded-md border bg-background sm:h-10',
                  qtyOver
                    ? 'border-destructive'
                    : 'border-input focus-within:border-primary',
                  locks.qty && 'opacity-70',
                )}
              >
                <InlineSelect
                  value={qtyField.unit}
                  locked={locks.qty}
                  options={qtyField.units}
                  onChange={(u) => {
                    setQtyDraft(null);
                    setQtyNote(undefined);
                    qtyField.onUnit(u);
                  }}
                  className='ml-0.5 shrink-0 border-input border-r border-b-0 border-solid bg-transparent px-1 py-0 text-[11px] text-muted-foreground'
                />
                <input
                  inputMode={
                    qtyField.unit === 'contracts' ? 'numeric' : 'decimal'
                  }
                  aria-label={t('option-close-size')}
                  value={qtyDraft ?? qtyField.text(rule.qty)}
                  placeholder='—'
                  readOnly={locks.qty}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!qtyField.re.test(v)) return;
                    setQtyDraft(v);
                    setQtyNote(undefined);
                    const snapped = qtyField.snap(v);
                    onChange(qtyPatch({ qty: snapped ? snapped.value : '' }));
                  }}
                  onBlur={() => {
                    if (qtyDraft === null) return;
                    const snapped = qtyField.snap(qtyDraft);
                    setQtyDraft(null);
                    setQtyNote(snapped?.note);
                  }}
                  className='mr-2.5 ml-1.5 w-full min-w-0 bg-transparent text-right font-mono text-[13px] outline-none placeholder:text-faint'
                />
              </div>
            ) : qtyModes ? (
              <div
                className={cn(
                  'flex h-9 min-w-0 items-center rounded-md border bg-background sm:h-10',
                  qtyOver
                    ? 'border-destructive'
                    : 'border-input focus-within:border-primary',
                  locks.qty && 'opacity-70',
                )}
              >
                <InlineSelect
                  value={rule.qtyPct ? 'pct' : 'qty'}
                  locked={locks.qty}
                  options={[
                    { value: 'qty', label: t('tpsl-size') },
                    { value: 'pct', label: t('tpsl-percent') },
                  ]}
                  onChange={(m) =>
                    onChange(qtyPatch(switchQtyMode(ctx, rule, m === 'pct')))
                  }
                  className='ml-0.5 shrink-0 border-input border-r border-b-0 border-solid bg-transparent px-1 py-0 text-[11px] text-muted-foreground'
                />
                <input
                  inputMode='decimal'
                  aria-label={
                    rule.qtyPct
                      ? t('positions-share-close')
                      : t('option-close-size')
                  }
                  value={rule.qty}
                  placeholder='—'
                  readOnly={locks.qty}
                  onChange={(e) => {
                    if (!PRICE_RE.test(e.target.value)) return;
                    onChange(qtyPatch({ qty: e.target.value }));
                  }}
                  className='mx-1.5 w-full min-w-0 bg-transparent text-right font-mono text-[13px] outline-none placeholder:text-faint'
                />
                <span className='shrink-0 pr-2.5 text-[10.5px] text-faint'>
                  {rule.qtyPct ? '%' : base}
                </span>
              </div>
            ) : (
              <Field
                label={
                  qtyIsPct ? t('positions-share-close') : t('option-close-size')
                }
                value={rule.qty}
                suffix={qtyIsPct ? '%' : base}
                locked={locks.qty}
                invalid={qtyOver}
                onChange={(qty) => onChange(qtyPatch({ qty }))}
              />
            )}
            <div
              className={cn(
                'flex h-9 min-w-0 items-center rounded-md border bg-background sm:h-10',
                rule.exec === 'limit' && (bound?.bad || offsetBad)
                  ? 'border-destructive'
                  : 'border-input focus-within:border-primary',
                (locks.exec || locks.limit) && 'opacity-70',
              )}
            >
              <InlineSelect
                value={rule.exec}
                locked={locks.exec || execs.length < 2}
                options={execs.map((e) => ({
                  value: e,
                  label: e === 'market' ? t('order-market') : t('order-limit'),
                }))}
                onChange={(exec) => onChange({ exec })}
                className='ml-0.5 border-input border-r border-b-0 border-solid bg-transparent px-1 py-0 text-[11px] text-muted-foreground'
              />
              <input
                inputMode='decimal'
                value={rule.exec === 'market' ? '' : rule.limit}
                placeholder={
                  rule.exec === 'market'
                    ? t('tpsl-executes-market')
                    : isOffset
                      ? t('tpsl-max-slippage')
                      : t('tpsl-limit-at-trigger-price')
                }
                readOnly={rule.exec === 'market' || locks.limit}
                onChange={(e) => {
                  if (limitInputRe.test(e.target.value)) {
                    onChange({ limit: e.target.value, limitLink: undefined });
                  }
                }}
                className='mx-1.5 w-full min-w-0 bg-transparent text-right font-mono text-[13px] outline-none placeholder:text-faint'
              />
              {rule.exec === 'limit' && isOffset ? (
                <span className='shrink-0 pr-2.5 text-[10.5px] text-faint'>
                  {isAbs ? quote : '%'}
                </span>
              ) : null}
              {rule.exec === 'limit' && limitNote ? (
                <Hint
                  text={limitNote}
                  side='top'
                  className='mr-2 shrink-0 text-faint'
                >
                  <Info className='size-3.5' />
                </Hint>
              ) : null}
            </div>
          </div>

          {sideErr ? (
            <div className='text-[10.5px] text-destructive leading-relaxed'>
              {t('tpsl-leg-must-dir-ref-v1-would', {
                leg:
                  sideErr === 'tp'
                    ? t('perp-take-profit')
                    : t('perp-stop-loss'),
                dir:
                  (sideErr === 'tp') === ctx.long
                    ? t('tpsl-above')
                    : t('tpsl-below'),
                ref: refLabel ?? t('tpsl-current-price'),
                v1: fmtPrice(String(refPrice), String(10 ** -priceDp)),
              })}
            </div>
          ) : null}
          {offsetBad ? (
            <div className='text-[10.5px] text-destructive leading-relaxed'>
              {!isAbs
                ? t('tpsl-max-slippage-must-under-100')
                : absCeiling > 0
                  ? t('tpsl-max-slippage-must-between-0-v0-v1', {
                      v0: fmtN(absCeiling, priceDp),
                      v1: quote,
                    })
                  : t('tpsl-max-slippage-must-greater-than-0')}
            </div>
          ) : null}
          {bound?.wrongSide ? (
            <div className='text-[10.5px] text-destructive leading-relaxed'>
              {ctx.long
                ? t('tpsl-limit-must-lte-trigger-v0-may', { v0: rule.trigger })
                : t('tpsl-limit-must-gte-trigger-v0-may', { v0: rule.trigger })}
            </div>
          ) : bound?.bad ? (
            <div className='text-[10.5px] text-destructive leading-relaxed'>
              {ctx.long
                ? t('tpsl-limit-price-must-gte-v0-most', {
                    v0: fmtN(bound.bound, priceDp),
                  })
                : t('tpsl-limit-price-must-lte-v0-most', {
                    v0: fmtN(bound.bound, priceDp),
                  })}
            </div>
          ) : null}
          {qtyOver ? (
            <div className='text-[10.5px] text-warning leading-relaxed'>
              {qtyIsPct
                ? t('tpsl-share-close-cannot-exceed-100')
                : t('tpsl-exceeds-position-size')}
            </div>
          ) : null}
          {qtyField && qtyNote ? (
            <div className='text-[10.5px] text-warning leading-relaxed'>
              {qtyNote}
            </div>
          ) : null}
          {qtyField?.note?.(rule.qty) ? (
            <div className='text-[10.5px] text-faint leading-relaxed'>
              {qtyField.note(rule.qty)}
            </div>
          ) : null}
          {rule.qtyPct && qtyBase > 0 ? (
            <div className='text-[10.5px] text-faint leading-relaxed'>
              {t('tpsl-v0-base-converted-from-current-position', {
                v0: roundTo(qtyBase, 8),
                base,
              })}
            </div>
          ) : null}
          {!isTrail && rule.basis === 'pnl' && !(pnum(rule.qty) > 0) ? (
            <div className='text-[10.5px] text-faint leading-relaxed'>
              {t('tpsl-pnl-converted-against-whole-position', {
                v0: ctx.qty,
                base,
              })}
            </div>
          ) : null}

          <div
            className={cn(
              'text-[10.5px] leading-relaxed',
              !pnl
                ? 'text-faint'
                : pnl.pnl > 0
                  ? 'text-up'
                  : pnl.pnl < 0
                    ? 'text-down'
                    : 'text-muted-foreground',
            )}
          >
            {pnl
              ? t('tpsl-expected-pnl-pnl-quote-roi', {
                  pnl: fmtPnl ? fmtPnl(pnl.pnl) : fmtN(pnl.pnl, 2),
                  quote,
                  roi: fmtN(pnl.roi, 2),
                })
              : !anchored || hidePnl
                ? t('tpsl-leg-triggers-src-different-basis-from', {
                    src: srcName,
                  })
                : isTrail
                  ? t('tpsl-trailing-rules-fill-best-price-when')
                  : isRel && !(pctx.entry > 0)
                    ? t('tpsl-each-opening-order-has-own-average')
                    : isRel
                      ? t('tpsl-expected-pnl-appears-once-distance')
                      : t('tpsl-expected-pnl-appears-once-size')}
          </div>
          {pnl && isLimitOffset ? (
            <div className='text-[10px] text-faint leading-relaxed'>
              {t('tpsl-estimated-from-trigger-price-actual-max-slippage')}
            </div>
          ) : null}
          {pnl && pnlCtx ? (
            <div className='text-[10px] text-faint leading-relaxed'>
              {t('tpsl-pnl-summed-over-entry-orders')}
            </div>
          ) : null}
          {note}
          {Number.isFinite(trig) && carrier === 'exchange' ? (
            <Hint
              className='self-start text-[10px] text-faint'
              text={t('tpsl-leg-tagged-exchange-one-exchange-actually')}
            >
              {t('tpsl-native-amend')}
            </Hint>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
