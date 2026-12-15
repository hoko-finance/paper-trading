export const HYPERLIQUID_PERP_QUOTE = 'USDC';

const OWN_PERP = /^([A-Z0-9]+)-([A-Z0-9]+)-PERP$/;

export function marketsTicker(venue: string, symbol: string): string {
  const own = OWN_PERP.exec(symbol);
  if (own) return `${own[1]}${own[2]}.P`;
  if (symbol.endsWith('.P')) return symbol;
  if (venue === 'hyperliquid' && !/[/@]/.test(symbol) && symbol !== '')
    return `${symbol}${HYPERLIQUID_PERP_QUOTE}.P`;
  return symbol;
}
