import type { ExchangeId } from '@hoko/schemas';
import {
  PRICE_ALERT_FIXED_EXTEND,
  PRICE_ALERT_LINE_TOOLS,
  PRICE_ALERT_NOTE_MAX_CHARS,
  type PriceAlert,
  type PriceAlertCondition,
  type PriceAlertEnv,
  type PriceAlertFrequency,
  type PriceAlertLineTarget,
  type PriceAlertLineTool,
  positiveDecimal,
  priceAlertLineTarget,
} from '@hoko/schemas';
import { truncPriceToTick } from '@/lib/vela/order-lines';
import type { DrawingScope } from './store';

export interface AlertChartScope extends DrawingScope {
  exchange: ExchangeId;
}

const LINE_TOOLS: ReadonlySet<string> = new Set(PRICE_ALERT_LINE_TOOLS);

export function isAlertTool(type: string): type is PriceAlertLineTool {
  return LINE_TOOLS.has(type);
}

export function decimalOf(n: number): string | undefined {
  if (!Number.isFinite(n) || n <= 0 || n >= 1e21) return undefined;
  const places = Math.min(20, Math.max(0, 14 - Math.floor(Math.log10(n))));
  const s = n.toFixed(places).replace(/\.?0+$/, '');
  return positiveDecimal.safeParse(s).success && Number(s) > 0 ? s : undefined;
}

export interface AlertDrawing {
  id: string;
  type: string;
  anchors: readonly { time: number; price: number }[];
  style?: { extendLeft?: boolean; extendRight?: boolean } | object;
}

export function lineTargetOf(
  d: AlertDrawing,
  scale: 'linear' | 'log',
  drawingId: string = d.id,
): PriceAlertLineTarget | undefined {
  if (!isAlertTool(d.type)) return undefined;
  const anchors: { time: number; price: string }[] = [];
  for (const a of d.anchors) {
    const price = decimalOf(a.price);
    if (price === undefined || !Number.isFinite(a.time)) return undefined;
    anchors.push({ time: Math.round(a.time), price });
  }
  const style = (d.style ?? {}) as {
    extendLeft?: boolean;
    extendRight?: boolean;
  };
  const extend = PRICE_ALERT_FIXED_EXTEND[d.type] ?? {
    left: style.extendLeft === true,
    right: style.extendRight === true,
  };
  const parsed = priceAlertLineTarget.safeParse({
    kind: 'line',
    drawingId,
    tool: d.type,
    anchors,
    extend: { ...extend },
    scale,
  });
  return parsed.success ? parsed.data : undefined;
}

export function alertsOnDrawing(
  alerts: readonly PriceAlert[],
  scope: AlertChartScope,
  drawingId: string,
): PriceAlert[] {
  return alerts.filter(
    (a) =>
      a.target.kind === 'line' &&
      a.target.drawingId === drawingId &&
      a.exchange === scope.exchange &&
      a.env === scope.env &&
      a.symbol === scope.symbol,
  );
}

export function alertsOfChart(
  alerts: readonly PriceAlert[],
  scope: AlertChartScope,
): PriceAlert[] {
  return alerts.filter(
    (a) =>
      a.exchange === scope.exchange &&
      a.env === scope.env &&
      a.symbol === scope.symbol,
  );
}

export function alertPriceAt(
  raw: number,
  tick: string | undefined,
): string | undefined {
  const p = truncPriceToTick(raw, tick);
  return p === undefined ? undefined : tick ? p : decimalOf(Number(p));
}

export const ALERT_COOLDOWNS = [60, 300, 900, 3600] as const;
export type AlertCooldown = (typeof ALERT_COOLDOWNS)[number];
export const DEFAULT_ALERT_COOLDOWN: AlertCooldown = 60;

export interface AlertForm {
  condition: PriceAlertCondition;
  repeat: boolean;
  cooldownSec: number;
  note: string;
  price: string;
}

export type AlertFormError = 'price' | 'note';

export function alertFormErrors(
  form: AlertForm,
  kind: 'price' | 'line',
): AlertFormError[] {
  const out: AlertFormError[] = [];
  if (kind === 'price' && normalizePrice(form.price) === undefined)
    out.push('price');
  if (form.note.trim().length > PRICE_ALERT_NOTE_MAX_CHARS) out.push('note');
  return out;
}

export function normalizePrice(text: string): string | undefined {
  const s = text.trim().replace(/,/g, '.');
  if (!/^\d+(\.\d+)?$/.test(s)) return undefined;
  const n = Number(s);
  return n > 0 && Number.isFinite(n) ? decimalOf(n) : undefined;
}

export function frequencyOf(form: AlertForm): PriceAlertFrequency {
  return form.repeat
    ? { kind: 'every', cooldownSec: form.cooldownSec }
    : { kind: 'once' };
}

export function alertEnvOf(simulated: boolean): PriceAlertEnv {
  return simulated ? 'demo' : 'live';
}
