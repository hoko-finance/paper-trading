import {
  type EntryTriggerSource,
  entryTriggerSource,
  type OptionTriggerPriceSource,
  templateTriggerPriceSource,
} from '@hoko/schemas';
import { t } from '../i18n';
import { IS_PAPER_HOST } from './paper-mode';

export type OptionSourceId = 'underlying' | 'perp' | 'premium' | 'premium_last';

export interface TriggerSourceEntry {
  id: OptionSourceId;
  label: string;
  tip: string;
}

export const OPTION_TRIGGER_SOURCES: Record<
  OptionSourceId,
  TriggerSourceEntry
> = {
  underlying: {
    id: 'underlying',
    label: t('tpsl-underlying-index-price'),
    tip: t('tpsl-underlyings-usd-index-price-weighted-across'),
  },
  perp: {
    id: 'perp',
    label: t('tpsl-underlying-last-price'),
    tip: t('tpsl-matching-perpetuals-last-traded-price-spot'),
  },
  premium: {
    id: 'premium',
    label: t('tpsl-option-mark-price'),
    tip: t('tpsl-exchanges-model-derived-fair-premium-contract'),
  },
  premium_last: {
    id: 'premium_last',
    label: t('tpsl-option-last-price'),
    tip: t('tpsl-option-contracts-own-last-traded-price'),
  },
};

const PLAN_ORDER: readonly OptionSourceId[] = [
  'underlying',
  'perp',
  'premium',
  'premium_last',
];
const TPSL_ORDER: readonly OptionSourceId[] = [
  'premium_last',
  'premium',
  'underlying',
  'perp',
];

const ENTRY_VALUE_OF: Record<OptionSourceId, string> = {
  underlying: 'index',
  perp: 'last',
  premium: 'premium',
  premium_last: 'premium_last',
};

const PAPER_OPTION_SOURCES: ReadonlySet<OptionSourceId> = new Set([
  'premium',
  'premium_last',
]);

function isEntryValue(v: string): v is EntryTriggerSource {
  return (entryTriggerSource.options as readonly string[]).includes(v);
}

export function isTpslTriggerSource(v: string): v is OptionTriggerPriceSource {
  return (templateTriggerPriceSource.options as readonly string[]).includes(v);
}

export function planTriggerSources(paper: boolean = IS_PAPER_HOST): {
  id: EntryTriggerSource;
  label: string;
  tip: string;
}[] {
  const out: { id: EntryTriggerSource; label: string; tip: string }[] = [];
  for (const key of PLAN_ORDER) {
    if (paper && !PAPER_OPTION_SOURCES.has(key)) continue;
    const id = ENTRY_VALUE_OF[key];
    if (!isEntryValue(id)) continue;
    const { label, tip } = OPTION_TRIGGER_SOURCES[key];
    out.push({ id, label, tip });
  }
  return out;
}

export function tpslTriggerSources(
  paper: boolean = IS_PAPER_HOST,
): (OptionTriggerPriceSource & OptionSourceId)[] {
  const out: (OptionTriggerPriceSource & OptionSourceId)[] = [];
  for (const id of TPSL_ORDER) {
    if (paper && !PAPER_OPTION_SOURCES.has(id)) continue;
    if (isTpslTriggerSource(id)) out.push(id);
  }
  return out;
}

const LEGACY_LABEL: Record<'spot' | 'perp_mark', () => string> = {
  spot: () => OPTION_TRIGGER_SOURCES.underlying.label,
  perp_mark: () => t('tpsl-underlying-mark-price-perp-mark'),
};

const LEGACY_TIP: Record<'spot' | 'perp_mark', () => string> = {
  spot: () => OPTION_TRIGGER_SOURCES.underlying.tip,
  perp_mark: () => t('tpsl-mark-price-corresponding-perpetual-contract-not'),
};

export function foldLegacyOptionSource<T extends string>(
  src: T,
): Exclude<T, 'spot'> | 'underlying' {
  return src === 'spot' ? 'underlying' : (src as Exclude<T, 'spot'>);
}

export function optionSourceOfTrigger(
  trigger?:
    | { source: string; basis?: 'index' | 'mark' | undefined }
    | undefined,
): OptionSourceId | 'perp_mark' | undefined {
  if (!trigger) return undefined;
  const { source, basis } = trigger;
  if (source === 'underlying' || source === 'spot') return 'underlying';
  if (source === 'perp') return basis === 'mark' ? 'perp_mark' : 'perp';
  if (source === 'premium' || source === 'premium_last') return source;
  return undefined;
}

export function optionSourceLabel(src: string): string {
  if (src in OPTION_TRIGGER_SOURCES)
    return OPTION_TRIGGER_SOURCES[src as OptionSourceId].label;
  if (src === 'spot' || src === 'perp_mark') return LEGACY_LABEL[src]();
  return src;
}

export function optionSourceTip(src: string): string | undefined {
  if (src in OPTION_TRIGGER_SOURCES)
    return OPTION_TRIGGER_SOURCES[src as OptionSourceId].tip;
  if (src === 'spot' || src === 'perp_mark') return LEGACY_TIP[src]();
  return undefined;
}

export function entrySourceLabel(src: string): string {
  for (const key of PLAN_ORDER) {
    if (ENTRY_VALUE_OF[key] === src) return OPTION_TRIGGER_SOURCES[key].label;
  }
  return src;
}

type PerpLegSource =
  | 'last'
  | 'mark'
  | 'index'
  | 'bid'
  | 'ask'
  | 'askbid'
  | 'mid';
const PERP_LEG_LABEL: Record<PerpLegSource, () => string> = {
  last: () => t('perp-last-price'),
  mark: () => t('order-mark-price'),
  index: () => t('perp-index-price'),
  bid: () => t('order-best-bid-price'),
  ask: () => t('order-best-ask-price'),
  askbid: () => t('tpsl-opposite-price'),
  mid: () => t('tpsl-mid-price'),
};
function isPerpLegSource(v: string): v is PerpLegSource {
  return v in PERP_LEG_LABEL;
}

export function labelOf(trigger: {
  source: string;
  basis?: 'index' | 'mark' | undefined;
}): string {
  if (isPerpLegSource(trigger.source)) {
    if (trigger.basis === 'mark') return PERP_LEG_LABEL.mark();
    if (trigger.basis === 'index') return PERP_LEG_LABEL.index();
    return PERP_LEG_LABEL[trigger.source]();
  }
  const id = optionSourceOfTrigger(trigger);
  return id ? optionSourceLabel(id) : optionSourceLabel(trigger.source);
}

export function tipOf(trigger: {
  source: string;
  basis?: 'index' | 'mark' | undefined;
}): string | undefined {
  if (isPerpLegSource(trigger.source)) return undefined;
  const id = optionSourceOfTrigger(trigger);
  return optionSourceTip(id ?? trigger.source);
}
