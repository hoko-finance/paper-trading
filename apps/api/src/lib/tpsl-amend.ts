import { schema } from '@hoko/db';
import { getAdapter } from '@hoko/exchange-adapters';
import type {
  ConditionalAmendRequest,
  ConditionalSpec,
  ExchangeId,
  InstrumentRef,
  OptionRefSource,
  OrderTpslAmendment,
  OrderTpslSnapshot,
  StoredOptionStrategy,
  StoredOptionStrategyRead,
  TpslCancelResult,
  TpslRulesUpsert,
  TpslSkippedStage,
} from '@hoko/schemas';
import {
  isRetiredSingleLegStrategy,
  optionStrategyLegSources,
  optionStrategyOfTemplateRow,
  slBeyondLiquidation,
  warnRetiredStrategy,
} from '@hoko/schemas';
import {
  applyLegAmend,
  classifyAmendMiss,
  hasExchangeAttachedLegs,
  hasInFlightChildOrders,
  hasTriggeringLegs,
  isProtectable,
  LIVE_LEG_STATUSES,
  optionExpiryTsFromSymbol,
  planLegAmend,
  protectableOrderSql,
} from '@hoko/tpsl-domain';
import { and, eq, gt, inArray, isNull, ne, type SQL, sql } from 'drizzle-orm';
import {
  type CreateDeferredArgs,
  fetchRefPrices,
  insertTpslLegs,
  isOptionPositionLeg,
  planTpslLegs,
  refPriceOfSource,
  tpslPlanFailureCode,
  underlyingOf,
} from './conditional-orders';
import { db } from './db';
import { pendingLegAnchor } from './inflight-legs';
import {
  closeLockKey,
  type LockRenew,
  LockUnavailableError,
  lockRenewer,
  tpslOrderLockKey,
  withRequiredLock,
} from './lock';
import { cached, getPublicClient, optionChainCacheKey } from './market';
import { setAckUnknownProtectionHook } from './option-activity';
import {
  isOptionTradeExchange,
  MIN_LOTS,
  type OptionTradeExchange,
  optionAdapterConfig,
  resolveOptionAccount,
  validateOptionBaseQty,
} from './option-order';
import { snapshotLiquidationPrice } from './perp-position-tpsl';
import { customStrategyOf } from './tpsl-strategy-write';

const { conditionalOrders, exchangeAccounts, orders, tpslTemplates } = schema;

export type TpslFail = {
  ok: false;
  status: 404 | 409 | 422 | 500 | 502 | 503;
  error: string;
  inFlight?: TpslCancelResult['inFlight'];
  currentRevision?: number;
};

const fail = (
  status: TpslFail['status'],
  error: string,
  extra?: Omit<TpslFail, 'ok' | 'status' | 'error'>,
): TpslFail => ({ ok: false, status, error, ...extra });

const TPSL_LOCK_TTL_MS = 30_000;

type OrderRow = typeof orders.$inferSelect;
type LegRow = typeof conditionalOrders.$inferSelect;

function optionRefOf(row: OrderRow): InstrumentRef {
  return {
    exchange: row.exchange as ExchangeId,
    marketType: 'option',
    symbol: row.symbol,
  };
}

async function loadOrder(
  userId: string,
  localOrderId: string,
): Promise<OrderRow | undefined> {
  return db.query.orders.findFirst({
    where: and(eq(orders.id, localOrderId), eq(orders.userId, userId)),
  });
}

async function loadLegs(localOrderId: string): Promise<LegRow[]> {
  return db.query.conditionalOrders.findMany({
    where: and(
      eq(conditionalOrders.sourceOrderId, localOrderId),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
    ),
  });
}

const inManagement = (l: LegRow) =>
  l.status === 'pending' || l.status === 'active';

type TemplateRow = typeof tpslTemplates.$inferSelect;

type TpslSource =
  | { template: TemplateRow; rules: StoredOptionStrategy }
  | { template?: undefined; rules: StoredOptionStrategy };

function postAttachLegs(rules: StoredOptionStrategyRead) {
  const sources = optionStrategyLegSources(rules);
  return (['takeProfit', 'stopLoss'] as const)
    .filter((leg) => sources[leg] !== undefined)
    .map((leg) => ({ leg, reason: 'post_attach' as const }));
}

