export function absDistanceCeiling(args: {
  reference: number;
  lineBelow: boolean;
}): number | undefined {
  if (!args.lineBelow || !(args.reference > 0)) return undefined;
  return args.reference;
}

export function absDistanceWithinBound(args: {
  distance: number;
  reference: number;
  lineBelow: boolean;
}): boolean {
  const ceiling = absDistanceCeiling(args);
  return ceiling === undefined || args.distance < ceiling;
}

export function absDistanceLineBelow(
  leg: {
    positionSide?: 'long' | 'short' | undefined;
    triggerDirection?: 'risesTo' | 'fallsTo' | undefined;
  },
  distance: 'callback' | 'limitOffset',
): boolean {
  if (leg.positionSide) return leg.positionSide !== 'short';
  if (distance === 'limitOffset') return true;
  return leg.triggerDirection !== 'fallsTo';
}
