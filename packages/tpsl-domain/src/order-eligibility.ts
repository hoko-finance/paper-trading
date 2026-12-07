import { schema } from '@hoko/db';
import { gt, inArray, or, type SQL, sql } from 'drizzle-orm';

const { orders } = schema;

export const LIVE_ORDER_STATUSES = [
  'pending',
  'open',
  'partiallyFilled',
] as const;

export interface OrderEligibilityInput {
  status: string;
  filledBaseQty: number | string;
}

export function contributesToPosition(o: OrderEligibilityInput): boolean {
  return Number(o.filledBaseQty) > 0;
}

export function isProtectable(o: OrderEligibilityInput): boolean {
  if (contributesToPosition(o)) return true;
  return (LIVE_ORDER_STATUSES as readonly string[]).includes(o.status);
}

export function contributesToPositionSql(): SQL {
  return gt(sql`${orders.filledQuantity}::numeric`, 0);
}

export function protectableOrderSql(): SQL {
  return or(
    inArray(orders.status, [...LIVE_ORDER_STATUSES]),
    gt(sql`${orders.filledQuantity}::numeric`, 0),
  ) as SQL;
}
