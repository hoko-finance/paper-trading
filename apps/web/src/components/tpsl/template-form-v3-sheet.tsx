import {
  CONDITIONAL_LIMIT_TTL_MINUTES,
  isValidCallbackPct,
  OPTION_LIMIT_OFFSET_PREFILL,
  OPTION_NEW_RULE_DEFAULTS,
  type OptionTpslRule,
  type OptionTriggerPriceSource,
  PERP_NEW_RULE_DEFAULTS,
  PERP_RULES_DEFAULT_TRIGGER_SOURCE,
  PERP_RULES_MAX_PER_SIDE,
  PERP_RULES_MAX_STAGES,
  PERP_SINGLE_LEG_TRIGGER_SOURCE,
  type PerpCallbackMode,
  type PerpRuleBasis,
  type PerpRuleExec,
  type PerpRuleSide,
  type PerpTpslRule,
  type PerpTriggerPriceType,
  perpRuleDistance,
  perpRulesBreakevenBlocker,
  perpRulesLadderBlocker,
  perpRulesSaveRejection,
  perpRuleTriggerSources,
  type TpslTemplate,
  type TpslTemplateUpsert,
} from '@hoko/schemas';
import {
  cn,
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
  Switch,
} from '@hoko/ui';
import { Info, Trash2 } from 'lucide-react';
import { type ReactNode, useId, useMemo, useState } from 'react';
import { toast } from 'react-toastify';
import { DisabledHint, Hint } from '@/components/hint';
import { ModalSheet } from '@/components/modal-sheet';
import { PropagateDialog } from '@/components/tpsl/propagate-dialog';
import {
  type TriggerSourceOption,
  TriggerSourceSelect,
} from '@/components/trigger-source-select';
import { type MessageKey, t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  ruleListBackstopPlanned,
  stopUncoveredText,
} from '@/lib/breakeven-backstop';
import {
  BREAKEVEN_BLOCKER_TEXT,
  LADDER_BLOCKER_TEXT,
} from '@/lib/breakeven-blocker-text';
import {
  OPTION_RULES_LOWER_REASON_TEXT,
  optionRulesGate,
} from '@/lib/option-rule-gate';
import { PERP_RULES_LOWER_REASON_TEXT } from '@/lib/perp-orders';
import { useTemplateInflight } from '@/lib/tpsl-propagate';
import { sideUncovered } from '@/lib/tpsl-rule-cover';
import {
  useCreateTpslTemplate,
  useUpdateTpslTemplate,
} from '@/lib/tpsl-templates';
import {
  foldLegacyOptionSource,
  labelOf,
  optionSourceLabel,
  optionSourceTip,
  tpslTriggerSources,
} from '@/lib/trigger-source-labels';
import { truncTo } from '@/lib/truncate';

type RuleKind = PerpTpslRule['kind'];

export interface Rule {
  id: string;
  side: PerpRuleSide;
  kind: RuleKind;
  basis: PerpRuleBasis;
  value: string;
  ratio: string;
  ladder?: boolean;
  exec: PerpRuleExec;
  offsetPct: string;
  staged?: true;
  actBasis: PerpRuleBasis;
  act: string;
  cbMode: PerpCallbackMode;
  cb: string;
}

type FormScope = TpslTemplate['scope'];

const SCOPE_OPTIONS: { value: FormScope; label: string }[] = [
  { value: 'option', label: t('shell-options') },
  { value: 'perp', label: t('misc-perpetuals') },
];
const TRIGGER_TYPE_OPTIONS: { value: PerpTriggerPriceType; label: string }[] = [
  { value: 'last', label: labelOf({ source: 'last' }) },
  { value: 'mark', label: labelOf({ source: 'mark' }) },
  { value: 'index', label: labelOf({ source: 'index' }) },
];
const SOURCE_OPTIONS: TriggerSourceOption<OptionTriggerPriceSource>[] =
  tpslTriggerSources().map((value) => ({
    value,
    label: optionSourceLabel(value),
    tip: optionSourceTip(value),
  }));
function sourceOptionsFor(current: OptionTriggerPriceSource) {
  return SOURCE_OPTIONS.some((o) => o.value === current)
    ? SOURCE_OPTIONS
    : [
        ...SOURCE_OPTIONS,
        {
          value: current,
          label: optionSourceLabel(current),
          tip: optionSourceTip(current),
        },
      ];
}
const BASIS_OPTIONS: { value: PerpRuleBasis; label: string }[] = [
  { value: 'change', label: t('tpsl-change') },
  { value: 'roi', label: t('tpsl-return') },
  { value: 'pnl', label: t('tpsl-pnl') },
];
const EXEC_OPTIONS: { value: PerpRuleExec; label: string }[] = [
  { value: 'market', label: t('order-market') },
  { value: 'limit', label: t('order-limit') },
];
const CALLBACK_MODE_OPTIONS: { value: PerpCallbackMode; label: string }[] = [
  { value: 'ratio', label: t('tpsl-ratio-bare') },
  { value: 'spread', label: t('tpsl-spread') },
];
export function normalizeRulesForScope(
  rules: readonly Rule[],
  scope: FormScope,
): { rules: Rule[]; cleared: number } {
  if (scope !== 'option') return { rules: [...rules], cleared: 0 };
  let cleared = 0;
  const next = rules.map((r) => {
    let out = r;
    if (r.kind === 'fixed' && r.basis !== 'change') {
      out = { ...out, basis: 'change', value: '' };
      cleared++;
    }
    if (r.kind === 'trailing' && r.actBasis !== 'change') {
      out = { ...out, actBasis: 'change', act: '' };
      cleared++;
    }
    if (r.kind === 'trailing' && r.cbMode !== 'ratio') {
      out = { ...out, cbMode: 'ratio', cb: '' };
      cleared++;
    }
    return out;
  });
  return { rules: next, cleared };
}

function slStaged(
  rules: readonly { side: PerpRuleSide; kind: string; ratio?: string }[],
): boolean {
  const fixed = rules.filter((r) => r.side === 'sl' && r.kind === 'fixed');
  if (fixed.length > 1) return true;
  if (
    fixed.length &&
    rules.some((r) => r.side === 'sl' && r.kind === 'trailing')
  )
    return true;
  const ratio = Number(fixed[0]?.ratio ?? '');
  return fixed.length === 1 && ratio > 0 && ratio < 100;
}

function marketSlStages(rules: PerpTpslRule[]): PerpTpslRule[] {
  if (!slStaged(rules)) return rules;
  return rules.map((r) => {
    if (r.kind !== 'fixed' || r.side !== 'sl' || r.exec === 'market') return r;
    const { offsetPct: _drop, ...rest } = r;
    return { ...rest, exec: 'market' };
  });
}

const QUOTE = 'USDT';
const DEMO_ENTRY = 60000;
const DEMO_LEVERAGE = 10;
const DEMO_PREMIUM = 1000;
const demoEntry = (scope: FormScope) =>
  scope === 'option' ? DEMO_PREMIUM : DEMO_ENTRY;
const demoTitle = (scope: FormScope, entry: string) =>
  scope === 'option'
    ? t('tpsl-example-long-option-entry-premium-entry', { entry })
    : t('tpsl-example-long-entry-entry', { entry });

