export interface VenueSymbolSource {
  listSymbols?(): Promise<
    readonly { ticker: string; description?: string; type?: string }[]
  >;
}

const LEADERS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE', 'BNB', 'HYPE'];

export function venueBase(ticker: string): string {
  const t1 = ticker.includes(':')
    ? (ticker.split(':').pop() ?? ticker)
    : ticker;
  return t1.replace(/\.P$/, '').replace(/(USDT|USDC|USD)$/, '') || t1;
}

export function venuePerps(
  rows: readonly { ticker: string; description?: string; type?: string }[],
): { ticker: string; description?: string }[] {
  const perps = rows.filter((r) => r.type === 'futures');
  const rank = (r: { ticker: string }) => {
    const i = LEADERS.indexOf(venueBase(r.ticker));
    return i === -1 ? LEADERS.length : i;
  };
  return [...perps].sort((a, b) => rank(a) - rank(b));
}