async function resolveTpslSource(
  userId: string,
  args: { templateId?: string | undefined; custom?: TpslRulesUpsert },
): Promise<{ ok: true; source: TpslSource } | TpslFail> {
  if (args.templateId) {
    const template = await db.query.tpslTemplates.findFirst({
      where: and(
        eq(tpslTemplates.id, args.templateId),
        eq(tpslTemplates.userId, userId),
      ),
    });
    if (!template || template.deletedAt) return fail(422, 'template_not_found');
    if (template.scope !== 'option') {
      return fail(422, 'template_scope_mismatch');
    }
    if (template.mode === 'novice') return fail(422, 'template_mode_mismatch');
    if (isRetiredSingleLegStrategy(template)) {
      warnRetiredStrategy(`template ${template.id}`);
      return fail(422, 'template_invalid');
    }
    return {
      ok: true,
      source: { template, rules: optionStrategyOfTemplateRow(template) },
    };
  }
  if (args.custom)
    return {
      ok: true,
      source: {
        rules: customStrategyOf(args.custom),
      },
    };
  return fail(422, 'template_not_found');
}

const attributionOf = (
  source: TpslSource,
): 'custom' | { id: string; version: number } =>
  source.template
    ? { id: source.template.id, version: source.template.version }
    : 'custom';

async function withTpslLocks<T>(
  args: { accountId: string; symbol: string; localOrderId: string },
  fn: (renew: LockRenew) => Promise<T>,
): Promise<T | TpslFail> {
  const closeKey = closeLockKey(args.accountId, args.symbol);
  const orderKey = tpslOrderLockKey(args.localOrderId);
  try {
    const outer = await withRequiredLock(
      closeKey,
      TPSL_LOCK_TTL_MS,
      async (closeToken) => {
        const inner = await withRequiredLock(
          orderKey,
          TPSL_LOCK_TTL_MS,
          (orderToken) =>
            fn(
              lockRenewer(
                [
                  [closeKey, closeToken],
                  [orderKey, orderToken],
                ],
                TPSL_LOCK_TTL_MS,
              ),
            ),
        );
        return inner.acquired ? inner.value : fail(409, 'tpsl_order_busy');
      },
    );
    return outer.acquired ? outer.value : fail(409, 'close_in_progress');
  } catch (e) {
    if (e instanceof LockUnavailableError) {
      console.error(`[tpsl] lock unavailable: ${e.message}`);
      return fail(503, 'lock_unavailable');
    }
    throw e;
  }
}

export type AmendConditionalResult = { ok: true; revision: number } | TpslFail;

const AMEND_ERROR_STATUS: Record<string, TpslFail['status']> = {
  not_found: 404,
  revision_conflict: 409,
  invalid_status: 422,
  field_not_amendable: 422,
  trailing_activated: 422,
  invalid_callback: 422,
  trigger_price_crossed: 422,
  hard_stop_crossed: 422,
  trigger_reference_unavailable: 502,
  close_at_in_past: 422,
  close_at_after_expiry: 422,
  custom_price_required: 422,
  no_changes: 422,
};

export function amendNeedsRefPrice(
  row: { groupId: string | null; spec: ConditionalSpec },
  patch: ConditionalAmendRequest,
): boolean {
  const newHardStop = patch.trailing?.hardStopPrice;
  const derivedHardStopMoves =
    patch.trailing?.callbackPct !== undefined &&
    row.groupId !== null &&
    row.spec.kind === 'sl' &&
    row.spec.trailing?.hardStopPrice !== undefined;
  return (
    patch.triggerPrice !== undefined ||
    patch.triggerSource !== undefined ||
    (newHardStop !== undefined && newHardStop !== null) ||
    derivedHardStopMoves
  );
}

export { refPriceOfSource } from './conditional-orders';

