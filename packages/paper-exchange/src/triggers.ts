import type { PerpTriggerSource, Ticker } from '@hoko/schemas';
import type { PositionSide } from './matching';

export const PAPER_TRIGGER_SOURCES = [
  'last',
  'mark',
] as const satisfies readonly PerpTriggerSource[];
export type PaperTriggerSource = (typeof PAPER_TRIGGER_SOURCES)[number];

export type TriggerDirection = 'rise' | 'fall';

export function isPaperTriggerSource(
  source: string,
): source is PaperTriggerSource {
  return (PAPER_TRIGGER_SOURCES as readonly string[]).includes(source);
}

export function triggerPrice(
  ticker: Pick<Ticker, 'last' | 'lastTradePrice' | 'markPrice'>,
  source: PaperTriggerSource,
): number | undefined {
  const raw =
    source === 'mark'
      ? ticker.markPrice
      : (ticker.lastTradePrice ?? ticker.last);
  const n = Number(raw);
  return raw !== undefined && Number.isFinite(n) && n > 0 ? n : undefined;
}

export function planTriggerDirection(
  triggerAt: number,
  referencePrice: number,
): TriggerDirection {
  return referencePrice > triggerAt ? 'fall' : 'rise';
}

export function tpslTriggerDirection(
  positionSide: PositionSide,
  kind: 'tp' | 'sl',
): TriggerDirection {
  const longRise = kind === 'tp';
  return positionSide === 'long'
    ? longRise
      ? 'rise'
      : 'fall'
    : longRise
      ? 'fall'
      : 'rise';
}

export function isTriggered(params: {
  direction: TriggerDirection;
  triggerAt: number;
  price: number | undefined;
}): boolean {
  const { direction, triggerAt, price } = params;
  if (price === undefined || !(price > 0)) return false;
  return direction === 'rise' ? price >= triggerAt : price <= triggerAt;
}
