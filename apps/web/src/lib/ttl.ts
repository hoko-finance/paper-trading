export type TtlUnit = 'min' | 'hour';

export const TTL_INPUT_RE = /^\d{0,4}$/;

export function ttlToMinutes(input: string, unit: TtlUnit): number | undefined {
  const n = Number(input);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return unit === 'hour' ? n * 60 : n;
}
