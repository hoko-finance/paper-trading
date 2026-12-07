import { formatDecimal } from '@hoko/schemas';
import { t } from '@/i18n';
import { truncFixed, truncTo } from './truncate';

export function parseOptionSymbol(symbol: string) {
  const [head = '', , , cp] = symbol.split('-');
  const [asset = head] = head.split('_');
  return {
    asset,
    unit: head.includes('_USD') ? 'USD' : asset,
    kind: cp === 'P' ? t('order-put') : t('order-call'),
    isPut: cp === 'P',
  };
}

export function isBullishOnUnderlying(
  side: 'long' | 'short',
  isPut: boolean,
): boolean {
  return (side === 'long') !== isPut;
}

export { parseOptionExpiryTs } from '@hoko/schemas';

export function fmtPx(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return String(truncTo(n, 6));
}

export function fmtQty(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return truncTo(n, 6).toLocaleString('en-US', { maximumFractionDigits: 6 });
}

export function fmtSignedPnl(v: string | number, unit: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = truncTo(Math.abs(n), 8).toLocaleString('en-US', {
    maximumFractionDigits: 8,
  });
  return `${n < 0 ? '-' : '+'}${abs} ${unit}`;
}

export function fmtPnlAmt(v: string | number, unit: string): string {
  const s = fmtPnlNum(v);
  return s === '—' ? s : `${s} ${unit}`;
}

export function fmtPnlNum(v: string | number): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = truncTo(Math.abs(n), 8).toLocaleString('en-US', {
    maximumFractionDigits: 8,
  });
  return `${n < 0 ? '-' : ''}${abs}`;
}

export function fmtPremiumAmt(v: number, unit: string): string {
  if (!Number.isFinite(v)) return '—';
  const abs = Math.abs(v);
  const amt =
    unit === 'USD'
      ? truncTo(abs, 2).toLocaleString('en-US', {
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        })
      : String(truncTo(abs, 6));
  return `${amt} ${unit}`;
}

export function fmtMarkPx(v: string): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return truncFixed(n, 4);
}

export function decStr(n: number, dp = 8): string {
  if (!Number.isFinite(n)) return '0';
  return formatDecimal(n, dp);
}
