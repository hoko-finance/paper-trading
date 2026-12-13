import { createHash, randomUUID } from 'node:crypto';
import type { Db, Tx } from '@hoko/db';
import { schema } from '@hoko/db';
import {
  generateClientOrderId,
  NormalizedError,
} from '@hoko/exchange-adapters';
import {
  type ConditionalOrderView,
  type ConditionalSpec,
  type ConditionalState,
  type ConditionalTrigger,
  type EntryOrderSnapshot,
  type EntryTriggerSource,
  type ExchangeId,
  effectiveTtlMinutes,
  formatDecimal,
  type InstrumentRef,
  isBreakevenBackstop,
  isPremiumAxisSource,
  legActivationPrice,
  legBreakevenFloor,
  legEffectiveTriggerPrice,
  type MarketType,
  type NoviceOrderTpslDeferred,
  type OptionRefSource,
  type OptionUnderlying,
  optionPerpRefSymbol,
  optionRuleListVerdict,
  optionStrategyHasAbsolutePrice,
  optionStrategyLegSources,
  optionStrategyOfTemplateRow,
  type PerpTpslRule,
  type ProOrderRequest,
  type ProOrderScheduledResult,
  planStoredOptionStrategy,
  type StoredOptionStrategyRead,
  type Ticker,
  type TpslRule,
  type TpslSkippedStage,
  withBreakevenBackstop,
} from '@hoko/schemas';
import {
  AMENDABLE_STATUSES,
  closedSoFarForLegs,
  trailingHardStopCrossed,
} from '@hoko/tpsl-domain';
import { and, eq, gte, inArray, isNull, lt, or, sql } from 'drizzle-orm';
import { db } from './db';
import { type TimeRange, timeRange } from './keyset';
import { cached, getPublicClient, marketEnvTag } from './market';
import {
  backstopUseful,
  ladderRungsByGroup,
  tpFilledRows,
} from './perp-backstop';

const { conditionalOrders, exchangeAccounts, orders, perpPlanOrderRequests } =
  schema;

type AccountRow = typeof exchangeAccounts.$inferSelect;

type Fail = {
  ok: false;
  status: 409 | 422 | 500 | 501 | 502;
  error: string;
};
const fail = (status: Fail['status'], error: string): Fail => ({
  ok: false,
  status,
  error,
});

function dec(n: number, dp = 8): string {
  return formatDecimal(n, dp);
}

export function perpRefFor(
  exchange: ExchangeId,
  underlying: OptionUnderlying,
): InstrumentRef {
  return {
    exchange,
    marketType: 'perp',
    symbol: optionPerpRefSymbol(exchange, underlying),
  };
}

export async function fetchRefPrices(
  exchange: ExchangeId,
  simulated: boolean,
  underlying: OptionUnderlying,
  needs: Set<OptionRefSource>,
): Promise<Partial<Record<OptionRefSource, string>>> {
  const tag = marketEnvTag(exchange, simulated);
  const out: Partial<Record<OptionRefSource, string>> = {};
  if (needs.has('underlying') || needs.has('spot')) {
    try {
      const px = await withTimeout(
        cached(`idx:${exchange}${tag}:${underlying}`, 3_000, () =>
          getPublicClient(exchange, { simulated }).getIndexPrice(underlying),
        ),
        REF_PRICE_TIMEOUT_MS,
      );
      if (needs.has('underlying')) out.underlying = px;
      if (needs.has('spot')) out.spot = px;
    } catch (e) {
      console.warn(
        `[conditional] index price unavailable ${exchange}/${underlying}: ${errMsg(e)}`,
      );
    }
  }
  if (needs.has('perp') || needs.has('perp_mark')) {
    try {
      const ref = perpRefFor(exchange, underlying);
      const t = await withTimeout(
        cached(`tkr:${exchange}${tag}:${ref.symbol}`, 3_000, () =>
          getPublicClient(exchange, { simulated }).getTicker(ref),
        ),
        REF_PRICE_TIMEOUT_MS,
      );
      if (needs.has('perp')) out.perp = t.last;
      if (needs.has('perp_mark') && t.markPrice) out.perp_mark = t.markPrice;
    } catch (e) {
      console.warn(
        `[conditional] perp price unavailable ${exchange}/${underlying}: ${errMsg(e)}`,
      );
    }
  }
  return out;
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const REF_PRICE_TIMEOUT_MS = 8_000;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const t = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms);
  });
  return Promise.race([p, t]).finally(() => {
    if (timer) clearTimeout(timer);
  }) as Promise<T>;
}

export function optionTypeOf(symbol: string): 'call' | 'put' {
  return symbol.endsWith('-P') ? 'put' : 'call';
}

export function underlyingOf(symbol: string): OptionUnderlying {
  const head = symbol.split('-')[0] ?? '';
  return (head.split('_')[0] ?? 'BTC') as OptionUnderlying;
}

export function refPriceOfSource(
  source: 'premium' | 'premium_last' | 'last' | 'mark' | 'index',
  ticker: Pick<Ticker, 'last' | 'markPrice' | 'indexPrice' | 'lastTradePrice'>,
): number | undefined {
  let raw: string | undefined;
  switch (source) {
    case 'index':
      raw = ticker.indexPrice;
      break;
    case 'premium_last':
      raw = ticker.lastTradePrice;
      break;
    case 'premium':
    case 'mark':
      raw = ticker.markPrice ?? ticker.last;
      break;
    case 'last':
      raw = ticker.last ?? ticker.markPrice;
      break;
  }
  const n = Number(raw);
  return n > 0 ? n : undefined;
}

export function dropCrossedAbsoluteLegs(
  specs: ConditionalSpec[],
  currentOf: (source: 'premium' | 'premium_last') => number | undefined,
): {
  specs: ConditionalSpec[];
  skipped: { leg: NoviceOrderTpslDeferred['leg']; reason: string }[];
} {
  const kept: ConditionalSpec[] = [];
  const skipped: { leg: NoviceOrderTpslDeferred['leg']; reason: string }[] = [];
  for (const spec of specs) {
    if (spec.kind !== 'tp' && spec.kind !== 'sl') {
      kept.push(spec);
      continue;
    }
    const trigger = spec.trigger;
    const source = trigger?.source;
    if (source !== 'premium' && source !== 'premium_last') {
      kept.push(spec);
      continue;
    }
    if (spec.trailing) {
      const now = currentOf(source);
      if (now !== undefined && trailingHardStopCrossed(spec, now)) {
        skipped.push({
          leg: spec.kind === 'tp' ? 'takeProfit' : 'stopLoss',
          reason: 'hard_stop_crossed_now',
        });
      } else {
        kept.push(spec);
      }
      continue;
    }
    if (!trigger?.absolute) {
      kept.push(spec);
      continue;
    }
    const ref = currentOf(source);
    const level = Number(trigger.price);
    if (ref === undefined || !(level > 0)) {
      kept.push(spec);
      continue;
    }
    const crossed =
      trigger.direction === 'risesTo' ? ref >= level : ref <= level;
    if (!crossed) {
      kept.push(spec);
      continue;
    }
    skipped.push({
      leg: spec.kind === 'tp' ? 'takeProfit' : 'stopLoss',
      reason:
        spec.stageIndex !== undefined
          ? `stage_${spec.stageIndex}_price_crossed_now`
          : 'trigger_price_crossed_now',
    });
  }
  return { specs: kept, skipped };
}

