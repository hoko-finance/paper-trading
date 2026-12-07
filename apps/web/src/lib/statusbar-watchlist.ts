export const CHIP_GAP_PX = 4;

export function fitChipCount(
  widths: readonly number[],
  available: number,
  overflowWidth: number,
  gap = CHIP_GAP_PX,
): number {
  if (available <= 0) return 0;
  const total = widths.reduce((s, w, i) => s + w + (i > 0 ? gap : 0), 0);
  if (total <= available) return widths.length;
  const budget = available - overflowWidth - gap;
  let used = 0;
  let n = 0;
  for (const w of widths) {
    const next = used + (n > 0 ? gap : 0) + w;
    if (next > budget) break;
    used = next;
    n += 1;
  }
  return n;
}

export type ChipAction = 'none' | 'switch' | 'navigate';

export function chipAction(
  pageSymbol: string | null,
  target: string,
): ChipAction {
  if (pageSymbol === null) return 'navigate';
  return pageSymbol === target ? 'none' : 'switch';
}

export function moveItem<T>(list: readonly T[], from: number, to: number) {
  const next = [...list];
  if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1) as [T];
  next.splice(Math.max(0, Math.min(to, next.length)), 0, item);
  return next;
}

export function dropIndex(
  otherMidpoints: readonly number[],
  pointer: number,
): number {
  return otherMidpoints.filter((m) => m < pointer).length;
}

export function mergeSubsetOrder(
  full: readonly string[],
  subsetOrder: readonly string[],
): string[] {
  const fullSet = new Set(full);
  const queue = subsetOrder.filter((s) => fullSet.has(s));
  const inSubset = new Set(queue);
  return full.map((s) => (inSubset.has(s) ? (queue.shift() as string) : s));
}

export function moveToFront(full: readonly string[], symbol: string) {
  const i = full.indexOf(symbol);
  return i < 0 ? [...full] : moveItem(full, i, 0);
}

export function withStar(
  full: readonly string[],
  symbol: string,
  starred: boolean,
): string[] {
  if (starred) return full.includes(symbol) ? [...full] : [...full, symbol];
  return full.filter((s) => s !== symbol);
}

export function sameOrder(a: readonly string[], b: readonly string[]) {
  return a.length === b.length && a.every((s, i) => s === b[i]);
}

export const STRIP_QUOTE_POLL_MS = 10_000;
