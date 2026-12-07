import { type NotifyLang, nt } from './i18n';

export interface NotificationAccount {
  exchange: string;
  apiKeyMasked?: string | null;
  simulated: boolean;
}

export function accountLine(
  account: NotificationAccount,
  lang: NotifyLang,
): string {
  const parts = [account.exchange.toUpperCase()];
  if (account.apiKeyMasked) parts.push(account.apiKeyMasked);
  return (
    parts.join(' · ') + (account.simulated ? nt(lang, 'account-demo') : '')
  );
}

export function bodyLines(...lines: (string | null | undefined)[]): string {
  return lines.filter((l): l is string => Boolean(l)).join('\n');
}

export function pnlLine(
  pnl: {
    pnl: number;
    currency: string;
    priceChangeRatio?: number | undefined;
    roe?: number | undefined;
  },
  lang: NotifyLang,
): string {
  const detail = [
    pnl.priceChangeRatio !== undefined
      ? nt(lang, 'pnl-price-pct', { pct: signedPct(pnl.priceChangeRatio) })
      : undefined,
    pnl.roe !== undefined
      ? nt(lang, 'pnl-roe-pct', { pct: signedPct(pnl.roe) })
      : undefined,
    nt(lang, 'pnl-before-fees'),
  ]
    .filter((x): x is string => x !== undefined)
    .join(nt(lang, 'pnl-detail-sep'));
  const abs = Math.abs(pnl.pnl);
  if (abs > 0 && Number(abs.toFixed(PNL_DECIMALS)) === 0) {
    return nt(lang, 'pnl-realized-under', {
      direction: nt(lang, pnl.pnl > 0 ? 'pnl-profit' : 'pnl-loss'),
      amount: (10 ** -PNL_DECIMALS).toFixed(PNL_DECIMALS),
      currency: pnl.currency,
      detail,
    });
  }
  const sign = pnl.pnl > 0 ? '+' : pnl.pnl < 0 ? '-' : '';
  return nt(lang, 'pnl-realized', {
    amount: `${sign}${abs.toFixed(PNL_DECIMALS)}`,
    currency: pnl.currency,
    detail,
  });
}

const PNL_DECIMALS = 4;

function signedPct(ratio: number): string {
  const pct = ratio * 100;
  const abs = Math.abs(pct);
  const sign = pct > 0 ? '+' : pct < 0 ? '-' : '';
  if (abs > 0 && Number(abs.toFixed(2)) === 0) return `${sign}<0.01%`;
  return `${sign}${abs.toFixed(2)}%`;
}
