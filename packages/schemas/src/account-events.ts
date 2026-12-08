import { z } from 'zod';
import { timestampMs } from './common';
import { priceAlert } from './price-alert';

export function accountEventsChannel(did: string): string {
  return `acct:${did}:events`;
}

export const ACCOUNT_EVENTS_ALIAS = 'acct:me:events';

export const TPSL_FIRED_ROLES = ['tp', 'sl', 'breakeven'] as const;
export type TpslFiredRole = (typeof TPSL_FIRED_ROLES)[number];

export const tpslFiredEvent = z.object({
  type: z.literal('tpsl-fired'),
  id: z.string().min(1).max(256),
  accountId: z.uuid(),
  symbol: z.string().min(1).max(64),
  marketType: z.enum(['perp', 'option']),
  role: z.enum(TPSL_FIRED_ROLES).nullable(),
  pnl: z.number().finite().nullable(),
  ts: timestampMs,
});
export type TpslFiredEvent = z.infer<typeof tpslFiredEvent>;

export const priceAlertFiredEvent = z.object({
  type: z.literal('price-alert-fired'),
  id: z.string().min(1).max(256),
  alert: priceAlert,
  direction: z.enum(['up', 'down']),
  level: z.number().finite(),
  price: z.number().finite(),
  late: z.boolean(),
  ts: timestampMs,
});
export type PriceAlertFiredEvent = z.infer<typeof priceAlertFiredEvent>;

export const accountEvent = z.discriminatedUnion('type', [
  tpslFiredEvent,
  priceAlertFiredEvent,
]);
export type AccountEvent = z.infer<typeof accountEvent>;

export function tpslFiredRoleOfKind(kind: string): TpslFiredRole | undefined {
  if (kind === 'tp' || kind === 'sl') return kind;
  if (kind === 'breakeven_backstop') return 'breakeven';
  return undefined;
}
