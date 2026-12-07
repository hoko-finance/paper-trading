import type { Db } from '@hoko/db';
import type { AdhocTemplateReapResult } from '@hoko/schemas';
import { type SQL, sql } from 'drizzle-orm';

export const ADHOC_TEMPLATE_REAP_GRACE_DAYS = 7;

export const ADHOC_TEMPLATE_REAP_BATCH = 500;

export const ADHOC_TEMPLATE_REAP_MAX_BATCHES = 20;

export const ADHOC_TEMPLATE_REAP_TIME_BUDGET_MS = 45_000;

export const ADHOC_TEMPLATE_REAP_STATEMENT_TIMEOUT_MS = 20_000;

export const FK_REFERENCES = [
  'orders.template_id',
  'position_lots.template_id',
  'template_propagations.template_id',
] as const;

export const JSONB_REFERENCES = [
  'orders.tpsl',
  'orders.raw',
  'conditional_orders.spec',
  'conditional_orders.spec_history',
  'conditional_orders.state',
  'perp_plan_order_requests.request',
  'perp_plan_order_requests.result',
  'perp_plan_orders.data',
] as const;

function mentions(alias: string, cols: readonly string[]): SQL {
  const text = cols.map((c) => `coalesce(${alias}.${c}::text, '')`).join(', ');
  return sql.raw(`strpos(concat(${text}), c.id::text) > 0`);
}

export async function reapOrphanAdhocTemplates(
  db: Db,
  opts: {
    graceDays?: number;
    batchSize?: number;
    maxBatches?: number;
    budgetMs?: number;
    statementTimeoutMs?: number;
    now?: () => number;
    onlyUserIds?: readonly string[];
  } = {},
): Promise<AdhocTemplateReapResult> {
  const graceDays = opts.graceDays ?? ADHOC_TEMPLATE_REAP_GRACE_DAYS;
  const batchSize = opts.batchSize ?? ADHOC_TEMPLATE_REAP_BATCH;
  const maxBatches = opts.maxBatches ?? ADHOC_TEMPLATE_REAP_MAX_BATCHES;
  const budgetMs = opts.budgetMs ?? ADHOC_TEMPLATE_REAP_TIME_BUDGET_MS;
  const statementTimeoutMs =
    opts.statementTimeoutMs ?? ADHOC_TEMPLATE_REAP_STATEMENT_TIMEOUT_MS;
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const idle = sql`coalesce(t.last_used_at, t.created_at) < now() - ${graceDays}::int * interval '1 day'`;
  const scope = opts.onlyUserIds
    ? sql`and t.user_id in (${sql.join(
        opts.onlyUserIds.map((id) => sql`${id}::uuid`),
        sql`, `,
      )})`
    : sql``;

  const ids: string[] = [];
  let more = false;
  for (let batch = 0; batch < maxBatches; batch++) {
    if (batch > 0 && now() - startedAt >= budgetMs) {
      more = true;
      break;
    }
    const rows = (await db.transaction(async (tx) => {
      await tx.execute(
        sql.raw(`set local statement_timeout = ${Number(statementTimeoutMs)}`),
      );
      return tx.execute(sql`
      with candidates as materialized (
        select t.id, t.user_id
          from hoko.tpsl_templates t
         where t.adhoc
           and t.deleted_at is null
           and ${idle}
           ${scope}
           and not exists (select 1 from hoko.orders o where o.template_id = t.id)
           and not exists (select 1 from hoko.position_lots l where l.template_id = t.id)
           and not exists (select 1 from hoko.template_propagations p where p.template_id = t.id)
      ),
      orphans as (
        select c.id
          from candidates c
         where not exists (
                 select 1 from hoko.orders o
                  where o.user_id = c.user_id and ${mentions('o', ['tpsl', 'raw'])})
           and not exists (
                 select 1 from hoko.conditional_orders co
                  where co.user_id = c.user_id
                    and ${mentions('co', ['spec', 'spec_history', 'state'])})
           and not exists (
                 select 1 from hoko.perp_plan_order_requests r
                  where r.user_id = c.user_id and ${mentions('r', ['request', 'result'])})
           and not exists (
                 select 1 from hoko.perp_plan_orders po
                  where po.user_id = c.user_id and ${mentions('po', ['data'])})
         order by c.id
         limit ${batchSize}
      )
      update hoko.tpsl_templates t
         set deleted_at = now()
        from orphans
       where t.id = orphans.id
         and t.deleted_at is null
         and ${idle}
      returning t.id, t.user_id
    `);
    })) as unknown as { id: string; user_id: string }[];
    if (rows.length > 0) {
      ids.push(...rows.map((r) => r.id));
      console.log(
        `[audit] tpsl-template adhoc reaped n=${rows.length} ids=${rows.map((r) => `${r.user_id}/${r.id}`).join(',')}`,
      );
    }
    if (rows.length < batchSize) break;
    more = batch === maxBatches - 1;
  }
  return { reaped: ids.length, ids, more };
}
