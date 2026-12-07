import { formatDecimal } from '@hoko/schemas';
import { currentLang } from '../i18n';
import { truncFixed, truncTo } from './truncate';

export function fmtSize(v: number | string | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  const dp = abs >= 100 ? 1 : abs >= 1 ? 3 : 4;
  return truncTo(n, dp).toLocaleString('en-US', {
    maximumFractionDigits: dp,
  });
}

export function fmtCompactSize(v: number | string | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = Math.abs(n);
  if (abs >= 1e9) return `${truncFixed(n / 1e9, 2)}B`;
  if (abs >= 1e6) return `${truncFixed(n / 1e6, 2)}M`;
  if (abs >= 1e5) return `${truncFixed(n / 1e3, 1)}K`;
  return fmtSize(n);
}

export function fmtCompactUsd(
  v: number | string | undefined,
  opts?: { symbol?: boolean },
): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const sym = opts?.symbol === false ? '' : '$';
  const sign = n < 0 ? '-' : '';
  const abs = Math.abs(n);
  const num = (x: number) =>
    truncFixed(x, x >= 100 ? 0 : 1).replace(/\.0$/, '');
  if (currentLang() === 'zh') {
    if (abs >= 1e8) return `${sign}${sym}${num(abs / 1e8)}亿`;
    if (abs >= 1e4) return `${sign}${sym}${num(abs / 1e4)}万`;
  } else {
    if (abs >= 1e9) return `${sign}${sym}${num(abs / 1e9)}B`;
    if (abs >= 1e6) return `${sign}${sym}${num(abs / 1e6)}M`;
    if (abs >= 1e3) return `${sign}${sym}${num(abs / 1e3)}K`;
  }
  return `${sign}${sym}${truncTo(abs, 2).toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
}

export function fmtCcyAmount(
  v: number | string | undefined,
  ccy: string,
  dp: number | { min: number; max: number } = 2,
): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const min = typeof dp === 'number' ? dp : dp.min;
  const max = typeof dp === 'number' ? dp : dp.max;
  return `${truncTo(n, max).toLocaleString('en-US', {
    minimumFractionDigits: min,
    maximumFractionDigits: max,
  })} ${ccy}`;
}

const SIGNED_CCY_DP = 4;

export function fmtSignedCcyAmount(
  v: string | number | undefined,
  ccy: string,
): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = truncTo(Math.abs(n), SIGNED_CCY_DP).toLocaleString('en-US', {
    minimumFractionDigits: SIGNED_CCY_DP,
    maximumFractionDigits: SIGNED_CCY_DP,
  });
  return `${n < 0 ? '-' : '+'}${abs} ${ccy}`;
}

export function fmtUsd(v: number | string | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `$${truncTo(n, 2).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

export function fmtPct(v: string | number | undefined): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  return `${n >= 0 ? '+' : '-'}${truncFixed(Math.abs(n), 2)}%`;
}

export function pnlRatio(p: {
  unrealizedPnlRatio?: string;
  unrealizedPnl?: string;
  marginUsed?: string;
}): number | undefined {
  const raw = (p.unrealizedPnlRatio ?? '').trim();
  const upstream = Number(raw);
  if (raw !== '' && Number.isFinite(upstream)) return upstream;
  const pnl = Number(p.unrealizedPnl);
  const margin = Number(p.marginUsed);
  if (!Number.isFinite(pnl) || !(margin > 0)) return undefined;
  return pnl / margin;
}

export function fmtSignedUsd(v: string | number | undefined, dp = 2): string {
  const n = Number(v);
  if (!Number.isFinite(n)) return '—';
  const abs = truncTo(Math.abs(n), dp).toLocaleString('en-US', {
    minimumFractionDigits: dp,
    maximumFractionDigits: dp,
  });
  return `${n < 0 ? '-' : '+'}$${abs}`;
}

export function fmtExactUsd(
  v: string | undefined,
  { signed = false }: { signed?: boolean } = {},
): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(v?.trim() ?? '');
  if (!m) return '—';
  const [, minus = '', int = '0', frac = ''] = m;
  const zero = /^0*$/.test(int + frac);
  const grouped = int.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const body = `$${grouped}.${frac.padEnd(2, '0')}`;
  if (minus && !zero) return `-${body}`;
  return signed ? `+${body}` : body;
}

export function decStr(n: number, dp = 8): string {
  if (!Number.isFinite(n)) return '0';
  return formatDecimal(n, dp);
}

export function planTriggerPriceStr(raw: string | number, priceDp: number) {
  return decStr(Number(raw), Math.max(priceDp, 8));
}

export function parsePerpSymbol(symbol: string): {
  base: string;
  quote: string;
} {
  const [base = '', quote = 'USDT'] = symbol.split('-');
  return { base, quote };
}

export function orderLeverageBadge(
  order: { marginMode?: 'cross' | 'isolated'; leverage?: number },
  pos: { marginMode?: 'cross' | 'isolated'; leverage?: number } | undefined,
): { marginMode?: 'cross' | 'isolated'; leverage?: number } {
  const src =
    order.marginMode !== undefined || order.leverage !== undefined
      ? order
      : pos;
  return {
    ...(src?.marginMode !== undefined ? { marginMode: src.marginMode } : {}),
    ...(src?.leverage !== undefined ? { leverage: src.leverage } : {}),
  };
}

export function perpTifBadge(
  tif: 'gtc' | 'ioc' | 'fok' | 'postOnly' | undefined,
): string | undefined {
  switch (tif) {
    case 'postOnly':
      return 'Post Only';
    case 'ioc':
      return 'IOC';
    case 'fok':
      return 'FOK';
    default:
      return undefined;
  }
}