export interface CreateDeferredArgs {
  userId: string;
  account: AccountRow;
  ref: InstrumentRef;
  orderId: string;
  template: StoredOptionStrategyRead;
  deferred: NoviceOrderTpslDeferred[];
  anchorPremium: string;
  expiryTs?: number;
  legStatus?: 'pending' | 'active';
  baseQty?: string;
  baseManualClosed?: string;
  planRequestId?: string;
}

async function liveOptionTicker(
  args: CreateDeferredArgs,
): Promise<Ticker | undefined> {
  try {
    const tag = marketEnvTag(args.ref.exchange, args.account.simulated);
    return await withTimeout(
      cached(`tkr:${args.ref.exchange}${tag}:${args.ref.symbol}`, 3_000, () =>
        getPublicClient(args.ref.exchange, {
          simulated: args.account.simulated,
        }).getTicker(args.ref),
      ),
      REF_PRICE_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(
      `[conditional] option ticker unavailable ${args.ref.exchange}/${args.ref.symbol}（绝对价腿退回按锚点判越线）: ${errMsg(e)}`,
    );
    return undefined;
  }
}

export async function planTpslLegs(args: CreateDeferredArgs): Promise<{
  specs: ConditionalSpec[];
  unusable: NoviceOrderTpslDeferred['leg'][];
  skippedReasons: string[];
  skippedStages: TpslSkippedStage[];
}> {
  const actionable = args.deferred.filter(
    (d) => d.reason !== 'sl_beyond_max_loss',
  );
  if (!actionable.length) {
    return { specs: [], unusable: [], skippedReasons: [], skippedStages: [] };
  }

  const needs = new Set<OptionRefSource>();
  const legSources = optionStrategyLegSources(args.template);
  for (const d of actionable) {
    const source = legSources[d.leg] ?? 'premium';
    if (!isPremiumAxisSource(source)) needs.add(source);
  }
  const underlying = underlyingOf(args.ref.symbol);
  const refPrices = needs.size
    ? await fetchRefPrices(
        args.ref.exchange,
        args.account.simulated,
        underlying,
        needs,
      )
    : {};

  const absolutePremium = (leg: NoviceOrderTpslDeferred['leg']) => {
    const source = legSources[leg];
    if (!source || !isPremiumAxisSource(source)) return false;
    return optionStrategyHasAbsolutePrice(args.template, leg);
  };
  const ticker =
    args.legStatus === 'active' &&
    actionable.some((d) => absolutePremium(d.leg))
      ? await liveOptionTicker(args)
      : undefined;
  const currentPremium: Partial<Record<'premium' | 'premium_last', string>> =
    {};
  if (ticker) {
    for (const src of ['premium', 'premium_last'] as const) {
      const v = refPriceOfSource(src, ticker);
      if (v !== undefined && v > 0) currentPremium[src] = String(v);
    }
  }

  const planned = planStoredOptionStrategy(
    args.template,
    {
      anchorPremium: args.anchorPremium,
      optionType: optionTypeOf(args.ref.symbol),
      refPrices,
      currentPremium,
    },
    { legs: actionable.map((d) => d.leg), ref: `order ${args.orderId}` },
  );
  const skipped = [...planned.skipped];
  const stageSkips = plannerStageSkips(planned.skipped);
  let specs = planned.specs;
  if (args.baseQty !== undefined && Number(args.baseQty) > 0) {
    const basis = {
      baseQty: args.baseQty,
      ...(args.baseManualClosed !== undefined
        ? { baseManualClosed: args.baseManualClosed }
        : {}),
    };
    specs = specs.map((s) =>
      s.kind === 'tp' || s.kind === 'sl' ? { ...s, ...basis } : s,
    );
  }
  if (
    args.legStatus === 'active' &&
    specs.some(
      (s) =>
        (s.kind === 'tp' || s.kind === 'sl') &&
        (s.trigger?.absolute || s.trailing?.hardStopPrice !== undefined) &&
        isPremiumAxisSource(s.trigger?.source),
    )
  ) {
    const live = ticker ?? (await liveOptionTicker(args));
    if (live) {
      const t = live;
      const dropped = dropCrossedAbsoluteLegs(specs, (source) =>
        refPriceOfSource(source, t),
      );
      const kept = new Set(dropped.specs);
      stageSkips.push(
        ...droppedStageSkips(
          specs.filter((s) => !kept.has(s)),
          args.template,
        ),
      );
      const stopless = !specs.some(
        (s) => s.kind === 'sl' && !isBreakevenBackstop(s),
      );
      specs = withBreakevenBackstop(dropped.specs, {
        breakeven: stopless && specs.some((s) => isBreakevenBackstop(s)),
      });
      skipped.push(...dropped.skipped);
    }
  }
  for (const s of skipped) {
    console.error(
      `[ALERT][conditional] deferred leg skipped order=${args.orderId} leg=${s.leg} reason=${s.reason}`,
    );
  }
  const produced = new Set(specs.map((s) => s.kind));
  const unusable = [...new Set(skipped.map((s) => s.leg))].filter(
    (leg) => !produced.has(leg === 'takeProfit' ? 'tp' : 'sl'),
  );
  const skippedStages = stageSkips
    .filter((s) => !unusable.includes(s.leg))
    .sort((a, b) => a.leg.localeCompare(b.leg) || a.stage - b.stage);
  return {
    specs,
    unusable,
    skippedReasons: skipped.map((s) => s.reason),
    skippedStages,
  };
}

export function plannerStageSkips(
  skipped: { leg: NoviceOrderTpslDeferred['leg']; reason: string }[],
): TpslSkippedStage[] {
  const out: TpslSkippedStage[] = [];
  for (const s of skipped) {
    const m = /^stage_(\d+)_(price_crossed|beyond_zero)$/.exec(s.reason);
    if (!m) continue;
    out.push({
      leg: s.leg,
      stage: Number(m[1]) + 1,
      reason: m[2] === 'beyond_zero' ? 'invalid_price' : 'price_crossed',
    });
  }
  return out;
}

export function droppedStageSkips(
  dropped: ConditionalSpec[],
  strategy: StoredOptionStrategyRead,
): TpslSkippedStage[] {
  const verdict = strategy.optionRules
    ? optionRuleListVerdict(strategy.optionRules)
    : undefined;
  const shapeOf = (side: 'tp' | 'sl') => {
    const shape = verdict?.ok ? verdict[side] : undefined;
    return shape?.mode === 'staged' ? shape : undefined;
  };
  const out: TpslSkippedStage[] = [];
  for (const spec of dropped) {
    if (spec.kind !== 'tp' && spec.kind !== 'sl') continue;
    if (spec.stageIndex === undefined || !spec.trigger?.absolute) continue;
    const leg = spec.kind === 'tp' ? 'takeProfit' : 'stopLoss';
    const level = Number(spec.trigger.price);
    const shape = shapeOf(spec.kind);
    const sorted = (shape?.stages ?? []).findIndex(
      (st) =>
        st.basis === 'price' &&
        Math.abs(Number(st.value) - level) <=
          1e-9 * Math.max(1, Math.abs(level)),
    );
    const input = sorted >= 0 ? shape?.inputIndex[sorted] : undefined;
    out.push({
      leg,
      stage: (input !== undefined && input >= 0 ? input : spec.stageIndex) + 1,
      reason: 'price_crossed',
    });
  }
  return out;
}

export function tpslPlanFailureCode(skippedReasons: string[]): string {
  if (skippedReasons.some((r) => /price_crossed/.test(r))) {
    return 'trigger_price_crossed';
  }
  if (skippedReasons.some((r) => r.startsWith('no_ref_price'))) {
    return 'ref_price_unavailable';
  }
  return 'template_invalid';
}

export async function cancelLegsAfterPositionClosed(args: {
  exchangeAccountId: string;
  marketType: MarketType;
  symbol: string;
}): Promise<string[]> {
  const rows = await db
    .update(conditionalOrders)
    .set({
      status: 'canceled',
      error: 'position_closed',
      revision: sql`${conditionalOrders.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conditionalOrders.exchangeAccountId, args.exchangeAccountId),
        eq(conditionalOrders.marketType, args.marketType),
        eq(conditionalOrders.symbol, args.symbol),
        inArray(conditionalOrders.kind, ['tp', 'sl']),
        inArray(conditionalOrders.status, [...AMENDABLE_STATUSES]),
      ),
    )
    .returning({ id: conditionalOrders.id });
  if (rows.length) {
    console.log(
      `[audit] tpsl legs canceled after position closed account=${args.exchangeAccountId} symbol=${args.symbol} legs=${rows.length}`,
    );
  }
  return rows.map((r) => r.id);
}

export async function cancelPerpLegsAfterPositionClosed(args: {
  exchangeAccountId: string;
  symbol: string;
  positionSide: 'long' | 'short';
  marginMode?: 'cross' | 'isolated' | undefined;
}): Promise<string[]> {
  const rows = await db
    .update(conditionalOrders)
    .set({
      status: 'canceled',
      error: 'position_closed',
      revision: sql`${conditionalOrders.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conditionalOrders.exchangeAccountId, args.exchangeAccountId),
        eq(conditionalOrders.marketType, 'perp'),
        eq(conditionalOrders.symbol, args.symbol),
        inArray(conditionalOrders.kind, ['tp', 'sl']),
        eq(conditionalOrders.status, 'active'),
        sql`coalesce(${conditionalOrders.spec}->>'positionSide', 'long') = ${args.positionSide}`,
        ...(args.marginMode
          ? [
              sql`coalesce(${conditionalOrders.spec}->>'marginMode', ${args.marginMode}) = ${args.marginMode}`,
            ]
          : []),
        sql`not exists (
          select 1 from hoko.orders o
           where o.id = ${conditionalOrders.sourceOrderId}
             and o.status in ('pending', 'open', 'partiallyFilled'))`,
      ),
    )
    .returning({ id: conditionalOrders.id });
  if (rows.length) {
    console.log(
      `[audit] perp tpsl legs canceled after position closed account=${args.exchangeAccountId} symbol=${args.symbol} side=${args.positionSide} mode=${args.marginMode ?? '-'} legs=${rows.length}`,
    );
  }
  return rows.map((r) => r.id);
}

export interface TpslLegInsertArgs {
  userId: string;
  account: { id: string };
  ref: Pick<InstrumentRef, 'exchange' | 'marketType' | 'symbol'>;
  orderId?: string;
  planRequestId?: string;
  legStatus?: 'pending' | 'active';
  expiryTs?: number;
  groupId?: string | null;
  audit?: boolean;
}

export interface TpslLegInsert {
  spec: ConditionalSpec;
  clientRef?: string;
  requestDigest?: string;
  state?: ConditionalState;
}

export type TpslLegRow = ConditionalRow & { kind: 'tp' | 'sl' };

export async function insertTpslLegs(
  handle: Db | Tx,
  args: TpslLegInsertArgs,
  legs: readonly (ConditionalSpec | TpslLegInsert)[],
): Promise<TpslLegRow[]> {
  if (!legs.length) return [];
  const items = legs.map((l): TpslLegInsert => ('kind' in l ? { spec: l } : l));
  const groupId =
    args.groupId !== undefined
      ? args.groupId
      : (args.planRequestId ?? args.orderId);
  const sourceOrderId = args.planRequestId ? null : args.orderId;
  const created = await handle
    .insert(conditionalOrders)
    .values(
      items.map(({ spec, clientRef, requestDigest, state }) => ({
        userId: args.userId,
        exchangeAccountId: args.account.id,
        exchange: args.ref.exchange,
        marketType: args.ref.marketType,
        symbol: args.ref.symbol,
        kind: spec.kind,
        status: args.legStatus ?? ('pending' as const),
        ...(sourceOrderId !== undefined ? { sourceOrderId } : {}),
        ...(args.planRequestId ? { planRequestId: args.planRequestId } : {}),
        ...(groupId !== undefined ? { groupId } : {}),
        clientOrderId: generateClientOrderId(),
        ...(clientRef ? { clientRef } : {}),
        ...(requestDigest ? { requestDigest } : {}),
        spec,
        ...(state ? { state } : {}),
        ...(args.expiryTs ? { expiresAt: new Date(args.expiryTs) } : {}),
      })),
    )
    .returning();
  if (args.audit !== false) {
    console.log(
      `[audit] conditional tpsl created ${args.planRequestId ? `planRequest=${args.planRequestId}` : `order=${args.orderId}`} legs=${items.map(({ spec: s }) => `${s.kind}${'stageIndex' in s && s.stageIndex !== undefined ? `#${s.stageIndex}` : ''}`).join(',')}`,
    );
  }
  return created.filter(
    (r): r is TpslLegRow => r.kind === 'tp' || r.kind === 'sl',
  );
}

export async function createDeferredTpslConditionals(
  args: CreateDeferredArgs,
): Promise<{
  unusable: NoviceOrderTpslDeferred['leg'][];
  created: { id: string; kind: 'tp' | 'sl' }[];
  skippedStages: TpslSkippedStage[];
}> {
  const { specs, unusable, skippedStages } = await planTpslLegs(args);
  if (!specs.length) return { unusable, created: [], skippedStages };
  return {
    unusable,
    created: (await insertTpslLegs(db, args, specs)).map((r) => ({
      id: r.id,
      kind: r.kind,
    })),
    skippedStages,
  };
}

export async function createTimedCloseConditional(args: {
  userId: string;
  account: AccountRow;
  ref: InstrumentRef;
  orderId: string;
  closeAt: number;
  expiryTs?: number;
}): Promise<string | undefined> {
  const [row] = await db
    .insert(conditionalOrders)
    .values({
      userId: args.userId,
      exchangeAccountId: args.account.id,
      exchange: args.ref.exchange,
      marketType: 'option' as const,
      symbol: args.ref.symbol,
      kind: 'timed_close' as const,
      status: 'active' as const,
      sourceOrderId: args.orderId,
      groupId: args.orderId,
      clientOrderId: generateClientOrderId(),
      spec: { kind: 'timed_close' as const },
      triggerAt: new Date(args.closeAt),
      ...(args.expiryTs ? { expiresAt: new Date(args.expiryTs) } : {}),
    })
    .returning({ id: conditionalOrders.id });
  console.log(
    `[audit] timed close scheduled order=${args.orderId} closeAt=${new Date(args.closeAt).toISOString()}`,
  );
  return row?.id;
}

const ENTRY_SOURCE_MAP: Record<
  EntryTriggerSource,
  ConditionalTrigger['source']
> = {
  index: 'spot',
  last: 'perp',
  premium: 'premium',
  premium_last: 'premium_last',
};

function derivedClientRef(userId: string, key: string): string {
  const digest = createHash('sha256')
    .update(`${key}:${userId}`)
    .digest('hex')
    .slice(0, 12);
  return `ce${digest}`;
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as {
    code?: string;
    message?: string;
    cause?: { code?: string };
  } | null;
  if (e?.code === '23505' || e?.cause?.code === '23505') return true;
  return (
    typeof e?.message === 'string' &&
    e.message.includes('duplicate key value violates unique constraint')
  );
}

type ConditionalRow = typeof conditionalOrders.$inferSelect;

function scheduledResultFrom(
  group: ConditionalRow[],
  simulated: boolean,
): { ok: true; scheduled: ProOrderScheduledResult } | Fail {
  const entryRow = group.find((r) => r.kind === 'entry');
  const spec = entryRow?.spec;
  if (!entryRow || spec?.kind !== 'entry') return fail(500, 'internal_error');
  const timedClose = group.find((r) => r.kind === 'timed_close');
  return {
    ok: true,
    scheduled: {
      scheduled: true,
      conditionalId: entryRow.id,
      ...(timedClose ? { timedCloseId: timedClose.id } : {}),
      exchange: entryRow.exchange,
      symbol: entryRow.symbol,
      quantity: spec.order.quantity,
      trigger: spec.trigger,
      ...(timedClose?.triggerAt
        ? { closeAt: timedClose.triggerAt.getTime() }
        : {}),
      simulated,
      ...(spec.order.template ? { templateId: spec.order.template.id } : {}),
    },
  };
}

export async function createEntryConditional(args: {
  userId: string;
  account: AccountRow;
  req: ProOrderRequest;
  template?: {
    id: string;
    version: number;
    name: string;
    mode: 'novice' | 'pro' | 'all';
    scope: 'option' | 'perp';
    takeProfit?: TpslRule | null;
    stopLoss?: TpslRule | null;
    breakevenAfterTp: boolean;
    rules?: PerpTpslRule[] | null;
  };
  idempotencyKey?: string;
  requestDigest?: string;
  optionMarkPrice?: string;
}): Promise<{ ok: true; scheduled: ProOrderScheduledResult } | Fail> {
  const { req, account } = args;
  const entry = req.entryTrigger;
  if (!entry) return fail(500, 'internal_error');
  const exchange = req.exchange;
  const source = entry.source;
  const mapped = ENTRY_SOURCE_MAP[source];
  const clientRef = args.idempotencyKey
    ? derivedClientRef(args.userId, args.idempotencyKey)
    : undefined;

  if (clientRef) {
    const replay = await replayEntryGroup(
      args.userId,
      clientRef,
      account.simulated,
      args.requestDigest,
    );
    if (replay) return replay;
  }

  let current: number;
  try {
    const tag = marketEnvTag(exchange, account.simulated);
    if (source === 'premium') {
      if (!(Number(args.optionMarkPrice) > 0)) {
        return fail(422, 'premium_reference_unavailable');
      }
      current = Number(args.optionMarkPrice);
    } else if (source === 'premium_last') {
      const t = await cached(`tkr:${exchange}${tag}:${req.symbol}`, 3_000, () =>
        getPublicClient(exchange, { simulated: account.simulated }).getTicker({
          exchange,
          marketType: 'option',
          symbol: req.symbol,
        }),
      );
      if (!(Number(t.lastTradePrice) > 0)) {
        return fail(422, 'premium_last_reference_unavailable');
      }
      current = Number(t.lastTradePrice);
    } else if (source === 'index') {
      current = Number(
        await cached(`idx:${exchange}${tag}:${req.underlying}`, 3_000, () =>
          getPublicClient(exchange, {
            simulated: account.simulated,
          }).getIndexPrice(req.underlying),
        ),
      );
    } else {
      const ref = perpRefFor(exchange, req.underlying);
      const t = await cached(`tkr:${exchange}${tag}:${ref.symbol}`, 3_000, () =>
        getPublicClient(exchange, { simulated: account.simulated }).getTicker(
          ref,
        ),
      );
      current = Number(t.last);
    }
  } catch (e) {
    return fail(
      502,
      e instanceof NormalizedError ? e.message : 'exchange upstream error',
    );
  }
  if (!(current > 0)) return fail(502, 'exchange upstream error');

  const trigger: ConditionalTrigger = {
    source: mapped,
    direction: Number(entry.price) >= current ? 'risesTo' : 'fallsTo',
    price: entry.price,
    refPrice: dec(current),
  };
  const execution =
    entry.execution === 'market'
      ? ('taker_limit' as const)
      : ('limit' as const);
  const ttl = effectiveTtlMinutes(req);
  const order: EntryOrderSnapshot = {
    underlying: req.underlying,
    settle: req.settle,
    expiryTs: req.expiryTs,
    symbol: req.symbol,
    ...(execution === 'taker_limit'
      ? {}
      : { priceOption: req.priceOption ?? 'ask' }),
    ...(req.customPrice !== undefined ? { customPrice: req.customPrice } : {}),
    quantity: req.quantity,
    execution,
    ...(ttl !== undefined && ttl !== null ? { ttlMinutes: ttl } : {}),
    ...(req.cancelConflicts === true ? { cancelConflicts: true } : {}),
    ...(args.template
      ? {
          template: {
            id: args.template.id,
            version: args.template.version,
            name: args.template.name,
            mode: args.template.mode,
            ...optionStrategyOfTemplateRow(args.template),
          },
        }
      : {}),
  };

  const groupId = randomUUID();
  const base = {
    userId: args.userId,
    exchangeAccountId: account.id,
    exchange,
    marketType: 'option' as const,
    symbol: req.symbol,
    groupId,
    expiresAt: new Date(req.expiryTs),
  };
  let group: ConditionalRow[];
  try {
    group = await db.transaction(async (tx) => {
      const [entryRow] = await tx
        .insert(conditionalOrders)
        .values({
          ...base,
          kind: 'entry' as const,
          status: 'active' as const,
          clientOrderId: generateClientOrderId(),
          spec: { kind: 'entry' as const, trigger, order },
          ...(clientRef ? { clientRef } : {}),
          ...(args.requestDigest ? { requestDigest: args.requestDigest } : {}),
        })
        .returning();
      if (!entryRow) throw new Error('entry_persist_failed');
      const rows = [entryRow];
      if (req.closeAt !== undefined) {
        const [closeRow] = await tx
          .insert(conditionalOrders)
          .values({
            ...base,
            kind: 'timed_close' as const,
            status: 'active' as const,
            clientOrderId: generateClientOrderId(),
            spec: { kind: 'timed_close' as const },
            triggerAt: new Date(req.closeAt),
          })
          .returning();
        if (!closeRow) throw new Error('timed_close_persist_failed');
        rows.push(closeRow);
      }
      return rows;
    });
  } catch (err) {
    if (isUniqueViolation(err) && clientRef) {
      const replay = await replayEntryGroup(
        args.userId,
        clientRef,
        account.simulated,
        args.requestDigest,
      );
      if (replay) return replay;
    }
    console.error(
      `[ALERT][conditional] entry create FAILED user=${args.userId} symbol=${req.symbol}: ${errMsg(err)}`,
    );
    return fail(500, 'internal_error');
  }

  console.log(
    `[audit] entry conditional created user=${args.userId} exchange=${exchange} symbol=${req.symbol} trigger=${trigger.direction}@${trigger.price}(${source}) execution=${execution} qty=${req.quantity} closeAt=${req.closeAt ? new Date(req.closeAt).toISOString() : '-'} simulated=${account.simulated}`,
  );
  return scheduledResultFrom(group, account.simulated);
}

export async function replayEntryConditional(args: {
  userId: string;
  idempotencyKey: string | undefined;
  simulated: boolean;
  requestDigest?: string;
}): Promise<
  { ok: true; scheduled: ProOrderScheduledResult } | Fail | undefined
> {
  if (!args.idempotencyKey) return undefined;
  return replayEntryGroup(
    args.userId,
    derivedClientRef(args.userId, args.idempotencyKey),
    args.simulated,
    args.requestDigest,
  );
}

async function replayEntryGroup(
  userId: string,
  clientRef: string,
  simulated: boolean,
  requestDigest?: string,
): Promise<
  { ok: true; scheduled: ProOrderScheduledResult } | Fail | undefined
> {
  const existing = await db.query.conditionalOrders.findFirst({
    where: and(
      eq(conditionalOrders.clientRef, clientRef),
      eq(conditionalOrders.userId, userId),
    ),
  });
  if (!existing) return undefined;
  if (
    requestDigest &&
    existing.requestDigest &&
    existing.requestDigest !== requestDigest
  ) {
    console.warn(
      `[conditional] idempotency conflict user=${userId} clientRef=${clientRef} id=${existing.id}`,
    );
    return fail(409, 'idempotency_conflict');
  }
  const group = existing.groupId
    ? await db.query.conditionalOrders.findMany({
        where: and(
          eq(conditionalOrders.groupId, existing.groupId),
          eq(conditionalOrders.userId, userId),
        ),
      })
    : [existing];
  console.log(
    `[audit] entry conditional idempotent replay user=${userId} clientRef=${clientRef} id=${existing.id}`,
  );
  return scheduledResultFrom(group, simulated);
}

const VISIBLE_STATUSES = ['pending', 'active', 'triggered'] as const;

export const CONDITIONAL_LIST_DEFAULT_LIMIT = 100;
export const CONDITIONAL_LIST_MAX_LIMIT = 200;

export function parseConditionalCursor(
  cursor: string | undefined,
): { createdAt: Date; id: string } | undefined {
  if (!cursor) return undefined;
  const at = cursor.indexOf(':');
  if (at <= 0) return undefined;
  const ms = Number(cursor.slice(0, at));
  const id = cursor.slice(at + 1);
  if (!Number.isFinite(ms) || !id) return undefined;
  return { createdAt: new Date(ms), id };
}

export type AccountEnvMap = ReadonlyMap<string, boolean>;

const EMPTY_ENV: AccountEnvMap = new Map();

async function loadAccountEnv(userId: string): Promise<AccountEnvMap> {
  const rows = await db.query.exchangeAccounts.findMany({
    where: eq(exchangeAccounts.userId, userId),
    columns: { id: true, simulated: true },
  });
  return new Map(rows.map((a) => [a.id, a.simulated]));
}

export async function listPanelConditionals(
  userId: string,
  opts: {
    limit?: number;
    cursor?: string;
    marketType?: MarketType;
    symbol?: string;
    includeTerminated?: boolean;
  },
): Promise<{
  items: ConditionalOrderView[];
  nextCursor?: string;
  terminated: ConditionalOrderView[];
}> {
  const env = await loadAccountEnv(userId);
  const [live, terminated] = await Promise.all([
    listConditionalOrders(userId, { ...opts, env }),
    opts.includeTerminated
      ? listRecentTerminatedConditionals(userId, { ...opts, env })
      : Promise.resolve([]),
  ]);
  return { ...live, terminated };
}

export function conditionalScopeOf(row: {
  sourceOrderId: string | null;
  planRequestId: string | null;
}): 'order' | 'position' {
  return row.sourceOrderId || row.planRequestId ? 'order' : 'position';
}

export function needsSourceFilledQty(
  r: Pick<ConditionalRow, 'spec' | 'sourceOrderId'>,
): boolean {
  return (
    (r.spec.kind === 'tp' || r.spec.kind === 'sl') &&
    r.spec.baseQty === undefined &&
    Boolean(r.sourceOrderId)
  );
}

async function liveLegClosedQty(page: readonly ConditionalRow[]): Promise<{
  byLeg: Map<string, string>;
  byGroup: Map<string, string>;
}> {
  const byLeg = new Map<string, string>();
  const byGroup = new Map<string, string>();
  const live = page.filter(
    (r) =>
      (r.kind === 'tp' || r.kind === 'sl') &&
      (r.status === 'pending' ||
        r.status === 'active' ||
        r.status === 'triggered'),
  );
  if (!live.length) return { byLeg, byGroup };
  const groupIds = [
    ...new Set(live.map((r) => r.groupId).filter((g): g is string => !!g)),
  ];
  const groupOf = new Map<string, string>();
  if (groupIds.length) {
    const siblings = await db
      .select({ id: conditionalOrders.id, groupId: conditionalOrders.groupId })
      .from(conditionalOrders)
      .where(
        and(
          inArray(conditionalOrders.groupId, groupIds),
          inArray(conditionalOrders.kind, ['tp', 'sl']),
        ),
      );
    for (const s of siblings) if (s.groupId) groupOf.set(s.id, s.groupId);
  }
  const ids = [...new Set([...live.map((r) => r.id), ...groupOf.keys()])];
  const closed = await closedSoFarForLegs(db, ids);
  const groupSum = new Map<string, number>();
  for (const [id, qty] of closed) {
    if (!(qty > 0)) continue;
    byLeg.set(id, formatDecimal(qty, 12));
    const g = groupOf.get(id);
    if (g) groupSum.set(g, (groupSum.get(g) ?? 0) + qty);
  }
  for (const [g, qty] of groupSum) byGroup.set(g, formatDecimal(qty, 12));
  return { byLeg, byGroup };
}

async function hydrateConditionalViews(
  userId: string,
  page: ConditionalRow[],
  env?: AccountEnvMap,
): Promise<ConditionalOrderView[]> {
  const accountEnv =
    env ?? (page.length === 0 ? EMPTY_ENV : await loadAccountEnv(userId));
  const planIds = [
    ...new Set(
      page.map((r) => r.planRequestId).filter((v): v is string => !!v),
    ),
  ];
  type PlanOrderSummary = NonNullable<ConditionalOrderView['planOrder']>;
  const planById = new Map<string, PlanOrderSummary>();
  if (planIds.length) {
    const ledgers = await db.query.perpPlanOrderRequests.findMany({
      where: inArray(perpPlanOrderRequests.id, planIds),
      columns: { id: true, request: true, result: true },
    });
    for (const l of ledgers) {
      const intent = l.request as Partial<PlanOrderSummary> | null;
      const result = l.result as Partial<
        Pick<PlanOrderSummary, 'side' | 'triggerPrice'>
      > | null;
      const triggerPrice = intent?.triggerPrice ?? result?.triggerPrice;
      const side = intent?.side ?? result?.side;
      if (!triggerPrice) continue;
      planById.set(l.id, {
        triggerPrice,
        ...(intent?.triggerDirection
          ? { triggerDirection: intent.triggerDirection }
          : {}),
        ...(side ? { side } : {}),
      });
    }
  }

  const sourceIds = [
    ...new Set(
      page.filter(needsSourceFilledQty).map((r) => r.sourceOrderId as string),
    ),
  ];
  const filledById = new Map<string, string>();
  if (sourceIds.length) {
    const rows = await db
      .select({ id: orders.id, filled: orders.filledQuantity })
      .from(orders)
      .where(inArray(orders.id, sourceIds));
    for (const r of rows) {
      if (Number(r.filled) > 0) filledById.set(r.id, r.filled);
    }
  }

  const closedQty = await liveLegClosedQty(page);

  const retiredBackstops = new Set<string>();
  for (const row of page) {
    if (
      isBreakevenBackstop(row.spec) &&
      (row.status === 'pending' || row.status === 'active') &&
      !(await backstopUseful(row))
    ) {
      retiredBackstops.add(row.id);
    }
  }
  const tpFilled = await tpFilledRows(
    userId,
    page
      .filter(
        (r) =>
          (r.kind === 'tp' || r.kind === 'sl') &&
          (r.status === 'pending' || r.status === 'active'),
      )
      .map((r) => r.id),
  );
  const ladderRungs = await ladderRungsByGroup(userId, [
    ...new Set(
      page
        .filter(
          (r) =>
            r.spec.kind === 'sl' &&
            r.spec.breakevenAfterTp &&
            r.spec.breakevenMode === 'ladder' &&
            (r.status === 'pending' || r.status === 'active'),
        )
        .flatMap((r) => (r.groupId ? [r.groupId] : [])),
    ),
  ]);
  const items = page.map((row) => {
    const spec = row.spec;
    const tpsl = spec.kind === 'tp' || spec.kind === 'sl' ? spec : undefined;
    const shownPrice = tpsl
      ? tpsl.trailing
        ? legActivationPrice(tpsl)
        : legEffectiveTriggerPrice(tpsl, row.state)
      : undefined;
    const trigger =
      spec.kind === 'entry'
        ? spec.trigger
        : tpsl?.trigger && shownPrice !== undefined
          ? {
              ...tpsl.trigger,
              price: shownPrice,
            }
          : undefined;
    const trailing =
      spec.kind === 'tp' || spec.kind === 'sl' ? spec.trailing : undefined;
    const trailingExtreme = row.state?.trailingExtreme;
    const effective = tpsl
      ? tpsl.trailing
        ? legBreakevenFloor(row.state)
        : shownPrice
      : undefined;
    const effectiveOut =
      tpsl &&
      effective &&
      (tpsl.trailing ? true : effective !== tpsl.trigger?.price)
        ? { effectiveTriggerPrice: effective }
        : {};
    const floor =
      tpsl && tpsl.kind === 'sl' && !tpsl.trailing && !tpsl.role
        ? legBreakevenFloor(row.state)
        : undefined;
    const floorOut =
      floor !== undefined && Number(floor) > 0
        ? {
            breakevenFloorPrice: floor,
            ...(tpsl?.trigger?.price
              ? { userTriggerPrice: tpsl.trigger.price }
              : {}),
          }
        : {};
    return {
      id: row.id,
      exchange: row.exchange,
      accountId: row.exchangeAccountId,
      simulated: accountEnv.get(row.exchangeAccountId) ?? false,
      symbol: row.symbol,
      marketType: row.marketType,
      ...(row.groupId ? { groupId: row.groupId } : {}),
      ...(row.sourceOrderId ? { sourceOrderId: row.sourceOrderId } : {}),
      ...(tpsl ? { scope: conditionalScopeOf(row) } : {}),
      kind: row.kind,
      status: row.status,
      ...(trigger ? { trigger } : {}),
      ...(row.triggerAt ? { triggerAt: row.triggerAt.getTime() } : {}),
      ...(spec.kind === 'tp' || spec.kind === 'sl'
        ? { execution: spec.execution }
        : {}),
      ...(spec.kind === 'sl' && spec.breakevenAfterTp
        ? { breakevenAfterTp: true }
        : {}),
      ...(spec.kind === 'sl' &&
      spec.breakevenAfterTp &&
      spec.breakevenMode === 'ladder'
        ? {
            breakevenMode: 'ladder' as const,
            ...(row.state?.ladderRungApplied
              ? { ladderRungApplied: row.state.ladderRungApplied }
              : {}),
            ...(row.groupId && ladderRungs.has(row.groupId)
              ? { ladderRungs: ladderRungs.get(row.groupId) }
              : {}),
            ladderAnchorPrice: spec.anchorPremium,
          }
        : {}),
      ...(spec.kind === 'sl' && spec.role ? { role: spec.role } : {}),
      ...(tpFilled.has(row.id) ? { breakevenTpFilled: true as const } : {}),
      ...(retiredBackstops.has(row.id)
        ? { backstopRetired: true as const }
        : {}),
      quantity:
        spec.kind === 'entry'
          ? spec.order.quantity
          : spec.kind === 'timed_close'
            ? undefined
            : spec.ratioPct,
      ...(spec.kind === 'entry'
        ? {
            entryOrder: {
              ...(spec.order.priceOption
                ? { priceOption: spec.order.priceOption }
                : {}),
              ...(spec.order.customPrice
                ? { customPrice: spec.order.customPrice }
                : {}),
              ...(spec.order.execution
                ? { execution: spec.order.execution }
                : {}),
            },
          }
        : {}),
      ...(row.expiresAt ? { expiresAt: row.expiresAt.getTime() } : {}),
      createdAt: row.createdAt.getTime(),
      revision: row.revision,
      ...(row.amendedAt ? { amendedAt: row.amendedAt.getTime() } : {}),
      ...(row.error ? { error: row.error } : {}),
      ...(trailing ? { trailing } : {}),
      ...(trailing && row.state?.trailingActivated && trailingExtreme
        ? { trailingExtreme }
        : {}),
      ...effectiveOut,
      ...floorOut,
      ...((spec.kind === 'tp' || spec.kind === 'sl') && spec.baseQty
        ? { baseQty: spec.baseQty }
        : {}),
      ...(row.sourceOrderId && filledById.has(row.sourceOrderId)
        ? { sourceFilledQty: filledById.get(row.sourceOrderId) }
        : {}),
      ...(closedQty.byLeg.has(row.id)
        ? { closedQty: closedQty.byLeg.get(row.id) }
        : {}),
      ...(row.groupId && closedQty.byGroup.has(row.groupId)
        ? { groupClosedQty: closedQty.byGroup.get(row.groupId) }
        : {}),
      ...((spec.kind === 'tp' || spec.kind === 'sl') && spec.positionSide
        ? { positionSide: spec.positionSide }
        : {}),
      ...(row.planRequestId ? { planRequestId: row.planRequestId } : {}),
      ...(row.planRequestId && planById.has(row.planRequestId)
        ? { planOrder: planById.get(row.planRequestId) }
        : {}),
    };
  });
  return items;
}

export async function listConditionalOrders(
  userId: string,
  opts?: {
    limit?: number;
    cursor?: string;
    marketType?: MarketType;
    symbol?: string;
    env?: AccountEnvMap;
  },
): Promise<{ items: ConditionalOrderView[]; nextCursor?: string }> {
  const limit = Math.min(
    Math.max(Math.trunc(opts?.limit ?? CONDITIONAL_LIST_DEFAULT_LIMIT), 1),
    CONDITIONAL_LIST_MAX_LIMIT,
  );
  const after = parseConditionalCursor(opts?.cursor);
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.userId, userId),
      inArray(conditionalOrders.status, [...VISIBLE_STATUSES]),
      ...(opts?.marketType
        ? [eq(conditionalOrders.marketType, opts.marketType)]
        : []),
      ...(opts?.symbol ? [eq(conditionalOrders.symbol, opts.symbol)] : []),
      ...(after
        ? [
            or(
              lt(conditionalOrders.createdAt, after.createdAt),
              and(
                eq(conditionalOrders.createdAt, after.createdAt),
                lt(conditionalOrders.id, after.id),
              ),
            ),
          ]
        : []),
    ),
    orderBy: (t, { desc }) => [desc(t.createdAt), desc(t.id)],
    limit: limit + 1,
  });
  const page = rows.slice(0, limit);
  const items = await hydrateConditionalViews(userId, page, opts?.env);
  const last = page[page.length - 1];
  const nextCursor =
    rows.length > limit && last
      ? `${last.createdAt.getTime()}:${last.id}`
      : undefined;
  return { items, ...(nextCursor ? { nextCursor } : {}) };
}