const NUM_INPUT_RE = /^\d*(\.\d{0,8})?$/;
const num = (s: string): number => {
  const n = Number(s);
  return Number.isFinite(n) ? n : 0;
};
const round2 = (n: number): number => Math.round(n * 100) / 100;
const fmtPrice = (n: number): string =>
  n.toLocaleString('en-US', { maximumFractionDigits: 0 });
const basisSuffix = (b: PerpRuleBasis): string => (b === 'pnl' ? QUOTE : '%');
const callbackSuffix = (m: PerpCallbackMode): string =>
  m === 'spread' ? QUOTE : '%';
const normNum = (s: string): string =>
  s.replace(/\.$/, '').replace(/^\./, '0.');

let seq = 0;
const nextId = () => `v3-${++seq}`;
const newRule = (
  side: PerpRuleSide,
  kind: RuleKind,
  exec: Rule['exec'] = 'market',
): Rule => ({
  id: nextId(),
  side,
  kind,
  basis: 'change',
  value: '',
  ratio: kind === 'trailing' ? '100' : '',
  exec,
  offsetPct: '',
  actBasis: 'change',
  act: '',
  cbMode: 'ratio',
  cb: '',
});

export function newFormRule(
  scope: FormScope,
  side: PerpRuleSide,
  kind: RuleKind,
): Rule {
  if (kind === 'breakeven') return newRule(side, kind);
  if (scope === 'option') {
    const d = OPTION_NEW_RULE_DEFAULTS[side][kind];
    return { ...newRule(side, kind, d.exec), offsetPct: d.offsetPct };
  }
  return newRule(side, kind, PERP_NEW_RULE_DEFAULTS[side][kind].exec);
}

export function patchFormRule(
  scope: FormScope,
  r: Rule,
  patch: Partial<Rule>,
): Rule {
  const next = { ...r, ...patch };
  return scope === 'option' &&
    patch.exec === 'limit' &&
    r.exec !== 'limit' &&
    next.offsetPct.trim() === ''
    ? { ...next, offsetPct: OPTION_LIMIT_OFFSET_PREFILL }
    : next;
}

function fromStored(r: PerpTpslRule): Rule {
  const base = newRule(r.side, r.kind);
  if (r.kind === 'fixed')
    return {
      ...base,
      basis: r.basis,
      value: r.value,
      ratio: r.ratio,
      exec: r.exec,
      offsetPct: r.offsetPct ?? '',
      ...(r.staged ? { staged: true as const } : {}),
    };
  if (r.kind === 'trailing')
    return {
      ...base,
      actBasis: r.actBasis,
      act: r.act ?? '',
      cbMode: r.cbMode,
      cb: r.cb,
      ratio: r.ratio,
    };
  return r.mode === 'ladder' ? { ...base, ladder: true } : base;
}

function toStored(r: Rule): PerpTpslRule {
  if (r.kind === 'breakeven')
    return r.ladder
      ? { kind: 'breakeven', side: 'sl', mode: 'ladder' }
      : { kind: 'breakeven', side: 'sl' };
  if (r.kind === 'trailing')
    return {
      kind: 'trailing',
      side: r.side,
      actBasis: r.actBasis,
      ...(r.act !== '' ? { act: normNum(r.act) } : {}),
      cbMode: r.cbMode,
      cb: normNum(r.cb),
      ratio: normNum(r.ratio),
    };
  return {
    kind: 'fixed',
    side: r.side,
    basis: r.basis,
    value: normNum(r.value),
    ratio: normNum(r.ratio),
    exec: r.exec,
    ...(r.exec === 'limit' && normNum(r.offsetPct) !== ''
      ? { offsetPct: normNum(r.offsetPct) }
      : {}),
    ...(r.staged ? { staged: true as const } : {}),
  };
}

const sortByDistance = (rules: Rule[]): Rule[] =>
  rules
    .slice()
    .sort(
      (a, b) => perpRuleDistance(toStored(a)) - perpRuleDistance(toStored(b)),
    );

function signatureOf(r: Rule): string {
  if (r.kind === 'breakeven') return 'be';
  if (r.kind === 'trailing')
    return `t|${r.actBasis}|${num(r.act)}|${r.cbMode}|${num(r.cb)}`;
  return `f|${r.basis}|${num(r.value)}`;
}
function trailsFromEntry(r: Rule, _scope: FormScope): boolean {
  return r.side === 'sl' && r.kind === 'trailing';
}

function isFilled(r: Rule, scope: FormScope): boolean {
  if (r.kind !== 'trailing') return num(r.value) > 0;
  return (trailsFromEntry(r, scope) || num(r.act) > 0) && num(r.cb) > 0;
}

function TipBody(props: { title: string; lines: string[]; note: string }) {
  return (
    <div className='flex flex-col gap-1.5 text-left'>
      <div className='font-semibold text-foreground'>{props.title}</div>
      {props.lines.map((line) => (
        <div key={line} className='font-mono text-muted-foreground'>
          {line}
        </div>
      ))}
      <div className='text-faint'>{props.note}</div>
    </div>
  );
}

export function limitExampleLine(offsetPct: string, price: number): string {
  const slip = normNum(offsetPct);
  if (slip === '')
    return t('tpsl-limit-order-placed-near-price-extreme', {
      price: fmtPrice(price),
    });
  return t('tpsl-limit-order-max-slippage-near-price', {
    v: num(slip),
    price: truncTo(price * (1 - num(slip) / 100), 2).toLocaleString('en-US', {
      maximumFractionDigits: 2,
    }),
  });
}

function fixedTip(
  r: Rule,
  pos: { before: number; after: number } | undefined,
  scope: FormScope,
  all: Rule[],
): ReactNode {
  const note = t('tpsl-template-stores-only-relative-values-another');
  const v = num(r.value);
  const ratio = num(r.ratio);
  if (!(v > 0))
    return (
      <TipBody
        title={t('tpsl-enter-values-see-worked-example-here')}
        lines={[]}
        note={note}
      />
    );

  const execLabel = r.exec === 'limit' ? t('order-limit') : t('order-market');
  const tail =
    ratio > 0 && pos
      ? t('tpsl-position-goes-from-before-after', {
          before: pos.before,
          after: pos.after,
        })
      : '';

  const entry = demoEntry(scope);
  if (r.basis === 'pnl') {
    return (
      <TipBody
        title={demoTitle(scope, fmtPrice(entry))}
        lines={[
          t('tpsl-unrealized-pl-position-reaches-v-quote', {
            pl: r.side === 'tp' ? t('tpsl-profit') : t('tpsl-loss'),
            v,
            quote: QUOTE,
            exec: execLabel,
            ratio: ratio || '—',
            tail,
          }),
        ]}
        note={t('tpsl-pnl-basis-uses-actual-position')}
      />
    );
  }

  const movePct = r.basis === 'roi' ? v / DEMO_LEVERAGE : v;
  const sign = r.side === 'tp' ? 1 : -1;
  const price = entry * (1 + (sign * movePct) / 100);
  const lines: string[] = [];
  if (r.basis === 'roi') {
    lines.push(
      t('tpsl-lev-leverage-v-return-move-price', {
        lev: DEMO_LEVERAGE,
        v,
        move: round2(movePct),
      }),
    );
  }
  lines.push(
    t('tpsl-price-reaches-price-sign-move-exec', {
      price: fmtPrice(price),
      sign: sign > 0 ? '+' : '−',
      move: round2(movePct),
      exec: execLabel,
      ratio: ratio || '—',
      tail,
    }),
  );
  if (r.exec === 'limit') {
    lines.push(limitExampleLine(r.offsetPct, price));
    const staged =
      num(r.ratio) < 100 ||
      all.filter((x) => x.side === r.side && x.kind !== 'breakeven').length > 1;
    if (r.side === 'tp' && staged) {
      lines.push(
        t('tpsl-staged-limit-stages-placed-platform-unfilled', {
          min: CONDITIONAL_LIMIT_TTL_MINUTES,
        }),
      );
    }
  }
  return (
    <TipBody
      title={demoTitle(scope, fmtPrice(entry))}
      lines={lines}
      note={note}
    />
  );
}

