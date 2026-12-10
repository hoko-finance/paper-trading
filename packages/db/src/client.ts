import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import * as schema from './schema';

function isTransactionPooler(databaseUrl: string): boolean {
  try {
    const u = new URL(databaseUrl);
    return u.port === '6543' || u.searchParams.get('pgbouncer') === 'true';
  } catch {
    return false;
  }
}

export const SESSION_POOL_SIZE = 30;

export const POOL_HEADROOM = 8;

export const API_POOL_MAX = 12;
export const ENGINE_POOL_MAX = 6;

export const API_READ_SYNC_MAX = 6;

export const API_POSITIONS_LANE_MAX = 3;

export const POOL_IDLE_TIMEOUT_SEC = 30;

let defaultIdleTimeoutSec = POOL_IDLE_TIMEOUT_SEC;

export function setDefaultPoolIdleTimeoutSec(sec: number): void {
  defaultIdleTimeoutSec = sec;
}

export const POOL_MAX_DEFAULT = 3;

export interface DbPoolOptions {
  max?: number;
  idleTimeoutSec?: number;
}

export function createDb(databaseUrl: string, pool: DbPoolOptions = {}) {
  const viaTxPooler = isTransactionPooler(databaseUrl);
  if (viaTxPooler) {
    console.warn(
      '[db] ⚠️ 检测到事务模式连接池（6543/pgbouncer=true），已关闭预处理语句以避免事务被静默回滚。' +
        '长驻服务建议改用 session 模式（5432）或直连。',
    );
  }
  const client = postgres(databaseUrl, {
    max: pool.max ?? POOL_MAX_DEFAULT,
    idle_timeout: pool.idleTimeoutSec ?? defaultIdleTimeoutSec,
    ...(viaTxPooler ? { prepare: false } : {}),
  });
  return drizzle(client, { schema });
}

export type Db = ReturnType<typeof createDb>;

export type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
