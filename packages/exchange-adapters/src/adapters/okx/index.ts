import type {
  PrivateTradingClient,
  PublicMarketClient,
} from '../../core/clients';
import type {
  AdapterConfig,
  ExchangeAdapterFactory,
  ExchangeCredentials,
} from '../../core/registry';
import { okxCapabilities } from './capabilities';
import { createOkxPrivateClient } from './private-client';
import { OkxPublicMarketClient } from './rest';

export const okxAdapter: ExchangeAdapterFactory = {
  id: 'okx',
  capabilities: okxCapabilities,

  createPublicClient(config?: AdapterConfig): PublicMarketClient {
    return new OkxPublicMarketClient(config);
  },

  createPrivateClient(
    credentials: ExchangeCredentials,
    config?: AdapterConfig,
  ): PrivateTradingClient {
    if (credentials.exchange !== 'okx') {
      throw new Error(
        `okx adapter received credentials for ${credentials.exchange}`,
      );
    }
    return createOkxPrivateClient(credentials, config);
  },
};
