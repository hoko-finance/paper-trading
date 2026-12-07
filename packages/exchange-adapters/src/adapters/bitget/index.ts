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
import { createBitgetPrivateClient } from './private-client';
import { BitgetPublicMarketClient } from './rest';

const bitgetCapabilities: ExchangeCapabilities = {
  marketTypes: ['spot', 'perp'],
  orders: {
    timeInForce: ['gtc', 'ioc', 'fok', 'postOnly'],
    amend: true,
    attachedTpSl: { perp: true, option: false },
    amendAttachedTpSl: true,
    optionReduceOnly: false,
  },
  conditional: {
    stopMarket: true,
    stopLimit: true,
    trailingStop: false,
    triggerPriceSources: ['last', 'mark', 'index'],
    attachedTpSl: false,
    amendAttachedTpSl: false,
    amend: true,
  },
  perp: {
    marginModes: ['cross', 'isolated'],
    hedgeMode: true,
  },
  broker: { mechanism: 'header' },
  copyTrading: { nativeApi: true },
  accountStream: { orders: true, fills: true, positions: true, balances: true },
  history: {
    fillsWindowMs: 90 * DAYS_MS,
    querySpanMs: 30 * DAYS_MS,
    orderHistory: true,
    orderHistoryWindowMs: 90 * DAYS_MS,
  },
};

export const bitgetAdapter: ExchangeAdapterFactory = {
  id: 'bitget',
  capabilities: bitgetCapabilities,

  createPublicClient(config?: AdapterConfig): PublicMarketClient {
    return new BitgetPublicMarketClient(config);
  },

  createPrivateClient(
    credentials: ExchangeCredentials,
    config?: AdapterConfig,
  ): PrivateTradingClient {
    if (credentials.exchange !== 'bitget') {
      throw new Error(
        `bitget adapter received credentials for ${credentials.exchange}`,
      );
    }
    return createBitgetPrivateClient(credentials, config);
  },
};
