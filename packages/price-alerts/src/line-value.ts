import type { PriceAlertLineTarget, PriceAlertTarget } from '@hoko/schemas';

export function lineValueAt(
  target: PriceAlertLineTarget,
  time: number,
): number | undefined {
  const [p1, p2] = target.anchors;
  if (!p1 || !Number.isFinite(time)) return undefined;
  const { left, right } = target.extend;

  if (!p2) {
    const price = Number(p1.price);
    if (time < p1.time && !left) return undefined;
    if (time > p1.time && !right) return undefined;
    return price;
  }

  if (p1.time === p2.time) return undefined;
  const [a, b] = p1.time < p2.time ? [p1, p2] : [p2, p1];
  const along = (time - a.time) / (b.time - a.time);
  if (along < 0 && !left) return undefined;
  if (along > 1 && !right) return undefined;

  const pa = Number(a.price);
  const pb = Number(b.price);
  if (target.scale === 'log') {
    if (!(pa > 0 && pb > 0)) return undefined;
    return Math.exp(Math.log(pa) + (Math.log(pb) - Math.log(pa)) * along);
  }
  return pa + (pb - pa) * along;
}

export function targetLevelAt(
  target: PriceAlertTarget,
  time: number,
): number | undefined {
  if (target.kind === 'price') return Number(target.price);
  if (target.kind === 'channel') return undefined;
  return lineValueAt(target, time);
}

export function channelLevels(
  target: PriceAlertTarget,
): readonly [lower: number, upper: number] | undefined {
  return target.kind === 'channel'
    ? [Number(target.lower), Number(target.upper)]
    : undefined;
}