export function trailingTailWarning(
  r: Rule,
  all: Rule[],
  _scope: FormScope,
): string | null {
  if (r.kind !== 'trailing' || r.side !== 'tp') return null;
  if (r.actBasis !== 'change') return null;
  const act = num(r.act);
  if (!(act > 0)) return null;
  const beyond = all
    .filter(
      (x) => x.side === 'tp' && x.kind === 'fixed' && x.basis === 'change',
    )
    .map((x) => num(x.value))
    .filter((v) => v > act);
  if (!beyond.length) return null;
  return t('tpsl-activation-act-below-fixed-take-profit', {
    act: round2(act),
    fixed: round2(Math.min(...beyond)),
  });
}

function trailFromEntryTip(r: Rule, scope: FormScope): ReactNode {
  const note = t('tpsl-active-from-entry-stop-line-starts');
  const cb = num(r.cb);
  if (r.cbMode !== 'ratio' || !(cb > 0))
    return (
      <TipBody
        title={t('tpsl-stop-line-rises-market')}
        lines={[]}
        note={note}
      />
    );
  const entry = demoEntry(scope);
  const line0 = entry * (1 - cb / 100);
  const peak = entry * 1.1;
  const line1 = peak * (1 - cb / 100);
  return (
    <TipBody
      title={demoTitle(scope, fmtPrice(entry))}
      lines={[
        t('tpsl-right-after-entry-stop-line-entry', {
          entry: fmtPrice(entry),
          rest: round2(100 - cb),
          line: fmtPrice(line0),
        }),
        t('tpsl-rises-peak-stop-line-lifts-line', {
          peak: fmtPrice(peak),
          line: fmtPrice(line1),
        }),
        t('tpsl-pulls-back-from-peak-line-closed', {
          peak: fmtPrice(peak),
          line: fmtPrice(line1),
        }),
      ]}
      note={note}
    />
  );
}

function trailingTip(r: Rule, isTp: boolean, scope: FormScope): ReactNode {
  const note = t('tpsl-activation-only-start-trailing-now-switch');
  const act = num(r.act);
  const cb = num(r.cb);
  if (
    r.actBasis !== 'change' ||
    r.cbMode !== 'ratio' ||
    !(act > 0) ||
    !(cb > 0)
  )
    return (
      <TipBody
        title={t('tpsl-trigger-price-moves-market')}
        lines={[]}
        note={note}
      />
    );

  const entry = demoEntry(scope);
  const trigger = entry * (1 + act / 100);
  const line1 = trigger * (1 - cb / 100);
  const peak = trigger * 1.11;
  const line2 = peak * (1 - cb / 100);
  return (
    <TipBody
      title={
        isTp
          ? demoTitle(scope, fmtPrice(entry))
          : t('tpsl-title-trailing-stop-follows-high-same', {
              title: demoTitle(scope, fmtPrice(entry)),
            })
      }
      lines={[
        t('tpsl-price-reaches-trigger-act-trailing-starts', {
          trigger: fmtPrice(trigger),
          act,
          rest: round2(100 - cb),
          line: fmtPrice(line1),
        }),
        t('tpsl-runs-peak-trigger-line-lifts-line', {
          peak: fmtPrice(peak),
          line: fmtPrice(line2),
        }),
        t('tpsl-pulls-back-from-peak-line-closed', {
          peak: fmtPrice(peak),
          line: fmtPrice(line2),
        }),
      ]}
      note={note}
    />
  );
}

function breakevenTip(all: Rule[], scope: FormScope): ReactNode {
  const note = t('tpsl-break-even-moves-stop-adds-backstop');
  const sl = all.find(
    (r) => r.side === 'sl' && r.kind === 'fixed' && num(r.value) > 0,
  );
  const trailSl = all.find(
    (r) => trailsFromEntry(r, scope) && r.cbMode === 'ratio' && num(r.cb) > 0,
  );
  const tp = sortByDistance(
    all.filter((r) => r.side === 'tp' && r.kind !== 'breakeven'),
  )[0];
  if ((!sl && !trailSl) || !tp)
    return (
      <TipBody
        title={t('tpsl-example-needs-one-stop-loss-rule')}
        lines={[]}
        note={note}
      />
    );

  const entry = demoEntry(scope);
  const slPct = sl ? num(sl.value) : num(trailSl?.cb ?? '');
  const slPrice = entry * (1 - slPct / 100);
  const tpPct = num(tp.value) || num(tp.act);
  const tpPrice = entry * (1 + tpPct / 100);
  return (
    <TipBody
      title={t('tpsl-title-stop-loss-pct-price', {
        title: demoTitle(scope, fmtPrice(entry)),
        pct: slPct,
        price: fmtPrice(slPrice),
      })}
      lines={[
        t('tpsl-first-take-profit-fills-price-pct', {
          price: fmtPrice(tpPrice),
          pct: tpPct,
        }),
        t('tpsl-stop-loss-line-moves-once-from', {
          from: fmtPrice(slPrice),
          to: fmtPrice(entry),
        }),
        ...(sl
          ? []
          : [t('tpsl-from-then-stop-line-higher-entry', { cb: slPct })]),
        t('tpsl-if-market-falls-back-after-rest', {
          price: fmtPrice(entry),
        }),
      ]}
      note={note}
    />
  );
}

function InlineNum(props: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  ariaLabel: string;
  width?: string;
}) {
  return (
    <input
      type='text'
      inputMode='decimal'
      value={props.value}
      placeholder={props.placeholder ?? ''}
      aria-label={props.ariaLabel}
      onChange={(e) => {
        if (NUM_INPUT_RE.test(e.target.value)) props.onChange(e.target.value);
      }}
      className={`${props.width ?? 'w-12'} border-0 border-faint/60 border-b border-dashed bg-transparent px-0.5 py-px text-center font-mono text-[12.5px] text-primary outline-none placeholder:font-sans placeholder:text-faint focus:border-primary`}
    />
  );
}

