import type { ExchangeId } from '@hoko/schemas';
import type { AdapterConfig } from './registry';

export type MarketEnv = 'live' | 'demo';

const DEMO_PUBLIC: Partial<
  Record<
    ExchangeId,
    AdapterConfig['endpoints'] & {
      headers?: Record<string, string>;
    }
  >
> = {
  deribit: {
    rest: 'https://test.deribit.com',
    ws: 'wss://test.deribit.com/ws/api/v2',
  },
  okx: {
    ws: 'wss://wspap.okx.com:8443/ws/v5/public',
    headers: { 'x-simulated-trading': '1' },
  },
  bitget: {
    ws: 'wss://wspap.bitget.com/v3/ws/public',
    headers: { paptrading: '1' },
  },
};

export function marketEnvFor(
  exchange: ExchangeId,
  simulated: boolean | undefined,
): MarketEnv {
  return simulated === true && DEMO_PUBLIC[exchange] !== undefined
    ? 'demo'
    : 'live';
}

export function publicEnvConfig(
  exchange: ExchangeId,
  env: MarketEnv,
): AdapterConfig | undefined {
  if (env === 'live') return undefined;
  const demo = DEMO_PUBLIC[exchange];
  if (!demo) return undefined;
  const { headers, ...endpoints } = demo;
  return { endpoints, ...(headers ? { headers } : {}) };
}

export function marketEnvTag(env: MarketEnv): string {
  return env === 'demo' ? ':demo' : '';
}
