import { schema } from '@hoko/db';
import {
  InvalidOrderError,
  OrderGoneError,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import type { InstrumentRef, Order } from '@hoko/schemas';
import { eq, sql } from 'drizzle-orm';
import { db } from './db';

const { orders } = schema;

export function isDuplicateClientOrderId(
  err: unknown,
): err is InvalidOrderError {
  return (
    err instanceof InvalidOrderError &&
    err.reason === 'DUPLICATE_CLIENT_ORDER_ID'
  );
}

export type DuplicateLookup =
  | { state: 'placed'; found: Order }
  | { state: 'gone' }
  | { state: 'unknown'; error: unknown };

export async function lookupDuplicate(
  getOrder: () => Promise<Order>,
): Promise<DuplicateLookup> {
  try {
    return { state: 'placed', found: await getOrder() };
  } catch (error) {
    if (error instanceof OrderGoneError) return { state: 'gone' };
    return { state: 'unknown', error };
  }
}

export const DUPLICATE_REASON = 'DUPLICATE_CLIENT_ORDER_ID';

export async function settleDuplicateRow(
  localOrderId: string,
  lookup: DuplicateLookup,
  errMessage: string,
): Promise<void> {
  const rawMerge = sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify(
    { error: errMessage, duplicate: lookup.state },
  )}::jsonb`;
  const patch =
    lookup.state === 'placed'
      ? {
          exchangeOrderId: lookup.found.orderId,
          status: lookup.found.status,
          filledQuantity: lookup.found.filledQuantity,
          avgFillPrice: lookup.found.avgFillPrice ?? null,
          ...(lookup.found.createdTs
            ? { exchangeCreatedAt: new Date(lookup.found.createdTs) }
            : {}),
          rejectReason: 'ack_unknown',
        }
      : lookup.state === 'gone'
        ? { status: 'canceled' as const, rejectReason: DUPLICATE_REASON }
        : { rejectReason: 'ack_unknown' };
  await db
    .update(orders)
    .set({ ...patch, raw: rawMerge, updatedAt: new Date() })
    .where(eq(orders.id, localOrderId))
    .catch(() => {});
}

export async function reconcileDuplicateOrder(opts: {
  client: PrivateTradingClient;
  ref: InstrumentRef;
  localOrderId: string;
  clientOrderId: string;
  err: InvalidOrderError;
  withTimeout: <T>(p: Promise<T>) => Promise<T>;
  tag: string;
}): Promise<DuplicateLookup> {
  const lookup = await lookupDuplicate(() =>
    opts.withTimeout(
      opts.client.getOrder(opts.ref, { clientOrderId: opts.clientOrderId }),
    ),
  );
  await settleDuplicateRow(opts.localOrderId, lookup, opts.err.message);
  const detail =
    lookup.state === 'placed'
      ? `exOrdId=${lookup.found.orderId} status=${lookup.found.status}`
      : lookup.state === 'gone'
        ? 'gone'
        : `unknown: ${lookup.error instanceof Error ? lookup.error.message : lookup.error}`;
  console.warn(
    `[${opts.tag}] duplicate clientOrderId reconciled order=${opts.localOrderId} clOrdId=${opts.clientOrderId} → ${detail}`,
  );
  return lookup;
}
