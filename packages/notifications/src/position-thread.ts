import { type Db, schema, type Tx } from '@hoko/db';
import { POSITION_SNAPSHOT_SKEW_MS } from '@hoko/position-risk';
import { and, eq, like, lt, notInArray, sql } from 'drizzle-orm';
import {
  orderThreadKey,
  perpPositionKey,
  positionThreadKey,
} from './thread-key';

const { perpPositionEpochs, perpPositions } = schema;

type Executor = Db | Tx;

export interface PositionSlot {
  exchangeAccountId: string;
  symbol: string;
  side: 'long' | 'short';
  marginMode: 'cross' | 'isolated';
}

export function positionSlotKey(slot: PositionSlot): string {
  return perpPositionKey(
    slot.exchangeAccountId,
    slot.symbol,
    slot.side,
    slot.marginMode,
  );
}

export type PositionThread =
  | { send: true; threadKey: string | undefined }
  | { send: false };

const SEND_UNGROUPED: PositionThread = { send: true, threadKey: undefined };

export async function resolvePositionThreadKey(
  db: Executor,
  positionKey: string,
): Promise<PositionThread> {
  let row:
    | {
        epoch: Date;
        origin: 'hoko' | 'external' | 'legacy';
        anchorThreadKey: string | null;
      }
    | undefined;
  try {
    [row] = await db
      .select({
        epoch: perpPositionEpochs.epoch,
        origin: perpPositionEpochs.origin,
        anchorThreadKey: perpPositionEpochs.anchorThreadKey,
      })
      .from(perpPositionEpochs)
      .where(eq(perpPositionEpochs.positionKey, positionKey))
      .limit(1);
  } catch (error) {
    console.warn(
      `[notify] position round lookup failed key=${positionKey}: ${
        error instanceof Error ? error.message : error
      }`,
    );
    return SEND_UNGROUPED;
  }
  if (!row) return SEND_UNGROUPED;
  switch (row.origin) {
    case 'external':
      return { send: false };
    case 'hoko':
      return { send: true, threadKey: row.anchorThreadKey ?? undefined };
    default:
      return {
        send: true,
        threadKey: positionThreadKey(positionKey, row.epoch),
      };
  }
}

export async function holdPositionRoundsFromSnapshot(
  tx: Executor,
  slots: { positionKey: string; preexisting: boolean }[],
  at: Date,
): Promise<void> {
  if (slots.length === 0) return;
  const t = perpPositionEpochs;
  await tx
    .insert(t)
    .values(
      slots.map((s) => ({
        positionKey: s.positionKey,
        epoch: at,
        held: true,
        origin: s.preexisting ? ('legacy' as const) : ('external' as const),
        anchorThreadKey: null,
      })),
    )
    .onConflictDoUpdate({
      target: t.positionKey,
      set: {
        epoch: sql`case when ${t.held} then ${t.epoch} else excluded.epoch end`,
        origin: sql`case when ${t.held} then ${t.origin} else 'external' end`,
        anchorThreadKey: sql`case when ${t.held} then ${t.anchorThreadKey} else null end`,
        held: true,
      },
    });
}

export async function endPositionRounds(
  tx: Executor,
  exchangeAccountId: string,
  heldKeys: string[],
  readAt: Date,
): Promise<void> {
  const t = perpPositionEpochs;
  await tx
    .update(t)
    .set({ held: false })
    .where(
      and(
        like(t.positionKey, `${exchangeAccountId}:%`),
        eq(t.held, true),
        lt(t.epoch, new Date(readAt.getTime() - POSITION_SNAPSHOT_SKEW_MS)),
        heldKeys.length ? notInArray(t.positionKey, heldKeys) : undefined,
      ),
    );
}

export async function endAccountPositionRounds(
  tx: Executor,
  exchangeAccountId: string,
): Promise<void> {
  const t = perpPositionEpochs;
  await tx
    .update(t)
    .set({ held: false })
    .where(
      and(like(t.positionKey, `${exchangeAccountId}:%`), eq(t.held, true)),
    );
}

