import type { Db } from '@hoko/db';
import { schema } from '@hoko/db';
import type {
  ConditionalAmendRequest,
  ConditionalSpec,
  ConditionalSpecHistoryEntry,
  ConditionalState,
} from '@hoko/schemas';
import {
  absDistanceLineBelow,
  absDistanceWithinBound,
  alignTriggerAwayFromAnchor,
  formatDecimal,
  formatGridDecimal,
  isBreakevenBackstop,
  isPerpTriggerSource,
  isPremiumAxisSource,
  isValidCallbackPct,
  legActivationPrice,
  legFavorableUp,
  stepDecimals,
  trailingHit,
} from '@hoko/schemas';
import { and, eq, sql } from 'drizzle-orm';

const { conditionalOrders } = schema;

export const LIVE_LEG_STATUSES = ['pending', 'active', 'triggered'] as const;

export function isLiveLegStatus(status: string): boolean {
  return (LIVE_LEG_STATUSES as readonly string[]).includes(status);
}

export type AmendError =
  | 'not_found'
  | 'revision_conflict'
  | 'invalid_status'
  | 'field_not_amendable'
  | 'trailing_activated'
  | 'invalid_callback'
  | 'trigger_price_crossed'
  | 'hard_stop_crossed'
  | 'trigger_reference_unavailable'
  | 'close_at_in_past'
  | 'close_at_after_expiry'
  | 'custom_price_required'
  | 'no_changes';

export interface PlannedAmend {
  nextSpec: ConditionalSpec;
  nextState: ConditionalState;
  fields: string[];
  triggerAt?: Date;
}

function absDistanceOk(
  value: string,
  spec: ConditionalSpec,
  distance: 'callback' | 'limitOffset',
): boolean {
  const reference = Number(
    (spec.kind === 'tp' || spec.kind === 'sl'
      ? legActivationPrice(spec)
      : undefined) ??
      ('trigger' in spec ? spec.trigger?.price : undefined) ??
      ('anchorPremium' in spec ? spec.anchorPremium : undefined) ??
      0,
  );
  return absDistanceWithinBound({
    distance: Number(value),
    reference,
    lineBelow: absDistanceLineBelow(
      {
        positionSide: 'positionSide' in spec ? spec.positionSide : undefined,
        triggerDirection:
          'trigger' in spec ? spec.trigger?.direction : undefined,
      },
      distance,
    ),
  });
}