const TERMINATED_STATUSES = ['failed', 'expired'] as const;
const CANCELABLE_ARCHIVE_KINDS = ['entry', 'timed_close'] as const;

function terminatedFilter() {
  return or(
    inArray(conditionalOrders.status, [...TERMINATED_STATUSES]),
    and(
      eq(conditionalOrders.status, 'canceled'),
      inArray(conditionalOrders.kind, [...CANCELABLE_ARCHIVE_KINDS]),
    ),
  );
}

export const TERMINATED_VISIBLE_MS = 24 * 60 * 60_000;
const TERMINATED_VISIBLE_CAP = 50;

export async function listRecentTerminatedConditionals(
  userId: string,
  opts?: { marketType?: MarketType; symbol?: string; env?: AccountEnvMap },
): Promise<ConditionalOrderView[]> {
  const since = new Date(Date.now() - TERMINATED_VISIBLE_MS);
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.userId, userId),
      terminatedFilter(),
      gte(conditionalOrders.updatedAt, since),
      ...(opts?.marketType
        ? [eq(conditionalOrders.marketType, opts.marketType)]
        : []),
      ...(opts?.symbol ? [eq(conditionalOrders.symbol, opts.symbol)] : []),
    ),
    orderBy: (t, { desc }) => [desc(t.updatedAt), desc(t.id)],
    limit: TERMINATED_VISIBLE_CAP,
  });
  return hydrateConditionalViews(userId, rows, opts?.env);
}

