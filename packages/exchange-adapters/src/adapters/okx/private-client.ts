import type { PrivateTradingClient } from '../../core/clients';
import { UnsupportedError } from '../../core/errors';
import type { AdapterConfig, ExchangeCredentials } from '../../core/registry';

export function createOkxPrivateClient(
  _credentials: Extract<ExchangeCredentials, { passphrase: string }>,
  _config?: AdapterConfig,
): PrivateTradingClient {
  throw new UnsupportedError(
    'okx',
    'privateClient',
    'live trading is not part of this edition',
  );
}
