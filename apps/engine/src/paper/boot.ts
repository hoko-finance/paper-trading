import {
  type InstalledPaperVenue,
  type InstanceKindReading,
  installPaperAdapters,
  judgeInstanceIdentity,
  type RedisLike,
  readInstanceKind,
} from '@hoko/paper-venue';
import type { db as engineDb } from '../lib/db';

export class InstanceIdentityError extends Error {
  constructor(reason: string) {
    super(`[instance] ${reason}`);
    this.name = 'InstanceIdentityError';
  }
}

const LIVE_IDENTITY_READ_TIMEOUT_MS = 10_000;

export async function bootEngineInstance(params: {
  paper: boolean;
  db: typeof engineDb;
  redis: RedisLike;
  scrubbedNotificationKeys?: readonly string[];
  log?: (line: string) => void;
}): Promise<InstalledPaperVenue | undefined> {
  const log = params.log ?? console.log;
  let reading: InstanceKindReading;
  if (params.paper) {
    reading = await readInstanceKind(params.db);
  } else {
    const read = await Promise.race([
      readInstanceKind(params.db).catch((e: unknown) => e as Error),
      new Promise<'timeout'>((r) =>
        setTimeout(() => r('timeout'), LIVE_IDENTITY_READ_TIMEOUT_MS).unref?.(),
      ),
    ]);
    if (read === 'timeout' || read instanceof Error) {
      log(
        `[instance] warning: could not read the instance stamp (${read === 'timeout' ? 'timed out' : read.message}); running as live`,
      );
      return undefined;
    }
    reading = read;
  }
  const verdict = judgeInstanceIdentity(params.paper, reading);
  if (!verdict.ok) throw new InstanceIdentityError(verdict.reason);
  if (verdict.note) log(`[instance] warning: ${verdict.note}`);
  if (!params.paper) return undefined;
  const venue = installPaperAdapters({ db: params.db, redis: params.redis });
  log(
    '[instance] paper deployment: paper adapters installed (okx, bitget, deribit)',
  );
  const ignored = params.scrubbedNotificationKeys ?? [];
  log(
    `[instance] paper deployment: notifications forced off (Telegram / Web Push)${
      ignored.length ? `; ignored from env: ${ignored.join(', ')}` : ''
    }`,
  );
  return venue;
}
