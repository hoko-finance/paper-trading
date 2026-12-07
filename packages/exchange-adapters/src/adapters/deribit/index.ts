import { optionUnderlyingsOf } from '@hoko/schemas';
import { DAYS_MS, type ExchangeCapabilities } from '../../core/capabilities';
import type {
  PrivateTradingClient,
  PublicMarketClient,
} from '../../core/clients';
import type {
  AdapterConfig,
  ExchangeAdapterFactory,
  ExchangeCredentials,
} from '../../core/registry';
import { createDeribitPrivateClient } from './private-client';
import { DeribitPublicMarketClient } from './rest';

const deribitCapabilities: ExchangeCapabilities = {
  marketTypes: ['option'],
  optionUnderlyings: optionUnderlyingsOf('deribit'),
  orders: {
    timeInForce: ['gtc', 'ioc', 'fok', 'postOnly'],
    amend: true,
    attachedTpSl: { perp: false, option: false },
    optionReduceOnly: true,
  },
  conditional: {
    stopMarket: false,
    stopLimit: false,
    trailingStop: false,
    triggerPriceSources: ['last', 'mark', 'index'],
  },
  broker: { mechanism: 'accountLevel' },
  copyTrading: { nativeApi: false },
  accountStream: {
    orders: false,
    fills: false,
    positions: false,
    balances: false,
  },
  history: {
    fillsWindowMs: 90 * DAYS_MS,
    orderHistory: false,
  },
};

export const deribitAdapter: ExchangeAdapterFactory = {
  id: 'deribit',
  capabilities: deribitCapabilities,

  createPublicClient(config?: AdapterConfig): PublicMarketClient {
    return new DeribitPublicMarketClient(config);
  },

  createPrivateClient(
    credentials: ExchangeCredentials,
    config?: AdapterConfig,
  ): PrivateTradingClient {
    if (credentials.exchange !== 'deribit') {
      throw new Error(
        `deribit adapter received credentials for ${credentials.exchange}`,
      );
    }
    return createDeribitPrivateClient(credentials, config);
  },
};