function InlineSelect<T extends string>(props: {
  value: T;
  onChange: (v: T) => void;
  options: { value: T; label: string }[];
  label: string;
  note?: string;
}) {
  if (props.options.length === 1 && props.options[0]?.value === props.value) {
    return (
      <span className='text-primary'>
        {props.options[0]?.label ?? props.value}
      </span>
    );
  }
  return (
    <Select value={props.value} onValueChange={(v) => props.onChange(v as T)}>
      <SelectTrigger
        aria-label={props.label}
        data-value={props.value}
        className='inline-flex h-auto w-auto gap-0.5 rounded-none border-0 border-faint/60 border-b border-dashed bg-transparent px-0.5 py-px text-[12.5px] text-primary shadow-none hover:border-primary focus-visible:ring-0'
      >
        <SelectValue placeholder={t('tpsl-choose-basis')} />
      </SelectTrigger>
      <SelectContent align='start'>
        <SelectGroup>
          {props.note && (
            <SelectLabel className='max-w-64 whitespace-normal text-pretty leading-relaxed'>
              {props.note}
            </SelectLabel>
          )}
          {props.options.map((o) => (
            <SelectItem key={o.value} value={o.value} className='text-[12px]'>
              {o.label}
            </SelectItem>
          ))}
        </SelectGroup>
      </SelectContent>
    </Select>
  );
}

function TipIcon(props: { text: ReactNode }) {
  return (
    <Hint
      text={props.text}
      side='top'
      className='ml-1 inline-flex align-middle'
    >
      <Info size={13} className='text-faint' />
    </Hint>
  );
}

export function ruleDirWord(r: Pick<Rule, 'kind' | 'side'>): string {
  if (r.kind === 'trailing') return t('tpsl-favorable');
  return r.side === 'tp' ? t('tpsl-favorable') : t('tpsl-adverse');
}

export type PerpTriggerGroup = 'tp' | 'sl' | 'trailing';
export function perpTriggerGroup(
  r: Pick<Rule, 'kind' | 'side'>,
): PerpTriggerGroup | undefined {
  if (r.kind === 'trailing') return 'trailing';
  if (r.kind === 'fixed') return r.side;
  return undefined;
}

interface RuleTrigger {
  value: PerpTriggerPriceType;
  onChange: (v: PerpTriggerPriceType) => void;
}
type PerpRuleTriggers = Record<PerpTriggerGroup, RuleTrigger>;

const TRIGGER_GROUP_TEXT: Record<
  PerpTriggerGroup,
  { label: MessageKey; note: MessageKey }
> = {
  tp: {
    label: 'tpsl-tp-trigger-price-type',
    note: 'tpsl-tp-trigger-price-type-hint',
  },
  sl: {
    label: 'tpsl-sl-trigger-price-type',
    note: 'tpsl-sl-trigger-price-type-hint',
  },
  trailing: {
    label: 'tpsl-trailing-trigger-price-type',
    note: 'tpsl-trailing-trigger-price-type-hint',
  },
};

function TriggerLead(props: { group: PerpTriggerGroup; trigger: RuleTrigger }) {
  const text = TRIGGER_GROUP_TEXT[props.group];
  return tNodes('tpsl-rule-trigger-price-lead', {
    select: (
      <InlineSelect
        value={props.trigger.value}
        onChange={props.trigger.onChange}
        options={TRIGGER_TYPE_OPTIONS}
        label={t(text.label)}
        note={t(text.note)}
      />
    ),
  });
}

function LadderSwitch(props: {
  rule: Rule;
  all: Rule[];
  onChange: (ladder: boolean) => void;
}) {
  const id = useId();
  const blocker = perpRulesLadderBlocker(props.all);
  const reason = blocker ? LADDER_BLOCKER_TEXT[blocker] : undefined;
  const on = props.rule.ladder === true;
  return (
    <span className='ml-2 inline-flex items-center gap-1.5 align-middle'>
      <DisabledHint text={on ? undefined : reason}>
        <Switch
          id={id}
          checked={on}
          disabled={!on && Boolean(reason)}
          onCheckedChange={props.onChange}
          className='scale-75'
        />
      </DisabledHint>
      <label htmlFor={id} className='cursor-pointer'>
        {t('tpsl-ladder-switch')}
      </label>
      <TipIcon text={t('tpsl-ladder-tip')} />
      {reason && (
        <span
          className={cn(
            'block text-[10.5px] leading-relaxed',
            on ? 'text-warning' : 'text-muted-foreground',
          )}
        >
          {reason}
        </span>
      )}
    </span>
  );
}

