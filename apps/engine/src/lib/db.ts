import { createDb } from '@hoko/db';
import { env } from './env';

export const db = createDb(env.DATABASE_URL, { max: env.ENGINE_DB_POOL_MAX });
