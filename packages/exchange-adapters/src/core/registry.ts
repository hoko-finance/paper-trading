import type { ExchangeId } from '@hoko/schemas';
import type { ExchangeCapabilities } from './capabilities';
import type { PrivateTradingClient, PublicMarketClient } from './clients';

export interface Logger {
  debug(msg: string, meta?: Record<string, unknown>): void;
  info(msg: string, meta?: Record<string, unknown>): void;
  warn(msg: string, meta?: Record<string, unknown>): void;
  error(msg: string, meta?: Record<string, unknown>): void;
}

export interface AdapterConfig {
  broker?: { code: string };
  endpoints?: { rest?: string; ws?: string };
  headers?: Record<string, string>;
  logger?: Logger;
  signal?: AbortSignal;
  publicRestTimeoutMs?: number;
  preWriteReadTimeoutMs?: number;
}

export type ExchangeCredentials =
  | {
      exchange: 'okx' | 'bitget';
      apiKey: string;
      apiSecret: string;
      passphrase: string;
      simulated?: boolean;
    }
  | {
      exchange: 'binance' | 'bybit' | 'deribit';
      apiKey: string;
      apiSecret: string;
      simulated?: boolean;
    }
  | { exchange: 'hyperliquid'; walletAddress: string; privateKey: string };

export interface ExchangeAdapterFactory {
  readonly id: ExchangeId;
  readonly capabilities: ExchangeCapabilities;
  createPublicClient(config?: AdapterConfig): PublicMarketClient;
  createPrivateClient(
    credentials: ExchangeCredentials,
    config?: AdapterConfig,
  ): PrivateTradingClient;
}

const registry = new Map<ExchangeId, ExchangeAdapterFactory>();

export function registerAdapter(factory: ExchangeAdapterFactory): void {
  registry.set(factory.id, factory);
}

export function getAdapter(id: ExchangeId): ExchangeAdapterFactory {
  const factory = registry.get(id);
  if (!factory) throw new Error(`exchange adapter not registered: ${id}`);
  return factory;
}

export function listAdapters(): ExchangeAdapterFactory[] {
  return [...registry.values()];
}