function RuleSentence(props: {
  scope: FormScope;
  rule: Rule;
  all: Rule[];
  pos: { before: number; after: number } | undefined;
  index: number;
  duplicate: boolean;
  orphanBreakeven: string | undefined;
  trigger: RuleTrigger | undefined;
  onChange: (patch: Partial<Rule>) => void;
  onRemove: () => void;
}) {
  const { rule: r, pos, scope } = props;
  const group = perpTriggerGroup(r);
  const lead =
    props.trigger && group ? (
      <TriggerLead group={group} trigger={props.trigger} />
    ) : null;
  const isTp = r.side === 'tp';
  const set = props.onChange;
  const basisOptions =
    scope === 'option'
      ? BASIS_OPTIONS.filter((o) => o.value === 'change')
      : BASIS_OPTIONS;
  const callbackOptions =
    scope === 'option'
      ? CALLBACK_MODE_OPTIONS.filter((o) => o.value === 'ratio')
      : CALLBACK_MODE_OPTIONS;
  const execLocked = r.side === 'sl' && slStaged(props.all);
  const dir = ruleDirWord(r);
  const warned = props.duplicate || Boolean(props.orphanBreakeven);
  const tailWarning = trailingTailWarning(r, props.all, scope);

  return (
    <div
      className={`flex items-start gap-2.5 border-border/60 border-t py-2 ${
        warned ? 'bg-warning/6' : ''
      }`}
    >
      <span className='w-3.5 shrink-0 pt-1 font-mono text-[11px] text-faint'>
        {props.index}
      </span>

      <div className='min-w-0 flex-1 text-[12.5px] text-muted-foreground leading-8'>
        {r.kind === 'fixed' && (
          <>
            {lead}
            {t('tpsl-when')}{' '}
            <InlineSelect
              value={r.basis}
              onChange={(basis) => set({ basis })}
              options={basisOptions}
              label={t('tpsl-trigger-condition-basis')}
            />{' '}
            {t('tpsl-moves-dir-direction', { dir })}{' '}
            <InlineNum
              value={r.value}
              onChange={(value) => set({ value })}
              placeholder='30'
              ariaLabel={
                isTp
                  ? t('tpsl-take-profit-distance')
                  : t('tpsl-stop-loss-distance')
              }
            />
            {basisSuffix(r.basis)} {t('tpsl-use')}{' '}
            {execLocked ? (
              <Hint text={t('tpsl-staged-stop-loss-always-market')}>
                <span className='text-foreground underline decoration-dotted underline-offset-4'>
                  {t('order-market')}
                </span>
              </Hint>
            ) : (
              <InlineSelect
                value={r.exec}
                onChange={(exec) => set({ exec })}
                options={EXEC_OPTIONS}
                label={t('order-execution')}
              />
            )}
            {!execLocked &&
              r.exec === 'limit' &&
              tNodes('tpsl-sentence-max-slippage', {
                label: t('tpsl-max-slippage'),
                input: (
                  <span className='whitespace-nowrap'>
                    <InlineNum
                      value={r.offsetPct}
                      onChange={(offsetPct) => set({ offsetPct })}
                      placeholder='0'
                      ariaLabel={t('tpsl-max-slippage')}
                      width='w-10'
                    />
                    %
                    <TipIcon text={t('tpsl-max-slippage-limit-offset-pct')} />
                  </span>
                ),
              })}{' '}
            {t('tpsl-order-close')}{' '}
            <InlineNum
              value={r.ratio}
              onChange={(ratio) => set({ ratio })}
              placeholder='50'
              ariaLabel={t('positions-share-close')}
            />
            {t('tpsl-position')}
            <TipIcon text={fixedTip(r, pos, scope, props.all)} />
          </>
        )}

        {r.kind === 'trailing' && trailsFromEntry(r, scope) && (
          <>
            {lead}
            {t('tpsl-trail-from-entry-price-when-pulls')}{' '}
            <InlineSelect
              value={r.cbMode}
              onChange={(cbMode) => set({ cbMode })}
              options={callbackOptions}
              label={t('tpsl-retracement-basis')}
            />{' '}
            {t('tpsl-callback')}{' '}
            <InlineNum
              value={r.cb}
              onChange={(cb) => set({ cb })}
              placeholder='5'
              ariaLabel={t('tpsl-retracement')}
            />
            {callbackSuffix(r.cbMode)} {t('tpsl-close-market')}{' '}
            <InlineNum
              value={r.ratio}
              onChange={(ratio) => set({ ratio })}
              placeholder='100'
              ariaLabel={t('positions-share-close')}
            />
            {t('tpsl-position')}
            <TipIcon text={trailFromEntryTip(r, scope)} />
          </>
        )}

        {r.kind === 'trailing' && !trailsFromEntry(r, scope) && (
          <>
            {lead}
            {t('tpsl-when')}{' '}
            <InlineSelect
              value={r.actBasis}
              onChange={(actBasis) => set({ actBasis })}
              options={basisOptions}
              label={t('tpsl-activation-basis')}
            />{' '}
            {t('tpsl-moves-dir-direction', { dir })}{' '}
            <InlineNum
              value={r.act}
              onChange={(act) => set({ act })}
              placeholder='20'
              ariaLabel={t('tpsl-activation-move')}
            />
            {basisSuffix(r.actBasis)}{' '}
            {t('tpsl-start-trailing-when-pulls-back-from')}{' '}
            <InlineSelect
              value={r.cbMode}
              onChange={(cbMode) => set({ cbMode })}
              options={callbackOptions}
              label={t('tpsl-retracement-basis')}
            />{' '}
            {t('tpsl-callback')}{' '}
            <InlineNum
              value={r.cb}
              onChange={(cb) => set({ cb })}
              placeholder='5'
              ariaLabel={t('tpsl-retracement')}
            />
            {callbackSuffix(r.cbMode)} {t('tpsl-close-market')}{' '}
            <InlineNum
              value={r.ratio}
              onChange={(ratio) => set({ ratio })}
              placeholder='100'
              ariaLabel={t('positions-share-close')}
            />
            {t('tpsl-position')}
            <TipIcon text={trailingTip(r, isTp, scope)} />
          </>
        )}

        {r.kind === 'breakeven' && (
          <>
            {t('tpsl-after-first-take-profit-fills-move')}
            {r.ladder && scope === 'perp' && t('tpsl-ladder-sentence')}
            <TipIcon text={breakevenTip(props.all, scope)} />
            {scope === 'perp' && (
              <LadderSwitch
                rule={r}
                all={props.all}
                onChange={(ladder) => set({ ladder })}
              />
            )}
          </>
        )}

        {props.orphanBreakeven && (
          <div className='text-[10.5px] text-warning leading-relaxed'>
            {props.orphanBreakeven}
          </div>
        )}
        {props.duplicate && (
          <div className='text-pretty text-[10.5px] text-warning leading-relaxed'>
            {r.kind === 'trailing'
              ? t('tpsl-identical-activation-retracement-another-trailing-rule')
              : t('tpsl-identical-trigger-another-rule-side-both')}
          </div>
        )}
        {tailWarning && (
          <div className='text-pretty text-[10.5px] text-warning leading-relaxed'>
            {tailWarning}
          </div>
        )}
        {r.kind === 'trailing' && r.cbMode === 'spread' && (
          <div className='text-pretty text-[10.5px] text-warning leading-relaxed'>
            {t('tpsl-spread-retracement-absolute-price-must-entered')}
          </div>
        )}
      </div>

      <button
        type='button'
        aria-label={t('tpsl-delete-rule')}
        onClick={props.onRemove}
        className='tap-area mt-0.5 flex size-6.5 shrink-0 items-center justify-center rounded-md text-faint hover:bg-destructive/10 hover:text-destructive'
      >
        <Trash2 size={14} />
      </button>
    </div>
  );
}

