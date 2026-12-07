import type { Db } from '@hoko/db';
import { sql } from 'drizzle-orm';

export type LedgerBasisKey =
  | { by: 'order'; id: string }
  | { by: 'lot'; id: string };

export function ledgerBasisOf(row: {
  sourceOrderId: string | null;
  spec: unknown;
}): LedgerBasisKey | undefined {
  const lotId = (row.spec as { baseLotId?: unknown } | null)?.baseLotId;
  if (typeof lotId === 'string' && lotId) return { by: 'lot', id: lotId };
  if (row.sourceOrderId) return { by: 'order', id: row.sourceOrderId };
  return undefined;
}

export async function manualClosedByBasis(
  db: Db,
  args: {
    exchangeAccountId: string;
    symbol: string;
    marketType: 'option' | 'perp';
    by: 'order' | 'lot';
    ids: string[];
  },
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!args.ids.length) return out;
  const ids = sql.join(
    args.ids.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const keyCol = args.by === 'lot' ? sql`l.id` : sql`l.order_id`;
  const externalCounts = args.marketType === 'option' ? sql`true` : sql`false`;
  const rows = await db.execute(sql`
    select ${keyCol} as basis_id,
           coalesce(sum(c.qty::numeric) filter (
             where c.close_kind = 'fill'
               and f.id is not null
               and ((f.order_id is null and ${externalCounts})
                    or (o.origin = 'user'
                        and o.conditional_order_id is null
                        and o.parent_order_id is null
                        and o.plan_request_id is null))
           ), 0) as manual
      from hoko.position_lots l
      left join hoko.position_lot_closes c on c.lot_id = l.id
      left join hoko.fills f on f.id = c.close_fill_id
      left join hoko.orders o on o.id = f.order_id
     where l.exchange_account_id = ${args.exchangeAccountId}::uuid
       and l.symbol = ${args.symbol}
       and l.market_type = ${args.marketType}
       and ${keyCol} in (${ids})
     group by ${keyCol}`);
  for (const r of [...rows] as Record<string, unknown>[]) {
    out.set(String(r.basis_id), Number(r.manual ?? 0));
  }
  return out;
}

export function effectiveCloseBase(args: {
  base: number;
  frozen: boolean;
  mark?: number;
  manualNow?: number;
}): number {
  if (args.manualNow === undefined) return args.base;
  if (args.frozen && args.mark === undefined) return args.base;
  const start = args.frozen ? (args.mark ?? 0) : 0;
  const shrink = Math.max(0, args.manualNow - start);
  return Math.max(0, args.base - shrink);
}