export function planLegAmend(args: {
  spec: ConditionalSpec;
  state: ConditionalState | null | undefined;
  patch: ConditionalAmendRequest;
  laddered: boolean;
  grouped?: boolean;
  actor: 'user' | 'system';
  refPrice?: number;
  nowMs?: number;
  expiresAtMs?: number;
  marketType?: 'option' | 'perp' | 'spot';
}): { ok: true; planned: PlannedAmend } | { ok: false; error: AmendError } {
  const { patch } = args;
  const state: ConditionalState = { ...(args.state ?? {}) };
  const fields: string[] = [];

  if (args.spec.kind === 'timed_close') {
    if (onlyKeys(patch, ['triggerAt']) === false) {
      return { ok: false, error: 'field_not_amendable' };
    }
    if (patch.triggerAt === undefined)
      return { ok: false, error: 'no_changes' };
    if (patch.triggerAt <= (args.nowMs ?? Date.now())) {
      return { ok: false, error: 'close_at_in_past' };
    }
    if (args.expiresAtMs !== undefined && patch.triggerAt > args.expiresAtMs) {
      return { ok: false, error: 'close_at_after_expiry' };
    }
    return {
      ok: true,
      planned: {
        nextSpec: args.spec,
        nextState: state,
        fields: ['triggerAt'],
        triggerAt: new Date(patch.triggerAt),
      },
    };
  }
  if (args.spec.kind === 'entry') {
    return planEntryAmend(args.spec, state, patch, args.refPrice);
  }
  if (patch.triggerAt !== undefined || patch.order !== undefined) {
    return { ok: false, error: 'field_not_amendable' };
  }
  if (
    args.marketType === 'option' &&
    patch.execution?.limitOffsetAbs !== undefined
  ) {
    return { ok: false, error: 'field_not_amendable' };
  }
  if (isBreakevenBackstop(args.spec)) {
    return { ok: false, error: 'field_not_amendable' };
  }

  const next = structuredClone(args.spec);
  const derivedFields = new Set<string>();
  if (patch.ratioPct !== undefined) {
    if (args.laddered) return { ok: false, error: 'field_not_amendable' };
    if (next.ratioPct !== patch.ratioPct) {
      next.ratioPct = patch.ratioPct;
      fields.push('ratioPct');
    }
  }
  if (patch.triggerSource !== undefined) {
    if (!next.trigger) return { ok: false, error: 'field_not_amendable' };
    if (!isPerpTriggerSource(next.trigger.source)) {
      return { ok: false, error: 'field_not_amendable' };
    }
    if (state.trailingActivated) {
      return { ok: false, error: 'trailing_activated' };
    }
    if (next.trigger.source !== patch.triggerSource) {
      next.trigger = { ...next.trigger, source: patch.triggerSource };
      fields.push('trigger.source');
    }
  }
  if (patch.triggerPrice !== undefined) {
    if (!next.trigger) return { ok: false, error: 'field_not_amendable' };
    if (next.trailing) {
      if (legActivationPrice(next) !== patch.triggerPrice) {
        if (state.trailingActivated) {
          return { ok: false, error: 'trailing_activated' };
        }
        next.trailing = {
          ...next.trailing,
          activationPrice: patch.triggerPrice,
        };
        fields.push('trailing.activationPrice');
      }
    } else if (next.trigger.price !== patch.triggerPrice) {
      next.trigger = { ...next.trigger, price: patch.triggerPrice };
      fields.push('trigger.price');
      if (!next.positionSide && args.actor === 'user') {
        next.trigger = { ...next.trigger, absolute: true };
      }
    }
  }
  if (patch.direction !== undefined) {
    if (!next.trigger) return { ok: false, error: 'field_not_amendable' };
    if (next.positionSide) {
      return { ok: false, error: 'field_not_amendable' };
    }
    if (next.trigger.direction !== patch.direction) {
      return { ok: false, error: 'field_not_amendable' };
    }
  }
  if (patch.trailing) {
    if (!next.trailing) return { ok: false, error: 'field_not_amendable' };
    if (
      patch.trailing.activationPrice !== undefined &&
      state.trailingActivated
    ) {
      return { ok: false, error: 'trailing_activated' };
    }
    if (patch.trailing.activationPrice !== undefined) {
      next.trailing = {
        ...next.trailing,
        activationPrice: patch.trailing.activationPrice,
      };
      fields.push('trailing.activationPrice');
    }
    if (patch.trailing.callbackPct !== undefined) {
      if (next.trailing.callbackAbs !== undefined) {
        return { ok: false, error: 'field_not_amendable' };
      }
      if (!isValidCallbackPct(Number(patch.trailing.callbackPct))) {
        return { ok: false, error: 'invalid_callback' };
      }
      next.trailing = {
        ...next.trailing,
        callbackPct: patch.trailing.callbackPct,
      };
      fields.push('trailing.callbackPct');
      const hs = derivedHardStop(next, args.grouped === true);
      if (hs !== undefined && hs !== next.trailing.hardStopPrice) {
        next.trailing = { ...next.trailing, hardStopPrice: hs };
        fields.push('trailing.hardStopPrice');
        derivedFields.add('trailing.hardStopPrice');
      }
    }
    if (patch.trailing.callbackAbs !== undefined) {
      if (next.trailing.callbackPct !== undefined) {
        return { ok: false, error: 'field_not_amendable' };
      }
      if (!absDistanceOk(patch.trailing.callbackAbs, next, 'callback')) {
        return { ok: false, error: 'invalid_callback' };
      }
      next.trailing = {
        ...next.trailing,
        callbackAbs: patch.trailing.callbackAbs,
      };
      fields.push('trailing.callbackAbs');
      const hs = derivedHardStop(next, args.grouped === true);
      if (hs !== undefined && hs !== next.trailing.hardStopPrice) {
        next.trailing = { ...next.trailing, hardStopPrice: hs };
        fields.push('trailing.hardStopPrice');
        derivedFields.add('trailing.hardStopPrice');
      }
    }
    if (patch.trailing.hardStopPrice !== undefined) {
      if (!next.positionSide || args.grouped) {
        return { ok: false, error: 'field_not_amendable' };
      }
      const cur = next.trailing.hardStopPrice;
      const want = patch.trailing.hardStopPrice;
      if (want === null) {
        if (cur !== undefined) {
          const { hardStopPrice: _drop, ...rest } = next.trailing;
          next.trailing = rest;
          fields.push('trailing.hardStopPrice');
        }
      } else if (cur === undefined || Number(cur) !== Number(want)) {
        next.trailing = { ...next.trailing, hardStopPrice: want };
        fields.push('trailing.hardStopPrice');
      }
    }
  }
  if (
    patch.execution !== undefined &&
    (patch.execution.type !== next.execution.type ||
      patch.execution.limitOffsetPct !== next.execution.limitOffsetPct ||
      patch.execution.limitOffsetAbs !== next.execution.limitOffsetAbs)
  ) {
    if (
      patch.execution.limitOffsetAbs !== undefined &&
      !absDistanceOk(patch.execution.limitOffsetAbs, next, 'limitOffset')
    ) {
      return { ok: false, error: 'invalid_callback' };
    }
    next.execution = patch.execution;
    fields.push('execution');
  }
  if (!fields.length) return { ok: false, error: 'no_changes' };

  if (
    args.actor === 'user' &&
    args.refPrice !== undefined &&
    args.refPrice > 0 &&
    next.trigger &&
    !next.trailing &&
    (fields.includes('trigger.price') || fields.includes('trigger.source'))
  ) {
    const level = Number(next.trigger.price);
    const crossed =
      next.trigger.direction === 'risesTo'
        ? args.refPrice >= level
        : args.refPrice <= level;
    if (level > 0 && crossed) {
      return { ok: false, error: 'trigger_price_crossed' };
    }
  }

  if (
    args.actor === 'user' &&
    args.refPrice !== undefined &&
    args.refPrice > 0 &&
    (fields.includes('trailing.hardStopPrice') ||
      fields.includes('trigger.source')) &&
    next.trailing?.hardStopPrice !== undefined &&
    (next.positionSide || next.trigger)
  ) {
    const hs = Number(next.trailing.hardStopPrice);
    if (trailingHit(legFavorableUp(next), args.refPrice, hs)) {
      return { ok: false, error: 'hard_stop_crossed' };
    }
  }

  if (args.actor === 'user') {
    const marked = new Set(state.manualOverrideFields ?? []);
    for (const f of fields) if (!derivedFields.has(f)) marked.add(f);
    state.manualOverrideFields = [...marked];
  }
  return { ok: true, planned: { nextSpec: next, nextState: state, fields } };
}