async function legRefPrice(
  row: LegRow,
  nextSource?: 'last' | 'mark' | 'index',
): Promise<number | undefined> {
  const spec = row.spec;
  const source =
    nextSource ??
    ('trigger' in spec && spec.trigger ? spec.trigger.source : undefined);
  const crossInstrument =
    source === 'underlying' || source === 'spot' || source === 'perp';
  if (
    !crossInstrument &&
    source !== 'premium' &&
    source !== 'premium_last' &&
    source !== 'last' &&
    source !== 'mark' &&
    source !== 'index'
  ) {
    return undefined;
  }
  try {
    const account = await db.query.exchangeAccounts.findFirst({
      where: eq(exchangeAccounts.id, row.exchangeAccountId),
      columns: { simulated: true },
    });
    if (!account) return undefined;
    if (crossInstrument) {
      const basis =
        'trigger' in spec && spec.trigger ? spec.trigger.basis : undefined;
      const refKey: OptionRefSource =
        source === 'perp' && basis === 'mark' ? 'perp_mark' : source;
      const prices = await fetchRefPrices(
        row.exchange as ExchangeId,
        account.simulated,
        underlyingOf(row.symbol),
        new Set([refKey]),
      );
      const n = Number(prices[refKey]);
      return n > 0 ? n : undefined;
    }
    const ticker = await getPublicClient(row.exchange as ExchangeId, {
      simulated: account.simulated,
    }).getTicker({
      exchange: row.exchange as ExchangeId,
      marketType: row.marketType,
      symbol: row.symbol,
    });
    return refPriceOfSource(source, ticker);
  } catch {
    return undefined;
  }
}

const UPSTREAM_ERROR = 'exchange upstream error';

async function entryQuantityError(
  row: LegRow,
  quantity: string,
): Promise<string | undefined> {
  if (row.spec.kind !== 'entry') return undefined;
  const lots = Number(quantity);
  if (!(lots >= MIN_LOTS)) return 'invalid_quantity';
  const o = row.spec.order;
  const exchange = row.exchange as ExchangeId;
  try {
    const account = await db.query.exchangeAccounts.findFirst({
      where: eq(exchangeAccounts.id, row.exchangeAccountId),
      columns: { simulated: true },
    });
    if (!account) return 'account_not_found';
    const chain = await cached(
      optionChainCacheKey(
        exchange,
        account.simulated,
        o.underlying,
        o.settle,
        o.expiryTs,
      ),
      3_000,
      () =>
        getPublicClient(exchange, {
          simulated: account.simulated,
        }).getOptionChain(o.underlying, o.expiryTs, o.settle),
    );
    const quote = chain.quotes.find((q) => q.ref.symbol === o.symbol);
    if (!quote) return 'contract_not_found';
    const multiplier = Number(quote.contractMultiplier ?? 0);
    if (!(multiplier > 0)) return UPSTREAM_ERROR;
    return validateOptionBaseQty(lots * multiplier, quote);
  } catch {
    return UPSTREAM_ERROR;
  }
}

