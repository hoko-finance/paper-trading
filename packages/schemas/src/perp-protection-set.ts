import { z } from 'zod';
import { positiveDecimal } from './common';
import { exchangeId, tradeAccountId } from './exchange';
import {
  perpMarginMode,
  perpPlanTriggerSource,
  perpSymbol,
  perpTpslCarrier,
  perpTrailCallback,
} from './perp';
import {
  protectionAction,
  protectionBreakevenBlocker,
  protectionCarrier,
  protectionLegRef,
  protectionPlatformOrigin,
  protectionPlatformSeen,
  protectionReceiptItem,
  protectionRemovalOf,
  protectionSetConflict,
  protectionSetReceiptOf,
} from './protection-set';
import {
  type BreakevenBlocker,
  type LadderBlocker,
  ladderBlocker,
} from './rules-check';

export const perpProtectionCarrier = protectionCarrier;
export type PerpProtectionCarrier = z.infer<typeof perpProtectionCarrier>;

export const perpProtectionNativeSeen = z.strictObject({
  triggerPrice: positiveDecimal,
  quantity: positiveDecimal.optional(),
  orderPrice: positiveDecimal.optional(),
  source: perpPlanTriggerSource.optional(),
});
export type PerpProtectionNativeSeen = z.infer<typeof perpProtectionNativeSeen>;

export const perpProtectionPlatformSeen = protectionPlatformSeen;

const orderIdString = z.string().min(1).max(64);

export const perpProtectionExistingOrigin = z.discriminatedUnion('carrier', [
  z.strictObject({
    type: z.literal('existing'),
    carrier: z.literal('exchange'),
    orderId: orderIdString,
    seen: perpProtectionNativeSeen,
  }),
  z.strictObject({
    type: z.literal('existing'),
    carrier: z.literal('plan'),
    planOrderId: orderIdString,
    seen: perpProtectionNativeSeen,
  }),
  protectionPlatformOrigin,
]);
export type PerpProtectionExistingOrigin = z.infer<
  typeof perpProtectionExistingOrigin
>;

export const perpProtectionOrigin = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('new') }),
  perpProtectionExistingOrigin,
]);
export type PerpProtectionOrigin = z.infer<typeof perpProtectionOrigin>;

export const perpProtectionExec = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('market') }),
  z.strictObject({ type: z.literal('limit'), price: positiveDecimal }),
  z.strictObject({
    type: z.literal('limit_offset'),
    offsetAbs: positiveDecimal,
  }),
]);
export type PerpProtectionExec = z.infer<typeof perpProtectionExec>;

const legRef = protectionLegRef;

export function refinePerpProtectionLegShape(
  leg: {
    side: 'tp' | 'sl';
    kind: 'fixed' | 'trailing';
    trigger?: string | undefined;
    callback?: unknown;
    exec: PerpProtectionExec;
    origin: { type: 'new' | 'existing' };
  },
  ctx: z.RefinementCtx,
): void {
  const isNew = leg.origin.type === 'new';
  if (leg.kind === 'fixed') {
    if (leg.trigger === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['trigger'],
        message: '固定腿必须给触发价',
      });
    }
    if (leg.callback !== undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['callback'],
        message: '回撤幅度只给移动腿',
      });
    }
    if (leg.exec.type === 'limit_offset') {
      ctx.addIssue({
        code: 'custom',
        path: ['exec'],
        message: '固定腿的限价执行填绝对委托价',
      });
    }
    return;
  }
  if (leg.callback === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['callback'],
      message: '移动腿必须给回撤幅度',
    });
  }
  if (leg.exec.type === 'limit') {
    ctx.addIssue({
      code: 'custom',
      path: ['exec'],
      message: '移动腿的触发价随行情走，限价执行填最大滑点而不是绝对委托价',
    });
  }
  if (leg.side === 'tp' && leg.trigger === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['trigger'],
      message: '移动止盈必须给激活价',
    });
  }
  if (leg.side === 'sl' && isNew && leg.trigger !== undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['trigger'],
      message: '移动止损开仓即跟踪，不填激活价',
    });
  }
}

