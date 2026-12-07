import type { Position } from '@hoko/schemas';

export function positionRowKey(
  scope: string,
  p: Pick<Position, 'ref' | 'side' | 'marginMode'>,
): string {
  return `${scope}:${p.ref.symbol}:${p.side}:${p.marginMode ?? ''}`;
}