export async function openPositionRoundByOrder(
  db: Executor,
  slot: PositionSlot,
  anchorThreadKey: string,
  at: {
    placedAt: Date;
    filledAt: number | undefined;
  },
): Promise<string> {
  const sameSide = await db
    .select({ side: perpPositions.side })
    .from(perpPositions)
    .where(
      and(
        eq(perpPositions.exchangeAccountId, slot.exchangeAccountId),
        eq(perpPositions.symbol, slot.symbol),
        eq(perpPositions.side, slot.side),
        eq(perpPositions.marginMode, slot.marginMode),
      ),
    )
    .limit(1);
  const sameSideHeld = sameSide.length > 0;
  const positionKey = positionSlotKey(slot);
  const t = perpPositionEpochs;
  const restart = sql`not ${t.held}`;
  const upgrade = sql`(${t.held} and ${t.origin} = 'external' and ${t.epoch} >= ${at.placedAt.toISOString()}::timestamptz)`;
  await db
    .insert(t)
    .values({
      positionKey,
      epoch: new Date(at.filledAt ?? Date.now()),
      held: true,
      origin: sameSideHeld ? 'legacy' : 'hoko',
      anchorThreadKey: sameSideHeld ? null : anchorThreadKey,
    })
    .onConflictDoUpdate({
      target: t.positionKey,
      set: {
        epoch: sql`case when ${restart} then excluded.epoch else ${t.epoch} end`,
        origin: sql`case when ${restart} or ${upgrade} then 'hoko' else ${t.origin} end`,
        anchorThreadKey: sql`case when ${restart} or ${upgrade} then ${anchorThreadKey} else ${t.anchorThreadKey} end`,
        held: true,
      },
    });
  return positionKey;
}

export function claimedChildPositionSlot(
  exchangeAccountId: string,
  o: {
    ref: { marketType: string; symbol: string };
    side: 'buy' | 'sell';
    reduceOnly: boolean;
    marginMode?: 'cross' | 'isolated' | undefined;
  },
  planRequest: unknown,
): PositionSlot | undefined {
  if (o.ref.marketType !== 'perp') return undefined;
  const marginMode = o.marginMode ?? planIntentMarginMode(planRequest);
  if (!marginMode) return undefined;
  const long = o.reduceOnly ? o.side === 'sell' : o.side === 'buy';
  return {
    exchangeAccountId,
    symbol: o.ref.symbol,
    side: long ? 'long' : 'short',
    marginMode,
  };
}

export function planIntentMarginMode(
  request: unknown,
): 'cross' | 'isolated' | undefined {
  if (!request || typeof request !== 'object') return undefined;
  const mode = (request as { marginMode?: unknown }).marginMode;
  return mode === 'cross' || mode === 'isolated' ? mode : undefined;
}

export const CLAIMED_ENTRY_ROUND_MAX_AGE_MS = 7 * 24 * 3_600_000;

export async function claimedChildPositionThread(
  db: Executor,
  args: {
    slot: PositionSlot | undefined;
    reduceOnly: boolean;
    filledQuantity: string;
    claimedOrderId: string;
    filledAt: number | undefined;
    placedAt: number | undefined;
  },
): Promise<PositionThread> {
  if (!args.slot) return SEND_UNGROUPED;
  if (args.reduceOnly) {
    return resolvePositionThreadKey(db, positionSlotKey(args.slot));
  }
  if (!(Number(args.filledQuantity) > 0)) return SEND_UNGROUPED;
  const own = orderThreadKey(args.claimedOrderId);
  if (!own) return SEND_UNGROUPED;
  const filledAt = args.filledAt ?? Date.now();
  if (Date.now() - filledAt > CLAIMED_ENTRY_ROUND_MAX_AGE_MS) {
    return SEND_UNGROUPED;
  }
  const positionKey = await openPositionRoundByOrder(db, args.slot, own, {
    placedAt: new Date(args.placedAt ?? filledAt),
    filledAt,
  });
  const thread = await resolvePositionThreadKey(db, positionKey);
  return thread.send ? thread : { send: true, threadKey: own };
}
