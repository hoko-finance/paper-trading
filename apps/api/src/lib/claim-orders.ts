import { schema } from '@hoko/db';
import {
  getAdapter,
  type PerpPositionMode,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import {
  claimedChildPositionSlot,
  claimedChildPositionThread,
  type PositionSlot,
  type PositionThread,
} from '@hoko/notifications';
import type {
  ExecKind,
  MarketType,
  Order,
  PerpTpslLeg,
  PositionTpslLeg,
} from '@hoko/schemas';
import {
  type ClaimCandidate,
  claimChildOrders,
  contributesToPositionSql,
} from '@hoko/tpsl-domain';
import {
  and,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { db } from './db';
import { planOrderHistoryPasses } from './history-window';
import { notifyExchangeTriggerExecuted } from './notify-events';
import { withTimeout } from './option-order';
import { readFrozenTpslLegs } from './perp-order';
import { type PerpPlanIntent, sameDecimal } from './perp-plan';

const {
  exchangeAccounts,
  fills,
  orders,
  perpPlanOrderRequests,
  perpPositions,
  perpTpslAmendments,
  perpTpslLegSightings,
  positionLotCloses,
  positionLots,
} = schema;

const READ_TIMEOUT_MS = 8_000;

const DEEP_READ_TIMEOUT_MS = 30_000;

const CLAIM_LIMIT = 200;

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

type AccountRow = typeof exchangeAccounts.$inferSelect;

async function advanceCursor(
  accountId: string,
  marketType: 'perp' | 'option',
  at: Date,
): Promise<void> {
  await db
    .update(exchangeAccounts)
    .set(
      marketType === 'perp'
        ? { perpsOrdersCursorAt: at }
        : { optionsOrdersCursorAt: at },
    )
    .where(eq(exchangeAccounts.id, accountId));
}

function cursorValue(
  account: AccountRow,
  marketType: 'perp' | 'option',
): number | undefined {
  const at =
    marketType === 'perp'
      ? account.perpsOrdersCursorAt
      : account.optionsOrdersCursorAt;
  return at?.getTime();
}

export function claimKeysOf(o: Order): string[] {
  return [o.algoClientOrderId, o.clientOrderId].filter((v): v is string => !!v);
}

export interface ClaimOpts {
  livePlanOrderIds?: ReadonlySet<string>;
  spentPlanOrderIds?: ReadonlySet<string>;
  perpPositionMode?: { mode: PerpPositionMode; since: Date };
}

export async function refreshPerpPositionMode(
  account: AccountRow,
  client: PrivateTradingClient,
): Promise<{ mode: PerpPositionMode; since: Date } | undefined> {
  if (!client.getPerpPositionMode) return undefined;
  try {
    const mode = await withTimeout(
      client.getPerpPositionMode(),
      READ_TIMEOUT_MS,
    );
    if (!mode) return undefined;
    if (account.perpPositionMode === mode && account.perpPositionModeSince) {
      return { mode, since: account.perpPositionModeSince };
    }
    const [changed] = await db
      .update(exchangeAccounts)
      .set({ perpPositionMode: mode, perpPositionModeSince: new Date() })
      .where(
        and(
          eq(exchangeAccounts.id, account.id),
          or(
            isNull(exchangeAccounts.perpPositionMode),
            ne(exchangeAccounts.perpPositionMode, mode),
            isNull(exchangeAccounts.perpPositionModeSince),
          ),
        ),
      )
      .returning({ since: exchangeAccounts.perpPositionModeSince });
    if (changed?.since) return { mode, since: changed.since };
    const row = await db.query.exchangeAccounts.findFirst({
      where: eq(exchangeAccounts.id, account.id),
      columns: { perpPositionMode: true, perpPositionModeSince: true },
    });
    return row?.perpPositionMode === mode && row.perpPositionModeSince
      ? { mode, since: row.perpPositionModeSince }
      : undefined;
  } catch (e) {
    console.warn(
      `[claim-orders] position mode unavailable account=${account.id}: ${errMsg(e)}`,
    );
    return undefined;
  }
}

const ATTACHED_PARENT_MAX_AGE_MS = 30 * 86_400_000;

const ATTACHED_PRICE_TOLERANCE = 0.005;
const ATTACHED_PRICE_TOLERANCE_UNKNOWN_KIND = ATTACHED_PRICE_TOLERANCE / 2;

const AMEND_CLOCK_SLACK_MS = 5_000;

const NOTIFY_MAX_AGE_MS = 2 * 3_600_000;

const NEAREST_PARENT_MARGIN = 2;

function mayBeTriggerChild(o: Order): boolean {
  return o.kind === undefined || o.kind === 'trigger';
}

function symbolsForAttachedClaim(list: Order[]): string[] {
  return [
    ...new Set(
      list
        .filter(
          (o) =>
            mayBeTriggerChild(o) &&
            o.reduceOnly &&
            Number(o.filledQuantity) > 0,
        )
        .map((o) => o.ref.symbol),
    ),
  ];
}

function nativeDeclaredLegs(raw: unknown): PerpTpslLeg[] {
  return (readFrozenTpslLegs(raw) ?? []).filter(
    (l) => l.carrier !== 'platform',
  );
}

interface ClaimOutcome {
  claimed: number;
  repaired: number;
  scanned: number;
}

const EMPTY: ClaimOutcome = { claimed: 0, repaired: 0, scanned: 0 };

export interface ExchangeClaimOutcome extends ClaimOutcome {
  history: readonly Order[];
}

const NO_HISTORY: ExchangeClaimOutcome = { ...EMPTY, history: [] };

export async function claimExchangeOrders(
  account: AccountRow,
  client: PrivateTradingClient,
  marketType: 'perp' | 'option',
  opts: ClaimOpts = {},
): Promise<ExchangeClaimOutcome> {
  const caps = getAdapter(account.exchange).capabilities;
  if (!caps.history?.orderHistory || !client.getOrderHistory) return NO_HISTORY;

  const now = Date.now();
  const passes = planOrderHistoryPasses({
    exchange: account.exchange,
    now,
    cursorAt: cursorValue(account, marketType),
  });
  if (passes.length === 0) return NO_HISTORY;

  const merged = new Map<string, Order>();
  let okPasses = 0;
  for (const pass of passes) {
    try {
      const rows = await withTimeout(
        client.getOrderHistory({
          since: pass.since,
          type: marketType,
          deep: pass.deep,
        }),
        pass.deep ? DEEP_READ_TIMEOUT_MS : READ_TIMEOUT_MS,
      );
      okPasses += 1;
      for (const o of rows) merged.set(o.orderId, o);
    } catch (e) {
      console.warn(
        `[claim-orders] history unavailable account=${account.id} market=${marketType} deep=${pass.deep}: ${errMsg(e)}`,
      );
    }
  }
  if (okPasses === 0) return NO_HISTORY;
  const list = [...merged.values()];

  const perpPositionMode =
    marketType === 'perp'
      ? await refreshPerpPositionMode(account, client)
      : undefined;
  const outcome = await claimFromHistory(account, marketType, list, {
    ...opts,
    ...(perpPositionMode ? { perpPositionMode } : {}),
  });

  if (okPasses === passes.length) {
    await advanceCursor(account.id, marketType, new Date(now));
  } else {
    console.warn(
      `[claim-orders] cursor held account=${account.id} market=${marketType}: ${okPasses}/${passes.length} passes ok`,
    );
  }
  return { ...outcome, history: list };
}

export async function claimFromHistory(
  account: AccountRow,
  marketType: 'perp' | 'option',
  list: Order[],
  opts: ClaimOpts = {},
): Promise<ClaimOutcome> {
  if (list.length === 0) return EMPTY;

  const exIds = [...new Set(list.map((o) => o.orderId).filter(Boolean))];
  const clIds = [...new Set(list.flatMap((o) => claimKeysOf(o)))];
  const conds: SQL[] = [];
  if (exIds.length) conds.push(inArray(orders.exchangeOrderId, exIds));
  if (clIds.length) conds.push(inArray(orders.clientOrderId, clIds));
  if (conds.length === 0) return EMPTY;

  const known = await db.query.orders.findMany({
    where: and(
      eq(orders.exchangeAccountId, account.id),
      conds.length === 1 ? (conds[0] as SQL) : or(...conds),
    ),
    columns: {
      id: true,
      exchangeOrderId: true,
      clientOrderId: true,
      marketType: true,
      simulated: true,
      templateId: true,
      templateVersion: true,
      marginMode: true,
      raw: true,
    },
  });
  const localByExId = new Map(
    known.flatMap((o) => (o.exchangeOrderId ? [[o.exchangeOrderId, o]] : [])),
  );
  const localByClId = new Map(known.map((o) => [o.clientOrderId, o]));

  const ledger = await db.query.perpPlanOrderRequests.findMany({
    where: and(
      eq(perpPlanOrderRequests.exchangeAccountId, account.id),
      inArray(perpPlanOrderRequests.status, ['placed', 'ack_unknown']),
    ),
    columns: {
      id: true,
      clientOrderId: true,
      symbol: true,
      status: true,
      planOrderId: true,
      request: true,
      createdAt: true,
    },
  });
  const planByClId = new Map(ledger.map((r) => [r.clientOrderId, r]));
  const usedPlanIds = new Set<string>();

  const attachedSymbols = symbolsForAttachedClaim(list);
  const liveLegsByPosition = new Map<string, PositionTpslLeg[]>();
  if (attachedSymbols.length && marketType === 'perp') {
    const rows = await db.query.perpPositions.findMany({
      where: and(
        eq(perpPositions.exchangeAccountId, account.id),
        inArray(perpPositions.symbol, attachedSymbols),
      ),
      columns: { symbol: true, side: true, tpsl: true },
    });
    for (const r of rows) {
      const key = `${r.symbol}|${r.side}`;
      const all = liveLegsByPosition.get(key) ?? [];
      all.push(...(r.tpsl ?? []));
      liveLegsByPosition.set(key, all);
    }
  }
  const mirroredSymbols = [
    ...new Set(
      [...liveLegsByPosition.entries()]
        .filter(([, legs]) => legs.length > 0)
        .map(([key]) => key.slice(0, key.lastIndexOf('|'))),
    ),
  ];
  const amendedLegs = attachedSymbols.length
    ? await db
        .select({
          symbol: perpTpslAmendments.symbol,
          leg: perpTpslAmendments.leg,
          target: perpTpslAmendments.target,
          positionSide: perpTpslAmendments.positionSide,
          localOrderId: perpTpslAmendments.localOrderId,
          after: perpTpslAmendments.after,
          createdAt: perpTpslAmendments.createdAt,
        })
        .from(perpTpslAmendments)
        .where(
          and(
            eq(perpTpslAmendments.exchangeAccountId, account.id),
            inArray(perpTpslAmendments.symbol, attachedSymbols),
            isNotNull(perpTpslAmendments.after),
            gte(
              perpTpslAmendments.createdAt,
              new Date(Date.now() - ATTACHED_PARENT_MAX_AGE_MS),
            ),
          ),
        )
    : [];
  const amendedSymbols = [...new Set(amendedLegs.map((a) => a.symbol))];
  const sightedLegs =
    attachedSymbols.length && marketType === 'perp'
      ? await db
          .select({
            symbol: perpTpslLegSightings.symbol,
            positionSide: perpTpslLegSightings.positionSide,
            leg: perpTpslLegSightings.leg,
            triggerPrice: perpTpslLegSightings.triggerPrice,
            orderPrice: perpTpslLegSightings.orderPrice,
            firstSeenAt: perpTpslLegSightings.firstSeenAt,
            lastSeenAt: perpTpslLegSightings.lastSeenAt,
          })
          .from(perpTpslLegSightings)
          .where(
            and(
              eq(perpTpslLegSightings.exchangeAccountId, account.id),
              inArray(perpTpslLegSightings.symbol, attachedSymbols),
              gte(
                perpTpslLegSightings.lastSeenAt,
                new Date(Date.now() - ATTACHED_PARENT_MAX_AGE_MS),
              ),
            ),
          )
      : [];
  const sightedSymbols = [...new Set(sightedLegs.map((l) => l.symbol))];
  const legSourceSymbols = [
    ...new Set([...mirroredSymbols, ...amendedSymbols, ...sightedSymbols]),
  ];
  const attachedParents = attachedSymbols.length
    ? await db.query.orders.findMany({
        where: and(
          eq(orders.exchangeAccountId, account.id),
          eq(orders.marketType, marketType),
          ne(orders.origin, 'exchange'),
          contributesToPositionSql(),
          eq(orders.reduceOnly, false),
          inArray(orders.symbol, attachedSymbols),
          gte(
            orders.createdAt,
            new Date(Date.now() - ATTACHED_PARENT_MAX_AGE_MS),
          ),
          legSourceSymbols.length
            ? or(
                isNotNull(sql`${orders.raw} -> 'tpsl'`),
                inArray(orders.symbol, legSourceSymbols),
              )
            : isNotNull(sql`${orders.raw} -> 'tpsl'`),
        ),
        columns: {
          id: true,
          side: true,
          symbol: true,
          simulated: true,
          templateId: true,
          templateVersion: true,
          marginMode: true,
          createdAt: true,
          exchangeCreatedAt: true,
          filledQuantity: true,
          raw: true,
        },
      })
    : [];
  const usedParentIds = new Set<string>(
    attachedParents.length
      ? (
          await db.query.orders.findMany({
            where: and(
              eq(orders.exchangeAccountId, account.id),
              eq(orders.origin, 'exchange'),
              inArray(
                orders.parentOrderId,
                attachedParents.map((p) => p.id),
              ),
            ),
            columns: { parentOrderId: true },
          })
        ).flatMap((r) => (r.parentOrderId ? [r.parentOrderId] : []))
      : [],
  );

  const lotsClosedAt = new Map<string, number>();
  const lotSpansByPosition = new Map<
    string,
    { openedAt: number; closedAt: number | undefined }[]
  >();
  if (attachedParents.length) {
    const lots = await db
      .select({
        orderId: positionLots.orderId,
        remainingQty: positionLots.remainingQty,
        closedAt: positionLots.closedAt,
      })
      .from(positionLots)
      .where(
        and(
          eq(positionLots.exchangeAccountId, account.id),
          inArray(
            positionLots.orderId,
            attachedParents.map((p) => p.id),
          ),
        ),
      );
    const stillOpen = new Set<string>();
    for (const l of lots) {
      if (!l.orderId) continue;
      if (Number(l.remainingQty) > 0 || !l.closedAt) {
        stillOpen.add(l.orderId);
        continue;
      }
      const at = l.closedAt.getTime();
      lotsClosedAt.set(
        l.orderId,
        Math.max(lotsClosedAt.get(l.orderId) ?? 0, at),
      );
    }
    for (const id of stillOpen) lotsClosedAt.delete(id);

    const parentById = new Map(attachedParents.map((p) => [p.id, p]));
    const closes = [...lotsClosedAt.values()];
    if (closes.length) {
      const minC = Math.min(...closes);
      const maxT = Math.max(...list.map((o) => o.createdTs));
      const overlapping = await db
        .select({
          symbol: positionLots.symbol,
          side: positionLots.side,
          openedAt: positionLots.openedAt,
          closedAt: positionLots.closedAt,
        })
        .from(positionLots)
        .where(
          and(
            eq(positionLots.exchangeAccountId, account.id),
            inArray(positionLots.symbol, [
              ...new Set(
                [...lotsClosedAt.keys()].flatMap((id) => {
                  const p = parentById.get(id);
                  return p ? [p.symbol] : [];
                }),
              ),
            ]),
            lte(positionLots.openedAt, new Date(maxT)),
            or(
              isNull(positionLots.closedAt),
              gt(positionLots.closedAt, new Date(minC)),
            ),
          ),
        )
        .orderBy(positionLots.openedAt);
      for (const l of overlapping) {
        const key = `${l.symbol}|${l.side}`;
        const spans = lotSpansByPosition.get(key) ?? [];
        spans.push({
          openedAt: l.openedAt.getTime(),
          closedAt: l.closedAt?.getTime(),
        });
        lotSpansByPosition.set(key, spans);
      }
    }
  }

  const offsetOnlyParents = await offsetOnlyParentIds({
    account,
    marketType,
    positionMode: opts.perpPositionMode,
    parents: attachedParents,
  });

  const wentFlatWithin = (
    p: (typeof attachedParents)[number],
    from: number,
    to: number,
  ): boolean => {
    const spans =
      lotSpansByPosition.get(
        `${p.symbol}|${p.side === 'buy' ? 'long' : 'short'}`,
      ) ?? [];
    let covered = from;
    for (const s of spans) {
      if (covered >= to) return false;
      if (s.closedAt !== undefined && s.closedAt <= covered) continue;
      if (s.openedAt > covered) return true;
      covered = s.closedAt ?? Number.POSITIVE_INFINITY;
    }
    return covered < to;
  };

  const mirrorLegsOf = (
    p: (typeof attachedParents)[number],
  ): PositionTpslLeg[] =>
    liveLegsByPosition.get(
      `${p.symbol}|${p.side === 'buy' ? 'long' : 'short'}`,
    ) ?? [];

  const amendLegsOf = (
    p: (typeof attachedParents)[number],
    o: Order,
  ): (typeof amendedLegs)[number][] => {
    const openedAt = (p.exchangeCreatedAt ?? p.createdAt).getTime();
    const side = p.side === 'buy' ? 'long' : 'short';
    return amendedLegs.filter((a) => {
      if (a.symbol !== p.symbol) return false;
      const at = a.createdAt.getTime();
      if (at < openedAt || at > o.createdTs + AMEND_CLOCK_SLACK_MS) {
        return false;
      }
      return a.target === 'order_attached'
        ? a.localOrderId === p.id
        : a.positionSide === null || a.positionSide === side;
    });
  };

  const sightedLegsOf = (
    p: (typeof attachedParents)[number],
    o: Order,
  ): (typeof sightedLegs)[number][] => {
    const openedAt = (p.exchangeCreatedAt ?? p.createdAt).getTime();
    const side = p.side === 'buy' ? 'long' : 'short';
    return sightedLegs.filter(
      (l) =>
        l.symbol === p.symbol &&
        l.positionSide === side &&
        l.lastSeenAt.getTime() >= openedAt - AMEND_CLOCK_SLACK_MS &&
        l.firstSeenAt.getTime() <= o.createdTs + AMEND_CLOCK_SLACK_MS,
    );
  };

  const legKindsOf = (
    p: (typeof attachedParents)[number],
    o: Order,
  ): Set<PerpTpslLeg['leg']> =>
    new Set([
      ...nativeDeclaredLegs(p.raw).map((l) => l.leg),
      ...mirrorLegsOf(p).map((l) => l.leg),
      ...amendLegsOf(p, o).map((a) => a.leg),
      ...sightedLegsOf(p, o).map((l) => l.leg),
    ]);

  const matchAttachedParent = (
    o: Order,
  ): (typeof attachedParents)[number] | undefined => {
    if (!mayBeTriggerChild(o)) return undefined;
    if (!o.reduceOnly) return undefined;
    if (Number(o.filledQuantity) <= 0) return undefined;
    const fillPx = Number(o.avgFillPrice ?? o.price ?? Number.NaN);
    const triggerPricesOf = (p: (typeof attachedParents)[number]): number[] => {
      const wanted = (leg: PerpTpslLeg['leg']): boolean =>
        !o.triggerLeg ||
        leg === (o.triggerLeg === 'tp' ? 'takeProfit' : 'stopLoss');
      const out: number[] = [];
      const add = (
        leg: PerpTpslLeg['leg'],
        triggerPrice: string,
        orderPrice?: string | null,
      ) => {
        if (!wanted(leg)) return;
        out.push(Number(triggerPrice));
        if (orderPrice) out.push(Number(orderPrice));
      };
      for (const l of nativeDeclaredLegs(p.raw)) {
        add(l.leg, l.triggerPrice, l.orderPrice);
      }
      for (const l of mirrorLegsOf(p)) add(l.leg, l.triggerPrice, l.orderPrice);
      for (const a of amendLegsOf(p, o)) {
        if (a.after) add(a.leg, a.after.triggerPrice, a.after.orderPrice);
      }
      for (const l of sightedLegsOf(p, o)) {
        add(l.leg, l.triggerPrice, l.orderPrice);
      }
      return out.filter((v) => Number.isFinite(v) && v > 0);
    };
    const fingerprintOf = (
      p: (typeof attachedParents)[number],
    ): number | undefined => {
      let best: number | undefined;
      const tolerance =
        o.kind === undefined
          ? ATTACHED_PRICE_TOLERANCE_UNKNOWN_KIND
          : ATTACHED_PRICE_TOLERANCE;
      for (const px of triggerPricesOf(p)) {
        const d = Math.abs(fillPx - px);
        if (d > px * tolerance) continue;
        if (best === undefined || d < best) best = d;
      }
      return best;
    };
    const base = attachedParents.filter((p) => {
      if (usedParentIds.has(p.id)) return false;
      if (offsetOnlyParents.has(p.id)) return false;
      if (p.symbol !== o.ref.symbol) return false;
      if (p.side === o.side) return false;
      const closedAt = lotsClosedAt.get(p.id);
      if (
        closedAt !== undefined &&
        closedAt < o.createdTs &&
        wentFlatWithin(p, closedAt, o.createdTs)
      ) {
        return false;
      }
      const kinds = legKindsOf(p, o);
      if (!kinds.size) return false;
      if (o.triggerLeg) {
        if (!kinds.has(o.triggerLeg === 'tp' ? 'takeProfit' : 'stopLoss')) {
          return false;
        }
      }
      const openedAt = (p.exchangeCreatedAt ?? p.createdAt).getTime();
      if (o.createdTs < openedAt) return false;
      if (!Number.isFinite(fillPx)) return false;
      return fingerprintOf(p) !== undefined;
    });
    const sameQty = base.filter((p) =>
      sameDecimal(p.filledQuantity, o.filledQuantity),
    );
    const pool = sameQty.length > 0 ? sameQty : base;
    if (pool.length === 1) return pool[0];
    if (pool.length === 0) return undefined;
    const ranked = pool
      .map((p) => ({ p, d: fingerprintOf(p) ?? Number.POSITIVE_INFINITY }))
      .sort((a, b) => a.d - b.d);
    const best = ranked[0];
    const runnerUp = ranked[1];
    if (!best || !runnerUp) return best?.p;
    return best.d < runnerUp.d && best.d * NEAREST_PARENT_MARGIN <= runnerUp.d
      ? best.p
      : undefined;
  };

  const intentSignature = (o: Order): string =>
    `${o.ref.symbol}|${o.side}|${Number(o.quantity)}`;

  const intentChildCount = new Map<string, number>();
  for (const o of list) {
    if (!mayBeTriggerChild(o)) continue;
    if (localByExId.has(o.orderId)) continue;
    if (o.algoClientOrderId && localByClId.has(o.algoClientOrderId)) continue;
    if (claimKeysOf(o).some((k) => planByClId.has(k))) continue;
    const sig = intentSignature(o);
    intentChildCount.set(sig, (intentChildCount.get(sig) ?? 0) + 1);
  }
  const handedOut = new Map<string, number>();

  const matchPlanByIntent = (o: Order): (typeof ledger)[number] | undefined => {
    if (!mayBeTriggerChild(o)) return undefined;
    const live = opts.livePlanOrderIds;
    if (!live) return undefined;
    const hits = ledger.filter((r) => {
      if (usedPlanIds.has(r.id)) return false;
      if (r.status !== 'placed' || !r.planOrderId) return false;
      if (live.has(r.planOrderId)) return false;
      const intent = r.request as PerpPlanIntent | null;
      if (!intent) return false;
      return (
        intent.symbol === o.ref.symbol &&
        intent.side === o.side &&
        sameDecimal(intent.quantity, o.quantity) &&
        o.createdTs >= r.createdAt.getTime()
      );
    });
    const spent = opts.spentPlanOrderIds;
    if (spent) {
      const tight = hits.filter(
        (r) => r.planOrderId && spent.has(r.planOrderId),
      );
      if (tight.length === 1) return tight[0];
      const sig = intentSignature(o);
      const paired = tight.length + (handedOut.get(sig) ?? 0);
      if (tight.length > 1 && intentChildCount.get(sig) === paired) {
        const pick = [...tight].sort(
          (a, b) =>
            a.createdAt.getTime() - b.createdAt.getTime() ||
            (a.id < b.id ? -1 : 1),
        )[0];
        if (pick) {
          handedOut.set(sig, (handedOut.get(sig) ?? 0) + 1);
          return pick;
        }
      }
    }
    return hits.length === 1 ? hits[0] : undefined;
  };

  const strategyOf = (
    owner:
      | NonNullable<ClaimCandidate['parent']>
      | (typeof attachedParents)[number],
    attachedParent: (typeof attachedParents)[number] | undefined,
  ): NonNullable<ClaimCandidate['parent']> =>
    attachedParent && nativeDeclaredLegs(attachedParent.raw).length === 0
      ? { ...owner, templateId: null, templateVersion: null }
      : owner;

  const candidates: ClaimCandidate[] = [];
  const legByExId = new Map<string, 'tp' | 'sl'>();
  const slotByExId = new Map<string, PositionSlot>();
  for (const o of list) {
    if (candidates.length >= CLAIM_LIMIT) break;
    if (localByExId.has(o.orderId)) continue;
    const keys = claimKeysOf(o);
    const parent = o.algoClientOrderId
      ? localByClId.get(o.algoClientOrderId)
      : undefined;
    const planRow =
      keys.map((k) => planByClId.get(k)).find(Boolean) ?? matchPlanByIntent(o);
    const attachedParent =
      parent || planRow ? undefined : matchAttachedParent(o);
    if (!parent && !planRow && !attachedParent) continue;
    if (localByClId.has(o.clientOrderId)) continue;
    if (planRow) usedPlanIds.add(planRow.id);
    if (attachedParent) usedParentIds.add(attachedParent.id);

    const owner = parent ?? attachedParent;
    const leg =
      inferClaimedLeg(
        o,
        owner?.raw,
        attachedParent ? mirrorLegsOf(attachedParent) : [],
      ) ?? planIntentLeg(o, planRow?.request);
    if (leg) legByExId.set(o.orderId, leg);
    if (!owner) {
      const slot = claimedChildPositionSlot(account.id, o, planRow?.request);
      if (slot) slotByExId.set(o.orderId, slot);
    }
    candidates.push({
      order: o,
      parent: owner ? strategyOf(owner, attachedParent) : null,
      planRequestId: planRow?.id ?? null,
    });
  }

  const kindByLocalId = new Map<string, ExecKind>();
  for (const o of list) {
    if (!o.kind) continue;
    const local =
      localByExId.get(o.orderId) ?? localByClId.get(o.clientOrderId);
    if (local) kindByLocalId.set(local.id, o.kind);
  }
  for (const [localId, kind] of kindByLocalId) {
    await db
      .update(orders)
      .set({ execKind: kind })
      .where(and(eq(orders.id, localId), isNull(orders.execKind)));
    await db
      .update(fills)
      .set({ execKind: kind })
      .where(and(eq(fills.orderId, localId), isNull(fills.execKind)));
  }

  const { claimed, claimedRows } = await claimChildOrders(
    db,
    {
      id: account.id,
      userId: account.userId,
      exchange: account.exchange,
      simulated: account.simulated,
    },
    candidates,
  );

  await notifyClaimed(account, candidates, claimedRows, legByExId, slotByExId);

  const repaired = await repairFillAttribution(account, marketType);
  return { claimed, repaired, scanned: list.length };
}

async function notifyClaimed(
  account: AccountRow,
  candidates: ClaimCandidate[],
  claimedRows: { id: string; exchangeOrderId: string | null }[],
  legByExId: ReadonlyMap<string, 'tp' | 'sl'>,
  slotByExId: ReadonlyMap<string, PositionSlot> = new Map(),
): Promise<void> {
  if (claimedRows.length === 0) return;
  const byExId = new Map(candidates.map((c) => [c.order.orderId, c] as const));
  for (const row of claimedRows) {
    const candidate = row.exchangeOrderId
      ? byExId.get(row.exchangeOrderId)
      : undefined;
    if (!candidate) continue;
    const o = candidate.order;
    const recent =
      Date.now() - (o.updatedTs ?? o.createdTs) <= NOTIFY_MAX_AGE_MS;
    if (!recent && (candidate.parent || o.reduceOnly)) continue;
    try {
      const positionThread = candidate.parent
        ? undefined
        : await claimedChildPositionThread(db, {
            slot: slotByExId.get(o.orderId),
            reduceOnly: o.reduceOnly,
            filledQuantity: o.filledQuantity,
            claimedOrderId: row.id,
            filledAt: o.updatedTs,
            placedAt: o.createdTs,
          }).catch((e): PositionThread => {
            console.warn(
              `[claim-orders] position round failed order=${row.id}, notifying ungrouped: ${errMsg(e)}`,
            );
            return { send: true, threadKey: undefined };
          });
      if (!recent) continue;
      await notifyExchangeTriggerExecuted({
        userId: account.userId,
        exchangeAccountId: account.id,
        exchange: account.exchange,
        simulated: candidate.parent?.simulated ?? account.simulated,
        marketType: o.ref.marketType,
        symbol: o.ref.symbol,
        exchangeOrderId: o.orderId,
        ...(legByExId.get(o.orderId)
          ? { leg: legByExId.get(o.orderId) as 'tp' | 'sl' }
          : {}),
        reduceOnly: o.reduceOnly,
        side: o.side,
        filledQuantity: o.filledQuantity,
        ...(o.avgFillPrice ? { avgFillPrice: o.avgFillPrice } : {}),
        status: o.status,
        filledAt: o.updatedTs,
        ...(candidate.parent ? { parentOrderId: candidate.parent.id } : {}),
        positionThread,
      });
    } catch (e) {
      console.warn(
        `[claim-orders] notify failed order=${row.id} ex=${row.exchangeOrderId ?? '-'}: ${errMsg(e)}`,
      );
    }
  }
}

export function inferClaimedLeg(
  o: Order,
  parentRaw: unknown,
  mirrorLegs: readonly { leg: PerpTpslLeg['leg']; triggerPrice: string }[] = [],
): 'tp' | 'sl' | undefined {
  if (o.triggerLeg) return o.triggerLeg;
  const legs = [...nativeDeclaredLegs(parentRaw), ...mirrorLegs];
  if (legs.length === 0) return undefined;
  if (legs.length === 1) return legs[0]?.leg === 'takeProfit' ? 'tp' : 'sl';
  const px = Number(o.avgFillPrice ?? o.price ?? Number.NaN);
  if (!Number.isFinite(px) || px <= 0) return undefined;
  let best: { leg: 'tp' | 'sl'; d: number } | undefined;
  let tie = false;
  for (const l of legs) {
    const d = Math.abs(Number(l.triggerPrice) - px);
    if (!Number.isFinite(d)) continue;
    if (!best || d < best.d) {
      best = { leg: l.leg === 'takeProfit' ? 'tp' : 'sl', d };
      tie = false;
    } else if (d === best.d) {
      tie = true;
    }
  }
  return tie ? undefined : best?.leg;
}

export function planIntentLeg(
  o: Pick<Order, 'side' | 'reduceOnly'>,
  request: unknown,
): 'tp' | 'sl' | undefined {
  if (!o.reduceOnly || !request || typeof request !== 'object') {
    return undefined;
  }
  const direction = (request as { triggerDirection?: unknown })
    .triggerDirection;
  if (direction !== 'risesTo' && direction !== 'fallsTo') return undefined;
  const closesLong = o.side === 'sell';
  return (direction === 'risesTo') === closesLong ? 'tp' : 'sl';
}

async function repairFillAttribution(
  account: AccountRow,
  marketType: MarketType,
): Promise<number> {
  const repaired = await db
    .update(fills)
    .set({
      orderId: sql`${orders.id}`,
      source: 'hoko',
      execKind: sql`coalesce(${fills.execKind}, ${orders.execKind})`,
      reduceOnly: sql`coalesce(${fills.reduceOnly}, ${orders.reduceOnly})`,
      marginMode: sql`coalesce(${fills.marginMode}, ${orders.marginMode})`,
    })
    .from(orders)
    .where(
      and(
        eq(fills.exchangeAccountId, account.id),
        eq(fills.marketType, marketType),
        eq(fills.source, 'external'),
        isNull(fills.orderId),
        eq(orders.exchangeAccountId, account.id),
        eq(orders.origin, 'exchange'),
        eq(sql`${fills.exchangeOrderId}`, orders.exchangeOrderId),
      ),
    )
    .returning({ id: fills.id });
  return repaired.length;
}

export async function offsetOnlyParentIds(args: {
  account: { id: string };
  marketType: MarketType;
  positionMode: { mode: PerpPositionMode; since: Date } | undefined;
  parents: readonly {
    id: string;
    createdAt: Date;
    filledQuantity: string;
    marginMode: 'cross' | 'isolated' | null;
  }[];
}): Promise<Set<string>> {
  const out = new Set<string>();
  const positionMode = args.positionMode;
  const judged =
    args.marketType === 'perp' && positionMode?.mode === 'one_way'
      ? args.parents.filter(
          (p) =>
            p.marginMode !== null &&
            p.createdAt.getTime() >= positionMode.since.getTime(),
        )
      : [];
  if (!judged.length) return out;
  const parentFills = await db
    .select({ id: fills.id, orderId: fills.orderId })
    .from(fills)
    .where(
      and(
        eq(fills.exchangeAccountId, args.account.id),
        inArray(
          fills.orderId,
          judged.map((p) => p.id),
        ),
      ),
    );
  const fillIds = parentFills.map((f) => f.id);
  if (!fillIds.length) return out;
  const lotOrders = alias(orders, 'lot_order');
  const closedRows = await db
    .select({
      fillId: positionLotCloses.closeFillId,
      qty: positionLotCloses.qty,
      lotMarginMode: positionLots.marginMode,
      lotOrderMarginMode: lotOrders.marginMode,
    })
    .from(positionLotCloses)
    .innerJoin(positionLots, eq(positionLots.id, positionLotCloses.lotId))
    .leftJoin(lotOrders, eq(lotOrders.id, positionLots.orderId))
    .where(
      and(
        eq(positionLotCloses.exchangeAccountId, args.account.id),
        inArray(positionLotCloses.closeFillId, fillIds),
      ),
    );
  const orderOfFill = new Map(parentFills.map((f) => [f.id, f.orderId]));
  const modeOf = new Map(judged.map((p) => [p.id, p.marginMode]));
  const closedQtyBy = new Map<string, number>();
  for (const c of closedRows) {
    const orderId = c.fillId ? orderOfFill.get(c.fillId) : undefined;
    if (!orderId) continue;
    const lotMode = c.lotOrderMarginMode ?? c.lotMarginMode;
    if (!lotMode || lotMode !== modeOf.get(orderId)) continue;
    closedQtyBy.set(orderId, (closedQtyBy.get(orderId) ?? 0) + Number(c.qty));
  }
  for (const p of judged) {
    const filled = Number(p.filledQuantity);
    const closed = closedQtyBy.get(p.id) ?? 0;
    if (filled > 0 && closed >= filled * (1 - 1e-9)) out.add(p.id);
  }
  return out;
}
