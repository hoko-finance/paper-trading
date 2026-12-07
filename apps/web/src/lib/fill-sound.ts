import type { PerpOrderResult, PerpReverseResult } from '@hoko/schemas';
import { playSound } from '@/lib/sounds';
import { fillSoundNow } from '@/lib/trade-prefs';

export function ackShowsFill(r: PerpOrderResult): boolean {
  return r.status === 'filled' || Number(r.filledQuantity ?? 0) > 0;
}

export function reverseShowsFill(r: PerpReverseResult): boolean {
  return (
    ackShowsFill(r.close) || (r.open !== undefined && ackShowsFill(r.open))
  );
}

export function playFillSound(): void {
  if (fillSoundNow()) playSound('fill');
}