export async function amendConditionalOrder(
  userId: string,
  conditionalOrderId: string,
  patch: ConditionalAmendRequest,
): Promise<AmendConditionalResult> {
  const row = await db.query.conditionalOrders.findFirst({
    where: and(
      eq(conditionalOrders.id, conditionalOrderId),
      eq(conditionalOrders.userId, userId),
    ),
  });
  if (!row) return fail(404, 'not_found');
  if (row.status !== 'pending' && row.status !== 'active') {
    return fail(422, 'invalid_status');
  }
  if (isOptionPositionLeg(row)) {
    return fail(409, 'position_protection_active');
  }
  if (
    row.sourceOrderId &&
    (await hasInFlightChildOrders(db, row.sourceOrderId))
  ) {
    return fail(409, 'tpsl_legs_in_flight');
  }
  const siblings = row.groupId
    ? await db.query.conditionalOrders.findMany({
        where: and(
          eq(conditionalOrders.groupId, row.groupId),
          eq(conditionalOrders.kind, row.kind),
        ),
        columns: { id: true },
      })
    : [];
  const newHardStop = patch.trailing?.hardStopPrice;
  const refPrice = amendNeedsRefPrice(row, patch)
    ? ((await pendingLegAnchor(row)) ??
      (await legRefPrice(row, patch.triggerSource)))
    : undefined;
  const planned = planLegAmend({
    spec: row.spec,
    state: row.state,
    patch,
    laddered: siblings.length > 1,
    grouped: row.groupId !== null,
    actor: 'user',
    marketType: row.marketType,
    ...(refPrice !== undefined ? { refPrice } : {}),
    ...(row.expiresAt ? { expiresAtMs: row.expiresAt.getTime() } : {}),
  });
  if (!planned.ok) {
    return fail(AMEND_ERROR_STATUS[planned.error] ?? 422, planned.error);
  }
  if (
    row.spec.kind === 'entry' &&
    planned.planned.fields.includes('order.quantity') &&
    planned.planned.nextSpec.kind === 'entry'
  ) {
    const bad = await entryQuantityError(
      row,
      planned.planned.nextSpec.order.quantity,
    );
    if (bad) {
      return fail(bad === UPSTREAM_ERROR ? 502 : 422, bad);
    }
  }
  if (
    row.marketType === 'perp' &&
    row.kind === 'sl' &&
    patch.triggerPrice !== undefined &&
    row.spec.kind === 'sl' &&
    row.spec.positionSide
  ) {
    const liquidationPrice = await snapshotLiquidationPrice(
      row.exchangeAccountId,
      row.symbol,
      row.spec.positionSide,
    );
    if (
      slBeyondLiquidation({
        triggerPrice: Number(patch.triggerPrice),
        liquidationPrice,
        side: row.spec.positionSide,
      })
    ) {
      return fail(422, 'sl_beyond_liquidation');
    }
  }
  if (
    row.marketType === 'perp' &&
    newHardStop !== undefined &&
    newHardStop !== null &&
    (row.spec.kind === 'tp' || row.spec.kind === 'sl') &&
    row.spec.positionSide
  ) {
    const liquidationPrice = await snapshotLiquidationPrice(
      row.exchangeAccountId,
      row.symbol,
      row.spec.positionSide,
    );
    if (
      slBeyondLiquidation({
        triggerPrice: Number(newHardStop),
        liquidationPrice,
        side: row.spec.positionSide,
      })
    ) {
      return fail(422, 'sl_beyond_liquidation');
    }
  }
  const done = await applyLegAmend(db, {
    conditionalOrderId,
    userId,
    expectedRevision: patch.expectedRevision,
    planned: planned.planned,
    actor: 'user',
    reason: 'manual_amend',
    prevSpec: row.spec,
  });
  if (!done) {
    const why = await classifyAmendMiss(db, {
      conditionalOrderId,
      userId,
      expectedRevision: patch.expectedRevision,
    });
    const fresh = await db.query.conditionalOrders.findFirst({
      where: eq(conditionalOrders.id, conditionalOrderId),
      columns: {
        revision: true,
        marketType: true,
        kind: true,
        status: true,
        sourceOrderId: true,
        planRequestId: true,
      },
    });
    if (
      fresh &&
      (fresh.status === 'pending' || fresh.status === 'active') &&
      isOptionPositionLeg(fresh)
    ) {
      return fail(409, 'position_protection_active');
    }
    return fail(AMEND_ERROR_STATUS[why] ?? 409, why, {
      ...(fresh ? { currentRevision: fresh.revision } : {}),
    });
  }
  if (row.sourceOrderId) {
    await appendOrderAmendment(row.sourceOrderId, {
      at: Date.now(),
      kind: 'leg_amended',
      actor: 'user',
      legIds: [conditionalOrderId],
    });
  }
  console.log(
    `[audit] conditional amended user=${userId} id=${conditionalOrderId} fields=${planned.planned.fields.join(',')} fromRevision=${patch.expectedRevision}`,
  );
  return { ok: true, revision: patch.expectedRevision + 1 };
}