function onlyKeys(
  patch: ConditionalAmendRequest,
  allowed: readonly (keyof ConditionalAmendRequest)[],
): boolean {
  return Object.entries(patch).every(
    ([k, v]) =>
      v === undefined ||
      k === 'expectedRevision' ||
      (allowed as readonly string[]).includes(k),
  );
}

type EntrySpec = Extract<ConditionalSpec, { kind: 'entry' }>;

function planEntryAmend(
  spec: EntrySpec,
  state: ConditionalState,
  patch: ConditionalAmendRequest,
  refPrice: number | undefined,
): { ok: true; planned: PlannedAmend } | { ok: false; error: AmendError } {
  if (!onlyKeys(patch, ['triggerPrice', 'order'])) {
    return { ok: false, error: 'field_not_amendable' };
  }
  const next: EntrySpec = structuredClone(spec);
  const fields: string[] = [];

  if (
    patch.triggerPrice !== undefined &&
    Number(patch.triggerPrice) !== Number(next.trigger.price)
  ) {
    if (!(refPrice !== undefined && refPrice > 0)) {
      return { ok: false, error: 'trigger_reference_unavailable' };
    }
    const direction =
      Number(patch.triggerPrice) >= refPrice ? 'risesTo' : 'fallsTo';
    next.trigger = {
      ...next.trigger,
      price: patch.triggerPrice,
      direction,
      refPrice: formatDecimal(refPrice),
    };
    fields.push('trigger.price');
    if (direction !== spec.trigger.direction) fields.push('trigger.direction');
  }

  const o = patch.order;
  if (o) {
    let order = { ...next.order };
    if (
      (o.priceOption !== undefined || o.customPrice !== undefined) &&
      order.execution === 'taker_limit'
    ) {
      return { ok: false, error: 'field_not_amendable' };
    }
    if (o.priceOption !== undefined && o.priceOption !== order.priceOption) {
      order.priceOption = o.priceOption;
      fields.push('order.priceOption');
      if (o.priceOption !== 'custom' && order.customPrice !== undefined) {
        const { customPrice: _drop, ...rest } = order;
        order = rest;
        fields.push('order.customPrice');
      }
    }
    if (o.customPrice !== undefined) {
      if (order.priceOption !== 'custom') {
        return { ok: false, error: 'field_not_amendable' };
      }
      if (Number(o.customPrice) !== Number(order.customPrice)) {
        order.customPrice = o.customPrice;
        fields.push('order.customPrice');
      }
    }
    if (order.priceOption === 'custom' && !(Number(order.customPrice) > 0)) {
      return { ok: false, error: 'custom_price_required' };
    }
    if (
      o.quantity !== undefined &&
      Number(o.quantity) !== Number(order.quantity)
    ) {
      order.quantity = o.quantity;
      fields.push('order.quantity');
    }
    next.order = order;
  }

  if (!fields.length) return { ok: false, error: 'no_changes' };
  return { ok: true, planned: { nextSpec: next, nextState: state, fields } };
}

