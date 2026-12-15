import type { DataProvider } from '@luxalgo/vela';
import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import { BRANDFETCH_LOGOS, venueLogoUrl } from '../symbol-logo';
import type { ExtraVenue } from './types';

function withOurLogos(p: DataProvider): DataProvider {
  if (BRANDFETCH_LOGOS) p.resolveSymbolIcon = (d) => venueLogoUrl(d.ticker);
  return p;
}

export const EXTRA_VENUES: readonly ExtraVenue[] = [
  {
    id: 'binance',
    name: 'Binance',
    create: () => withOurLogos(new BinanceProvider()),
    symbolFor: (base) => `${base}USDT.P`,
  },
  {
    id: 'hyperliquid',
    name: 'Hyperliquid',
    create: () => withOurLogos(new HyperliquidProvider()),
    symbolFor: (base) => base,
  },
];
