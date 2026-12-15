import type {
  ApiKeyCheckResult,
  BindExchangeAccountRequest,
  ExchangeId,
} from '@hoko/schemas';
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Context } from 'hono';
import type { BindValues } from './lib/account-row-write';
import type { db } from './lib/db';

type Db = typeof db;
type DbTx = Parameters<Parameters<Db['transaction']>[0]>[0];

export interface CloudRoutesSeam {
  registerCloudRoutes: (app: OpenAPIHono) => void;
}

export type CloudBindRefusal = 'master_account_taken';

export interface CloudBindGuardArgs {
  userId: string;
  exchange: ExchangeId;
  simulated: boolean;
  check: ApiKeyCheckResult;
}

export interface CloudHooks {
  newUserValues: (privyDid: string) => { privyDid: string };
  enrichBindCheck: (
    req: BindExchangeAccountRequest,
    check: ApiKeyCheckResult,
  ) => Promise<ApiKeyCheckResult>;
  enrichRefreshedCheck: (
    exchange: ExchangeId,
    check: ApiKeyCheckResult,
    storedAffiliation: ApiKeyCheckResult['brokerAffiliation'] | null,
  ) => ApiKeyCheckResult;
  boundAccountValues: (check: ApiKeyCheckResult) => Partial<BindValues>;
  refreshedAccountValues: (check: ApiKeyCheckResult) => Partial<BindValues>;
  bindRefusal: (
    q: Db,
    args: CloudBindGuardArgs,
  ) => Promise<CloudBindRefusal | null>;
  bindRefusalLocked: (
    tx: DbTx,
    args: CloudBindGuardArgs,
  ) => Promise<CloudBindRefusal | null>;
  onAccountBoundLocked: (
    tx: DbTx,
    args: {
      userId: string;
      exchange: ExchangeId;
      simulated: boolean;
      accountRef: string | null;
      now: Date;
    },
  ) => Promise<number>;
  collectUserSignals: (c: Context, userId: string) => Promise<void>;
  collectDailyUserSignals: (c: Context, privyDid: string) => Promise<void>;
}

export interface EditionSchedulersSeam {
  startEditionSchedulers: () => void;
  stopEditionSchedulers: () => Promise<void>;
}

export interface MarketDataAccessSeam {
  canUseMarketData: (privyDid: string) => Promise<boolean>;
}