export function attributionPatchSql(
  attribution: {
    currentTemplate: 'custom' | { id: string; version: number };
    currentRules: StoredOptionStrategy | undefined;
  },
  amendment: OrderTpslAmendment,
): SQL {
  const withTemplate = sql`jsonb_set(${orders.tpsl}, '{currentTemplate}', ${JSON.stringify(attribution.currentTemplate)}::jsonb, true)`;
  const withRules =
    attribution.currentRules === undefined
      ? sql`(${withTemplate}) - 'currentRules'`
      : sql`jsonb_set(${withTemplate}, '{currentRules}', ${JSON.stringify(attribution.currentRules)}::jsonb, true)`;
  return sql`jsonb_set(${withRules}, '{amendments}', coalesce(${orders.tpsl}->'amendments', '[]'::jsonb) || ${JSON.stringify([amendment])}::jsonb, true)`;
}

function accountFail(resolved: { status: number; error: string }): TpslFail {
  const known: readonly TpslFail['status'][] = [404, 409, 422, 500, 502, 503];
  const status = known.find((s) => s === resolved.status) ?? 422;
  return fail(status, resolved.error);
}

async function appendOrderAmendment(
  localOrderId: string,
  amendment: OrderTpslAmendment,
): Promise<void> {
  await db.execute(sql`
    update hoko.orders
       set tpsl = jsonb_set(
             tpsl,
             '{amendments}',
             coalesce(tpsl->'amendments', '[]'::jsonb) || ${JSON.stringify([amendment])}::jsonb,
             true
           ),
           updated_at = now()
     where id = ${localOrderId}::uuid
       and tpsl is not null`);
}

async function optionPositionProtectionLive(order: {
  exchangeAccountId: string;
  symbol: string;
}): Promise<boolean> {
  const row = await db.query.conditionalOrders.findFirst({
    where: and(
      eq(conditionalOrders.exchangeAccountId, order.exchangeAccountId),
      eq(conditionalOrders.symbol, order.symbol),
      eq(conditionalOrders.marketType, 'option'),
      inArray(conditionalOrders.kind, ['tp', 'sl']),
      isNull(conditionalOrders.sourceOrderId),
      isNull(conditionalOrders.planRequestId),
      inArray(conditionalOrders.status, [...LIVE_LEG_STATUSES]),
    ),
    columns: { id: true },
  });
  return row !== undefined;
}

export type AttachTpslResult =
  | {
      ok: true;
      localOrderId: string;
      legs: number;
      to: 'custom' | { id: string; version: number };
      unusable: ('takeProfit' | 'stopLoss')[];
      skippedStages: TpslSkippedStage[];
    }
  | TpslFail;

const attachable = (o: { status: string; filledQuantity: string }) =>
  isProtectable({ status: o.status, filledBaseQty: o.filledQuantity });

async function attachOrderTpsl(
  userId: string,
  localOrderId: string,
  args: { templateId?: string | undefined; custom?: TpslRulesUpsert },
): Promise<AttachTpslResult> {
  const order = await loadOrder(userId, localOrderId);
  if (!order) return fail(404, 'order_not_found');
  if (order.marketType !== 'option') return fail(422, 'not_option_order');
  if (order.side !== 'buy') return fail(422, 'not_open_position_order');
  if (!attachable(order)) {
    return fail(422, 'order_not_open_or_filled');
  }
  if (!isOptionTradeExchange(order.exchange)) {
    return fail(422, 'exchange_not_supported');
  }
  if (hasExchangeAttachedLegs(order)) {
    return fail(422, 'exchange_attached_tpsl');
  }
  const legs = await loadLegs(localOrderId);
  if (legs.some(inManagement)) return fail(422, 'tpsl_already_active');
  if (await hasInFlightChildOrders(db, localOrderId)) {
    return fail(422, 'tpsl_already_active');
  }

  const resolvedSource = await resolveTpslSource(userId, args);
  if (!resolvedSource.ok) return resolvedSource;

  const filled = Number(order.filledQuantity);
  const useAvg = filled > 0 && Number(order.avgFillPrice) > 0;
  const anchorPremium = useAvg
    ? (order.avgFillPrice as string)
    : (order.price ?? '');
  if (!(Number(anchorPremium) > 0)) return fail(422, 'anchor_unavailable');
  const anchorSource = useAvg ? 'avg_fill' : 'order_price';

  const resolved = await resolveOptionAccount(
    userId,
    order.exchange as OptionTradeExchange,
    order.exchangeAccountId,
  );
  if ('ok' in resolved) return accountFail(resolved);

  return withTpslLocks(
    { accountId: order.exchangeAccountId, symbol: order.symbol, localOrderId },
    () =>
      attachCore({
        userId,
        order,
        source: resolvedSource.source,
        account: resolved.row,
        credentials: resolved.credentials,
        anchorPremium,
        anchorSource,
        filled,
      }),
  );
}

