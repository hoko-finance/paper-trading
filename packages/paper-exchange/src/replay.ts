import type { Candle } from '@hoko/schemas';
import type { PositionSide } from './matching';
import type { TriggerDirection } from './triggers';

export interface ReplayLevel {
  id: string;
  price: number;
  direction: TriggerDirection;
  kind: 'trigger' | 'limit';
}

export interface ReplayHit {
  id: string;
  ts: number;
  price: number;
  seq: number;
}

export type AdverseMove = 'down' | 'up';

export function adverseMoveFor(side: PositionSide): AdverseMove {
  return side === 'long' ? 'down' : 'up';
}

export function candlePath(
  candle: Pick<Candle, 'open' | 'high' | 'low' | 'close'>,
  adverse: AdverseMove,
): number[] {
  const open = Number(candle.open);
  const high = Number(candle.high);
  const low = Number(candle.low);
  const close = Number(candle.close);
  return adverse === 'down'
    ? [open, low, high, close]
    : [open, high, low, close];
}

function satisfiedAt(level: ReplayLevel, price: number): boolean {
  if (level.kind === 'limit') {
    return level.direction === 'rise'
      ? price > level.price
      : price < level.price;
  }
  return level.direction === 'rise'
    ? price >= level.price
    : price <= level.price;
}

export function replayCandles(params: {
  candles: readonly Candle[];
  levels: readonly ReplayLevel[];
  adverse: AdverseMove;
}): ReplayHit[] {
  const pending = new Map(params.levels.map((l) => [l.id, l]));
  const hits: ReplayHit[] = [];
  const candles = [...params.candles].sort((a, b) => a.ts - b.ts);

  const emit = (level: ReplayLevel, ts: number, price: number) => {
    pending.delete(level.id);
    hits.push({ id: level.id, ts, price, seq: hits.length });
  };

  for (const candle of candles) {
    if (pending.size === 0) break;
    const path = candlePath(candle, params.adverse);
    const open = path[0] as number;
    for (const level of [...pending.values()]) {
      if (satisfiedAt(level, open)) {
        emit(level, candle.ts, level.kind === 'limit' ? level.price : open);
      }
    }
    for (let i = 0; i + 1 < path.length; i++) {
      const from = path[i] as number;
      const to = path[i + 1] as number;
      if (from === to) continue;
      const goingUp = to > from;
      const crossed = [...pending.values()].filter(
        (l) => (l.direction === 'rise') === goingUp && satisfiedAt(l, to),
      );
      crossed.sort(
        (a, b) => Math.abs(a.price - from) - Math.abs(b.price - from),
      );
      for (const level of crossed) emit(level, candle.ts, level.price);
    }
  }
  return hits;
}
