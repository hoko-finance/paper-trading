import { z } from 'zod';
import { decimal, positiveDecimal } from './common';
import { exchangeId, tradeAccountId } from './exchange';
import { isPremiumAxisSource } from './option-source';
import {
  protectionBreakevenBlocker,
  protectionLegRef,
  protectionPlatformOrigin,
  protectionRemovalOf,
  protectionSetConflict,
  protectionSetReceiptOf,
} from './protection-set';
import { CALLBACK_PCT_MESSAGE, isValidCallbackPct } from './rules-schema';
import { PERP_RULES_MAX_STAGES } from './rules-shape';
import { templateTriggerPriceSource } from './tpsl-template';

export const optionProtectionTriggerSource = templateTriggerPriceSource;
export type OptionProtectionTriggerSource = z.infer<
  typeof optionProtectionTriggerSource
>;

export const optionProtectionExistingOrigin = protectionPlatformOrigin;
export type OptionProtectionExistingOrigin = z.infer<
  typeof optionProtectionExistingOrigin
>;

export const optionProtectionOrigin = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('new') }),
  optionProtectionExistingOrigin,
]);
export type OptionProtectionOrigin = z.infer<typeof optionProtectionOrigin>;

const offsetPct = decimal.refine((v) => Number(v) >= 0 && Number(v) < 100, {
  message: '限价偏移需在 0% 与 100% 之间（不含 100）',
});

export const optionProtectionExec = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('market') }),
  z.strictObject({ type: z.literal('limit'), offsetPct: offsetPct.optional() }),
]);
export type OptionProtectionExec = z.infer<typeof optionProtectionExec>;

export const optionProtectionCallback = z.strictObject({
  type: z.literal('pct'),
  value: positiveDecimal.refine((v) => isValidCallbackPct(Number(v)), {
    message: CALLBACK_PCT_MESSAGE,
  }),
});

export const optionProtectionLeg = z
  .strictObject({
    ref: protectionLegRef,
    side: z.enum(['tp', 'sl']),
    kind: z.enum(['fixed', 'trailing']),
    trigger: positiveDecimal.optional(),
    callback: optionProtectionCallback.optional(),
    qty: positiveDecimal,
    exec: optionProtectionExec,
    src: optionProtectionTriggerSource,
    origin: optionProtectionOrigin,
  })
  .superRefine((leg, ctx) => {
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
      return;
    }
    if (leg.callback === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['callback'],
        message: '移动腿必须给回撤幅度',
      });
    }
    if (leg.exec.type !== 'market') {
      ctx.addIssue({
        code: 'custom',
        path: ['exec'],
        message: '期权移动腿触发后按市价执行',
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
  });
export type OptionProtectionLeg = z.infer<typeof optionProtectionLeg>;

export const optionProtectionRemoval = protectionRemovalOf(
  optionProtectionExistingOrigin,
);
export type OptionProtectionRemoval = z.infer<typeof optionProtectionRemoval>;

export function optionProtectionExistingKey(
  origin: OptionProtectionExistingOrigin,
): string {
  return `platform:${origin.conditionalId}`;
}

export const optionProtectionSetRequest = z
  .strictObject({
    exchange: exchangeId,
    accountId: tradeAccountId,
    symbol: z.string().min(1).max(64),
    legs: z.array(optionProtectionLeg).max(32),
    remove: z.array(optionProtectionRemoval).max(32).default([]),
    breakeven: z.boolean(),
    idempotencyKey: z
      .string()
      .min(1)
      .max(64)
      .regex(/^[A-Za-z0-9_-]+$/),
  })
  .superRefine((req, ctx) => {
    const refs = new Set<string>();
    const existing = new Set<string>();
    const check = (
      ref: string,
      origin: OptionProtectionOrigin,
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
      const key = optionProtectionExistingKey(origin);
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
      check(l.ref, l.origin, ['legs', i]);
    });
    req.remove.forEach((r, i) => {
      check(r.ref, r.origin, ['remove', i]);
    });
  });
export type OptionProtectionSetRequest = z.infer<
  typeof optionProtectionSetRequest
>;
export type OptionProtectionSetRequestInput = z.input<
  typeof optionProtectionSetRequest
>;

export const optionProtectionSetReceipt = protectionSetReceiptOf(
  z.enum(['platform']),
);
export type OptionProtectionSetReceipt = z.infer<
  typeof optionProtectionSetReceipt
>;

export const optionProtectionSetConflict = protectionSetConflict;

const FULL_TOL = 1e-9;

export type OptionProtectionShapeLeg = Pick<
  OptionProtectionLeg,
  'side' | 'kind' | 'qty' | 'src'
> & {
  exec: { type: OptionProtectionExec['type'] };
  touched?: boolean;
};

export function optionProtectionSetError(
  set: { legs: readonly OptionProtectionShapeLeg[]; breakeven: boolean },
  positionQty: number,
  facts: { tpFilled: boolean },
): string | undefined {
  const tol = Math.max(1e-12, positionQty * FULL_TOL);
  if (set.legs.some((l) => Number(l.qty) > positionQty + tol)) {
    return 'qty_exceeds_position';
  }
  if (set.breakeven) {
    const blocker = protectionBreakevenBlocker(set.legs, String(positionQty), {
      tpFilled: facts.tpFilled,
    });
    if (blocker === 'no_take_profit') return 'breakeven_without_tp';
    if (blocker === 'tp_closes_all') return 'breakeven_tp_closes_all';
    if (set.legs.some((l) => l.side === 'sl' && !isPremiumAxisSource(l.src))) {
      return 'breakeven_requires_premium';
    }
  }
  const full = (l: OptionProtectionShapeLeg) =>
    Number(l.qty) >= positionQty - tol;
  const touched = (l: OptionProtectionShapeLeg) => l.touched !== false;
  for (const side of ['tp', 'sl'] as const) {
    const legs = set.legs.filter((l) => l.side === side);
    if (
      legs.some((l) => touched(l) && legs.some((other) => other.src !== l.src))
    ) {
      return 'mixed_trigger_sources';
    }
    const trailing = legs.filter((l) => l.kind === 'trailing');
    const fixed = legs.filter((l) => l.kind === 'fixed');
    if (trailing.length > 1 && trailing.some(touched)) {
      return 'multiple_trailing';
    }
    if (
      side === 'sl' &&
      trailing.length &&
      fixed.length &&
      legs.some(touched)
    ) {
      return 'mixed_kinds';
    }
    if (
      trailing.some(
        (t) => touched(t) && !full(t) && (side === 'sl' || !fixed.length),
      )
    ) {
      return 'partial_ratio';
    }
    if (fixed.length > PERP_RULES_MAX_STAGES && fixed.some(touched)) {
      return 'too_many_stages';
    }
    if (
      side === 'sl' &&
      fixed.some((l) => touched(l) && !full(l) && l.exec.type !== 'market')
    ) {
      return 'staged_limit_unsupported';
    }
  }
  return undefined;
}
