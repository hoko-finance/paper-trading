import type { ExchangeCredentials } from '@hoko/exchange-adapters';
import { devFallbacksEnabled, env } from './env';
import type { PrivateTradeExchange } from './option-order';

export interface PlatformEnvCredential {
  credentials: Extract<ExchangeCredentials, { apiKey: string }>;
  simulated: boolean;
}

export function platformEnvCredentials(): Record<
  PrivateTradeExchange,
  PlatformEnvCredential | null
> {
  return {
    okx:
      env.OKX_API_KEY && env.OKX_API_SECRET && env.OKX_API_PASSPHRASE
        ? {
            credentials: {
              exchange: 'okx',
              apiKey: env.OKX_API_KEY,
              apiSecret: env.OKX_API_SECRET,
              passphrase: env.OKX_API_PASSPHRASE,
              simulated: env.OKX_SIMULATED,
            },
            simulated: env.OKX_SIMULATED,
          }
        : null,
    deribit:
      env.DERIBIT_API_KEY && env.DERIBIT_API_SECRET
        ? {
            credentials: {
              exchange: 'deribit',
              apiKey: env.DERIBIT_API_KEY,
              apiSecret: env.DERIBIT_API_SECRET,
              simulated: env.DERIBIT_SIMULATED,
            },
            simulated: env.DERIBIT_SIMULATED,
          }
        : null,
    bitget: null,
  };
}

export function envCredentialsFor(
  exchange: PrivateTradeExchange,
): PlatformEnvCredential | null {
  if (env.HOKO_PAPER) return null;
  return platformEnvCredentials()[exchange];
}

export function liveEnvCredentialExchanges(
  table: Record<string, PlatformEnvCredential | null>,
): string[] {
  return Object.entries(table)
    .filter(([, c]) => c !== null && !c.simulated)
    .map(([ex]) => ex);
}

export function warnLivePlatformCredentials(): void {
  if (!devFallbacksEnabled) return;
  const live = liveEnvCredentialExchanges(platformEnvCredentials());
  if (live.length === 0) return;
  console.error(
    `[env] ⚠️ ALLOW_DEV_FALLBACKS=1 且 .env 配置了平台「实盘」交易凭证（${live.join(', ')}）：` +
      '经 dev 鉴权旁路的请求可用平台真实资金下单。模拟盘 Key 请设对应的 *_SIMULATED=1，' +
      '实盘 Key 请移除或关闭 dev 降级。',
  );
}
