import type { Db } from '@hoko/db';
import { sql } from 'drizzle-orm';

export const OPEN_ORDER_STATUSES = [
  'pending',
  'open',
  'partiallyFilled',
] as const;

export const LINEAGE_RULE_SQL =
  "o.client_order_id = c.client_order_id or o.client_order_id like c.client_order_id || 'r%'";
const CHILD_OF_LEG = sql`(
  o.exchange_account_id = c.exchange_account_id
  and o.symbol = c.symbol
  and (o.conditional_order_id = c.id
       or (o.conditional_order_id is null
           and (o.client_order_id = c.client_order_id
                or o.client_order_id like c.client_order_id || 'r%')))
)`;

const OPEN_PREDICATE = sql`o.status in ('pending','open','partiallyFilled')`;

export interface ChildOrderRef {
  localOrderId: string;
  conditionalOrderId: string;
  exchangeOrderId: string | null;
  clientOrderId: string;
  symbol: string;
  price: string | null;
  quantity: string;
  filledQuantity: string;
  status: string;
}

function toRef(r: Record<string, unknown>): ChildOrderRef {
  return {
    localOrderId: String(r.local_order_id),
    conditionalOrderId: String(r.conditional_order_id),
    exchangeOrderId: r.exchange_order_id ? String(r.exchange_order_id) : null,
    clientOrderId: String(r.client_order_id),
    symbol: String(r.symbol),
    price: r.price === null || r.price === undefined ? null : String(r.price),
    quantity: String(r.quantity),
    filledQuantity: String(r.filled_quantity),
    status: String(r.status),
  };
}

export async function childOrdersForLegs(
  db: Db,
  legIds: string[],
): Promise<ChildOrderRef[]> {
  if (!legIds.length) return [];
  const ids = sql.join(
    legIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await db.execute(sql`
    select o.id as local_order_id, c.id as conditional_order_id,
           o.exchange_order_id, o.client_order_id, o.symbol, o.price,
           o.quantity, o.filled_quantity, o.status
      from hoko.conditional_orders c
      join hoko.orders o on ${CHILD_OF_LEG}
     where c.id in (${ids})
       and ${OPEN_PREDICATE}`);
  return [...rows].map((r) => toRef(r as Record<string, unknown>));
}

export async function childOrdersForSymbol(
  db: Db,
  args: { exchangeAccountId: string; symbol: string },
): Promise<ChildOrderRef[]> {
  const rows = await db.execute(sql`
    select o.id as local_order_id, c.id as conditional_order_id,
           o.exchange_order_id, o.client_order_id, o.symbol, o.price,
           o.quantity, o.filled_quantity, o.status
      from hoko.orders o
      join hoko.conditional_orders c on ${CHILD_OF_LEG}
     where o.exchange_account_id = ${args.exchangeAccountId}::uuid
       and o.market_type = 'option'
       and o.symbol = ${args.symbol}
       and ${OPEN_PREDICATE}`);
  return [...rows].map((r) => toRef(r as Record<string, unknown>));
}

export async function hasInFlightChildOrders(
  db: Db,
  localOrderId: string,
): Promise<boolean> {
  const rows = await db.execute(sql`
    select 1
      from hoko.conditional_orders c
      join hoko.orders o on ${CHILD_OF_LEG}
     where c.source_order_id = ${localOrderId}::uuid
       -- **tp/sl legs only**: timed_close's proxy sell orders are unrelated
       -- to TP/SL; counting them would flag an order with no protection leg
       -- at all as tpsl_already_active, and diverge from inflight's domain
       -- (child orders taken by tp/sl leg)
       and c.kind in ('tp','sl')
       and ${OPEN_PREDICATE}
     limit 1`);
  return [...rows].length > 0;
}

export async function closedSoFarForLegs(
  db: Db,
  legIds: string[],
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!legIds.length) return out;
  const ids = sql.join(
    legIds.map((id) => sql`${id}::uuid`),
    sql`, `,
  );
  const rows = await db.execute(sql`
    select c.id as leg_id, coalesce(sum(o.filled_quantity), 0) as closed
      from hoko.conditional_orders c
      left join hoko.orders o on ${CHILD_OF_LEG}
     where c.id in (${ids})
     group by c.id`);
  for (const r of [...rows] as Record<string, unknown>[]) {
    out.set(String(r.leg_id), Number(r.closed ?? 0));
  }
  return out;
}

export async function hasTriggeringLegs(
  db: Db,
  localOrderId: string,
): Promise<boolean> {
  const rows = await db.execute(sql`
    select 1
      from hoko.conditional_orders c
     where c.source_order_id = ${localOrderId}::uuid
       and c.kind in ('tp','sl')
       and c.status = 'triggered'
     limit 1`);
  return [...rows].length > 0;
}