function SideGroup(props: {
  scope: FormScope;
  side: PerpRuleSide;
  all: Rule[];
  triggers: PerpRuleTriggers | undefined;
  onChange: (id: string, patch: Partial<Rule>) => void;
  onAdd: (kind: RuleKind) => void;
  onRemove: (id: string) => void;
}) {
  const isTp = props.side === 'tp';
  const rules = useMemo(
    () => sortByDistance(props.all.filter((r) => r.side === props.side)),
    [props.all, props.side],
  );

  const positions = useMemo(() => {
    const map = new Map<string, { before: number; after: number }>();
    let left = 100;
    for (const r of rules) {
      const before = round2(Math.max(0, left));
      if (r.kind !== 'breakeven') left -= num(r.ratio);
      map.set(r.id, { before, after: round2(Math.max(0, left)) });
    }
    return { map, cover: round2(100 - left) };
  }, [rules]);

  const hasBreakeven = rules.some((r) => r.kind === 'breakeven');
  const full = rules.length >= PERP_RULES_MAX_PER_SIDE;
  const fixedCount = rules.filter((r) => r.kind === 'fixed').length;
  const trailingCount = rules.filter((r) => r.kind === 'trailing').length;
  const beBlocker = perpRulesBreakevenBlocker(props.all);
  const mixReason = t('tpsl-stop-loss-fixed-or-trailing-not-both');
  const slMixBlocked = !isTp && props.scope !== 'perp';
  const fixedReason =
    fixedCount >= PERP_RULES_MAX_STAGES
      ? t('tpsl-at-most-fixed-rules-per-side', { n: PERP_RULES_MAX_STAGES })
      : slMixBlocked && trailingCount > 0
        ? mixReason
        : undefined;
  const trailingReason =
    trailingCount > 0
      ? t('tpsl-one-trailing-rule-per-side')
      : slMixBlocked && fixedCount > 0
        ? mixReason
        : undefined;

  const dupSignatures = new Set<string>();
  const seen = new Map<string, number>();
  for (const r of rules) {
    if (r.kind === 'breakeven' || !isFilled(r, props.scope)) continue;
    const sig = signatureOf(r);
    seen.set(sig, (seen.get(sig) ?? 0) + 1);
    if ((seen.get(sig) ?? 0) > 1) dupSignatures.add(sig);
  }

  const singleOver = rules.some(
    (r) => r.kind !== 'breakeven' && num(r.ratio) > 100,
  );
  const over = positions.cover > 100 && !singleOver;
  const uncovered =
    rules.length > 0 ? sideUncovered(props.all, isTp ? 'tp' : 'sl') : 0;
  const breakevenReason = hasBreakeven
    ? t('tpsl-there-already-break-even-rule-one')
    : beBlocker
      ? BREAKEVEN_BLOCKER_TEXT[beBlocker]
      : undefined;
  const orphanReason = beBlocker
    ? t('tpsl-break-even-no-remaining-position')
    : undefined;
  const noStopUntilTp =
    !isTp &&
    hasBreakeven &&
    rules.every((r) => r.kind === 'breakeven') &&
    ruleListBackstopPlanned(props.all);

  return (
    <section className='flex flex-col gap-1 rounded-lg border border-input bg-background p-3.5'>
      <div className='mb-1.5 flex items-center justify-between gap-2.5'>
        <span
          className={`rounded px-1.75 py-0.75 font-semibold text-[10.5px] ${
            isTp ? 'bg-up-muted text-up' : 'bg-down-muted text-down'
          }`}
        >
          {isTp ? t('perp-take-profit') : t('perp-stop-loss')}
        </span>
        <span
          className={`whitespace-nowrap font-mono text-[11px] ${
            over ? 'text-warning' : 'text-faint'
          }`}
        >
          {tNodes('tpsl-total-close-cover', { cover: positions.cover })}
        </span>
      </div>

      {rules.length === 0 && (
        <div className='py-2.5 text-[11.5px] text-faint'>
          {isTp
            ? t('tpsl-no-take-profit-rules-yet')
            : t('tpsl-no-stop-loss-rules-yet')}
        </div>
      )}

      {rules.map((r, i) => (
        <RuleSentence
          key={r.id}
          scope={props.scope}
          rule={r}
          all={props.all}
          pos={positions.map.get(r.id)}
          index={i + 1}
          duplicate={dupSignatures.has(signatureOf(r))}
          orphanBreakeven={r.kind === 'breakeven' ? orphanReason : undefined}
          trigger={(() => {
            const group = perpTriggerGroup(r);
            return group ? props.triggers?.[group] : undefined;
          })()}
          onChange={(patch) => props.onChange(r.id, patch)}
          onRemove={() => props.onRemove(r.id)}
        />
      ))}

      {singleOver && (
        <div className='text-pretty pt-1.5 text-[10.5px] text-destructive'>
          {t('tpsl-label-close-ratio-max-100', {
            label: isTp ? t('perp-take-profit') : t('perp-stop-loss'),
          })}
        </div>
      )}
      {over && (
        <div className='text-pretty pt-1.5 text-[10.5px] text-warning'>
          {t('tpsl-total-cover-whichever-triggers-first-closes', {
            cover: positions.cover,
          })}
        </div>
      )}
      {uncovered > 0 && isTp && (
        <div className='text-pretty pt-1.5 text-[10.5px] text-faint'>
          {t('tpsl-left-has-no-take-profit-stays', {
            left: uncovered,
          })}
        </div>
      )}
      {uncovered > 0 && !isTp && (
        <div className='text-pretty pt-1.5 text-[10.5px] text-warning'>
          {stopUncoveredText({
            cover: round2(100 - uncovered),
            left: uncovered,
            backstop: ruleListBackstopPlanned(props.all),
          })}
        </div>
      )}
      {noStopUntilTp && (
        <div className='text-pretty pt-1.5 text-[10.5px] text-warning'>
          {stopUncoveredText({ cover: 0, left: 100, backstop: true })}
        </div>
      )}

      <div className='flex gap-2 pt-2.5'>
        <div className='min-w-0 flex-1 basis-0'>
          <DisabledHint text={fixedReason} className='w-full'>
            <button
              type='button'
              disabled={full || Boolean(fixedReason)}
              onClick={() => props.onAdd('fixed')}
              className={`tap-h w-full whitespace-nowrap rounded-md border border-input border-dashed py-2 text-[11.5px] disabled:opacity-40 ${
                isTp ? 'text-up' : 'text-down'
              }`}
            >
              {t('tpsl-fixed')}
            </button>
          </DisabledHint>
        </div>
        <div className='min-w-0 flex-1 basis-0'>
          <DisabledHint text={trailingReason} className='w-full'>
            <button
              type='button'
              disabled={full || Boolean(trailingReason)}
              onClick={() => props.onAdd('trailing')}
              className='tap-h w-full whitespace-nowrap rounded-md border border-input border-dashed py-2 text-[11.5px] text-muted-foreground disabled:opacity-40'
            >
              {t('tpsl-add-trailing')}
            </button>
          </DisabledHint>
        </div>
        {!isTp && (
          <div className='min-w-0 flex-1 basis-0'>
            <DisabledHint text={breakevenReason} className='w-full'>
              <button
                type='button'
                disabled={Boolean(breakevenReason) || full}
                onClick={() => props.onAdd('breakeven')}
                className='tap-h w-full whitespace-nowrap rounded-md border border-input border-dashed py-2 text-[11.5px] text-muted-foreground disabled:opacity-60'
              >
                {t('tpsl-break-even')}
              </button>
            </DisabledHint>
          </div>
        )}
      </div>
    </section>
  );
}

function validate(
  name: string,
  rules: Rule[],
  scope: FormScope,
): string | null {
  if (!name.trim()) return t('tpsl-enter-strategy-name');
  if (rules.length === 0) return t('tpsl-add-least-one-take-profit-stop');

  for (const r of rules) {
    const label = r.side === 'tp' ? t('perp-take-profit') : t('perp-stop-loss');
    if (r.kind === 'fixed') {
      if (!(num(r.value) > 0))
        return t('tpsl-label-rule-trigger-condition-required', { label });
      if (!(num(r.ratio) > 0))
        return t('tpsl-label-rule-close-ratio-required', { label });
      if (num(r.ratio) > 100)
        return t('tpsl-label-close-ratio-max-100', { label });
      if (r.side === 'sl' && r.basis !== 'pnl' && num(r.value) >= 100)
        return t('tpsl-stop-distance-must-under-100');
      if (
        r.exec === 'limit' &&
        !(r.side === 'sl' && slStaged(rules)) &&
        num(r.offsetPct) >= 100
      )
        return t('tpsl-max-slippage-must-under-100');
    }
    if (r.kind === 'trailing') {
      if (!trailsFromEntry(r, scope) && !(num(r.act) > 0))
        return t('tpsl-label-trailing-rule-activation-condition-required', {
          label,
        });
      if (!(num(r.ratio) > 0))
        return t('tpsl-label-trailing-rule-close-ratio-required', { label });
      if (num(r.ratio) > 100)
        return t('tpsl-label-close-ratio-max-100', { label });
      const cb = num(r.cb);
      if (!(cb > 0)) return t('tpsl-retracement-required');
      if (r.cbMode === 'ratio' && !isValidCallbackPct(cb))
        return t('tpsl-retracement-must-greater-than-0-less');
    }
  }

  if (rules.some((r) => r.kind === 'breakeven')) {
    const blocker = perpRulesBreakevenBlocker(rules);
    if (blocker) return BREAKEVEN_BLOCKER_TEXT[blocker];
    if (rules.some((r) => r.kind === 'breakeven' && r.ladder)) {
      const ladder = perpRulesLadderBlocker(rules);
      if (ladder) return LADDER_BLOCKER_TEXT[ladder];
    }
  }
  return null;
}

