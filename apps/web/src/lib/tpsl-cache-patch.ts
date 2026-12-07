import type {
  ActivityTriggerOrdersResult,
  ConditionalAmendRequest,
  ConditionalOrderView,
  PerpPanelPosition,
  PerpPositionsResult,
} from '@hoko/schemas';
import type { Query, QueryClient } from '@tanstack/react-query';
import { breakevenFloorOf, floorHeldAt } from './breakeven-floor-hint';

const TRIGGER_ORDERS_PREFIX = ['activity', 'trigger-orders'] as const;
const POSITIONS_KEY = ['perp-positions'] as const;

export type TpslLegCachePatch = {
  triggerPrice?: string;
  source?: 'last' | 'mark' | 'index';
  execution?: 'market' | 'limit';
  orderPrice?: string | null;
};

type CacheStamps = ReadonlyMap<string, number>;

function stampsOf(queryClient: QueryClient): CacheStamps {
  const stamps = new Map<string, number>();
  for (const key of [POSITIONS_KEY, TRIGGER_ORDERS_PREFIX]) {
    for (const q of queryClient.getQueryCache().findAll({ queryKey: key })) {
      stamps.set(q.queryHash, q.state.dataUpdatedAt);
    }
  }
  return stamps;
}

function untouched(q: Query, stamps: CacheStamps): boolean {
  const before = stamps.get(q.queryHash);
  return before !== undefined && before === q.state.dataUpdatedAt;
}

async function cancelInFlight(queryClient: QueryClient): Promise<CacheStamps> {
  const stamps = stampsOf(queryClient);
  await Promise.all([
    queryClient.cancelQueries({ queryKey: POSITIONS_KEY }),
    queryClient.cancelQueries({ queryKey: TRIGGER_ORDERS_PREFIX }),
  ]);
  return stamps;
}

function patchPositions(
  queryClient: QueryClient,
  stamps: CacheStamps,
  fn: (p: PerpPanelPosition) => PerpPanelPosition,
): void {
  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: POSITIONS_KEY })) {
    if (!untouched(q, stamps)) continue;
    queryClient.setQueryData<PerpPositionsResult>(q.queryKey, (old) =>
      old ? { ...old, positions: old.positions.map(fn) } : old,
    );
  }
}

function patchTriggerOrders(
  queryClient: QueryClient,
  stamps: CacheStamps,
  fn: (d: ActivityTriggerOrdersResult) => ActivityTriggerOrdersResult,
): void {
  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: TRIGGER_ORDERS_PREFIX })) {
    if (!untouched(q, stamps)) continue;
    queryClient.setQueryData<ActivityTriggerOrdersResult>(q.queryKey, (old) =>
      old ? fn(old) : old,
    );
  }
}

export async function patchExchangeTpslCache(
  queryClient: QueryClient,
  args: {
    orderId: string;
    legs: Partial<Record<'takeProfit' | 'stopLoss', TpslLegCachePatch>>;
  },
): Promise<void> {
  const stamps = await cancelInFlight(queryClient);
  patchPositions(queryClient, stamps, (p) => {
    if (!p.tpsl) return p;
    let touched = false;
    const tpsl = p.tpsl.map((l) => {
      if (l.orderId !== args.orderId) return l;
      const n = args.legs[l.leg];
      if (!n) return l;
      touched = true;
      return {
        ...l,
        ...(n.triggerPrice !== undefined
          ? { triggerPrice: n.triggerPrice }
          : {}),
        ...(n.source !== undefined ? { source: n.source } : {}),
        ...(n.execution !== undefined ? { execution: n.execution } : {}),
        ...(n.orderPrice === null
          ? { orderPrice: undefined }
          : n.orderPrice !== undefined
            ? { orderPrice: n.orderPrice }
            : {}),
      };
    });
    return touched ? { ...p, tpsl } : p;
  });
}

