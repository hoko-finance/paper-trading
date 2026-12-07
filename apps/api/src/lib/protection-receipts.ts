import { createHash } from 'node:crypto';
import { redis } from './redis';

export const PROTECTION_RECEIPT_TTL_S = 24 * 3600;

type StoredReceipt<R> = { digest: string; receipt: R };

export type ReceiptReplay<R> =
  | { ok: true; receipt: R }
  | { ok: false; status: 409; error: 'idempotency_conflict' };

export interface ProtectionReceiptStore<
  Req extends { idempotencyKey?: string | undefined },
  R,
> {
  key(userId: string, idempotencyKey: string): string;
  replayFromStored(raw: string | null, req: Req): ReceiptReplay<R> | undefined;
  storedReceiptOf(req: Req, receipt: R): string;
  read(userId: string, req: Req): Promise<ReceiptReplay<R> | undefined>;
  store(userId: string, req: Req, receipt: R): Promise<void>;
}

export function protectionReceiptStore<
  Req extends { idempotencyKey?: string | undefined },
  R,
>(namespace: string, logTag: string): ProtectionReceiptStore<Req, R> {
  const key = (userId: string, idempotencyKey: string) =>
    `${namespace}:${userId}:${idempotencyKey}`;
  const digest = (req: Req) => {
    const { idempotencyKey: _k, ...rest } = req;
    return createHash('sha256').update(JSON.stringify(rest)).digest('hex');
  };
  const replayFromStored = (
    raw: string | null,
    req: Req,
  ): ReceiptReplay<R> | undefined => {
    if (!raw) return undefined;
    const stored = JSON.parse(raw) as StoredReceipt<R>;
    if (stored.digest !== digest(req)) {
      return { ok: false, status: 409, error: 'idempotency_conflict' };
    }
    return { ok: true, receipt: stored.receipt };
  };
  const storedReceiptOf = (req: Req, receipt: R) => {
    const value: StoredReceipt<R> = { digest: digest(req), receipt };
    return JSON.stringify(value);
  };
  return {
    key,
    replayFromStored,
    storedReceiptOf,
    async read(userId, req) {
      if (!req.idempotencyKey) return undefined;
      return replayFromStored(
        await redis.get(key(userId, req.idempotencyKey)),
        req,
      );
    },
    async store(userId, req, receipt) {
      if (!req.idempotencyKey) return;
      await redis
        .set(
          key(userId, req.idempotencyKey),
          storedReceiptOf(req, receipt),
          'EX',
          PROTECTION_RECEIPT_TTL_S,
        )
        .catch((e) => {
          console.warn(
            `[${logTag}] receipt store failed user=${userId}: ${e instanceof Error ? e.message : e}`,
          );
        });
    },
  };
}
