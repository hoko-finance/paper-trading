import { z } from 'zod';
import { positiveDecimal, timestampMs } from './common';
import { exchangeId } from './exchange';

export const priceAlertEnv = z.enum(['live', 'demo']);
export type PriceAlertEnv = z.infer<typeof priceAlertEnv>;

export const PRICE_ALERT_LINE_TOOLS = [
  'hline',
  'hray',
  'trendline',
  'ray',
  'extendedline',
] as const;
export const priceAlertLineTool = z.enum(PRICE_ALERT_LINE_TOOLS);
export type PriceAlertLineTool = z.infer<typeof priceAlertLineTool>;

const SINGLE_ANCHOR_TOOLS: ReadonlySet<PriceAlertLineTool> = new Set([
  'hline',
  'hray',
]);

export const priceAlertExtend = z.strictObject({
  left: z.boolean(),
  right: z.boolean(),
});
export type PriceAlertExtend = z.infer<typeof priceAlertExtend>;

export const PRICE_ALERT_FIXED_EXTEND: Readonly<
  Partial<Record<PriceAlertLineTool, PriceAlertExtend>>
> = {
  hline: { left: true, right: true },
  hray: { left: false, right: true },
  ray: { left: false, right: true },
  extendedline: { left: true, right: true },
};

export const priceAlertAnchor = z.strictObject({
  time: timestampMs,
  price: positiveDecimal,
});
export type PriceAlertAnchor = z.infer<typeof priceAlertAnchor>;

export const priceAlertPriceTarget = z.strictObject({
  kind: z.literal('price'),
  price: positiveDecimal,
});
export type PriceAlertPriceTarget = z.infer<typeof priceAlertPriceTarget>;

export const priceAlertLineTarget = z
  .strictObject({
    kind: z.literal('line'),
    drawingId: z.string().min(1).max(128),
    tool: priceAlertLineTool,
    anchors: z.array(priceAlertAnchor).min(1).max(2),
    extend: priceAlertExtend,
    scale: z.enum(['linear', 'log']),
  })
  .superRefine((t, ctx) => {
    const want = SINGLE_ANCHOR_TOOLS.has(t.tool) ? 1 : 2;
    if (t.anchors.length !== want) {
      ctx.addIssue({
        code: 'custom',
        path: ['anchors'],
        message: `${t.tool} needs ${want} anchor(s)`,
      });
      return;
    }
    const [a, b] = t.anchors;
    if (a && b && a.time === b.time) {
      ctx.addIssue({
        code: 'custom',
        path: ['anchors'],
        message: 'two-point line needs two different times',
      });
    }
    const fixed = PRICE_ALERT_FIXED_EXTEND[t.tool];
    if (
      fixed &&
      (fixed.left !== t.extend.left || fixed.right !== t.extend.right)
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['extend'],
        message: `${t.tool} extends ${JSON.stringify(fixed)}`,
      });
    }
  });
export type PriceAlertLineTarget = z.infer<typeof priceAlertLineTarget>;

export const priceAlertTarget = z.discriminatedUnion('kind', [
  priceAlertPriceTarget,
  priceAlertLineTarget,
]);
export type PriceAlertTarget = z.infer<typeof priceAlertTarget>;

export const priceAlertCondition = z.enum(['cross', 'crossUp', 'crossDown']);
export type PriceAlertCondition = z.infer<typeof priceAlertCondition>;

export const PRICE_ALERT_MAX_COOLDOWN_SEC = 86_400;

export const priceAlertFrequency = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once') }),
  z.strictObject({
    kind: z.literal('every'),
    cooldownSec: z.number().int().min(1).max(PRICE_ALERT_MAX_COOLDOWN_SEC),
  }),
]);
export type PriceAlertFrequency = z.infer<typeof priceAlertFrequency>;

export const priceAlertStatus = z.enum(['active', 'paused', 'triggered']);
export type PriceAlertStatus = z.infer<typeof priceAlertStatus>;

export const PRICE_ALERT_NOTE_MAX_CHARS = 200;

export const priceAlert = z.strictObject({
  id: z.uuid(),
  exchange: exchangeId,
  env: priceAlertEnv,
  symbol: z.string().min(1).max(64),
  target: priceAlertTarget,
  condition: priceAlertCondition,
  frequency: priceAlertFrequency,
  note: z.string().max(PRICE_ALERT_NOTE_MAX_CHARS).optional(),
  status: priceAlertStatus,
  createdAt: timestampMs,
  triggeredAt: timestampMs.optional(),
  lastTriggeredAt: timestampMs.optional(),
});
export type PriceAlert = z.infer<typeof priceAlert>;