async function attachCore(args: {
  userId: string;
  order: OrderRow;
  source: TpslSource;
  account: typeof schema.exchangeAccounts.$inferSelect;
  credentials: Parameters<
    ReturnType<typeof getAdapter>['createPrivateClient']
  >[0];
  anchorPremium: string;
  anchorSource: 'avg_fill' | 'order_price';
  filled: number;
}): Promise<AttachTpslResult> {
  const { order, source, userId } = args;
  const { template, rules } = source;
  const localOrderId = order.id;
  const fresh = await loadLegs(localOrderId);
  if (fresh.some(inManagement)) return fail(422, 'tpsl_already_active');
  if (await hasInFlightChildOrders(db, localOrderId)) {
    return fail(422, 'tpsl_already_active');
  }
  if (await hasTriggeringLegs(db, localOrderId)) {
    return fail(409, 'tpsl_leg_triggering');
  }
  if (await optionPositionProtectionLive(order)) {
    return fail(409, 'position_protection_active');
  }

  if (args.filled > 0) {
    const client = getAdapter(order.exchange).createPrivateClient(
      args.credentials,
      optionAdapterConfig(order.exchange as OptionTradeExchange),
    );
    try {
      const positions = await withTimeout(client.getPositions('option'), 8_000);
      const pos = positions.find(
        (p) => p.ref.symbol === order.symbol && p.side === 'long',
      );
      if (!pos || !(Number(pos.quantity) > 0))
        return fail(422, 'position_gone');
    } catch (e) {
      console.warn(`[tpsl] attach position check failed: ${errMsg(e)}`);
      return fail(502, 'exchange upstream error');
    } finally {
      await client.close().catch(() => {});
    }
  }

  const deferred = postAttachLegs(rules);
  if (!deferred.length) return fail(422, 'template_invalid');

  const expiryTs = optionExpiryTsFromSymbol(order.symbol);
  const legArgs: CreateDeferredArgs = {
    userId,
    account: args.account,
    ref: optionRefOf(order),
    orderId: order.id,
    template: rules,
    deferred,
    anchorPremium: args.anchorPremium,
    legStatus: args.filled > 0 ? 'active' : 'pending',
    ...(expiryTs !== undefined ? { expiryTs } : {}),
  };
  const { specs, unusable, skippedReasons, skippedStages } =
    await planTpslLegs(legArgs);
  if (!specs.length) return fail(422, tpslPlanFailureCode(skippedReasons));

  const created = await db.transaction(async (tx) => {
    const rows = await insertTpslLegs(tx, legArgs, specs);
    if (!rows.length) return rows;
    const amendment: OrderTpslAmendment = {
      at: Date.now(),
      kind: 'tpsl_attached_later',
      actor: 'user',
      ...(template
        ? { templateId: template.id, templateVersion: template.version }
        : {}),
      to: template ? template.id : 'custom',
      legIds: rows.map((c) => c.id),
    };
    const attribution = {
      currentTemplate: template
        ? { id: template.id, version: template.version }
        : ('custom' as const),
      currentRules: template ? undefined : rules,
    };
    const snapshot: OrderTpslSnapshot | SQL = order.tpsl
      ? attributionPatchSql(attribution, amendment)
      : {
          ...(template
            ? {
                templateId: template.id,
                templateVersion: template.version,
                name: template.name,
                mode: template.mode,
              }
            : {}),
          rules,
          ...attribution,
          anchorPremium: args.anchorPremium,
          origin: 'post_attach',
          anchorSource: args.anchorSource,
          attached: [],
          deferred: rows.map((c) => ({
            leg:
              c.kind === 'tp' ? ('takeProfit' as const) : ('stopLoss' as const),
            reason: 'post_attach' as const,
          })),
          amendments: [amendment],
        };
    await tx
      .update(orders)
      .set({
        tpsl: snapshot,
        templateId: template ? template.id : null,
        templateVersion: template ? template.version : null,
        updatedAt: new Date(),
      })
      .where(eq(orders.id, order.id));
    if (template) {
      await tx
        .update(tpslTemplates)
        .set({ lastUsedAt: new Date() })
        .where(eq(tpslTemplates.id, template.id));
    }
    return rows;
  });
  if (!created.length) return fail(422, 'template_invalid');
  console.log(
    `[audit] tpsl attached user=${userId} order=${order.id} template=${template ? `${template.id}@v${template.version}` : 'custom'} legs=${created.length} anchor=${args.anchorPremium}(${args.anchorSource})`,
  );
  return {
    ok: true as const,
    localOrderId,
    legs: created.length,
    to: attributionOf(source),
    unusable,
    skippedStages,
  };
}

