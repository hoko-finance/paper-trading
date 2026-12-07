import { truncTo } from './truncate';

export function decimalsOf(step: string | number | undefined): number {
  const s = String(step ?? '').trim();
  const exp = /e-(\d+)$/i.exec(s);
  if (exp) {
    const frac = (s.split(/e/i)[0] ?? '').split('.')[1]?.length ?? 0;
    return Number(exp[1]) + frac;
  }
  const i = s.indexOf('.');
  return i < 0 ? 0 : s.length - i - 1;
}

export function priceDecimals(
  value: number,
  tickSize?: string | number,
): number {
  const tick = Number(tickSize);
  if (Number.isFinite(tick) && tick > 0) return decimalsOf(tickSize);
  const abs = Math.abs(value);
  if (!Number.isFinite(abs)) return 2;
  if (abs >= 10_000) return 1;
  if (abs >= 100) return 2;
  if (abs >= 1) return 4;
  if (abs >= 0.01) return 5;
  return 6;
}

export function fmtPrice(
  v: number | string | undefined,
  tickSize?: string | number,
): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const dp = priceDecimals(n, tickSize);
  return truncTo(n, dp).toLocaleString('en-US', {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  });
}

export function fmtPriceExact(
  v: number | string | undefined,
  maxDp = 8,
): string {
  if (v === undefined || (typeof v === 'string' && v.trim() === '')) {
    return '—';
  }
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return truncTo(n, maxDp).toLocaleString('en-US', {
    minimumFractionDigits: 0,
    maximumFractionDigits: maxDp,
  });
}
