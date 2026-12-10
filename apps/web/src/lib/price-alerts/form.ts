import { alertSessionSpec } from '@hoko/price-alerts';
import {
  CHANNEL_CONDITIONS,
  PRICE_ALERT_MAX_END_COUNT,
  PRICE_ALERT_NAME_MAX_CHARS,
  PRICE_ALERT_NOTE_MAX_CHARS,
  type PriceAlert,
  type PriceAlertActiveWindow,
  type PriceAlertChannels,
  type PriceAlertCondition,
  type PriceAlertEnd,
  type PriceAlertFrequency,
  type PriceAlertTarget,
  priceAlertChannelsOf,
} from '@hoko/schemas';
import { type MessageKey, t } from '@/i18n';
import { fmtPrice } from '@/lib/price-format';
import { DEFAULT_ALERT_COOLDOWN, normalizePrice } from './chart';

export const NEW_ALERT_CHANNELS: PriceAlertChannels = {
  push: false,
  telegram: false,
};

export type FrequencyChoice = 'once' | 'perBar' | 'minute' | 'every';
export type WindowChoice = PriceAlertActiveWindow['kind'];
export type EndChoice = PriceAlertEnd['kind'];

const MINUTE_TF = '1m';
export const DEFAULT_DAYS: readonly number[] = [1, 2, 3, 4, 5];
const DEFAULT_START_MIN = 9 * 60 + 30;
const DEFAULT_END_MIN = 16 * 60;
const DEFAULT_END_IN_MS = 7 * 86_400_000;

export interface AlertForm {
  condition: PriceAlertCondition;
  price: string;
  lower: string;
  upper: string;
  name: string;
  nameEdited: boolean;
  frequency: FrequencyChoice;
  cooldownSec: number;
  window: WindowChoice;
  days: number[];
  startMin: number;
  endMin: number;
  timeZone: string;
  end: EndChoice;
  endAt: number | undefined;
  endCount: string;
  note: string;
  channels: PriceAlertChannels;
}

export type AlertFormError =
  | 'price'
  | 'lower'
  | 'upper'
  | 'order'
  | 'name'
  | 'note'
  | 'days'
  | 'endAt'
  | 'endCount';

export interface AlertFormContext {
  kind: PriceAlertTarget['kind'];
  symbol: string;
  timeframe: string | undefined;
  timeZone: string;
}

export function conditionChoices(
  kind: PriceAlertTarget['kind'],
): PriceAlertCondition[] {
  const level: PriceAlertCondition[] = [
    'cross',
    'crossUp',
    'crossDown',
    'above',
    'below',
  ];
  return kind === 'line' ? level : [...level, ...CHANNEL_CONDITIONS];
}

export function frequencyChoices(
  timeframe: string | undefined,
): FrequencyChoice[] {
  return timeframe
    ? ['once', 'perBar', 'minute', 'every']
    : ['once', 'minute', 'every'];
}

export function windowChoices(symbol: string): WindowChoice[] {
  return alertSessionSpec(symbol)
    ? ['always', 'session', 'custom']
    : ['always', 'custom'];
}

export function endChoices(frequency: FrequencyChoice): EndChoice[] {
  return frequency === 'once' ? ['never', 'at'] : ['never', 'at', 'count'];
}

export function shortSymbol(symbol: string): string {
  return symbol.replace(/-(PERP|SWAP)$/, '').replaceAll('-', '');
}

const CONDITION_NAME: Record<PriceAlertCondition, MessageKey> = {
  cross: 'price-alert-condition-cross',
  crossUp: 'price-alert-condition-cross-up',
  crossDown: 'price-alert-condition-cross-down',
  above: 'price-alert-condition-above',
  below: 'price-alert-condition-below',
  enterChannel: 'price-alert-condition-enter-channel',
  exitChannel: 'price-alert-condition-exit-channel',
  insideChannel: 'price-alert-condition-inside-channel',
  outsideChannel: 'price-alert-condition-outside-channel',
};

export function generatedAlertName(
  symbol: string,
  condition: PriceAlertCondition,
  target: PriceAlertTarget,
  tick: string | undefined,
): string {
  const what = t(CONDITION_NAME[condition]);
  const level =
    target.kind === 'price'
      ? fmtPrice(Number(target.price), tick)
      : target.kind === 'channel'
        ? `${fmtPrice(Number(target.lower), tick)} – ${fmtPrice(Number(target.upper), tick)}`
        : t('price-alert-name-line');
  return `${shortSymbol(symbol)} ${what} ${level}`;
}

export function alertDisplayName(
  a: Pick<PriceAlert, 'name' | 'symbol' | 'condition' | 'target'>,
  tick?: string,
): string {
  return a.name ?? generatedAlertName(a.symbol, a.condition, a.target, tick);
}

