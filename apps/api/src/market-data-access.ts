import type { MarketDataAccessSeam } from './cloud-seam-types';

export const canUseMarketData: MarketDataAccessSeam['canUseMarketData'] =
  async () => true;
