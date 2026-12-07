import type { Tx } from '@hoko/db';
import { schema } from '@hoko/db';
import type { ConditionalSpec, ExchangeId } from '@hoko/schemas';
import { and, eq, inArray } from 'drizzle-orm';

const { conditionalOrders } = schema;

export class LegCasConflict extends Error {
  constructor() {
    super('leg_cas_conflict');
    this.name = 'LegCasConflict';
  }
}

export interface RebindLegRow {
  id: string;
  revision: number;
}

export async function rebindLegsInTx(
  tx: Tx,
  args: {
    order: {
      id: string;
      userId: string;
      exchangeAccountId: string;
      exchange: ExchangeId;
      symbol: string;
    };
    legs: RebindLegRow[];
    specs: ConditionalSpec[];
    groupId: string;
    cancelReason: string;
    legStatus: 'pending' | 'active';
    expiresAt?: Date;
    newClientOrderId: () => string;
  },
): Promise<void> {
  for (const leg of args.legs) {
    const [updated] = await tx
      .update(conditionalOrders)
      .set({
        status: 'canceled',
        error: args.cancelReason,
        revision: leg.revision + 1,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(conditionalOrders.id, leg.id),
          eq(conditionalOrders.revision, leg.revision),
          inArray(conditionalOrders.status, ['pending', 'active']),
        ),
      )
      .returning({ id: conditionalOrders.id });
    if (!updated) throw new LegCasConflict();
  }
  await tx.insert(conditionalOrders).values(
    args.specs.map((spec) => ({
      userId: args.order.userId,
      exchangeAccountId: args.order.exchangeAccountId,
      exchange: args.order.exchange,
      marketType: 'option' as const,
      symbol: args.order.symbol,
      kind: spec.kind,
      status: args.legStatus,
      sourceOrderId: args.order.id,
      groupId: args.groupId,
      clientOrderId: args.newClientOrderId(),
      spec,
      ...(args.expiresAt ? { expiresAt: args.expiresAt } : {}),
    })),
  );
}