function errMsg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms),
    ),
  ]);
}

export const ACK_UNKNOWN_REBUILD_RETRY_MS = 30 * 60_000;

const ACK_UNKNOWN_REBUILD_LOOKBACK_MS = 24 * 3_600_000;

const tpslArrayEmpty = (key: 'attached' | 'deferred' | 'amendments'): SQL =>
  sql`coalesce(${orders.tpsl}->${sql.raw(`'${key}'`)}, '[]'::jsonb) in ('[]'::jsonb, 'null'::jsonb)`;

const ackUnknownUntouched = (): SQL =>
  sql`(${tpslArrayEmpty('attached')} and ${tpslArrayEmpty('deferred')} and ${tpslArrayEmpty('amendments')})`;

export function isTransientRebuildFailure(r: TpslFail): boolean {
  return r.status === 409 || r.status === 502 || r.status === 503;
}

export async function markAckUnknownProtectionFailed(
  orderId: string,
  rules: OrderTpslSnapshot['rules'] | undefined,
): Promise<boolean> {
  const sources = rules ? optionStrategyLegSources(rules) : {};
  const deferred: NonNullable<OrderTpslSnapshot['deferred']> = (
    ['takeProfit', 'stopLoss'] as const
  )
    .filter((leg) => sources[leg] !== undefined)
    .map((leg) => ({ leg, reason: 'platform_create_failed' as const }));
  if (!deferred.length) return false;
  const written = await db
    .update(orders)
    .set({
      tpsl: sql`jsonb_set(${orders.tpsl}, '{deferred}', ${JSON.stringify(deferred)}::jsonb, true)`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(orders.id, orderId),
        sql`${orders.tpsl} is not null`,
        ackUnknownUntouched(),
      ),
    )
    .returning({ id: orders.id });
  return written.length > 0;
}

export async function markAckUnknownSuperseded(
  orderId: string,
): Promise<boolean> {
  const amendment: OrderTpslAmendment = {
    at: Date.now(),
    kind: 'template_rebound',
    actor: 'system',
    to: 'custom',
    reason: 'position_protection',
  };
  const written = await db
    .update(orders)
    .set({
      templateId: null,
      templateVersion: null,
      tpsl: attributionPatchSql(
        { currentTemplate: 'custom', currentRules: undefined },
        amendment,
      ),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(orders.id, orderId),
        sql`${orders.tpsl} is not null`,
        ackUnknownUntouched(),
      ),
    )
    .returning({ id: orders.id });
  return written.length > 0;
}

function ackUnknownRebuildable(row: {
  status: string;
  filledQuantity: string;
}): boolean {
  return (
    row.status !== 'pending' &&
    isProtectable({ status: row.status, filledBaseQty: row.filledQuantity })
  );
}

const ackUnknownRebuildableSql = (): SQL =>
  and(ne(orders.status, 'pending'), protectableOrderSql()) as SQL;