export const perpProtectionLeg = z
  .strictObject({
    ref: legRef,
    side: z.enum(['tp', 'sl']),
    kind: z.enum(['fixed', 'trailing']),
    trigger: positiveDecimal.optional(),
    callback: perpTrailCallback.optional(),
    qty: positiveDecimal,
    exec: perpProtectionExec,
    src: perpPlanTriggerSource,
    origin: perpProtectionOrigin,
  })
  .superRefine(refinePerpProtectionLegShape);
export type PerpProtectionLeg = z.infer<typeof perpProtectionLeg>;

export const perpProtectionRemoval = protectionRemovalOf(
  perpProtectionExistingOrigin,
);
export type PerpProtectionRemoval = z.infer<typeof perpProtectionRemoval>;

export function perpProtectionExistingKey(
  origin: PerpProtectionExistingOrigin,
  side: 'tp' | 'sl',
): string {
  switch (origin.carrier) {
    case 'exchange':
      return `exchange:${origin.orderId}:${side}`;
    case 'plan':
      return `plan:${origin.planOrderId}`;
    case 'platform':
      return `platform:${origin.conditionalId}`;
  }
}

export const protectionIdempotencyKey = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9_-]+$/);

export const perpProtectionSetRequest = z
  .strictObject({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: perpSymbol,
    positionSide: z.enum(['long', 'short']).optional(),
    marginMode: perpMarginMode.optional(),
    legs: z.array(perpProtectionLeg).max(32),
    remove: z.array(perpProtectionRemoval).max(32).default([]),
    breakeven: z.boolean(),
    breakevenMode: z.literal('ladder').optional(),
    idempotencyKey: protectionIdempotencyKey,
  })
  .superRefine((req, ctx) => {
    const refs = new Set<string>();
    const existing = new Set<string>();
    const check = (
      ref: string,
      side: 'tp' | 'sl',
      origin: PerpProtectionOrigin,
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
      const key = perpProtectionExistingKey(origin, side);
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
  });
export type PerpProtectionSetRequest = z.infer<typeof perpProtectionSetRequest>;
export type PerpProtectionSetRequestInput = z.input<
  typeof perpProtectionSetRequest
>;

export const perpProtectionAction = protectionAction;
export type PerpProtectionAction = z.infer<typeof perpProtectionAction>;

export const perpProtectionReceiptItem = protectionReceiptItem;
export type PerpProtectionReceiptItem = z.infer<
  typeof perpProtectionReceiptItem
>;

export const perpProtectionSetReceipt = protectionSetReceiptOf(
  z.enum(['plan', 'platform']),
);
export type PerpProtectionSetReceipt = z.infer<typeof perpProtectionSetReceipt>;

export const perpProtectionSetConflict = protectionSetConflict;
export type PerpProtectionSetConflict = z.infer<
  typeof perpProtectionSetConflict
>;

export type PerpProtectionBreakevenBlocker = BreakevenBlocker;
export const perpProtectionBreakevenBlocker = protectionBreakevenBlocker;

export function perpProtectionLadderBlocker(
  legs: readonly Pick<PerpProtectionLeg, 'side' | 'kind' | 'qty'>[],
  total: string,
  opts: { filledRungs?: number } = {},
): LadderBlocker | null {
  return ladderBlocker(
    legs.map((l) => ({ side: l.side, qty: l.qty, fixed: l.kind === 'fixed' })),
    total,
    opts,
  );
}

export function perpProtectionTargetCarrier<
  L extends Pick<PerpProtectionLeg, 'kind' | 'origin'>,
>(args: {
  legs: readonly L[];
  breakeven: boolean;
  nativeUnavailable: boolean;
  backstopLive: boolean;
}): 'plan' | 'platform' {
  return perpTpslCarrier({
    legs: args.legs,
    breakeven: args.breakeven,
    backstopLive: args.backstopLive,
    nativeAvailable: !args.nativeUnavailable,
  }) === 'platform'
    ? 'platform'
    : 'plan';
}
