import { schema } from '@hoko/db';
import type {
  PerpPositionMode,
  PrivateTradingClient,
} from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';
import { LIVE_LEG_STATUSES } from '@hoko/tpsl-domain';
import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';
import { db } from './db';
import { withTimeout } from './option-order';

const { conditionalOrders, perpPlanOrderRequests } = schema;

const READ_TIMEOUT_MS = 8_000;

export type ProtectionProbeClient = Pick<
  PrivateTradingClient,
  'getPositionTpsl' | 'getOpenConditionalOrders'
>;

export async function nativeProtectionLive(
  client: ProtectionProbeClient,
  accountId: string,
  symbol: string,
  positionSide: 'long' | 'short',
  closeSide: 'buy' | 'sell',
  opts: {
    ignoreClientOrderIds?: ReadonlySet<string>;
    ignoreOrderIds?: ReadonlySet<string>;
    allowOrderScoped?: boolean;
  } = {},
): Promise<boolean> {
  const ignoreIds = opts.ignoreOrderIds;
  if (client.getPositionTpsl) {
    const groups = await withTimeout(
      client.getPositionTpsl('perp'),
      READ_TIMEOUT_MS,
    );
    const hit = groups.some(
      (g) =>
        g.symbol === symbol &&
        (g.positionSide === undefined || g.positionSide === positionSide) &&
        g.legs.some(
          (l) =>
            !ignoreIds?.has(l.orderId) &&
            !(opts.allowOrderScoped && l.scope === 'order'),
        ),
    );
    if (hit) return true;
  }
  const live = await withTimeout(
    client.getOpenConditionalOrders('perp'),
    READ_TIMEOUT_MS,
  );
  const ignore = opts.ignoreClientOrderIds;
  const onSymbol = live.filter(
    (o) =>
      o.ref.symbol === symbol &&
      (o.status === 'active' || o.status === 'triggered') &&
      !(o.clientOrderId && ignore?.has(o.clientOrderId)) &&
      !ignoreIds?.has(o.conditionalOrderId),
  );
  if (onSymbol.length === 0) return false;
  const clientIds = onSymbol.map((o) => o.clientOrderId).filter(Boolean);
  const planIds = onSymbol.map((o) => o.conditionalOrderId).filter(Boolean);
  const keys = [
    ...(clientIds.length
      ? [inArray(perpPlanOrderRequests.clientOrderId, clientIds)]
      : []),
    ...(planIds.length
      ? [inArray(perpPlanOrderRequests.planOrderId, planIds)]
      : []),
  ];
  if (keys.length === 0) return false;
  const ours = await db.query.perpPlanOrderRequests.findMany({
    where: and(
      eq(perpPlanOrderRequests.exchangeAccountId, accountId),
      or(...keys),
    ),
    columns: { request: true, clientOrderId: true },
  });
  return ours.some((r) => {
    if (ignore?.has(r.clientOrderId)) return false;
    const req = r.request as { reduceOnly?: boolean; side?: string } | null;
    return req?.reduceOnly === true && req?.side === closeSide;
  });
}

export async function platformProtectionLive(
  accountId: string,
  symbol: string,
  positionSide: 'long' | 'short',
  opts: {
    ignoreConditionalIds?: ReadonlySet<string>;
  } = {},
): Promise<boolean> {
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.exchangeAccountId, accountId),
      eq(conditionalOrders.marketType, 'perp'),
      eq(conditionalOrders.symbol, symbol),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
      isNotNull(conditionalOrders.groupId),
    ),
    columns: { id: true, spec: true },
  });
  return rows.some((r) => {
    if (opts.ignoreConditionalIds?.has(r.id)) return false;
    const spec = r.spec as { positionSide?: 'long' | 'short' } | null;
    return (spec?.positionSide ?? 'long') === positionSide;
  });
}

export function platformCoexistsWithOrderScoped(
  exchange: ExchangeId,
  positionMode: PerpPositionMode | null | undefined,
): boolean {
  return (
    (positionMode === 'one_way' || positionMode === 'hedge') &&
    (exchange === 'okx' || exchange === 'bitget')
  );
}

export type OpeningCarrierConflict =
  | 'carrier_conflict_native'
  | 'carrier_conflict_platform'
  | 'carrier_check_unavailable';

export type NativeAttachVehicle =
  | 'order'
  | 'plan'
  | 'order_amend'
  | 'plan_amend';

const ORDER_SCOPED: Record<
  PerpPositionMode,
  Partial<Record<ExchangeId, ReadonlySet<NativeAttachVehicle>>>
> = {
  one_way: {
    okx: new Set(['order', 'order_amend', 'plan', 'plan_amend']),
    bitget: new Set(['order', 'order_amend']),
  },
  hedge: {
    okx: new Set(['order', 'order_amend', 'plan', 'plan_amend']),
    bitget: new Set(['order', 'order_amend']),
  },
};

export function nativeAttachIsOrderScoped(
  exchange: ExchangeId,
  vehicle: NativeAttachVehicle,
  positionMode: PerpPositionMode | null | undefined,
): boolean {
  if (!positionMode) return false;
  return ORDER_SCOPED[positionMode][exchange]?.has(vehicle) ?? false;
}

export async function openingCarrierConflict(args: {
  client: ProtectionProbeClient;
  accountId: string;
  exchange: ExchangeId;
  vehicle: NativeAttachVehicle;
  positionMode: PerpPositionMode | null | undefined;
  symbol: string;
  openSide: 'buy' | 'sell';
  carrier: 'native' | 'platform';
}): Promise<OpeningCarrierConflict | undefined> {
  const positionSide = args.openSide === 'buy' ? 'long' : 'short';
  const closeSide = args.openSide === 'buy' ? 'sell' : 'buy';
  if (args.carrier === 'platform') {
    try {
      if (
        await nativeProtectionLive(
          args.client,
          args.accountId,
          args.symbol,
          positionSide,
          closeSide,
          {
            allowOrderScoped: platformCoexistsWithOrderScoped(
              args.exchange,
              args.positionMode,
            ),
          },
        )
      ) {
        return 'carrier_conflict_native';
      }
    } catch (e) {
      console.warn(
        `[tpsl-carrier-gate] native check unavailable account=${args.accountId} symbol=${args.symbol}: ${e instanceof Error ? e.message : e}`,
      );
      return 'carrier_check_unavailable';
    }
    return undefined;
  }
  if (
    nativeAttachIsOrderScoped(args.exchange, args.vehicle, args.positionMode)
  ) {
    return undefined;
  }
  if (await platformProtectionLive(args.accountId, args.symbol, positionSide)) {
    return 'carrier_conflict_platform';
  }
  return undefined;
}