function derivedHardStop(
  spec: ConditionalSpec,
  grouped: boolean,
): string | undefined {
  if (!grouped || spec.kind !== 'sl') return undefined;
  const hs = spec.trailing?.hardStopPrice;
  const cb = Number(spec.trailing?.callbackPct);
  const pctOk = isValidCallbackPct(cb);
  const abs = Number(spec.trailing?.callbackAbs);
  const absOk = spec.trailing?.callbackAbs !== undefined && abs > 0;
  if (hs === undefined || !(pctOk || absOk)) return undefined;
  if (!spec.positionSide) {
    if (!pctOk || !spec.trigger) return undefined;
    const favorableUp = legFavorableUp(spec);
    const anchor = Number(
      isPremiumAxisSource(spec.trigger.source)
        ? spec.anchorPremium
        : spec.trigger.refPrice,
    );
    if (!(anchor > 0)) return undefined;
    const line = anchor * (1 - ((favorableUp ? 1 : -1) * cb) / 100);
    return line > 0 ? formatDecimal(line, 12) : undefined;
  }
  const anchor = Number(spec.anchorPremium);
  if (!(anchor > 0)) return undefined;
  const long = spec.positionSide === 'long';
  const dp = Math.max(
    stepDecimals(hs),
    stepDecimals(spec.trailing?.activationPrice),
  );
  const tick = 10 ** -dp;
  const distance = absOk ? abs : anchor * (cb / 100);
  const aligned = alignTriggerAwayFromAnchor(
    anchor + (long ? -1 : 1) * distance,
    anchor,
    !long,
    tick,
  );
  return aligned === undefined ? undefined : formatGridDecimal(aligned, tick);
}

export function trailingHardStopCrossed(
  spec: ConditionalSpec,
  current: number,
): boolean {
  if (spec.kind !== 'tp' && spec.kind !== 'sl') return false;
  const hs = Number(spec.trailing?.hardStopPrice);
  if (!(hs > 0) || !(current > 0) || !spec.trigger) return false;
  return trailingHit(legFavorableUp(spec), current, hs);
}

export const AMENDABLE_STATUSES = ['pending', 'active'] as const;

export async function applyLegAmend(
  db: Db,
  args: {
    conditionalOrderId: string;
    userId?: string;
    expectedRevision: number;
    planned: PlannedAmend;
    actor: 'user' | 'system';
    reason: ConditionalSpecHistoryEntry['reason'];
    prevSpec: ConditionalSpec;
    runId?: string;
    extraWhere?: ReturnType<typeof sql>;
  },
): Promise<boolean> {
  const entry: ConditionalSpecHistoryEntry = {
    at: Date.now(),
    actor: args.actor,
    reason: args.reason,
    fromRevision: args.expectedRevision,
    fields: args.planned.fields,
    prevSpec: args.prevSpec,
    ...(args.runId ? { runId: args.runId } : {}),
  };
  const rows = await db.execute(sql`
    update hoko.conditional_orders
       set spec = ${JSON.stringify(args.planned.nextSpec)}::jsonb,
           state = ${JSON.stringify(args.planned.nextState)}::jsonb,
           ${args.planned.triggerAt ? sql`trigger_at = ${args.planned.triggerAt.toISOString()}::timestamptz,` : sql``}
           revision = revision + 1,
           amended_at = now(),
           spec_history = coalesce(spec_history, '[]'::jsonb) || ${JSON.stringify([entry])}::jsonb,
           updated_at = now()
     where id = ${args.conditionalOrderId}::uuid
       and revision = ${args.expectedRevision}
       and status in ('pending','active')
       ${args.userId ? sql`and user_id = ${args.userId}::uuid` : sql``}
       ${args.extraWhere ?? sql``}
    returning id`);
  return [...rows].length > 0;
}

export async function classifyAmendMiss(
  db: Db,
  args: {
    conditionalOrderId: string;
    userId?: string;
    expectedRevision: number;
  },
): Promise<AmendError> {
  const row = await db.query.conditionalOrders.findFirst({
    where: and(
      eq(conditionalOrders.id, args.conditionalOrderId),
      ...(args.userId ? [eq(conditionalOrders.userId, args.userId)] : []),
    ),
    columns: { revision: true, status: true },
  });
  if (!row) return 'not_found';
  if (row.status !== 'pending' && row.status !== 'active') {
    return 'invalid_status';
  }
  if (row.revision !== args.expectedRevision) return 'revision_conflict';
  return 'not_found';
}
