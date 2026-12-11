import type { ExchangeId, ExchangePublicDataCatalog } from '@hoko/schemas';
import { bitgetPublicData } from './adapters/bitget/public-data-catalog';
import { deribitPublicData } from './adapters/deribit/public-data-catalog';
import { okxPublicData } from './adapters/okx/public-data-catalog';
import type { PublicDataProvider } from './core/public-data';

const PROVIDERS: Partial<Record<ExchangeId, PublicDataProvider>> = {
  okx: okxPublicData,
  bitget: bitgetPublicData,
  deribit: deribitPublicData,
};

export function publicDataProvider(
  exchange: string,
): PublicDataProvider | undefined {
  return Object.hasOwn(PROVIDERS, exchange)
    ? PROVIDERS[exchange as ExchangeId]
    : undefined;
}

export function publicDataCatalogs(): ExchangePublicDataCatalog[] {
  return Object.values(PROVIDERS).map((p) => p.catalog);
}

export function publicDataExchanges(): ExchangeId[] {
  return Object.keys(PROVIDERS) as ExchangeId[];
}
