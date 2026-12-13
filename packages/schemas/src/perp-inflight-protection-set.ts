import { z } from 'zod';
import { positiveDecimal } from './common';
import { exchangeId, tradeAccountId } from './exchange';
import {
  perpPlanTriggerSource,
  perpSymbol,
  perpTpslCarrier,
  perpTrailCallback,
} from './perp';
import {
  perpProtectionExec,
  protectionIdempotencyKey,
  refinePerpProtectionLegShape,
} from './perp-protection-set';
import {
  protectionLegRef,
  protectionPlatformOrigin,
  protectionRemovalOf,
  protectionSetConflict,
  protectionSetReceiptOf,
} from './protection-set';

export const perpInflightProtectionSource = z.discriminatedUnion('type', [
  z.strictObject({
    type: z.literal('order'),
    orderId: z.string().min(1).max(64),
  }),
  z.strictObject({
    type: z.literal('plan'),
    planOrderId: z.string().min(1).max(64),
  }),
]);
export type PerpInflightProtectionSource = z.infer<
  typeof perpInflightProtectionSource
>;

export const perpInflightNativeSeen = z.strictObject({
  triggerPrice: positiveDecimal,
  orderPrice: positiveDecimal.optional(),
  source: perpPlanTriggerSource.optional(),
});
export type PerpInflightNativeSeen = z.infer<typeof perpInflightNativeSeen>;

export const perpInflightExistingOrigin = z.discriminatedUnion('carrier', [
  z.strictObject({
    type: z.literal('existing'),
    carrier: z.literal('native'),
    seen: perpInflightNativeSeen,
  }),
  protectionPlatformOrigin,
]);
export type PerpInflightExistingOrigin = z.infer<
  typeof perpInflightExistingOrigin
>;

export const perpInflightOrigin = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('new') }),
  perpInflightExistingOrigin,
]);
export type PerpInflightOrigin = z.infer<typeof perpInflightOrigin>;

export const perpInflightLeg = z
  .strictObject({
    ref: protectionLegRef,
    side: z.enum(['tp', 'sl']),
    kind: z.enum(['fixed', 'trailing']),
    trigger: positiveDecimal.optional(),
    callback: perpTrailCallback.optional(),
    ratioPct: positiveDecimal.refine((v) => Number(v) <= 100, {
      message: '比例不能超过 100%',
    }),
    exec: perpProtectionExec,
    src: perpPlanTriggerSource,
    origin: perpInflightOrigin,
  })
  .superRefine(refinePerpProtectionLegShape);
export type PerpInflightLeg = z.infer<typeof perpInflightLeg>;

export const perpInflightRemoval = protectionRemovalOf(
  perpInflightExistingOrigin,
);
export type PerpInflightRemoval = z.infer<typeof perpInflightRemoval>;

export function perpInflightExistingKey(
  origin: PerpInflightExistingOrigin,
  side: 'tp' | 'sl',
): string {
  return origin.carrier === 'native'
    ? `native:${side}`
    : `platform:${origin.conditionalId}`;
}

const RATIO_EPS = 1e-6;

export const perpInflightProtectionSetRequest = z
  .strictObject({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    source: perpInflightProtectionSource,
    legs: z.array(perpInflightLeg).max(32),
    remove: z.array(perpInflightRemoval).max(32).default([]),
    breakeven: z.boolean(),
    breakevenMode: z.literal('ladder').optional(),
    idempotencyKey: protectionIdempotencyKey.optional(),
  })
  .superRefine((req, ctx) => {
    const refs = new Set<string>();
    const existing = new Set<string>();
    const check = (
      ref: string,
      side: 'tp' | 'sl',
      origin: PerpInflightOrigin,
      path: (string | number)[],
    ) => {
      if (refs.has(ref)) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'ref'],
          message: `ref 重复：${ref}`,
        });
      }
      refs.add(ref);
      if (origin.type === 'new') return;
      const key = perpInflightExistingKey(origin, side);
      if (existing.has(key)) {
        ctx.addIssue({
          code: 'custom',
          path: [...path, 'origin'],
          message: '同一条已挂腿在请求里出现了两次',
        });
      }
      existing.add(key);
    };
    req.legs.forEach((l, i) => {
      check(l.ref, l.side, l.origin, ['legs', i]);
    });
    req.remove.forEach((r, i) => {
      check(r.ref, r.side, r.origin, ['remove', i]);
    });
    for (const side of ['tp', 'sl'] as const) {
      const sum = req.legs
        .filter((l) => l.side === side)
        .reduce((s, l) => s + Number(l.ratioPct), 0);
      if (sum > 100 + RATIO_EPS) {
        ctx.addIssue({
          code: 'custom',
          path: ['legs'],
          message: `${side === 'tp' ? '止盈' : '止损'}各档比例之和超过 100%`,
        });
      }
    }
  });
export type PerpInflightProtectionSetRequest = z.infer<
  typeof perpInflightProtectionSetRequest
>;
export type PerpInflightProtectionSetRequestInput = z.input<
  typeof perpInflightProtectionSetRequest
>;

export const perpInflightProtectionSetReceipt = protectionSetReceiptOf(
  z.enum(['native', 'platform']),
);
export type PerpInflightProtectionSetReceipt = z.infer<
  typeof perpInflightProtectionSetReceipt
>;

export const perpInflightProtectionSetConflict = protectionSetConflict;

export function perpInflightTargetCarrier(args: {
  legs: readonly Pick<
    PerpInflightLeg,
    'side' | 'kind' | 'ratioPct' | 'origin'
  >[];
  breakeven: boolean;
  nativeAvailable: boolean;
  currentPlatform: boolean;
}): 'native' | 'platform' {
  if (args.currentPlatform) return 'platform';
  for (const side of ['tp', 'sl'] as const) {
    const same = args.legs.filter((l) => l.side === side);
    if (same.length > 1) return 'platform';
    if (same.some((l) => Number(l.ratioPct) < 100 - RATIO_EPS)) {
      return 'platform';
    }
  }
  return perpTpslCarrier({
    nativeAvailable: args.nativeAvailable,
    breakeven: args.breakeven,
    legs: args.legs.map((l) => ({
      kind: l.kind,
      origin:
        l.origin.type === 'new'
          ? { type: 'new' as const }
          : {
              type: 'existing' as const,
              carrier:
                l.origin.carrier === 'native'
                  ? ('exchange' as const)
                  : ('platform' as const),
            },
    })),
  });
}
