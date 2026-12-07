import { PAPER_ONLY_BUILD } from '@hoko/schemas';

export function isPaperHostname(hostname: string): boolean {
  return hostname.toLowerCase().startsWith('paper.');
}

export const IS_PAPER_HOST: boolean =
  PAPER_ONLY_BUILD ||
  (typeof location !== 'undefined' && isPaperHostname(location.hostname));

export const PAPER_ORIGIN: string =
  (import.meta.env?.VITE_PAPER_ORIGIN as string | undefined) ||
  'https://paper.hoko.finance';

export const LIVE_ORIGIN: string =
  (import.meta.env?.VITE_LIVE_ORIGIN as string | undefined) ||
  'https://app.hoko.finance';

export const PAPER_ENTRY_ENABLED: boolean =
  (import.meta.env?.VITE_PAPER_ENTRY as string | undefined) === '1';

export function perpsUrl(
  origin: string,
  target: { exchange?: string; symbol?: string },
): string {
  const url = new URL('/perps', origin);
  if (target.exchange) url.searchParams.set('ex', target.exchange);
  if (target.symbol) url.searchParams.set('symbol', target.symbol);
  return url.toString();
}

export function liveBindingUrl(origin: string = LIVE_ORIGIN): string {
  return new URL('/api-binding', origin).toString();
}