export function initialRules(editing: TpslTemplate | null): {
  rules: Rule[];
  triggerPriceType: PerpTriggerPriceType;
  tpTriggerPriceType: PerpTriggerPriceType;
  slTriggerPriceType: PerpTriggerPriceType;
  triggerPriceSource: OptionTriggerPriceSource;
} {
  const perp = editing?.rules
    ? perpRuleTriggerSources(editing)
    : editing
      ? perpRuleTriggerSources({
          triggerPriceType: PERP_SINGLE_LEG_TRIGGER_SOURCE,
        })
      : {
          strategy: PERP_RULES_DEFAULT_TRIGGER_SOURCE,
          tp: PERP_NEW_RULE_DEFAULTS.tp.fixed.src,
          sl: PERP_NEW_RULE_DEFAULTS.sl.fixed.src,
        };
  const types = {
    triggerPriceType: perp.strategy,
    tpTriggerPriceType: perp.tp,
    slTriggerPriceType: perp.sl,
  };
  if (!editing) return { rules: [], ...types, triggerPriceSource: 'premium' };
  if (editing.rules)
    return {
      rules: editing.rules.map(fromStored),
      ...types,
      triggerPriceSource: 'premium',
    };
  if (editing.optionRules) {
    const source = optionListSource(editing.optionRules);
    if (!source) return { rules: [], ...types, triggerPriceSource: 'premium' };
    return {
      rules: editing.optionRules.map(fromStored),
      ...types,
      triggerPriceSource: foldLegacyOptionSource(source),
    };
  }
  return { rules: [], ...types, triggerPriceSource: 'premium' };
}

function templateEditableInV3(tpl: TpslTemplate): boolean {
  if (tpl.optionRules) return optionListSource(tpl.optionRules) !== undefined;
  return Boolean(tpl.rules);
}

function optionListSource(
  rules: readonly OptionTpslRule[],
): OptionTriggerPriceSource | undefined {
  const sources = new Set(
    rules
      .filter((r) => r.kind !== 'breakeven')
      .map((r) => r.source ?? 'premium'),
  );
  if (sources.size > 1) return undefined;
  return [...sources][0] ?? 'premium';
}

export function optionTemplateRules(
  rules: readonly PerpTpslRule[],
  source: OptionTriggerPriceSource,
):
  | { ok: true; optionRules: OptionTpslRule[] }
  | { ok: false; message: string } {
  const gate = optionRulesGate({ rules, sourceOf: () => source });
  if (!gate.ok)
    return {
      ok: false,
      message: OPTION_RULES_LOWER_REASON_TEXT[gate.reason],
    };
  return {
    ok: true,
    optionRules: rules.map((r): OptionTpslRule => {
      if (r.kind === 'breakeven') return r;
      if (r.kind === 'trailing' && r.side === 'sl') {
        const { act: _drop, ...rest } = r;
        return { ...rest, source };
      }
      return { ...r, source };
    }),
  };
}

