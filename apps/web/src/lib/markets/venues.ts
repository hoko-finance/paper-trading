import { BinanceProvider } from '@luxalgo/vela/providers/binance';
import { HyperliquidProvider } from '@luxalgo/vela/providers/hyperliquid';
import type { ExtraVenue } from './types';

export const EXTRA_VENUES: readonly ExtraVenue[] = [
  {
    id: 'binance',
    name: 'Binance',
    create: () => new BinanceProvider(),
    symbolFor: (base) => `${base}USDT.P`,
  },
  {
    id: 'hyperliquid',
    name: 'Hyperliquid',
    create: () => new HyperliquidProvider(),
    symbolFor: (base) => base,
  },
];