export async function listTerminatedConditionalsPage(
  userId: string,
  opts: {
    limit: number;
    cursor?: { ts: Date | null; id: string } | undefined;
    marketType?: MarketType | undefined;
    symbol?: string | undefined;
    exchange?: ExchangeId | undefined;
  } & TimeRange,
): Promise<{ items: ConditionalOrderView[]; hasMore: boolean }> {
  const msKey = sql`date_trunc('milliseconds', ${conditionalOrders.createdAt})`;
  const cursorTs = opts.cursor?.ts;
  const rows = await db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.userId, userId),
      terminatedFilter(),
      ...(opts.marketType
        ? [eq(conditionalOrders.marketType, opts.marketType)]
        : []),
      ...(opts.symbol ? [eq(conditionalOrders.symbol, opts.symbol)] : []),
      ...(opts.exchange ? [eq(conditionalOrders.exchange, opts.exchange)] : []),
      ...timeRange(conditionalOrders.createdAt, opts),
      ...(opts.cursor && cursorTs
        ? [
            or(
              lt(conditionalOrders.createdAt, cursorTs),
              and(
                gte(conditionalOrders.createdAt, cursorTs),
                lt(
                  conditionalOrders.createdAt,
                  new Date(cursorTs.getTime() + 1),
                ),
                lt(conditionalOrders.id, opts.cursor.id),
              ),
            ),
          ]
        : []),
    ),
    orderBy: () => [sql`${msKey} desc`, sql`${conditionalOrders.id} desc`],
    limit: opts.limit + 1,
  });
  const page = rows.slice(0, opts.limit);
  return {
    items: await hydrateConditionalViews(userId, page),
    hasMore: rows.length > opts.limit,
  };
}