export function TemplateFormV3Sheet(props: {
  editing?: TpslTemplate | null;
  onClose: () => void;
}) {
  const editing = props.editing ?? null;
  const [name, setName] = useState(editing?.name ?? '');
  const [scope, setScope] = useState<FormScope>(editing?.scope ?? 'option');
  const [init] = useState(() => initialRules(editing));
  const [trigger, setTrigger] = useState<PerpTriggerPriceType>(
    init.triggerPriceType,
  );
  const [tpTrigger, setTpTrigger] = useState<PerpTriggerPriceType>(
    init.tpTriggerPriceType,
  );
  const [slTrigger, setSlTrigger] = useState<PerpTriggerPriceType>(
    init.slTriggerPriceType,
  );
  const [source, setSource] = useState<OptionTriggerPriceSource>(
    init.triggerPriceSource,
  );
  const [isDefault, setIsDefault] = useState(editing?.isDefault ?? false);
  const [rules, setRules] = useState<Rule[]>(init.rules);
  const create = useCreateTpslTemplate();
  const update = useUpdateTpslTemplate();
  const saving = create.isPending || update.isPending;
  const inflightQ = useTemplateInflight(editing?.id);
  const [propagating, setPropagating] = useState<TpslTemplateUpsert | null>(
    null,
  );
  const [runId, setRunId] = useState<string>();

  const patchRule = (id: string, patch: Partial<Rule>) =>
    setRules((rs) =>
      rs.map((r) => (r.id === id ? patchFormRule(scope, r, patch) : r)),
    );
  const addRule = (side: PerpRuleSide, kind: RuleKind) =>
    setRules((rs) => [...rs, newFormRule(scope, side, kind)]);
  const removeRule = (id: string) =>
    setRules((rs) => rs.filter((r) => r.id !== id));

  const stored = useMemo(() => sortByDistance(rules).map(toStored), [rules]);

  const buildPayload = (): TpslTemplateUpsert | string => {
    const err = validate(name, rules, scope);
    if (err) return err;
    const normalized = marketSlStages(stored);
    if (scope === 'perp') {
      const perpRules = normalized.map((r) => {
        if (r.kind !== 'trailing' || r.side !== 'sl') return r;
        const { act: _drop, ...rest } = r;
        return rest;
      });
      const rejection = perpRulesSaveRejection(perpRules);
      if (rejection) return PERP_RULES_LOWER_REASON_TEXT[rejection];
      return {
        name: name.trim(),
        scope: 'perp',
        mode: 'all',
        breakevenAfterTp: false,
        isDefault,
        triggerPriceType: trigger,
        tpTriggerPriceType: tpTrigger,
        slTriggerPriceType: slTrigger,
        rules: perpRules,
      };
    }
    const list = optionTemplateRules(normalized, source);
    if (!list.ok) return list.message;
    return {
      name: name.trim(),
      scope: 'option',
      mode: 'all',
      isDefault,
      breakevenAfterTp: false,
      optionRules: list.optionRules,
    };
  };

  const onSave = () => {
    const payload = buildPayload();
    if (typeof payload === 'string') {
      toast.error(payload);
      return;
    }
    if (editing) {
      if (inflightQ.isPending) {
        toast.info(t('tpsl-checking-orders-flight'));
        return;
      }
      if (inflightQ.isError) {
        toast.error(t('tpsl-could-not-check-orders-flight-try'));
        void inflightQ.refetch();
        return;
      }
      if ((inflightQ.data?.count ?? 0) > 0) {
        setPropagating(payload);
        return;
      }
      const perpInflight = inflightQ.data?.excluded.perpUnsupported ?? 0;
      update.mutate(
        { id: editing.id, input: payload, expectedVersion: editing.version },
        {
          onError: (e: Error) => toast.error(e.message),
          onSuccess: () => {
            if (perpInflight > 0) {
              toast.warn(
                t('tpsl-perpinflight-perp-order-flight-not-updated', {
                  perpInflight,
                }),
              );
            }
            props.onClose();
          },
        },
      );
    } else {
      create.mutate(payload, {
        onSuccess: props.onClose,
        onError: (e: Error) => toast.error(e.message),
      });
    }
  };
  const mutationError = editing ? update.error : create.error;

  if (propagating && editing && inflightQ.data) {
    return (
      <PropagateDialog
        templateId={editing.id}
        templateVersion={editing.version}
        inflight={inflightQ.data}
        payload={propagating}
        {...(runId ? { runId } : {})}
        onRunStarted={setRunId}
        saving={update.isPending}
        onOnlyNew={() => {
          update.mutate(
            {
              id: editing.id,
              input: propagating,
              expectedVersion: editing.version,
            },
            {
              onSuccess: props.onClose,
              onError: (e: Error) => toast.error(e.message),
            },
          );
        }}
        onClose={() => {
          setPropagating(null);
          setRunId(undefined);
          if (runId) props.onClose();
        }}
      />
    );
  }

  const isOption = scope === 'option';
  const perpTriggers: PerpRuleTriggers | undefined = isOption
    ? undefined
    : {
        tp: { value: tpTrigger, onChange: setTpTrigger },
        sl: { value: slTrigger, onChange: setSlTrigger },
        trailing: { value: trigger, onChange: setTrigger },
      };
  const selectTriggerCls =
    'h-11 w-full rounded-md border-input bg-background px-3.5 text-[13px] hover:border-primary';

  return (
    <ModalSheet
      onClose={props.onClose}
      closable={!saving}
      className='h-[80svh] md:h-[min(84svh,880px)] md:w-155'
    >
      <div className='shrink-0 px-6 pt-2 pb-4 md:pt-7.5'>
        <div className='font-bold text-base'>
          {editing
            ? t('tpsl-edit-name', { name: editing.name })
            : t('tpsl-new-tp-sl-strategy')}
        </div>
        <div className='mt-1 text-[12px] text-muted-foreground leading-relaxed'>
          {isOption
            ? t('tpsl-one-rule-one-sentence-scale-out')
            : t('tpsl-one-rule-one-sentence-scale-out-add')}
        </div>
        {editing && !templateEditableInV3(editing) && (
          <div className='mt-1.5 rounded-md border border-warning/40 bg-warning/10 px-2.5 py-1.5 text-[11px] text-warning'>
            {t('tpsl-strategy-uses-settings-form-no-longer')}
          </div>
        )}
        {editing && (
          <div className='mt-0.5 text-[11px] text-faint'>
            {tNodes('tpsl-saving-moves-from-v-v0-v', {
              v0: editing.version,
              v1: editing.version + 1,
            })}
          </div>
        )}
      </div>

      <div className='scrollbar-styled min-h-0 flex-1 overflow-y-auto px-6 [scrollbar-gutter:stable]'>
        <div className='flex flex-col gap-4.5 pb-7.5'>
          <div>
            <div className='mb-2 text-[12px] text-muted-foreground'>
              {t('tpsl-strategy-name')}
            </div>
            <div className='flex h-11 items-center rounded-md border border-input bg-background px-3.5 focus-within:border-primary hover:border-primary'>
              <input
                type='text'
                value={name}
                maxLength={32}
                onChange={(e) => setName(e.target.value)}
                placeholder={t('tpsl-e-g-swing-40-30-30')}
                aria-label={t('tpsl-strategy-name')}
                className='w-full min-w-0 bg-transparent text-[13px] outline-none placeholder:text-faint'
              />
            </div>
          </div>

          <div className={isOption ? 'grid grid-cols-2 gap-3' : undefined}>
            <div>
              <div className='mb-2 flex h-4.5 items-center text-[12px] text-muted-foreground'>
                {t('tpsl-strategy-type')}
              </div>
              <DisabledHint
                text={
                  editing
                    ? t('tpsl-strategys-market-cannot-changed-after-creation')
                    : ''
                }
                className='w-full'
              >
                <Select
                  value={scope}
                  disabled={Boolean(editing)}
                  onValueChange={(v) => {
                    const next = v as FormScope;
                    setScope(next);
                    const n = normalizeRulesForScope(rules, next);
                    if (n.cleared > 0) {
                      setRules(n.rules);
                      toast.info(
                        t('tpsl-scope-switch-basis-cleared', { n: n.cleared }),
                      );
                    }
                  }}
                >
                  <SelectTrigger
                    aria-label={t('tpsl-strategy-type')}
                    className={selectTriggerCls}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {SCOPE_OPTIONS.map((o) => (
                      <SelectItem
                        key={o.value}
                        value={o.value}
                        className='text-[12px]'
                      >
                        {o.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </DisabledHint>
            </div>
            <div>
              {isOption && (
                <>
                  <Hint
                    text={t('tpsl-whole-strategy-shares-one-trigger-price')}
                    side='bottom'
                    className='mb-2 block'
                  >
                    <div className='flex h-4.5 items-center text-[12px] text-muted-foreground underline decoration-faint decoration-dotted underline-offset-2'>
                      {t('tpsl-trigger-price-source')}
                    </div>
                  </Hint>
                  <TriggerSourceSelect
                    value={source}
                    options={sourceOptionsFor(source)}
                    onChange={setSource}
                    ariaLabel={t('tpsl-trigger-price-source')}
                    className='w-full'
                    triggerClassName={cn(selectTriggerCls, 'min-w-0 flex-1')}
                    itemClassName='text-[12px]'
                  />
                </>
              )}
            </div>
          </div>

          {(['tp', 'sl'] as const).map((side) => (
            <SideGroup
              key={side}
              scope={scope}
              side={side}
              all={rules}
              triggers={perpTriggers}
              onChange={patchRule}
              onAdd={(kind) => addRule(side, kind)}
              onRemove={removeRule}
            />
          ))}

          <label className='flex items-center gap-2 text-[12px] text-muted-foreground'>
            <input
              type='checkbox'
              checked={isDefault}
              onChange={(e) => setIsDefault(e.target.checked)}
              className='accent-primary'
            />
            <span>
              {isOption
                ? t('tpsl-use-default-strategy-options-orders')
                : t('tpsl-use-default-strategy-futures-orders')}
            </span>
          </label>

          {mutationError && (
            <div className='text-[12px] text-destructive'>
              {mutationError.message}
            </div>
          )}
        </div>
      </div>

      <div className='shrink-0 border-input border-t px-6 py-3.5 pb-[max(0.875rem,env(safe-area-inset-bottom))]'>
        <div className='flex gap-2.5'>
          <button
            type='button'
            onClick={props.onClose}
            disabled={saving}
            className='flex-1 rounded-md border border-input py-2.75 text-[13px] text-muted-foreground hover:border-primary disabled:opacity-50'
          >
            {t('order-cancel')}
          </button>
          <button
            type='button'
            onClick={onSave}
            disabled={saving}
            className='flex-2 rounded-md bg-primary py-2.75 font-bold text-[13px] text-primary-foreground hover:brightness-108 disabled:opacity-50'
          >
            {saving ? t('tpsl-saving') : t('tpsl-save-strategy')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}