export function initialAlertForm(
  target: PriceAlertTarget,
  ctx: AlertFormContext,
  alert?: PriceAlert,
  now: number = Date.now(),
): AlertForm {
  const f = alert?.frequency;
  const w = alert?.activeWindow;
  const e = alert?.end;
  const price =
    target.kind === 'price'
      ? target.price
      : target.kind === 'channel'
        ? target.lower
        : '';
  return {
    condition: alert?.condition ?? 'cross',
    price,
    lower: target.kind === 'channel' ? target.lower : price,
    upper: target.kind === 'channel' ? target.upper : price,
    name: alert?.name ?? '',
    nameEdited: alert?.name !== undefined,
    frequency:
      f?.kind === 'perBar'
        ? f.timeframe === MINUTE_TF
          ? 'minute'
          : 'perBar'
        : (f?.kind ?? 'once'),
    cooldownSec: f?.kind === 'every' ? f.cooldownSec : DEFAULT_ALERT_COOLDOWN,
    window: w?.kind ?? 'always',
    days: w?.kind === 'custom' ? [...w.days] : [...DEFAULT_DAYS],
    startMin: w?.kind === 'custom' ? w.startMin : DEFAULT_START_MIN,
    endMin: w?.kind === 'custom' ? w.endMin : DEFAULT_END_MIN,
    timeZone: w?.kind === 'custom' ? w.timeZone : ctx.timeZone,
    end: e?.kind ?? 'never',
    endAt:
      e?.kind === 'at'
        ? e.at
        : Math.ceil((now + DEFAULT_END_IN_MS) / 60_000) * 60_000,
    endCount: e?.kind === 'count' ? String(e.count) : '3',
    note: alert?.note ?? '',
    channels: alert ? priceAlertChannelsOf(alert) : { ...NEW_ALERT_CHANNELS },
  };
}

const isChannel = (c: PriceAlertCondition) => CHANNEL_CONDITIONS.has(c);

export function withLower(
  form: Pick<AlertForm, 'lower' | 'upper'>,
  lower: string,
): Pick<AlertForm, 'lower' | 'upper'> {
  const follows = form.upper === '' || form.upper === form.lower;
  return { lower, upper: follows ? lower : form.upper };
}

export function formTarget(
  form: AlertForm,
  base: PriceAlertTarget,
): PriceAlertTarget | undefined {
  if (base.kind === 'line') return base;
  if (isChannel(form.condition)) {
    const lower = normalizePrice(form.lower);
    const upper = normalizePrice(form.upper);
    if (!lower || !upper || !(Number(lower) < Number(upper))) return undefined;
    return { kind: 'channel', lower, upper };
  }
  const price = normalizePrice(form.price);
  return price ? { kind: 'price', price } : undefined;
}

export function alertFormErrors(
  form: AlertForm,
  base: PriceAlertTarget,
  now: number = Date.now(),
): AlertFormError[] {
  const out: AlertFormError[] = [];
  if (base.kind !== 'line') {
    if (isChannel(form.condition)) {
      const lo = normalizePrice(form.lower);
      const hi = normalizePrice(form.upper);
      if (!lo) out.push('lower');
      if (!hi) out.push('upper');
      if (lo && hi && !(Number(lo) < Number(hi))) out.push('order');
    } else if (!normalizePrice(form.price)) out.push('price');
  }
  if (form.nameEdited && form.name.trim().length > PRICE_ALERT_NAME_MAX_CHARS)
    out.push('name');
  if (form.note.trim().length > PRICE_ALERT_NOTE_MAX_CHARS) out.push('note');
  if (form.window === 'custom' && form.days.length === 0) out.push('days');
  if (form.end === 'at' && !(form.endAt !== undefined && form.endAt > now))
    out.push('endAt');
  if (form.end === 'count' && form.frequency !== 'once') {
    const n = Number(form.endCount);
    if (!(Number.isInteger(n) && n >= 1 && n <= PRICE_ALERT_MAX_END_COUNT))
      out.push('endCount');
  }
  return out;
}

export function formFrequency(
  form: AlertForm,
  timeframe: string | undefined,
): PriceAlertFrequency {
  switch (form.frequency) {
    case 'once':
      return { kind: 'once' };
    case 'minute':
      return { kind: 'perBar', timeframe: MINUTE_TF };
    case 'perBar':
      return timeframe
        ? { kind: 'perBar', timeframe }
        : { kind: 'perBar', timeframe: MINUTE_TF };
    case 'every':
      return { kind: 'every', cooldownSec: form.cooldownSec };
  }
}

export function formRecord(
  form: AlertForm,
  base: PriceAlertTarget,
  timeframe: string | undefined,
  now: number = Date.now(),
):
  | (Pick<PriceAlert, 'target' | 'condition' | 'frequency' | 'channels'> & {
      name: string | undefined;
      note: string | undefined;
      activeWindow: PriceAlertActiveWindow | undefined;
      end: PriceAlertEnd | undefined;
    })
  | undefined {
  if (alertFormErrors(form, base, now).length > 0) return undefined;
  const target = formTarget(form, base);
  if (!target) return undefined;
  const name = form.nameEdited ? form.name.trim() : '';
  const note = form.note.trim();
  const frequency = formFrequency(form, timeframe);
  return {
    target,
    condition: form.condition,
    frequency,
    name: name || undefined,
    note: note || undefined,
    channels: { ...form.channels },
    activeWindow:
      form.window === 'always'
        ? undefined
        : form.window === 'session'
          ? { kind: 'session' }
          : {
              kind: 'custom',
              days: [...form.days].sort((a, b) => a - b),
              startMin: form.startMin,
              endMin: form.endMin,
              timeZone: form.timeZone,
            },
    end:
      form.end === 'at' && form.endAt !== undefined
        ? { kind: 'at', at: form.endAt }
        : form.end === 'count' && frequency.kind !== 'once'
          ? { kind: 'count', count: Number(form.endCount) }
          : undefined,
  };
}

export function fmtDayMinute(min: number): string {
  return `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
}