export function isOptionPositionLeg(row: {
  marketType: string;
  kind: string;
  sourceOrderId: string | null;
  planRequestId: string | null;
}): boolean {
  return (
    row.marketType === 'option' &&
    (row.kind === 'tp' || row.kind === 'sl') &&
    conditionalScopeOf(row) === 'position'
  );
}

export async function optionLongPositionHeld(
  exchangeAccountId: string,
  symbol: string,
): Promise<boolean> {
  const snap = await db.query.optionPositions.findFirst({
    where: and(
      eq(schema.optionPositions.exchangeAccountId, exchangeAccountId),
      eq(schema.optionPositions.symbol, symbol),
      eq(schema.optionPositions.side, 'long'),
    ),
    columns: { data: true },
  });
  return Number(snap?.data?.quantity ?? 0) > 0;
}

export async function cancelConditionalOrder(
  userId: string,
  id: string,
  opts?: { refusePositionSet?: boolean },
): Promise<
  | { ok: true; canceledSiblings?: number }
  | { ok: false; status: 409; error: 'position_protection_active' }
  | { ok: false; status: 422; error: string }
> {
  let guarded = false;
  if (opts?.refusePositionSet) {
    const row = await db.query.conditionalOrders.findFirst({
      where: and(
        eq(conditionalOrders.id, id),
        eq(conditionalOrders.userId, userId),
      ),
      columns: {
        marketType: true,
        kind: true,
        exchangeAccountId: true,
        symbol: true,
      },
    });
    guarded =
      row?.marketType === 'option' &&
      (row.kind === 'tp' || row.kind === 'sl') &&
      (await optionLongPositionHeld(row.exchangeAccountId, row.symbol));
  }
  const [updated] = await db
    .update(conditionalOrders)
    .set({
      status: 'canceled',
      revision: sql`${conditionalOrders.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conditionalOrders.id, id),
        eq(conditionalOrders.userId, userId),
        inArray(conditionalOrders.status, [...AMENDABLE_STATUSES]),
        ...(guarded
          ? [
              or(
                sql`${conditionalOrders.sourceOrderId} is not null`,
                sql`${conditionalOrders.planRequestId} is not null`,
              ),
            ]
          : []),
      ),
    )
    .returning({
      id: conditionalOrders.id,
      kind: conditionalOrders.kind,
      groupId: conditionalOrders.groupId,
    });
  if (!updated) {
    if (guarded) {
      const fresh = await db.query.conditionalOrders.findFirst({
        where: and(
          eq(conditionalOrders.id, id),
          eq(conditionalOrders.userId, userId),
        ),
        columns: {
          marketType: true,
          kind: true,
          status: true,
          sourceOrderId: true,
          planRequestId: true,
        },
      });
      if (
        fresh &&
        (AMENDABLE_STATUSES as readonly string[]).includes(fresh.status) &&
        isOptionPositionLeg(fresh)
      ) {
        return { ok: false, status: 409, error: 'position_protection_active' };
      }
    }
    const gone = await db.query.conditionalOrders.findFirst({
      where: and(
        eq(conditionalOrders.id, id),
        eq(conditionalOrders.userId, userId),
      ),
      columns: { status: true, spec: true },
    });
    if (gone?.status === 'canceled' && isBreakevenBackstop(gone.spec)) {
      return { ok: true };
    }
    return { ok: false, status: 422, error: 'not_cancelable' };
  }
  console.log(
    `[audit] conditional canceled user=${userId} id=${id} kind=${updated.kind}`,
  );
  const canceledSiblings = await cancelOrphanTimedClose(userId, updated);
  return canceledSiblings ? { ok: true, canceledSiblings } : { ok: true };
}

async function cancelOrphanTimedClose(
  userId: string,
  entry: { id: string; kind: string; groupId: string | null },
): Promise<number> {
  if (entry.kind !== 'entry' || !entry.groupId) return 0;
  const rows = await db
    .update(conditionalOrders)
    .set({
      status: 'canceled',
      revision: sql`${conditionalOrders.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(conditionalOrders.userId, userId),
        eq(conditionalOrders.groupId, entry.groupId),
        eq(conditionalOrders.kind, 'timed_close'),
        isNull(conditionalOrders.sourceOrderId),
        inArray(conditionalOrders.status, [...AMENDABLE_STATUSES]),
      ),
    )
    .returning({ id: conditionalOrders.id })
    .catch((e: unknown) => {
      console.warn(
        `[audit] orphan timed_close cancel failed user=${userId} group=${entry.groupId}: ${e instanceof Error ? e.message : e}`,
      );
      return [] as { id: string }[];
    });
  if (rows.length) {
    console.log(
      `[audit] orphan timed_close canceled user=${userId} entry=${entry.id} group=${entry.groupId} n=${rows.length}`,
    );
  }
  return rows.length;
}
