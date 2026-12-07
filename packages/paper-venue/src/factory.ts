import type { Db } from '@hoko/db';
import {
  type AdapterConfig,
  DAYS_MS,
  type ExchangeAdapterFactory,
  type ExchangeCapabilities,
  type ExchangeCredentials,
  getAdapter,
  listAdapters,
  type PrivateTradingClient,
  type PublicMarketClient,
  registerAdapter,
} from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';
import {
  type PaperBus,
  type PaperKv,
  type RedisLike,
  redisPaperBus,
  redisPaperKv,
} from './bus';
import { PaperTradingClient } from './client';
import {
  createPaperMarket,
  type PaperMarket,
  paperPerpInstruments,
} from './market';
import { isPaperSource, type PaperSource } from './store';

export const PAPER_API_KEY_PREFIX = 'paper:';
export const PAPER_PLACEHOLDER_SECRET = 'hoko-paper-venue-has-no-secret';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function paperCredentials(
  exchange: PaperSource,
  userId: string,
): ExchangeCredentials {
  const apiKey = `${PAPER_API_KEY_PREFIX}${userId}`;
  if (exchange === 'deribit') {
    return { exchange, apiKey, apiSecret: PAPER_PLACEHOLDER_SECRET };
  }
  return {
    exchange,
    apiKey,
    apiSecret: PAPER_PLACEHOLDER_SECRET,
    passphrase: PAPER_PLACEHOLDER_SECRET,
  };
}

export function paperUserIdOf(credentials: ExchangeCredentials): string | null {
  if (
    credentials.exchange !== 'okx' &&
    credentials.exchange !== 'bitget' &&
    credentials.exchange !== 'deribit'
  ) {
    return null;
  }
  if (
    !credentials.apiKey.startsWith(PAPER_API_KEY_PREFIX) ||
    credentials.apiSecret !== PAPER_PLACEHOLDER_SECRET ||
    ('passphrase' in credentials
      ? credentials.passphrase !== PAPER_PLACEHOLDER_SECRET
      : credentials.exchange !== 'deribit')
  ) {
    return null;
  }
  const userId = credentials.apiKey.slice(PAPER_API_KEY_PREFIX.length);
  return UUID.test(userId) ? userId : null;
}

export class PaperGuardError extends Error {
  constructor(exchange: ExchangeId) {
    super(
      `paper deployment: refusing to construct a live ${exchange} private client (credentials are not paper credentials)`,
    );
    this.name = 'PaperGuardError';
  }
}

export const paperCapabilities: ExchangeCapabilities = {
  marketTypes: ['perp', 'option'],
  orders: {
    timeInForce: ['gtc', 'ioc', 'fok', 'postOnly'],
    amend: true,
    attachedTpSl: { perp: true, option: false },
    amendAttachedTpSl: true,
    optionReduceOnly: true,
  },
  conditional: {
    stopMarket: true,
    stopLimit: true,
    trailingStop: false,
    triggerPriceSources: ['last', 'mark'],
    attachedTpSl: false,
    amendAttachedTpSl: false,
    amend: true,
  },
  perp: { marginModes: ['cross', 'isolated'], hedgeMode: false },
  broker: { mechanism: 'none' },
  accountStream: { orders: true, fills: true, positions: true, balances: true },
  history: {
    fillsWindowMs: 90 * DAYS_MS,
    orderHistory: true,
    orderHistoryWindowMs: 90 * DAYS_MS,
  },
};

export const paperDeribitCapabilities: ExchangeCapabilities = {
  ...paperCapabilities,
  marketTypes: ['option'],
  orders: {
    ...paperCapabilities.orders,
    attachedTpSl: { perp: false, option: false },
  },
  perp: undefined,
};

export function paperCapabilitiesOf(source: PaperSource): ExchangeCapabilities {
  return source === 'deribit' ? paperDeribitCapabilities : paperCapabilities;
}

export function paperPublicClient(
  base: PublicMarketClient,
): PublicMarketClient {
  return new Proxy(base, {
    get(target, prop) {
      if (prop === 'getInstruments') {
        return (type: Parameters<PublicMarketClient['getInstruments']>[0]) =>
          type === 'perp'
            ? paperPerpInstruments(target)
            : target.getInstruments(type);
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
}

export interface PaperVenueDeps {
  db: Db;
  bus: PaperBus;
  kv: PaperKv;
  market: PaperMarket;
  now?: () => number;
}

export function paperAdapterFactory(
  base: ExchangeAdapterFactory,
  deps: PaperVenueDeps,
): ExchangeAdapterFactory {
  if (!isPaperSource(base.id)) {
    throw new Error(`paper venue: no paper market for ${base.id}`);
  }
  const source: PaperSource = base.id;
  return {
    id: base.id,
    capabilities: paperCapabilitiesOf(source),
    createPublicClient(config?: AdapterConfig): PublicMarketClient {
      return paperPublicClient(base.createPublicClient(config));
    },
    createPrivateClient(
      credentials: ExchangeCredentials,
      _config?: AdapterConfig,
    ): PrivateTradingClient {
      const userId =
        credentials.exchange === source ? paperUserIdOf(credentials) : null;
      if (!userId) throw new PaperGuardError(base.id);
      return new PaperTradingClient(userId, source, deps);
    },
  };
}

function guardedFactory(base: ExchangeAdapterFactory): ExchangeAdapterFactory {
  return {
    id: base.id,
    capabilities: base.capabilities,
    createPublicClient: (config) => base.createPublicClient(config),
    createPrivateClient() {
      throw new PaperGuardError(base.id);
    },
  };
}

export interface InstalledPaperVenue {
  market: PaperMarket;
  bus: PaperBus;
  kv: PaperKv;
  uninstall(): void;
}

export function installPaperAdapters(
  params: {
    db: Db;
    config?: AdapterConfig;
    now?: () => number;
    publicClients?: Partial<Record<PaperSource, PublicMarketClient>>;
  } & ({ redis: RedisLike } | { bus: PaperBus; kv: PaperKv }),
): InstalledPaperVenue {
  const previous = listAdapters();
  const bus = 'redis' in params ? redisPaperBus(params.redis) : params.bus;
  const kv = 'redis' in params ? redisPaperKv(params.redis) : params.kv;
  const live = (source: PaperSource) =>
    params.publicClients?.[source] ??
    getAdapter(source).createPublicClient(params.config);
  const market = createPaperMarket(
    { okx: live('okx'), bitget: live('bitget'), deribit: live('deribit') },
    params.now ? { now: params.now } : {},
  );
  const deps: PaperVenueDeps = {
    db: params.db,
    bus,
    kv,
    market,
    ...(params.now ? { now: params.now } : {}),
  };
  for (const factory of previous) {
    registerAdapter(
      isPaperSource(factory.id)
        ? paperAdapterFactory(factory, deps)
        : guardedFactory(factory),
    );
  }
  return {
    market,
    bus,
    kv,
    uninstall() {
      for (const factory of previous) registerAdapter(factory);
    },
  };
}
