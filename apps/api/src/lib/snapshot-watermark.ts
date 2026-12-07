export type MirrorPart = 'tpsl' | 'plan' | 'orders' | 'positions';
const PARTS: readonly MirrorPart[] = ['tpsl', 'plan', 'orders', 'positions'];

const watermark = new Map<string, number>();

function keyOf(part: MirrorPart, accountId: string): string {
  return `${part}:${accountId}`;
}

export function markMirrorPatched(part: MirrorPart, accountId: string): void {
  const key = keyOf(part, accountId);
  watermark.set(key, Math.max(watermark.get(key) ?? 0, Date.now()));
}

export function patchedSince(
  part: MirrorPart,
  accountId: string,
  readAt: number,
): boolean {
  return (watermark.get(keyOf(part, accountId)) ?? 0) > readAt;
}

export function resetMirrorWatermark(accountId: string): void {
  for (const part of PARTS) {
    watermark.delete(keyOf(part, accountId));
  }
}
