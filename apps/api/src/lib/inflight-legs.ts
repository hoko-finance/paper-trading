import { schema } from '@hoko/db';
import type {
  ConditionalSpec,
  PerpPlanOrder,
  PerpTpslLeg,
} from '@hoko/schemas';
import { isBreakevenBackstop, tpslAnchorPrice } from '@hoko/schemas';
import { LIVE_LEG_STATUSES } from '@hoko/tpsl-domain';
import { and, eq, inArray, or } from 'drizzle-orm';
import { db } from './db';
import { platformTpslViewLegs } from './perp-tpsl';

const { conditionalOrders, orders, perpPlanOrderRequests } = schema;

interface PlanIntentLike {
  side: 'buy' | 'sell';
  triggerPrice: string;
  execution: 'market' | 'limit';
  price?: string;
}

export function planAnchor(intent: PlanIntentLike): number {
  return tpslAnchorPrice(
    intent.side,
    intent.execution === 'limit' && intent.price
      ? Number(intent.price)
      : undefined,
    Number(intent.triggerPrice),
  );
}

export async function pendingLegAnchor(row: {
  status: string;
  marketType: string;
  kind: string;
  sourceOrderId: string | null;
  planRequestId: string | null;
  spec: ConditionalSpec;
}): Promise<number | undefined> {
  if (row.marketType !== 'perp' || row.status !== 'pending') return undefined;
  if (row.kind !== 'tp' && row.kind !== 'sl') return undefined;
  if (row.sourceOrderId) {
    const o = await db.query.orders.findFirst({
      where: eq(orders.id, row.sourceOrderId),
      columns: { status: true, filledQuantity: true, price: true },
    });
    if (o?.status !== 'open' || Number(o.filledQuantity) > 0) {
      return undefined;
    }
    const px = Number(o.price);
    return px > 0 ? px : anchorOfSpec(row.spec);
  }
  if (row.planRequestId) {
    const l = await db.query.perpPlanOrderRequests.findFirst({
      where: eq(perpPlanOrderRequests.id, row.planRequestId),
      columns: { status: true, request: true },
    });
    if (!l || l.status === 'triggered') return undefined;
    const intent = l.request as PlanIntentLike | null;
    const a = intent ? planAnchor(intent) : 0;
    return a > 0 ? a : anchorOfSpec(row.spec);
  }
  return undefined;
}

function anchorOfSpec(spec: ConditionalSpec): number | undefined {
  const a = Number((spec as { anchorPremium?: string }).anchorPremium);
  return a > 0 ? a : undefined;
}

export function liveViewLegs(
  rows: readonly { id: string; spec: ConditionalSpec }[],
): PerpTpslLeg[] {
  return rows
    .filter((r) => !isBreakevenBackstop(r.spec))
    .flatMap((r) => {
      const [view] = platformTpslViewLegs([r.spec]);
      return view ? [{ ...view, registered: true, conditionalId: r.id }] : [];
    })
    .sort(
      (a, b) =>
        legRank(a.leg) - legRank(b.leg) ||
        (a.stageIndex ?? -1) - (b.stageIndex ?? -1) ||
        (a.conditionalId < b.conditionalId
          ? -1
          : a.conditionalId > b.conditionalId
            ? 1
            : 0),
    );
}

function legRank(leg: PerpTpslLeg['leg']): number {
  return leg === 'takeProfit' ? 0 : 1;
}

export async function livePlatformLegsByOrder(
  rows: readonly { id: string; marketType: string; raw: unknown }[],
): Promise<Map<string, PerpTpslLeg[]>> {
  const ids = rows
    .filter(
      (r) =>
        r.marketType === 'perp' &&
        (r.raw as { tpslCarrier?: string } | null)?.tpslCarrier === 'platform',
    )
    .map((r) => r.id);
  const out = new Map<string, PerpTpslLeg[]>();
  if (!ids.length) return out;
  const legs = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(conditionalOrders.sourceOrderId, ids),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
    ),
    columns: { id: true, sourceOrderId: true, spec: true },
  });
  for (const id of ids) {
    out.set(id, liveViewLegs(legs.filter((l) => l.sourceOrderId === id)));
  }
  return out;
}

export async function overlayPlanPlatformLegs<
  R extends {
    exchangeAccountId: string;
    planOrderId: string;
    clientOrderId: string | null;
    data: PerpPlanOrder;
  },
>(rows: readonly R[]): Promise<R[]> {
  const candidates = rows.filter(
    (r) => (r.data.tpsl?.carrier ?? 'platform') === 'platform',
  );
  if (!candidates.length) return [...rows];
  const ledgers = await db.query.perpPlanOrderRequests.findMany({
    where: and(
      inArray(perpPlanOrderRequests.exchangeAccountId, [
        ...new Set(candidates.map((r) => r.exchangeAccountId)),
      ]),
      or(
        inArray(
          perpPlanOrderRequests.planOrderId,
          candidates.map((r) => r.planOrderId),
        ),
        inArray(
          perpPlanOrderRequests.clientOrderId,
          candidates.flatMap((r) => (r.clientOrderId ? [r.clientOrderId] : [])),
        ),
      ),
    ),
    columns: {
      id: true,
      exchangeAccountId: true,
      planOrderId: true,
      clientOrderId: true,
    },
  });
  if (!ledgers.length) return [...rows];
  const legs = await db.query.conditionalOrders.findMany({
    where: and(
      inArray(
        conditionalOrders.planRequestId,
        ledgers.map((l) => l.id),
      ),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      inArray(conditionalOrders.status, LIVE_LEG_STATUSES),
    ),
    columns: { id: true, planRequestId: true, spec: true },
  });
  return rows.map((r) => {
    if ((r.data.tpsl?.carrier ?? 'platform') !== 'platform') return r;
    const ledger = ledgers.find(
      (l) =>
        l.exchangeAccountId === r.exchangeAccountId &&
        (l.planOrderId === r.planOrderId ||
          l.clientOrderId === r.clientOrderId),
    );
    if (!ledger) return r;
    const live = liveViewLegs(
      legs.filter((l) => l.planRequestId === ledger.id),
    );
    if (!live.length && !r.data.tpsl) return r;
    const { tpsl: prior, ...data } = r.data;
    return {
      ...r,
      data: live.length
        ? {
            ...data,
            tpsl: {
              ...(prior?.templateId ? { templateId: prior.templateId } : {}),
              ...(prior?.templateVersion !== undefined
                ? { templateVersion: prior.templateVersion }
                : {}),
              carrier: 'platform' as const,
              attached: live,
            },
          }
        : data,
    };
  });
}
