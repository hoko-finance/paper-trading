import type { PrivateTradingClient } from '../../core/clients';
import { UnsupportedError } from '../../core/errors';
import type { AdapterConfig, ExchangeCredentials } from '../../core/registry';

export function createDeribitPrivateClient(
  _credentials: Extract<
    ExchangeCredentials,
    { exchange: 'deribit' | 'bybit' | 'binance' }
  >,
  _config?: AdapterConfig,
): PrivateTradingClient {
  throw new UnsupportedError(
    'deribit',
    'privateClient',
    'live trading is not part of this edition',
  );
}
