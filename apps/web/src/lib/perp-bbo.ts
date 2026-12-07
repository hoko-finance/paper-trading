export const PERP_BBO_REFS = [
  'opponent1',
  'opponent5',
  'queue1',
  'queue5',
] as const;
export type PerpBboRef = (typeof PERP_BBO_REFS)[number];

export interface PerpBboBook {
  bids: readonly (readonly [string, string])[];
  asks: readonly (readonly [string, string])[];
}

export function resolveBboPrice(
  book: PerpBboBook | undefined,
  side: 'buy' | 'sell',
  ref: PerpBboRef,
): number | undefined {
  if (!book) return undefined;
  const opponent = ref === 'opponent1' || ref === 'opponent5';
  const levels = (side === 'buy') === opponent ? book.asks : book.bids;
  const px = Number(levels[ref.endsWith('5') ? 4 : 0]?.[0]);
  return Number.isFinite(px) && px > 0 ? px : undefined;
}
