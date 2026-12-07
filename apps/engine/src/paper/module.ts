import type { InstalledPaperVenue } from '@hoko/paper-venue';
import { getPublicClient } from '../lib/clients';
import { db } from '../lib/db';
import { redis } from '../lib/redis';
import { PriceBus } from '../market-data/price-bus';
import { PaperMatcher, priceBusFeed, watchPaperAccounts } from './matcher';
import { PaperOptionDesk } from './option-desk';

export function createPaperMatcherModule(venue: InstalledPaperVenue): {
  start(): Promise<void>;
  stop(): Promise<void>;
} {
  const bus = new PriceBus();
  const matcher = new PaperMatcher({
    db,
    bus: venue.bus,
    market: venue.market,
    publicClient: (source) => getPublicClient(source, 'live'),
    feed: priceBusFeed(bus),
    watchAccounts: (onUser) => watchPaperAccounts(redis.duplicate(), onUser),
  });
  const optionDesk = new PaperOptionDesk({
    db,
    bus: venue.bus,
    market: venue.market,
  });
  return {
    async start() {
      await matcher.start();
      await optionDesk.start();
    },
    async stop() {
      await optionDesk.stop();
      await matcher.stop();
      bus.close();
    },
  };
}
