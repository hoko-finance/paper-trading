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

export const priceAlertChannelTarget = z
  .strictObject({
    kind: z.literal('channel'),
    lower: positiveDecimal,
    upper: positiveDecimal,
  })
  .refine((t) => Number(t.lower) < Number(t.upper), {
    path: ['upper'],
    message: 'upper must be above lower',
  });
export type PriceAlertChannelTarget = z.infer<typeof priceAlertChannelTarget>;

export const priceAlertTarget = z.discriminatedUnion('kind', [
  priceAlertPriceTarget,
  priceAlertLineTarget,
  priceAlertChannelTarget,
]);
export type PriceAlertTarget = z.infer<typeof priceAlertTarget>;

export const PRICE_ALERT_CONDITIONS = [
  'cross',
  'crossUp',
  'crossDown',
  'above',
  'below',
  'enterChannel',
  'exitChannel',
  'insideChannel',
  'outsideChannel',
] as const;
export const priceAlertCondition = z.enum(PRICE_ALERT_CONDITIONS);
export type PriceAlertCondition = z.infer<typeof priceAlertCondition>;

export const CHANNEL_CONDITIONS: ReadonlySet<PriceAlertCondition> = new Set([
  'enterChannel',
  'exitChannel',
  'insideChannel',
  'outsideChannel',
]);

export const STATE_CONDITIONS: ReadonlySet<PriceAlertCondition> = new Set([
  'above',
  'below',
  'insideChannel',
  'outsideChannel',
]);

export const PRICE_ALERT_MAX_COOLDOWN_SEC = 86_400;

export const priceAlertFrequency = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('once') }),
  z.strictObject({
    kind: z.literal('every'),
    cooldownSec: z.number().int().min(1).max(PRICE_ALERT_MAX_COOLDOWN_SEC),
  }),
  z.strictObject({
    kind: z.literal('perBar'),
    timeframe: z.string().regex(/^[1-9]\d{0,3}[mHDWM]$/),
  }),
]);
export type PriceAlertFrequency = z.infer<typeof priceAlertFrequency>;

export const priceAlertStatus = z.enum([
  'active',
  'paused',
  'triggered',
  'expired',
]);
export type PriceAlertStatus = z.infer<typeof priceAlertStatus>;

export const PRICE_ALERT_NOTE_MAX_CHARS = 200;
export const PRICE_ALERT_NAME_MAX_CHARS = 80;
export const PRICE_ALERT_MAX_END_COUNT = 1000;

const dayMinute = z.number().int().min(0).max(1439);

export const priceAlertActiveWindow = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('always') }),
  z.strictObject({ kind: z.literal('session') }),
  z.strictObject({
    kind: z.literal('custom'),
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .max(7)
      .refine((d) => new Set(d).size === d.length, 'duplicate weekday'),
    startMin: dayMinute,
    endMin: dayMinute,
    timeZone: z.string().min(1).max(64),
  }),
]);
export type PriceAlertActiveWindow = z.infer<typeof priceAlertActiveWindow>;

export const priceAlertEnd = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('never') }),
  z.strictObject({ kind: z.literal('at'), at: timestampMs }),
  z.strictObject({
    kind: z.literal('count'),
    count: z.number().int().min(1).max(PRICE_ALERT_MAX_END_COUNT),
  }),
]);
export type PriceAlertEnd = z.infer<typeof priceAlertEnd>;

export const priceAlertChannels = z.strictObject({
  push: z.boolean(),
  telegram: z.boolean(),
});
export type PriceAlertChannels = z.infer<typeof priceAlertChannels>;

export const PRICE_ALERT_DEFAULT_CHANNELS: PriceAlertChannels = {
  push: true,
  telegram: true,
};

export function priceAlertChannelsOf(a: {
  channels?: PriceAlertChannels | undefined;
}): PriceAlertChannels {
  return a.channels ?? PRICE_ALERT_DEFAULT_CHANNELS;
}

const priceAlertSettings = {
  exchange: exchangeId,
  env: priceAlertEnv,
  symbol: z.string().min(1).max(64),
  target: priceAlertTarget,
  condition: priceAlertCondition,
  frequency: priceAlertFrequency,
  name: z.string().trim().min(1).max(PRICE_ALERT_NAME_MAX_CHARS).optional(),
  note: z.string().max(PRICE_ALERT_NOTE_MAX_CHARS).optional(),
  activeWindow: priceAlertActiveWindow.optional(),
  end: priceAlertEnd.optional(),
  channels: priceAlertChannels.optional(),
};

