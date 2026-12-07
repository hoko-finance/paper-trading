import type { Db } from '@hoko/db';
import { schema } from '@hoko/db';
import { type ItemOutcome, nextRunStatus } from '@hoko/tpsl-domain';
import { and, eq, sql } from 'drizzle-orm';

const { templatePropagationItems, templatePropagations } = schema;

export function itemWriteback(outcome: ItemOutcome):
  | {
      status: 'pending' | 'succeeded' | 'skipped' | 'failed';
      error: string | null;
    }
  | undefined {
  if (outcome.error === 'lease_lost') return { status: 'pending', error: null };
  if (outcome.persisted) return undefined;
  return { status: outcome.status, error: outcome.error ?? null };
}

export async function persistItemOutcome(
  db: Db,
  args: {
    itemId: string;
    leaseToken: string;
    epoch: number;
    outcome: ItemOutcome;
  },
): Promise<boolean> {
  const write = itemWriteback(args.outcome);
  if (!write) return false;
  const rows = await db.execute(sql`
    update hoko.template_propagation_items i
       set status = ${write.status},
           error = ${write.error},
           updated_at = now()
      from hoko.template_propagations r
     where i.id = ${args.itemId}::uuid
       and r.id = i.run_id
       and r.lease_token = ${args.leaseToken}
       and r.epoch = ${args.epoch}
    returning i.id`);
  return [...rows].length > 0;
}

export async function finalizeRun(
  db: Db,
  args: { runId: string; leaseToken: string; epoch: number },
): Promise<
  { status: 'done' | 'partial'; counts: Record<string, number> } | undefined
> {
  const rows = await db
    .select({
      status: templatePropagationItems.status,
      n: sql<number>`count(*)::int`,
    })
    .from(templatePropagationItems)
    .where(eq(templatePropagationItems.runId, args.runId))
    .groupBy(templatePropagationItems.status);
  const counts = Object.fromEntries(rows.map((c) => [c.status, c.n]));
  const status = nextRunStatus({
    pending: counts.pending ?? 0,
    failed: counts.failed ?? 0,
  });
  const [updated] = await db
    .update(templatePropagations)
    .set({
      status,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(templatePropagations.id, args.runId),
        eq(templatePropagations.leaseToken, args.leaseToken),
        eq(templatePropagations.epoch, args.epoch),
        eq(templatePropagations.status, 'running'),
      ),
    )
    .returning({ id: templatePropagations.id });
  return updated ? { status, counts } : undefined;
}