export async function ackUnknownRebuildCandidates(
  accountId: string,
  now: number = Date.now(),
): Promise<(typeof orders.$inferSelect)[]> {
  return db
    .select()
    .from(orders)
    .where(
      and(
        eq(orders.exchangeAccountId, accountId),
        eq(orders.marketType, 'option'),
        eq(orders.rejectReason, 'ack_unknown'),
        eq(orders.side, 'buy'),
        sql`${orders.templateId} is not null`,
        sql`${orders.tpsl} is not null`,
        ackUnknownRebuildableSql(),
        gt(orders.createdAt, new Date(now - ACK_UNKNOWN_REBUILD_LOOKBACK_MS)),
        ackUnknownUntouched(),
      ),
    );
}

export type AckUnknownRebuildOutcome =
  | 'rebuilt'
  | 'skipped'
  | 'superseded'
  | 'retry'
  | 'failed';

export async function rebuildProtectionAfterAckUnknown(
  row: typeof orders.$inferSelect,
  opts: { now?: number; attach?: typeof attachOrderTpsl } = {},
): Promise<AckUnknownRebuildOutcome> {
  if (row.rejectReason !== 'ack_unknown') return 'skipped';
  if (row.side !== 'buy' || !row.templateId || !row.tpsl) return 'skipped';
  if (
    (row.tpsl.attached?.length ?? 0) > 0 ||
    (row.tpsl.deferred?.length ?? 0) > 0 ||
    (row.tpsl.amendments?.length ?? 0) > 0
  ) {
    return 'skipped';
  }
  if (!ackUnknownRebuildable(row)) return 'skipped';
  const now = opts.now ?? Date.now();
  const attach = opts.attach ?? attachOrderTpsl;
  const r: AttachTpslResult = await attach(row.userId, row.id, {
    templateId: row.templateId,
  }).catch((e: unknown) => {
    console.warn(
      `[option-sync] ack_unknown order protection rebuild threw order=${row.id}: ${errMsg(e)}`,
    );
    return fail(502, 'rebuild_threw');
  });
  if (r.ok) {
    console.log(
      `[audit] ack_unknown order protection rebuilt order=${row.id} symbol=${row.symbol} legs=${r.legs}`,
    );
    return 'rebuilt';
  }
  if (r.error === 'tpsl_already_active') return 'skipped';
  if (r.error === 'position_protection_active') {
    const detached = await markAckUnknownSuperseded(row.id).catch(
      (e: unknown) => {
        console.warn(
          `[option-sync] ack_unknown superseded mark not written order=${row.id}: ${errMsg(e)}`,
        );
        return false;
      },
    );
    console.log(
      `[audit] ack_unknown order protection rebuild superseded by position protection set order=${row.id} symbol=${row.symbol} detached=${detached}`,
    );
    return detached ? 'superseded' : 'skipped';
  }
  const withinWindow =
    now - row.createdAt.getTime() < ACK_UNKNOWN_REBUILD_RETRY_MS;
  if (isTransientRebuildFailure(r) && withinWindow) {
    console.warn(
      `[option-sync] ack_unknown order protection rebuild deferred to next round order=${row.id} symbol=${row.symbol} status=${r.status} error=${r.error}`,
    );
    return 'retry';
  }
  console.error(
    `[ALERT][option-sync] ack_unknown order protection rebuild failed order=${row.id} symbol=${row.symbol} status=${r.status} error=${r.error}${isTransientRebuildFailure(r) ? ' (retry window exhausted)' : ''}`,
  );
  const marked = await markAckUnknownProtectionFailed(
    row.id,
    row.tpsl.rules,
  ).catch((e: unknown) => {
    console.error(
      `[ALERT][option-sync] ack_unknown protection failure mark not written order=${row.id}: ${errMsg(e)}`,
    );
    return false;
  });
  return marked ? 'failed' : 'skipped';
}

export async function rebuildAckUnknownProtectionForAccount(
  accountId: string,
): Promise<void> {
  const rows = await ackUnknownRebuildCandidates(accountId);
  for (const row of rows) {
    await rebuildProtectionAfterAckUnknown(row).catch((e: unknown) => {
      console.error(
        `[ALERT][option-sync] ack_unknown protection rebuild crashed order=${row.id}: ${errMsg(e)}`,
      );
    });
  }
}

setAckUnknownProtectionHook(rebuildAckUnknownProtectionForAccount);