function refineAlertSettings(
  a: {
    target: PriceAlertTarget;
    condition: PriceAlertCondition;
    frequency: PriceAlertFrequency;
    end?: PriceAlertEnd | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const channel = a.target.kind === 'channel';
  if (channel !== CHANNEL_CONDITIONS.has(a.condition)) {
    ctx.addIssue({
      code: 'custom',
      path: ['condition'],
      message: channel
        ? 'a channel takes a channel condition'
        : 'a channel condition needs a channel target',
    });
  }
  if (a.end?.kind === 'count' && a.frequency.kind === 'once') {
    ctx.addIssue({
      code: 'custom',
      path: ['end'],
      message: 'a once alert ends after its one firing',
    });
  }
}

export const priceAlert = z
  .strictObject({
    id: z.uuid(),
    ...priceAlertSettings,
    status: priceAlertStatus,
    createdAt: timestampMs,
    triggeredAt: timestampMs.optional(),
    lastTriggeredAt: timestampMs.optional(),
    triggerCount: z.number().int().min(0).optional(),
    lastBarStart: timestampMs.optional(),
    armedAt: timestampMs.optional(),
  })
  .superRefine(refineAlertSettings);
export type PriceAlert = z.infer<typeof priceAlert>;

export const PRICE_ALERT_MAX_PER_USER = 500;

export const PRICE_ALERTS_VERSION_KEY = 'price-alerts:version';

export const priceAlertCreateRequest = z
  .strictObject({ id: z.uuid(), ...priceAlertSettings })
  .superRefine(refineAlertSettings);
export type PriceAlertCreateRequest = z.infer<typeof priceAlertCreateRequest>;

export const priceAlertPatch = z.strictObject({
  target: priceAlertTarget.optional(),
  condition: priceAlertCondition.optional(),
  frequency: priceAlertFrequency.optional(),
  name: priceAlertSettings.name.unwrap().nullable().optional(),
  note: priceAlertSettings.note.unwrap().nullable().optional(),
  activeWindow: priceAlertActiveWindow.nullable().optional(),
  end: priceAlertEnd.nullable().optional(),
  channels: priceAlertChannels.optional(),
});
export type PriceAlertPatch = z.infer<typeof priceAlertPatch>;

export const priceAlertImportRequest = z.strictObject({
  alerts: z.array(priceAlert).max(PRICE_ALERT_MAX_PER_USER),
});
export const priceAlertImportResult = z.object({
  added: z.array(z.uuid()),
  existing: z.array(z.uuid()),
  skipped: z.array(z.uuid()),
});
export type PriceAlertImportResult = z.infer<typeof priceAlertImportResult>;

const drawingScope = {
  env: priceAlertEnv,
  symbol: z.string().min(1).max(64),
  drawingId: z.string().min(1).max(128),
};

export const priceAlertDrawingAnchorsRequest = z.strictObject({
  ...drawingScope,
  anchors: z.array(priceAlertAnchor).min(1).max(2),
  extend: priceAlertExtend.optional(),
  scale: z.enum(['linear', 'log']).optional(),
});
export type PriceAlertDrawingAnchorsRequest = z.infer<
  typeof priceAlertDrawingAnchorsRequest
>;

export const priceAlertDrawingRemoveRequest = z.strictObject(drawingScope);
export type PriceAlertDrawingRemoveRequest = z.infer<
  typeof priceAlertDrawingRemoveRequest
>;

export const priceAlertFiring = z.object({
  id: z.uuid(),
  alertId: z.uuid(),
  firedAt: timestampMs,
  exchange: exchangeId,
  env: priceAlertEnv,
  symbol: z.string(),
  price: z.number(),
  level: z.number(),
  direction: z.enum(['up', 'down']),
  late: z.boolean(),
});
export type PriceAlertFiring = z.infer<typeof priceAlertFiring>;

export const PRICE_ALERT_FIRINGS_MAX = 50;

export const priceAlertListResult = z.object({
  alerts: z.array(priceAlert),
  firings: z.array(priceAlertFiring),
});
export type PriceAlertListResult = z.infer<typeof priceAlertListResult>;
