import { z } from 'zod';
import { type BreakevenBlocker, breakevenBlocker } from './rules-check';

export const protectionCarrier = z.enum(['exchange', 'plan', 'platform']);
export type ProtectionCarrier = z.infer<typeof protectionCarrier>;

export const protectionPlatformSeen = z.strictObject({
  revision: z.number().int().nonnegative(),
});
export type ProtectionPlatformSeen = z.infer<typeof protectionPlatformSeen>;

export const protectionPlatformOrigin = z.strictObject({
  type: z.literal('existing'),
  carrier: z.literal('platform'),
  conditionalId: z.uuid(),
  seen: protectionPlatformSeen,
});
export type ProtectionPlatformOrigin = z.infer<typeof protectionPlatformOrigin>;

export const protectionLegRef = z.string().min(1).max(64);

export function protectionRemovalOf<O extends z.ZodType>(origin: O) {
  return z.strictObject({
    ref: protectionLegRef,
    side: z.enum(['tp', 'sl']),
    origin,
  });
}

export const protectionAction = z.enum([
  'kept',
  'placed',
  'amended',
  'migrated',
  'canceled',
]);
export type ProtectionAction = z.infer<typeof protectionAction>;

export const protectionReceiptItem = z.object({
  ref: z.string(),
  action: protectionAction,
  ok: z.boolean(),
  error: z.string().optional(),
  ackUnknown: z.boolean().optional(),
  carrier: protectionCarrier.optional(),
  id: z.string().optional(),
});
export type ProtectionReceiptItem = z.infer<typeof protectionReceiptItem>;

export function protectionSetReceiptOf<T extends z.ZodEnum>(targetCarrier: T) {
  return z.object({
    ok: z.boolean(),
    targetCarrier,
    groupId: z.uuid().optional(),
    items: z.array(protectionReceiptItem),
  });
}

export const protectionSetConflict = z.object({
  error: z.literal('protection_stale'),
  stale: z.array(z.string()).default([]),
  gone: z.array(z.string()).default([]),
});
export type ProtectionSetConflict = z.infer<typeof protectionSetConflict>;

export type ProtectionBreakevenBlocker = BreakevenBlocker;
export const protectionBreakevenBlocker = breakevenBlocker;
