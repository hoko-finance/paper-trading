import type { InstrumentRef } from '@hoko/schemas';

export function isUsdQuoted(ref: Pick<InstrumentRef, 'marketType' | 'symbol'>) {
  return usdQuoteCurrency(ref) !== undefined;
}

export function isUsdCurrency(code: string | null | undefined): boolean {
  return typeof code === 'string' && code.startsWith('USD');
}

function isUsdFamily(code: string): boolean {
  return isUsdCurrency(code);
}

export function usdQuoteCurrency(
  ref: Pick<InstrumentRef, 'marketType' | 'symbol'>,
): string | undefined {
  const segments = ref.symbol.split('-');
  const head = segments[0] ?? '';
  if (ref.marketType === 'option') {
    const suffix = head.split('_')[1];
    return suffix && isUsdFamily(suffix) ? suffix : undefined;
  }
  const quote = segments[1];
  return quote && isUsdFamily(quote) ? quote : undefined;
}

export function underlyingAsset(
  ref: Pick<InstrumentRef, 'marketType' | 'symbol'>,
): string {
  const head = ref.symbol.split('-')[0] ?? ref.symbol;
  return head.split('_')[0] ?? head;
}
