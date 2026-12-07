const COIN_ICON_BASE =
  'https://cdn.jsdelivr.net/npm/cryptocurrency-icons@0.18.1/svg/color';

const VERIFIED_ICONS: ReadonlySet<string> = new Set([
  'aave',
  'ada',
  'algo',
  'atom',
  'avax',
  'bch',
  'bnb',
  'btc',
  'crv',
  'doge',
  'dot',
  'etc',
  'eth',
  'fil',
  'grt',
  'icp',
  'link',
  'ltc',
  'sand',
  'sol',
  'stx',
  'trx',
  'uni',
  'xlm',
  'xmr',
  'xrp',
  'zec',
]);

export function coinIconUrl(base: string): string | undefined {
  const b = base.trim().toLowerCase();
  if (!VERIFIED_ICONS.has(b)) return undefined;
  return `${COIN_ICON_BASE}/${b}.svg`;
}

export function perpBaseOf(symbol: string): string {
  return symbol.split('-')[0] ?? symbol;
}