export async function patchPlanOrderCache(
  queryClient: QueryClient,
  args: {
    planOrderId: string;
    triggerPrice?: string;
    triggerSource?: 'last' | 'mark' | 'index';
    execution?: 'market' | 'limit';
    price?: string | null;
    quantity?: string;
  },
): Promise<void> {
  const stamps = await cancelInFlight(queryClient);
  if (args.triggerPrice !== undefined) {
    const next = args.triggerPrice;
    patchPositions(queryClient, stamps, (p) =>
      p.planTpsl?.some((l) => l.planOrderId === args.planOrderId)
        ? {
            ...p,
            planTpsl: p.planTpsl.map((l) =>
              l.planOrderId === args.planOrderId
                ? { ...l, triggerPrice: next }
                : l,
            ),
          }
        : p,
    );
  }
  patchTriggerOrders(queryClient, stamps, (d) => ({
    ...d,
    exchangeSide: d.exchangeSide.map((o) =>
      o.planOrderId === args.planOrderId
        ? {
            ...o,
            ...(args.triggerPrice !== undefined
              ? { triggerPrice: args.triggerPrice }
              : {}),
            ...(args.triggerSource !== undefined
              ? { triggerSource: args.triggerSource }
              : {}),
            ...(args.execution !== undefined
              ? { execution: args.execution }
              : {}),
            ...(args.price === null
              ? { price: undefined }
              : args.price !== undefined
                ? { price: args.price }
                : {}),
            ...(args.quantity !== undefined ? { quantity: args.quantity } : {}),
          }
        : o,
    ),
  }));
}

export async function patchConditionalLegCache(
  queryClient: QueryClient,
  args: { conditionalOrderId: string; patch: ConditionalAmendRequest },
  revision: number,
): Promise<void> {
  const stamps = await cancelInFlight(queryClient);
  const { patch } = args;
  if (patch.triggerPrice !== undefined) {
    const next = patch.triggerPrice;
    patchPositions(queryClient, stamps, (p) =>
      p.platformTpsl?.some((l) => l.conditionalId === args.conditionalOrderId)
        ? {
            ...p,
            platformTpsl: p.platformTpsl.map((l) => {
              if (l.conditionalId !== args.conditionalOrderId) return l;
              const floor =
                !l.trailing && l.breakevenFloorPrice
                  ? {
                      price: l.breakevenFloorPrice,
                      favorableUp: p.side !== 'short',
                    }
                  : undefined;
              if (!floor) return { ...l, triggerPrice: next };
              const held = floorHeldAt(floor, next);
              const { effectiveTriggerPrice: _stale, ...rest } = l;
              return {
                ...rest,
                triggerPrice: next,
                ...(held ? { effectiveTriggerPrice: held } : {}),
              };
            }),
          }
        : p,
    );
  }
  patchTriggerOrders(queryClient, stamps, (d) => ({
    ...d,
    platformSide: d.platformSide.map((o) =>
      o.id === args.conditionalOrderId
        ? nextConditional(o, patch, revision)
        : o,
    ),
  }));
}

function mergeTrailing(
  cur: NonNullable<ConditionalOrderView['trailing']>,
  patch: NonNullable<ConditionalAmendRequest['trailing']>,
): NonNullable<ConditionalOrderView['trailing']> {
  const { hardStopPrice, ...rest } = patch;
  const merged = { ...cur, ...rest };
  if (hardStopPrice === null) {
    const { hardStopPrice: _drop, ...without } = merged;
    return without;
  }
  return hardStopPrice !== undefined ? { ...merged, hardStopPrice } : merged;
}

function nextConditional(
  o: ConditionalOrderView,
  patch: ConditionalAmendRequest,
  revision: number,
): ConditionalOrderView {
  const trigger =
    o.trigger &&
    (patch.triggerPrice !== undefined ||
      patch.triggerSource !== undefined ||
      patch.direction !== undefined)
      ? {
          ...o.trigger,
          ...(patch.triggerPrice !== undefined
            ? { price: patch.triggerPrice }
            : {}),
          ...(patch.triggerSource !== undefined
            ? { source: patch.triggerSource }
            : {}),
          ...(patch.direction !== undefined
            ? { direction: patch.direction }
            : {}),
        }
      : o.trigger;
  const floor = breakevenFloorOf(o);
  const user = floor && trigger ? patch.triggerPrice : undefined;
  const held = user !== undefined ? floorHeldAt(floor, user) : undefined;
  const { effectiveTriggerPrice: _stale, ...withoutEffective } = o;
  return {
    ...(user !== undefined ? withoutEffective : o),
    ...(trigger
      ? {
          trigger:
            user !== undefined ? { ...trigger, price: held ?? user } : trigger,
        }
      : {}),
    ...(user !== undefined
      ? {
          userTriggerPrice: user,
          ...(held ? { effectiveTriggerPrice: held } : {}),
        }
      : {}),
    ...(patch.execution !== undefined ? { execution: patch.execution } : {}),
    ...(patch.ratioPct !== undefined ? { quantity: patch.ratioPct } : {}),
    ...(patch.triggerAt !== undefined ? { triggerAt: patch.triggerAt } : {}),
    ...(patch.trailing && o.trailing
      ? { trailing: mergeTrailing(o.trailing, patch.trailing) }
      : {}),
    revision,
    amendedAt: Date.now(),
  };
}
