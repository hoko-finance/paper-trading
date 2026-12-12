import { createHash } from 'node:crypto';
import { schema } from '@hoko/db';
import {
  AuthError,
  derivedClientOrderId,
  type ExchangeCredentials,
  generateClientOrderId,
  getAdapter,
  InvalidOrderError,
  NormalizedError,
  OrderGoneError,
  PermissionError,
  type PerpLeverageSetting,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import type {
  AccountModeBlocker,
  AdjustPerpMarginRequest,
  AmendPerpOrderRequest,
  Balance,
  CancelPerpOrderRequest,
  ChasePerpOrderRequest,
  ChasePerpOrderResult,
  ClosePerpPositionRequest,
  ConditionalSpec,
  ConflictOrderRef,
  ExchangeId,
  InstrumentRef,
  Order,
  PerpAccountEligibility,
  PerpAccountSummary,
  PerpFeeRateInfo,
  PerpFeeRateQuery,
  PerpLeverageInfo,
  PerpLeverageQuery,
  PerpMaxOpenInfo,
  PerpMaxOpenRequest,
  PerpOrderRequest,
  PerpOrderResult,
  PerpReverseResult,
  PerpReverseSkipReason,
  PerpTpslLeg,
  Position,
  ReversePerpPositionRequest,
  SetPerpLeverageRequest,
  SwitchPerpAccountModeRequest,
} from '@hoko/schemas';
import {
  PERP_CHASE_RAW_KEY,
  perpCloseDigestInput,
  perpLeverage,
  perpOrderDigestInput,
  perpTpslLeg,
  readPerpChase,
  tpslAnchorPrice,
} from '@hoko/schemas';
import { captureError, trackEvent } from '@hoko/telemetry';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { pickAccountRow } from './account-pick';
import { authFailureCode } from './auth-failure';
import {
  cancelPerpLegsAfterPositionClosed,
  insertTpslLegs,
} from './conditional-orders';
import { db } from './db';
import {
  decimalString,
  gridDecimalString,
  PRICE_DP,
  QTY_DP,
  subtractDecimalStrings,
} from './decimal';
import {
  DUPLICATE_REASON,
  isDuplicateClientOrderId,
  reconcileDuplicateOrder,
} from './duplicate-clordid';
import { closeLockKey, withLock } from './lock';
import { cached, getPublicClient, marketEnvTag } from './market';
import { notifyInlineFill } from './notify-events';
import {
  type Fail,
  isUniqueViolation,
  marketCircuitOpen,
  OPEN_STATUSES,
  optionAdapterConfig,
  resolveOptionAccount,
  upstreamMsg,
  withTimeout,
} from './option-order';
import { settleOrdersWithFillNotify } from './order-settle';
import { planPerpTemplateTpsl, type planPerpTpsl } from './perp-tpsl';
import { amendAckUnknown } from './perp-tpsl-amendments';
import {
  type OpeningCarrierConflict,
  openingCarrierConflict,
} from './perp-tpsl-carrier-gate';
import {
  isPreWriteTimeout,
  PRE_WRITE_TIMEOUT,
  PRE_WRITE_TIMEOUT_STATUS,
  rejectedReplayStatus,
} from './pre-write-timeout';
import { markMirrorPatched } from './snapshot-watermark';

const { exchangeAccounts, orders, tpslTemplates } = schema;

export const PERP_TRADE_EXCHANGES = ['okx', 'bitget'] as const;
export type PerpTradeExchange = (typeof PERP_TRADE_EXCHANGES)[number];

export function isPerpTradeExchange(
  exchange: ExchangeId,
): exchange is PerpTradeExchange {
  return (PERP_TRADE_EXCHANGES as readonly ExchangeId[]).includes(exchange);
}

const fail = (status: Fail['status'], error: string): Fail => ({
  ok: false,
  status,
  error,
});

const PLACE_TIMEOUT_MS = 10_000;
const READ_TIMEOUT_MS = 8_000;
const TPSL_VERIFY_TIMEOUT_MS = 4_000;

const CLOSE_LOCK_TTL_MS = 150_000;

const CONFLICT_CANCEL_MAX = 5;

const MIN_BASE_QTY = 1e-9;

export type PlacePerpOrderResult = { ok: true; result: PerpOrderResult } | Fail;

function perpRef(exchange: PerpTradeExchange, symbol: string): InstrumentRef {
  return { exchange, marketType: 'perp', symbol };
}

async function resolveAccount(
  userId: string,
  exchange: PerpTradeExchange,
  accountId: string | undefined,
): Promise<
  | {
      row: typeof exchangeAccounts.$inferSelect;
      credentials: ExchangeCredentials;
    }
  | Fail
> {
  return resolveOptionAccount(userId, exchange, accountId);
}

function privateClient(
  exchange: PerpTradeExchange,
  credentials: ExchangeCredentials,
): PrivateTradingClient {
  return getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
}

export async function readPerpLeverage(
  exchange: PerpTradeExchange,
  credentials: ExchangeCredentials,
  ref: InstrumentRef,
  marginMode: 'cross' | 'isolated',
): Promise<PerpLeverageSetting | undefined> {
  const client = privateClient(exchange, credentials);
  try {
    if (!client.getLeverage) return undefined;
    return await withTimeout(
      client.getLeverage(ref, marginMode),
      READ_TIMEOUT_MS,
    );
  } finally {
    await client.close().catch(() => {});
  }
}

function readErrorCode(e: unknown): string {
  if (e instanceof AuthError) return authFailureCode(e);
  if (e instanceof PermissionError) return 'trade_permission_missing';
  return 'exchange_unavailable';
}

export function leverageFailure(e: unknown): {
  status: 409 | 422 | 502;
  reason: string;
} {
  if (isPreWriteTimeout(e)) {
    return { status: PRE_WRITE_TIMEOUT_STATUS, reason: PRE_WRITE_TIMEOUT };
  }
  if (e instanceof InvalidOrderError) return { status: 422, reason: e.reason };
  if (e instanceof PermissionError) {
    return { status: 422, reason: 'trade_permission_missing' };
  }
  if (e instanceof AuthError)
    return { status: 422, reason: authFailureCode(e) };
  return { status: 502, reason: 'leverage_not_applied' };
}

export function captureLeverageFailure(
  e: unknown,
  ctx: LeverageFailureContext,
): void {
  captureError(e, leverageTelemetry(e, ctx));
}

export type LeverageFailureContext = {
  reason: string;
  exchange: PerpTradeExchange;
  symbol: string;
  marginMode: string;
  leverage: number;
};

export function leverageTelemetry(
  e: unknown,
  ctx: LeverageFailureContext,
): Record<string, unknown> {
  return {
    source: 'perp-leverage',
    level:
      ctx.reason === 'leverage_not_applied' ||
      ctx.reason === 'leverage_partially_applied'
        ? 'error'
        : 'warning',
    reason: ctx.reason,
    exchange: ctx.exchange,
    symbol: ctx.symbol,
    margin_mode: ctx.marginMode,
    leverage: ctx.leverage,
    exchange_code: e instanceof NormalizedError ? e.raw?.code : undefined,
  };
}

export async function getPerpAccountSummary(
  userId: string,
  exchange: ExchangeId,
  accountId: string | undefined,
): Promise<PerpAccountSummary> {
  if (!isPerpTradeExchange(exchange)) {
    return { error: 'exchange_not_supported' };
  }
  const resolved = await resolveAccount(userId, exchange, accountId);
  if ('ok' in resolved) return { error: resolved.error };
  const { row, credentials } = resolved;
  const base = {
    accountId: row.id,
    exchange,
    simulated: row.simulated,
    marginCurrency: 'USDT',
  };
  const client = privateClient(exchange, credentials);
  try {
    const margin = await withTimeout(accountMargin(client), READ_TIMEOUT_MS);
    const equityUsd = Number(margin.equityUsd ?? 0);
    return {
      ...base,
      availableMargin: margin.available ?? '0',
      ...(margin.walletBalance !== undefined
        ? { walletBalance: margin.walletBalance }
        : {}),
      equityUsd: equityUsd >= 0.01 ? decimalString(equityUsd, 2) : '0',
      ...(await perpEligibility(client, row.id)),
    };
  } catch (e) {
    console.warn(
      `[perp] balances unavailable account=${row.id}: ${e instanceof Error ? e.message : e}`,
    );
    return { ...base, error: readErrorCode(e) };
  } finally {
    await client.close().catch(() => {});
  }
}

async function accountMargin(
  client: PrivateTradingClient,
): Promise<{ available?: string; equityUsd?: string; walletBalance?: string }> {
  if (client.getAccountMargin) return client.getAccountMargin();
  const balances = await client.getBalances();
  const usdt = balances.find((b: Balance) => b.currency === 'USDT');
  const equityUsd = balances.reduce(
    (sum: number, b: Balance) => sum + Number(b.usdValue ?? 0),
    0,
  );
  return {
    ...(usdt?.available !== undefined ? { available: usdt.available } : {}),
    ...(usdt?.walletBalance !== undefined
      ? { walletBalance: usdt.walletBalance }
      : {}),
    equityUsd: String(equityUsd),
  };
}

async function perpEligibility(
  client: PrivateTradingClient,
  accountId: string,
): Promise<{ eligibility?: PerpAccountEligibility }> {
  if (!client.getTradingEligibility) return {};
  try {
    const e = await withTimeout(
      client.getTradingEligibility('perp'),
      READ_TIMEOUT_MS,
    );
    return { eligibility: e };
  } catch (err) {
    console.warn(
      `[perp] eligibility unavailable account=${accountId}: ${err instanceof Error ? err.message : err}`,
    );
    return {};
  }
}

const CLEANUP_BLOCKERS: ReadonlySet<AccountModeBlocker> = new Set([
  'open_orders',
  'option_positions',
  'positions',
  'borrowings',
]);

export function blockedSwitchReason(
  codes: readonly AccountModeBlocker[] | undefined,
): string {
  if (codes?.includes('not_eligible')) {
    return 'ACCOUNT_MODE_SWITCH_NOT_ELIGIBLE';
  }
  if (codes?.some((c) => CLEANUP_BLOCKERS.has(c))) {
    return 'ACCOUNT_MODE_SWITCH_REQUIRES_CLEANUP';
  }
  return 'account_mode_switch_blocked';
}

export async function switchPerpAccountMode(
  userId: string,
  req: SwitchPerpAccountModeRequest,
): Promise<PerpMutationResult> {
  const { exchange } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;
  const client = privateClient(exchange, credentials);
  try {
    if (!client.switchAccountMode || !client.getTradingEligibility) {
      return fail(501, 'account_mode_switch_not_supported');
    }
    const eligibility = await withTimeout(
      client.getTradingEligibility('perp'),
      READ_TIMEOUT_MS,
    );
    if (eligibility.eligible) return { ok: true };
    if (!eligibility.switchable) {
      return fail(422, blockedSwitchReason(eligibility.blockedCodes));
    }
    await withTimeout(client.switchAccountMode('perp'), READ_TIMEOUT_MS);
    console.log(
      `[audit] perp account mode switched user=${userId} exchange=${exchange} account=${account.id} from=${eligibility.mode ?? '?'} simulated=${account.simulated}`,
    );
    return { ok: true };
  } catch (e) {
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    console.warn(
      `[perp] account mode switch failed user=${userId} exchange=${exchange}: ${e instanceof Error ? e.message : e}`,
    );
    return fail(502, upstreamMsg(e));
  } finally {
    await client.close().catch(() => {});
  }
}

interface PerpMeta {
  lotSize: number;
  minTradeSize: number;
  tickSize: number;
  maxLeverage: number;
  inverse: boolean;
}

class InstrumentNotFound extends Error {}

export async function perpInstrumentMeta(
  exchange: PerpTradeExchange,
  symbol: string,
  simulated: boolean,
): Promise<PerpMeta> {
  const tag = marketEnvTag(exchange, simulated);
  return cached(`perp:inst:${exchange}${tag}:${symbol}`, 60_000, async () => {
    const found = (
      await getPublicClient(exchange, { simulated }).getInstruments('perp')
    ).find((i) => i.ref.symbol === symbol);
    if (!found) throw new InstrumentNotFound();
    return {
      lotSize: Number(found.lotSize),
      minTradeSize: Number(found.minTradeSize),
      tickSize: Number(found.tickSize),
      maxLeverage: found.perp?.maxLeverage ?? 0,
      inverse: found.perp?.inverse ?? false,
    };
  });
}

export function isInversePerp(meta: PerpMeta): boolean {
  return meta.inverse;
}

interface PlaceOpts {
  idempotencyKey?: string;
}

export interface ClosePerpOpts extends PlaceOpts {
  onSideFlat?: (args: {
    credentials: ExchangeCredentials;
    account: { id: string; exchange: ExchangeId };
    symbol: string;
    positionSide: 'long' | 'short';
    marginMode: 'cross' | 'isolated' | undefined;
  }) => Promise<unknown>;
}

export async function placePerpOrder(
  userId: string,
  req: PerpOrderRequest,
  opts: PlaceOpts = {},
): Promise<PlacePerpOrderResult> {
  const { exchange, symbol } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (req.type === 'limit' && !(Number(req.price) > 0)) {
    return fail(422, 'limit_price_required');
  }

  const resolved = await resolveAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  if (opts.idempotencyKey) {
    const clOrdId = derivedClientOrderId(userId, opts.idempotencyKey);
    const existing = await db.query.orders.findFirst({
      where: and(eq(orders.clientOrderId, clOrdId), eq(orders.userId, userId)),
    });
    if (existing) {
      return replayPerpOrder(
        userId,
        clOrdId,
        req,
        account.simulated,
        createHash('sha256').update(perpOrderDigestInput(req)).digest('hex'),
      );
    }
  }

  if (await marketCircuitOpen(exchange)) {
    return fail(422, 'exchange_market_unavailable');
  }

  const ref = perpRef(exchange, symbol);
  let meta: PerpMeta;
  try {
    meta = await perpInstrumentMeta(exchange, symbol, account.simulated);
  } catch (e) {
    if (e instanceof InstrumentNotFound) return fail(422, 'contract_not_found');
    return fail(502, upstreamMsg(e));
  }
  if (isInversePerp(meta)) return fail(422, 'inverse_contract_not_supported');

  const qty = Number(req.quantity);
  if (!(qty > MIN_BASE_QTY)) return fail(422, 'invalid_quantity');
  if (meta.minTradeSize > 0 && qty < meta.minTradeSize) {
    return fail(422, 'MIN_SIZE_NOT_MET');
  }
  if (req.leverage !== undefined && meta.maxLeverage > 0) {
    if (req.leverage > meta.maxLeverage) return fail(422, 'LEVERAGE_EXCEEDED');
  }

  let anchorPrice = req.price;
  if (req.templateId) {
    let mark: number;
    try {
      const ticker = await cached(
        `perp:mark:${exchange}${marketEnvTag(exchange, account.simulated)}:${symbol}`,
        1_500,
        () =>
          getPublicClient(exchange, { simulated: account.simulated }).getTicker(
            ref,
          ),
      );
      mark = Number(ticker.markPrice ?? ticker.last);
    } catch {
      return fail(422, 'tpsl_anchor_unavailable');
    }
    if (!(mark > 0) || !Number.isFinite(mark))
      return fail(422, 'tpsl_anchor_unavailable');
    anchorPrice = decimalString(
      tpslAnchorPrice(
        req.side,
        req.type === 'limit' ? Number(req.price) : undefined,
        mark,
      ),
      PRICE_DP,
    );
  }

  let template: typeof tpslTemplates.$inferSelect | undefined;
  let tpslPlan: ReturnType<typeof planPerpTpsl> | undefined;
  let platformSpecs: ConditionalSpec[] | undefined;
  let platformLegs: PerpTpslLeg[] | undefined;
  if (req.templateId) {
    const found = await db.query.tpslTemplates.findFirst({
      where: and(
        eq(tpslTemplates.id, req.templateId),
        eq(tpslTemplates.userId, userId),
      ),
    });
    if (!found || found.deletedAt) return fail(422, 'template_not_found');
    if (found.scope !== 'perp') return fail(422, 'template_scope_mismatch');
    const planned = await planPerpTemplateTpsl({
      template: found,
      side: req.side,
      qty,
      anchorPrice: anchorPrice ?? '0',
      tickSize: meta.tickSize,
      marginMode: req.marginMode,
      nativeAvailable:
        getAdapter(exchange).capabilities.orders.attachedTpSl.perp,
      leverage: {
        known: req.leverage,
        side: leveragePosSide(req),
        read: () =>
          readPerpLeverage(exchange, credentials, ref, req.marginMode),
      },
    });
    if (!planned.ok) return fail(planned.status, planned.reason);
    template = found;
    tpslPlan = planned.tpslPlan;
    platformSpecs = planned.platformSpecs;
    platformLegs = planned.platformLegs;
  }

  if (template) {
    const probe = privateClient(exchange, credentials);
    let carrierConflict: OpeningCarrierConflict | undefined;
    try {
      carrierConflict = await openingCarrierConflict({
        client: probe,
        accountId: account.id,
        exchange,
        vehicle: 'order',
        positionMode: account.perpPositionMode,
        symbol,
        openSide: req.side,
        carrier: platformSpecs ? 'platform' : 'native',
      });
    } finally {
      await probe.close().catch(() => {});
    }
    if (carrierConflict) {
      return fail(
        carrierConflict === 'carrier_check_unavailable' ? 502 : 422,
        carrierConflict,
      );
    }
  }

  const clientOrderId = opts.idempotencyKey
    ? derivedClientOrderId(userId, opts.idempotencyKey)
    : generateClientOrderId();
  const requestDigest = opts.idempotencyKey
    ? createHash('sha256').update(perpOrderDigestInput(req)).digest('hex')
    : undefined;

  const client = privateClient(exchange, credentials);
  try {
    let pending: typeof orders.$inferSelect | undefined;
    try {
      [pending] = await db
        .insert(orders)
        .values({
          userId,
          exchangeAccountId: account.id,
          exchange,
          simulated: account.simulated,
          marketType: 'perp',
          symbol,
          clientOrderId,
          side: req.side,
          type: req.type,
          price: req.type === 'limit' ? req.price : null,
          quantity: req.quantity,
          reduceOnly: req.reduceOnly ?? false,
          marginMode: req.marginMode,
          ...(req.leverage !== undefined ? { leverage: req.leverage } : {}),
          ...(req.ttlMinutes !== undefined
            ? { ttlMinutes: req.ttlMinutes }
            : {}),
          ...(req.type === 'limit' &&
          req.timeInForce &&
          req.timeInForce !== 'gtc'
            ? { timeInForce: req.timeInForce }
            : {}),
          templateId: template?.id,
          templateVersion: template?.version,
          ...(requestDigest ? { requestDigest } : {}),
          raw: {
            marginMode: req.marginMode,
            leverage: req.leverage,
            timeInForce: req.timeInForce ?? null,
            tpsl: tpslPlan?.ok ? tpslPlan.plan.legs : (platformLegs ?? null),
            ...(platformLegs ? { tpslCarrier: 'platform' as const } : {}),
            ...((tpslPlan?.ok && tpslPlan.plan.legs.length) || platformLegs
              ? {
                  tpslAnchorPrice: anchorPrice,
                  tpslAnchorSource: 'order_price' as const,
                }
              : {}),
          },
        })
        .returning();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return replayPerpOrder(
        userId,
        clientOrderId,
        req,
        account.simulated,
        requestDigest,
      );
    }
    if (!pending) return fail(502, 'order_persist_failed');
    const pendingId = pending.id;

    const protectAccepted = async (
      exchangeOrderId: string,
    ): Promise<PerpTpslLeg[] | undefined> => {
      const legs = tpslPlan?.ok ? tpslPlan.plan.legs : undefined;
      if (legs?.length && client.getAttachedTpslState) {
        return verifyAttachedTpsl(
          client,
          ref,
          exchangeOrderId,
          legs,
          pendingId,
        );
      }
      if (platformSpecs && platformLegs && template) {
        try {
          await insertTpslLegs(
            db,
            { userId, account, ref, orderId: pendingId },
            platformSpecs,
          );
          return platformLegs.map((l) => ({ ...l, registered: true }));
        } catch (e) {
          console.error(
            `[ALERT][perp-order] platform tpsl legs create FAILED order=${pendingId}: ${e instanceof Error ? e.message : e}`,
          );
          return platformLegs.map((l) => ({ ...l, registered: false }));
        }
      }
      return legs;
    };

    if (req.leverage !== undefined) {
      try {
        await withTimeout(
          client.setLeverage(
            ref,
            req.leverage,
            req.marginMode,
            leveragePosSide(req),
          ),
          READ_TIMEOUT_MS,
        );
      } catch (e) {
        console.warn(
          `[perp] set leverage failed account=${account.id} symbol=${symbol}: ${e instanceof Error ? e.message : e}`,
        );
        const { status, reason } = leverageFailure(e);
        captureLeverageFailure(e, {
          reason,
          exchange,
          symbol,
          marginMode: req.marginMode,
          leverage: req.leverage,
        });
        await db
          .update(orders)
          .set({
            status: 'rejected',
            rejectReason: reason,
            updatedAt: new Date(),
            raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({
              error: e instanceof Error ? e.message : String(e),
            })}::jsonb`,
          })
          .where(eq(orders.id, pending.id))
          .catch(() => {});
        return fail(status, reason);
      }
    }

    try {
      if (platformSpecs && tpslPlan?.ok) {
        console.error(
          `[ALERT][perp-order] tpsl carrier invariant violated template=${template?.id} order=${pending.id}`,
        );
        await db
          .update(orders)
          .set({
            status: 'rejected',
            rejectReason: 'tpsl_carrier_conflict',
            updatedAt: new Date(),
          })
          .where(eq(orders.id, pending.id))
          .catch(() => {});
        return fail(422, 'tpsl_carrier_conflict');
      }
      const placed = await withTimeout(
        client.placeOrder({
          ref,
          side: req.side,
          type: req.type,
          quantity: req.quantity,
          ...(req.type === 'limit' ? { price: req.price } : {}),
          ...(req.type === 'limit'
            ? {
                priceRounding: (req.side === 'buy' ? 'down' : 'up') as
                  | 'down'
                  | 'up',
              }
            : {}),
          ...(req.type === 'limit' &&
          req.timeInForce &&
          req.timeInForce !== 'gtc'
            ? { timeInForce: req.timeInForce }
            : {}),
          marginMode: req.marginMode,
          clientOrderId,
          ...(req.reduceOnly ? { reduceOnly: true } : {}),
          ...(tpslPlan?.ok && tpslPlan.plan.legs.length
            ? { attached: tpslPlan.plan.attached }
            : {}),
        }),
        PLACE_TIMEOUT_MS,
      );

      const verifiedLegs = await protectAccepted(placed.orderId);

      await db
        .update(orders)
        .set({
          exchangeOrderId: placed.orderId,
          status: placed.status,
          updatedAt: new Date(),
          raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({
            marginMode: req.marginMode,
            leverage: req.leverage,
            timeInForce: req.timeInForce ?? null,
            tpsl: verifiedLegs ?? null,
            exchangeOrder: placed,
          })}::jsonb`,
        })
        .where(eq(orders.id, pending.id));

      let entryStatus = placed.status;
      let entryFilled =
        Number(placed.filledQuantity) > 0 ? placed.filledQuantity : undefined;
      let entryAvgPx = entryFilled
        ? (placed.avgFillPrice ?? undefined)
        : undefined;
      const settlesImmediately =
        req.type === 'market' ||
        req.timeInForce === 'ioc' ||
        req.timeInForce === 'fok';
      if (settlesImmediately && !entryFilled) {
        const final = await confirmPerpIocOutcome(
          client,
          ref,
          placed.orderId,
        ).catch(() => null);
        const settledFill = final && Number(final.filledQuantity) > 0;
        if (final && (settledFill || isTerminalOrderStatus(final.status))) {
          entryStatus = final.status;
          if (settledFill) {
            entryFilled = final.filledQuantity;
            entryAvgPx = final.avgFillPrice ?? undefined;
          }
          await db
            .update(orders)
            .set({
              status: entryStatus,
              ...(settledFill
                ? {
                    filledQuantity: entryFilled,
                    avgFillPrice: entryAvgPx ?? null,
                  }
                : {}),
              updatedAt: new Date(),
            })
            .where(eq(orders.id, pending.id))
            .catch((e) => {
              console.warn(
                `[perp] entry fill sync failed order=${pending.id}: ${e instanceof Error ? e.message : e}`,
              );
            });
          if (settledFill) {
            notifyInlineFill(pending, {
              filledQuantity: final.filledQuantity,
              avgFillPrice: final.avgFillPrice,
              status: final.status,
              filledAt: final.updatedTs,
            });
          }
        }
      }

      if (template) {
        await db
          .update(tpslTemplates)
          .set({ lastUsedAt: new Date() })
          .where(eq(tpslTemplates.id, template.id))
          .catch((e) => {
            console.warn(
              `[perp] template lastUsedAt update failed id=${template.id}: ${e instanceof Error ? e.message : e}`,
            );
          });
      }
      console.log(
        `[audit] perp order placed user=${userId} exchange=${exchange} order=${pending.id} clOrdId=${clientOrderId} exOrdId=${placed.orderId} symbol=${symbol} side=${req.side} type=${req.type} qty=${req.quantity} lev=${req.leverage ?? '-'} mode=${req.marginMode} reduceOnly=${req.reduceOnly ?? false} simulated=${account.simulated}`,
      );

      return {
        ok: true,
        result: {
          orderId: pending.id,
          clientOrderId,
          exchangeOrderId: placed.orderId,
          exchange,
          symbol,
          side: req.side,
          type: req.type,
          ...(req.type === 'limit' && req.price ? { price: req.price } : {}),
          quantity: req.quantity,
          status: entryStatus,
          ...(entryFilled ? { filledQuantity: entryFilled } : {}),
          ...(entryAvgPx ? { avgFillPrice: entryAvgPx } : {}),
          reduceOnly: req.reduceOnly ?? false,
          marginMode: req.marginMode,
          ...(req.leverage !== undefined ? { leverage: req.leverage } : {}),
          ...(pending.ttlMinutes ? { ttlMinutes: pending.ttlMinutes } : {}),
          simulated: account.simulated,
          ...(template && (tpslPlan?.ok || platformLegs)
            ? {
                tpsl: {
                  templateId: template.id,
                  templateVersion: template.version,
                  attached:
                    verifiedLegs ??
                    (tpslPlan?.ok ? tpslPlan.plan.legs : (platformLegs ?? [])),
                },
              }
            : {}),
        },
      };
    } catch (err) {
      return finalizeFailedOrder(pending.id, err, userId, {
        client,
        ref,
        clientOrderId,
        onPlaced: async (found) => {
          const legs = await protectAccepted(found.orderId);
          if (!legs) return;
          await db
            .update(orders)
            .set({
              raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify(
                { tpsl: legs },
              )}::jsonb`,
              updatedAt: new Date(),
            })
            .where(eq(orders.id, pendingId));
        },
        replay: () =>
          replayPerpOrder(
            userId,
            clientOrderId,
            req,
            account.simulated,
            requestDigest,
          ),
      });
    }
  } finally {
    await client.close().catch(() => {});
  }
}

async function finalizeFailedOrder<R>(
  localOrderId: string,
  err: unknown,
  userId: string,
  dup?: {
    client: PrivateTradingClient;
    ref: InstrumentRef;
    clientOrderId: string;
    onPlaced?: (found: Order) => Promise<void>;
    replay: () => Promise<R>;
  },
): Promise<Fail | R> {
  if (dup && isDuplicateClientOrderId(err)) {
    const lookup = await reconcileDuplicateOrder({
      client: dup.client,
      ref: dup.ref,
      localOrderId,
      clientOrderId: dup.clientOrderId,
      err,
      withTimeout: (p) => withTimeout(p, 8_000),
      tag: 'perp',
    });
    trackEvent('order_duplicate_reconciled', {
      market_type: 'perp',
      state: lookup.state,
    });
    if (lookup.state === 'placed') {
      await dup.onPlaced?.(lookup.found).catch((e) => {
        console.error(
          `[ALERT][perp-order] post-accept protection after duplicate reconcile FAILED order=${localOrderId}: ${e instanceof Error ? e.message : e}`,
        );
      });
      return dup.replay();
    }
    if (lookup.state === 'gone') return fail(422, DUPLICATE_REASON);
    return { ...fail(502, upstreamMsg(err)), ackUnknown: true };
  }
  const notSubmitted = isPreWriteTimeout(err);
  const rejected =
    notSubmitted ||
    err instanceof InvalidOrderError ||
    err instanceof AuthError ||
    err instanceof PermissionError;
  const rejectReason = notSubmitted
    ? PRE_WRITE_TIMEOUT
    : rejected
      ? err instanceof InvalidOrderError
        ? err.reason
        : err.name
      : 'ack_unknown';
  trackEvent(rejected ? 'order_rejected' : 'order_ack_unknown', {
    market_type: 'perp',
    reject_reason: rejectReason,
    error_type: err instanceof Error ? err.name : 'unknown',
  });
  await db
    .update(orders)
    .set({
      ...(rejected ? { status: 'rejected' as const } : {}),
      rejectReason,
      updatedAt: new Date(),
      raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({
        error: err instanceof Error ? err.message : String(err),
      })}::jsonb`,
    })
    .where(eq(orders.id, localOrderId))
    .catch(() => {});
  console.warn(
    `[perp] place failed user=${userId} order=${localOrderId} outcome=${rejected ? 'rejected' : 'ack_unknown'} error=${err instanceof Error ? `${err.name}: ${err.message}` : err}`,
  );
  if (notSubmitted) return fail(PRE_WRITE_TIMEOUT_STATUS, PRE_WRITE_TIMEOUT);
  if (err instanceof InvalidOrderError) return fail(422, err.reason);
  if (err instanceof AuthError) return fail(422, authFailureCode(err));
  if (err instanceof PermissionError)
    return fail(422, 'trade_permission_missing');
  return { ...fail(502, upstreamMsg(err)), ackUnknown: true };
}

function replayTpsl(row: {
  templateId: string | null;
  templateVersion: number | null;
  raw: unknown;
}): PerpOrderResult['tpsl'] | undefined {
  if (!row.templateId || row.templateVersion === null) return undefined;
  const parsed = readFrozenTpslLegs(row.raw);
  if (!parsed) return undefined;
  return {
    templateId: row.templateId,
    templateVersion: row.templateVersion,
    attached: parsed,
  };
}

async function verifyAttachedTpsl(
  client: PrivateTradingClient,
  ref: InstrumentRef,
  orderId: string,
  legs: PerpTpslLeg[],
  localOrderId: string,
): Promise<PerpTpslLeg[]> {
  let state: { takeProfit?: boolean; stopLoss?: boolean };
  try {
    state = await withTimeout(
      client.getAttachedTpslState?.(ref, orderId) ?? Promise.resolve({}),
      TPSL_VERIFY_TIMEOUT_MS,
    );
  } catch (e) {
    console.warn(
      `[perp-order] tpsl verify failed order=${localOrderId}: ${
        e instanceof Error ? e.message : e
      }`,
    );
    return legs;
  }
  const verified = legs.map((l) =>
    state[l.leg] === undefined ? l : { ...l, registered: state[l.leg] },
  );
  const missing = verified.filter((l) => l.registered === false);
  if (missing.length) {
    console.error(
      `[perp-order] exchange did not register attached tpsl order=${localOrderId} legs=${missing
        .map((l) => l.leg)
        .join(',')}`,
    );
  }
  return verified;
}

export function readFrozenTpslLegs(raw: unknown): PerpTpslLeg[] | undefined {
  const parsed = perpTpslLeg
    .array()
    .safeParse((raw as { tpsl?: unknown } | null)?.tpsl);
  return parsed.success && parsed.data.length > 0 ? parsed.data : undefined;
}

async function replayPerpOrder(
  userId: string,
  clientOrderId: string,
  req: PerpOrderRequest,
  simulated: boolean,
  requestDigest?: string,
): Promise<PlacePerpOrderResult> {
  const existing = await db.query.orders.findFirst({
    where: and(
      eq(orders.clientOrderId, clientOrderId),
      eq(orders.userId, userId),
    ),
  });
  if (!existing) return fail(502, 'order_persist_failed');
  if (
    requestDigest &&
    existing.requestDigest &&
    existing.requestDigest !== requestDigest
  ) {
    console.warn(
      `[perp] idempotency conflict user=${userId} clOrdId=${clientOrderId} order=${existing.id}`,
    );
    return fail(409, 'idempotency_conflict');
  }
  console.log(
    `[audit] perp order idempotent replay user=${userId} order=${existing.id} clOrdId=${clientOrderId}`,
  );
  if (existing.status === 'rejected') {
    return fail(
      rejectedReplayStatus(existing.rejectReason),
      existing.rejectReason ?? 'order_rejected',
    );
  }
  if (!existing.exchangeOrderId) {
    return { ...fail(502, 'ack_unknown'), ackUnknown: true };
  }
  const tpsl = replayTpsl(existing);
  return {
    ok: true,
    result: {
      orderId: existing.id,
      clientOrderId,
      exchangeOrderId: existing.exchangeOrderId,
      exchange: req.exchange,
      symbol: req.symbol,
      side: existing.side,
      type: existing.type,
      ...(existing.price ? { price: existing.price } : {}),
      quantity: existing.quantity,
      status: existing.status,
      reduceOnly: existing.reduceOnly,
      marginMode: req.marginMode,
      ...(req.leverage !== undefined ? { leverage: req.leverage } : {}),
      ...(existing.ttlMinutes ? { ttlMinutes: existing.ttlMinutes } : {}),
      simulated,
      ...(tpsl ? { tpsl } : {}),
    },
  };
}

export type PerpMutationResult = { ok: true } | Fail;

export async function cancelPerpOrder(
  userId: string,
  req: CancelPerpOrderRequest,
): Promise<PerpMutationResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveAccount(userId, req.exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const client = privateClient(req.exchange, resolved.credentials);
  try {
    await withTimeout(
      client.cancelOrder(perpRef(req.exchange, req.symbol), {
        orderId: req.orderId,
      }),
      READ_TIMEOUT_MS,
    );
    await settleGonePerpOrder(
      userId,
      resolved.row.id,
      req.exchange,
      client,
      req.symbol,
      req.orderId,
      { ackedCanceled: true },
    );
    console.log(
      `[audit] perp order canceled user=${userId} exchange=${req.exchange} exOrdId=${req.orderId} symbol=${req.symbol}`,
    );
    return { ok: true };
  } catch (e) {
    if (e instanceof OrderGoneError) {
      await settleGonePerpOrder(
        userId,
        resolved.row.id,
        req.exchange,
        client,
        req.symbol,
        req.orderId,
      );
      return fail(422, 'order_gone');
    }
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return fail(502, upstreamMsg(e));
  } finally {
    await client.close().catch(() => {});
  }
}

export async function amendPerpOrder(
  userId: string,
  req: AmendPerpOrderRequest,
): Promise<PerpMutationResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (!getAdapter(req.exchange).capabilities.orders.amend) {
    return fail(501, 'amend_not_supported');
  }
  const resolved = await resolveAccount(userId, req.exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const client = privateClient(req.exchange, resolved.credentials);
  try {
    const side = req.newPrice
      ? await db.query.orders
          .findFirst({
            columns: { side: true },
            where: and(
              eq(orders.userId, userId),
              eq(orders.exchangeAccountId, resolved.row.id),
              eq(orders.exchange, req.exchange),
              eq(orders.marketType, 'perp'),
              eq(orders.exchangeOrderId, req.orderId),
            ),
          })
          .then((row) => row?.side)
          .catch(() => undefined)
      : undefined;
    await withTimeout(
      client.amendOrder({
        ref: perpRef(req.exchange, req.symbol),
        orderId: req.orderId,
        ...(req.newPrice ? { newPrice: req.newPrice } : {}),
        ...(req.newQuantity ? { newQuantity: req.newQuantity } : {}),
        ...(side === 'buy' || side === 'sell'
          ? {
              priceRounding:
                side === 'buy' ? ('down' as const) : ('up' as const),
            }
          : {}),
      }),
      READ_TIMEOUT_MS,
    );
    markMirrorPatched('orders', resolved.row.id);
    await db
      .update(orders)
      .set({
        ...(req.newPrice ? { price: req.newPrice } : {}),
        ...(req.newQuantity ? { quantity: req.newQuantity } : {}),
        ...(req.newPrice
          ? {
              raw: sql`coalesce(${orders.raw}, '{}'::jsonb) - ${PERP_CHASE_RAW_KEY}`,
            }
          : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.exchangeAccountId, resolved.row.id),
          eq(orders.exchange, req.exchange),
          eq(orders.marketType, 'perp'),
          eq(orders.exchangeOrderId, req.orderId),
        ),
      )
      .catch((e) => {
        console.warn(
          `[perp] amend local sync failed exOrdId=${req.orderId}: ${e instanceof Error ? e.message : e}`,
        );
      });
    console.log(
      `[audit] perp order amended user=${userId} exchange=${req.exchange} exOrdId=${req.orderId} px=${req.newPrice ?? '-'} qty=${req.newQuantity ?? '-'}`,
    );
    return { ok: true };
  } catch (e) {
    if (e instanceof OrderGoneError) {
      await settleGonePerpOrder(
        userId,
        resolved.row.id,
        req.exchange,
        client,
        req.symbol,
        req.orderId,
      );
      return fail(422, 'order_gone');
    }
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return { ...fail(502, upstreamMsg(e)), ...amendAckUnknown(e) };
  } finally {
    await client.close().catch(() => {});
  }
}

export function perpChaseTargetPrice(
  side: 'buy' | 'sell',
  book: { bid: string; ask: string },
): string | undefined {
  const raw = side === 'buy' ? book.bid : book.ask;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? raw : undefined;
}

export type ChasePerpOrderOutcome = { ok: true } & ChasePerpOrderResult;

export async function chasePerpOrder(
  userId: string,
  req: ChasePerpOrderRequest,
): Promise<ChasePerpOrderOutcome | Fail> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (!getAdapter(req.exchange).capabilities.orders.amend) {
    return fail(501, 'amend_not_supported');
  }
  const resolved = await resolveAccount(userId, req.exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const row = await db.query.orders.findFirst({
    where: and(
      eq(orders.userId, userId),
      eq(orders.exchangeAccountId, resolved.row.id),
      eq(orders.exchange, req.exchange),
      eq(orders.marketType, 'perp'),
      eq(orders.exchangeOrderId, req.orderId),
    ),
  });
  if (!row || row.symbol !== req.symbol) return fail(422, 'order_not_local');
  if (row.type !== 'limit' || !row.price) {
    return fail(422, 'order_not_chaseable');
  }
  if (!(OPEN_STATUSES as readonly string[]).includes(row.status)) {
    return fail(422, 'order_gone');
  }
  const ref = perpRef(req.exchange, req.symbol);
  const simulated = resolved.row.simulated;
  let target: string | undefined;
  try {
    const ticker = await withTimeout(
      getPublicClient(req.exchange, { simulated }).getTicker(ref),
      READ_TIMEOUT_MS,
    );
    target = perpChaseTargetPrice(row.side, ticker);
  } catch {
    target = undefined;
  }
  if (!target) return fail(422, 'book_unavailable');

  const amended = Number(target) !== Number(row.price);
  const client = privateClient(req.exchange, resolved.credentials);
  try {
    if (amended) {
      await withTimeout(
        client.amendOrder({
          ref,
          orderId: req.orderId,
          newPrice: target,
          priceRounding: row.side === 'buy' ? 'down' : 'up',
        }),
        READ_TIMEOUT_MS,
      );
    }
    const flag = {
      [PERP_CHASE_RAW_KEY]: {
        mode: 'book',
        startedAt: Date.now(),
        fromPrice: row.price,
      },
    };
    await db
      .update(orders)
      .set({
        ...(amended ? { price: target } : {}),
        raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify(flag)}::jsonb`,
        updatedAt: new Date(),
      })
      .where(
        and(eq(orders.id, row.id), inArray(orders.status, [...OPEN_STATUSES])),
      )
      .catch((e) => {
        console.warn(
          `[perp] chase local write failed exOrdId=${req.orderId}: ${e instanceof Error ? e.message : e}`,
        );
      });
    console.log(
      `[audit] perp order chase started user=${userId} exchange=${req.exchange} exOrdId=${req.orderId} side=${row.side} from=${row.price} -> ${target} amended=${amended}`,
    );
    return { ok: true, chasing: true, price: target, amended };
  } catch (e) {
    if (e instanceof OrderGoneError) {
      await settleGonePerpOrder(
        userId,
        resolved.row.id,
        req.exchange,
        client,
        req.symbol,
        req.orderId,
      );
      return fail(422, 'order_gone');
    }
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return fail(502, upstreamMsg(e));
  } finally {
    await client.close().catch(() => {});
  }
}

export async function stopChasePerpOrder(
  userId: string,
  req: ChasePerpOrderRequest,
): Promise<PerpMutationResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const hits = await db.query.orders.findMany({
    columns: { id: true, symbol: true, raw: true },
    where: and(
      eq(orders.userId, userId),
      ...(req.accountId ? [eq(orders.exchangeAccountId, req.accountId)] : []),
      eq(orders.exchange, req.exchange),
      eq(orders.marketType, 'perp'),
      eq(orders.exchangeOrderId, req.orderId),
    ),
    limit: 2,
  });
  const row = pickAccountRow(hits, req.accountId);
  if (row === 'account_required') return fail(422, row);
  if (!row || row.symbol !== req.symbol) return fail(422, 'order_not_local');
  if (!readPerpChase(row.raw)) return { ok: true };
  await db
    .update(orders)
    .set({
      raw: sql`coalesce(${orders.raw}, '{}'::jsonb) - ${PERP_CHASE_RAW_KEY}`,
      updatedAt: new Date(),
    })
    .where(eq(orders.id, row.id));
  console.log(
    `[audit] perp order chase stopped user=${userId} exchange=${req.exchange} exOrdId=${req.orderId}`,
  );
  return { ok: true };
}

async function settleGonePerpOrder(
  userId: string,
  accountId: string,
  exchange: PerpTradeExchange,
  client: PrivateTradingClient,
  symbol: string,
  exchangeOrderId: string,
  opts?: { ackedCanceled?: boolean },
): Promise<void> {
  const target = and(
    eq(orders.userId, userId),
    eq(orders.exchangeAccountId, accountId),
    eq(orders.exchange, exchange),
    eq(orders.marketType, 'perp'),
    eq(orders.exchangeOrderId, exchangeOrderId),
    inArray(orders.status, [...OPEN_STATUSES]),
  );
  let final: Order | undefined;
  let readError: unknown;
  for (let attempt = 0; attempt < 2 && !final; attempt++) {
    try {
      final = await withTimeout(
        client.getOrder(perpRef(exchange, symbol), {
          orderId: exchangeOrderId,
        }),
        READ_TIMEOUT_MS,
      );
    } catch (e) {
      readError = e;
      if (e instanceof OrderGoneError) break;
    }
  }
  try {
    if (final) {
      const stillOpen = (OPEN_STATUSES as readonly string[]).includes(
        final.status,
      );
      if (opts?.ackedCanceled && stillOpen) {
        console.warn(
          `[perp] cancel acked but read-back still open exOrdId=${exchangeOrderId} filled=${final.filledQuantity}, leaving in flight for reconcile`,
        );
        return;
      }
      const status = final.status;
      await settleOrdersWithFillNotify(
        target,
        {
          status,
          filledQuantity: final.filledQuantity,
          avgFillPrice: final.avgFillPrice ?? null,
          updatedAt: new Date(),
        },
        {
          filledQuantity: final.filledQuantity,
          avgFillPrice: final.avgFillPrice,
          status,
          filledAt: final.updatedTs,
        },
      );
      console.log(
        `[perp] settled gone order exOrdId=${exchangeOrderId} status=${status} filled=${final.filledQuantity}`,
      );
      return;
    }
    const gone = readError instanceof OrderGoneError;
    if (!gone) {
      console.warn(
        `[perp] ${opts?.ackedCanceled ? 'cancel read-back failed twice' : 'settle gone order failed'} exOrdId=${exchangeOrderId}, leaving in flight for reconcile: ${readError instanceof Error ? readError.message : readError}`,
      );
      return;
    }
    await db
      .update(orders)
      .set({ status: 'canceled', updatedAt: new Date() })
      .where(target);
  } catch (err) {
    console.warn(
      `[perp] settle gone order write failed exOrdId=${exchangeOrderId}: ${err instanceof Error ? err.message : err}`,
    );
  }
}

export type PerpCloseReceipt = PerpOrderResult & {
  canceledConflicts?: number;
  canceledConflictOrders?: ConflictOrderRef[];
  conflictCancelIncomplete?: true;
};

export type ClosePerpResult = { ok: true; result: PerpCloseReceipt } | Fail;

interface PerpConflictCancelOutcome {
  complete: boolean;
  canceled: number;
  orders: ConflictOrderRef[];
}

export function selectPerpCloseConflicts(
  open: Order[],
  symbol: string,
  conflictSide: 'buy' | 'sell',
): Order[] {
  const picked = open.filter(
    (o) => o.ref.symbol === symbol && o.side === conflictSide,
  );
  const rank = (o: Order) => {
    const px = Number(o.price);
    if (!(px > 0)) return Number.POSITIVE_INFINITY;
    return conflictSide === 'buy' ? -px : px;
  };
  return picked
    .map((o, i) => ({ o, i, r: rank(o) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.o);
}

function perpConflictRef(o: Order): ConflictOrderRef {
  const remnant = Math.max(0, Number(o.quantity) - Number(o.filledQuantity));
  return {
    exchangeOrderId: o.orderId,
    ...(o.price ? { price: o.price } : {}),
    ...(remnant > MIN_BASE_QTY
      ? { remnant: subtractDecimalStrings(o.quantity, o.filledQuantity) }
      : {}),
  };
}

async function cancelPerpCloseConflicts(
  userId: string,
  accountId: string,
  client: PrivateTradingClient,
  ref: InstrumentRef,
  conflictSide: 'buy' | 'sell',
): Promise<PerpConflictCancelOutcome> {
  let open: Order[];
  try {
    open = await withTimeout(client.getOpenOrders('perp'), READ_TIMEOUT_MS);
  } catch (e) {
    console.warn(
      `[perp] close conflict scan failed user=${userId} symbol=${ref.symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return { complete: false, canceled: 0, orders: [] };
  }
  const outcome: PerpConflictCancelOutcome = {
    complete: true,
    canceled: 0,
    orders: [],
  };
  const conflicts = selectPerpCloseConflicts(open, ref.symbol, conflictSide);
  if (conflicts.length > CONFLICT_CANCEL_MAX) {
    outcome.complete = false;
    console.warn(
      `[perp] close conflicts truncated user=${userId} symbol=${ref.symbol} total=${conflicts.length} cancelling=${CONFLICT_CANCEL_MAX}（临界区必须有界，余量下一次平仓接着清）`,
    );
  }
  for (const o of conflicts.slice(0, CONFLICT_CANCEL_MAX)) {
    try {
      await withTimeout(
        client.cancelOrder(ref, { orderId: o.orderId }),
        PLACE_TIMEOUT_MS,
      );
    } catch (err) {
      if (!(err instanceof OrderGoneError)) {
        outcome.complete = false;
        console.warn(
          `[perp] close conflict cancel failed user=${userId} exOrdId=${o.orderId}: ${err instanceof Error ? err.message : err}`,
        );
      }
      continue;
    }
    outcome.canceled += 1;
    outcome.orders.push(perpConflictRef(o));
    await settleOrdersWithFillNotify(
      and(
        eq(orders.userId, userId),
        eq(orders.exchangeAccountId, accountId),
        eq(orders.exchange, ref.exchange),
        eq(orders.marketType, 'perp'),
        eq(orders.exchangeOrderId, o.orderId),
        inArray(orders.status, [...OPEN_STATUSES]),
      ),
      {
        status: 'canceled',
        filledQuantity: o.filledQuantity,
        ...(o.avgFillPrice ? { avgFillPrice: o.avgFillPrice } : {}),
        updatedAt: new Date(),
      },
      {
        status: 'canceled',
        filledQuantity: o.filledQuantity,
        avgFillPrice: o.avgFillPrice,
        filledAt: o.updatedTs,
      },
    ).catch(() => {});
    console.log(
      `[audit] perp close conflict canceled user=${userId} exOrdId=${o.orderId} symbol=${ref.symbol} side=${o.side}`,
    );
  }
  return outcome;
}

export function selectPerpClosePosition(
  onSymbol: Position[],
  req: {
    positionSide?: 'long' | 'short';
    marginMode?: 'cross' | 'isolated';
  },
):
  | { ok: true; held: Position | undefined }
  | { ok: false; error: 'position_side_required' | 'margin_mode_required' } {
  const candidates = onSymbol.filter(
    (p) =>
      (req.positionSide === undefined || p.side === req.positionSide) &&
      (req.marginMode === undefined ||
        p.marginMode === undefined ||
        p.marginMode === req.marginMode),
  );
  if (candidates.length > 1) {
    const sides = new Set(candidates.map((p) => p.side));
    return {
      ok: false,
      error: sides.size > 1 ? 'position_side_required' : 'margin_mode_required',
    };
  }
  return { ok: true, held: candidates[0] };
}

export function perpSideFlatAfterClose(args: {
  filled: boolean;
  filledQty: number;
  heldQty: number;
  after:
    | readonly Pick<Position, 'ref' | 'side' | 'marginMode' | 'quantity'>[]
    | undefined;
  symbol: string;
  side: Position['side'];
  marginMode?: Position['marginMode'];
}): boolean {
  if (!args.filled || !(args.filledQty + 1e-12 >= args.heldQty)) return false;
  if (!args.after) return false;
  return !args.after.some(
    (p) =>
      p.ref.symbol === args.symbol &&
      p.side === args.side &&
      (args.marginMode === undefined ||
        p.marginMode === undefined ||
        p.marginMode === args.marginMode) &&
      Number(p.quantity) > 0,
  );
}

export async function closePerpPosition(
  userId: string,
  req: ClosePerpPositionRequest,
  opts: ClosePerpOpts = {},
): Promise<ClosePerpResult> {
  const { exchange, symbol } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (req.execution === 'limit' && !(Number(req.price) > 0)) {
    return fail(422, 'limit_price_required');
  }
  const resolved = await resolveAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  const outcome = await withLock(
    closeLockKey(account.id, symbol),
    CLOSE_LOCK_TTL_MS,
    () => doClosePerp(userId, req, account, credentials, opts),
  );
  if (!outcome.acquired) return fail(422, 'close_in_progress');
  return outcome.value;
}

async function doClosePerp(
  userId: string,
  req: ClosePerpPositionRequest,
  account: typeof exchangeAccounts.$inferSelect,
  credentials: ExchangeCredentials,
  opts: ClosePerpOpts,
): Promise<ClosePerpResult> {
  const exchange = req.exchange as PerpTradeExchange;
  const ref = perpRef(exchange, req.symbol);
  const client = privateClient(exchange, credentials);
  let conflicts: PerpConflictCancelOutcome = {
    complete: true,
    canceled: 0,
    orders: [],
  };
  const withConflicts = (f: Fail): Fail =>
    conflicts.canceled
      ? {
          ...f,
          canceledConflicts: conflicts.canceled,
          canceledConflictOrders: conflicts.orders,
        }
      : f;
  try {
    const positions = await withTimeout(
      client.getPositions('perp'),
      READ_TIMEOUT_MS,
    );
    const clientOrderId = opts.idempotencyKey
      ? derivedClientOrderId(userId, opts.idempotencyKey)
      : generateClientOrderId();
    const requestDigest = opts.idempotencyKey
      ? createHash('sha256').update(perpCloseDigestInput(req)).digest('hex')
      : undefined;

    const onSymbol = positions.filter(
      (p: Position) => p.ref.symbol === req.symbol && Number(p.quantity) > 0,
    );
    const selected = selectPerpClosePosition(onSymbol, req);
    if (!selected.ok) return fail(422, selected.error);
    const held = selected.held;
    if (!held) {
      if (!opts.idempotencyKey) return fail(422, 'no_position');
      return replayPerpClose(userId, clientOrderId, req, account.simulated, {
        requestDigest,
        marginMode: 'cross',
        missing: fail(422, 'no_position'),
      });
    }

    const heldQty = Number(held.quantity);
    const wanted = req.quantity !== undefined ? Number(req.quantity) : heldQty;
    let qty = Math.min(wanted, heldQty);
    if (!(qty > MIN_BASE_QTY)) return fail(422, 'invalid_quantity');

    const closeMeta = await perpInstrumentMeta(
      exchange,
      req.symbol,
      account.simulated,
    ).catch(() => undefined);
    if (closeMeta) {
      if (closeMeta.lotSize > 0) {
        const floored =
          Math.floor(qty / closeMeta.lotSize + 1e-9) * closeMeta.lotSize;
        if (floored > 0) qty = floored;
      }
      if (!(qty > MIN_BASE_QTY)) return fail(422, 'invalid_quantity');
      if (closeMeta.minTradeSize > 0 && qty < closeMeta.minTradeSize) {
        return fail(422, 'MIN_SIZE_NOT_MET');
      }
    }

    const side = held.side === 'long' ? 'sell' : 'buy';
    const quantity = gridDecimalString(qty, closeMeta?.lotSize, QTY_DP);

    let pending: typeof orders.$inferSelect | undefined;
    try {
      [pending] = await db
        .insert(orders)
        .values({
          userId,
          exchangeAccountId: account.id,
          exchange,
          simulated: account.simulated,
          marketType: 'perp',
          symbol: req.symbol,
          clientOrderId,
          side,
          type: req.execution,
          price: req.execution === 'limit' ? (req.price ?? null) : null,
          quantity,
          reduceOnly: true,
          marginMode: held.marginMode ?? 'cross',
          ...(requestDigest ? { requestDigest } : {}),
          raw: {
            close: true,
            positionSide: held.side,
            marginMode: held.marginMode ?? 'cross',
          },
        })
        .returning();
    } catch (err) {
      if (!isUniqueViolation(err)) throw err;
      return replayPerpClose(userId, clientOrderId, req, account.simulated, {
        requestDigest,
        marginMode: held.marginMode ?? 'cross',
      });
    }
    if (!pending) return fail(502, 'order_persist_failed');

    if (req.execution === 'market') {
      conflicts = await cancelPerpCloseConflicts(
        userId,
        account.id,
        client,
        ref,
        side === 'sell' ? 'buy' : 'sell',
      );
    }

    markMirrorPatched('positions', account.id);
    try {
      const placed = await withTimeout(
        client.placeOrder({
          ref,
          side,
          type: req.execution,
          quantity,
          ...(req.execution === 'limit' ? { price: req.price } : {}),
          ...(req.execution === 'limit'
            ? {
                priceRounding: (side === 'buy' ? 'down' : 'up') as
                  | 'down'
                  | 'up',
              }
            : {}),
          ...(req.execution === 'market'
            ? { timeInForce: 'ioc' as const }
            : {}),
          marginMode: held.marginMode ?? 'cross',
          reduceOnly: true,
          clientOrderId,
        }),
        PLACE_TIMEOUT_MS,
      );
      await db
        .update(orders)
        .set({
          exchangeOrderId: placed.orderId,
          status: placed.status,
          updatedAt: new Date(),
          raw: sql`coalesce(${orders.raw}, '{}'::jsonb) || ${JSON.stringify({
            close: true,
            positionSide: held.side,
            exchangeOrder: placed,
            ...(conflicts.canceled
              ? { canceledConflicts: conflicts.orders }
              : {}),
            ...(conflicts.complete ? {} : { conflictCancelIncomplete: true }),
          })}::jsonb`,
        })
        .where(eq(orders.id, pending.id));

      const terminal =
        req.execution === 'market'
          ? await confirmPerpIocOutcome(client, ref, placed.orderId)
          : null;
      if (terminal) {
        await db
          .update(orders)
          .set({
            status: terminal.status,
            filledQuantity: terminal.filledQuantity,
            avgFillPrice: terminal.avgFillPrice ?? null,
            updatedAt: new Date(),
          })
          .where(eq(orders.id, pending.id))
          .catch((e) => {
            console.warn(
              `[perp] ioc outcome sync failed order=${pending.id}: ${e instanceof Error ? e.message : e}`,
            );
          });
        notifyInlineFill(pending, {
          filledQuantity: terminal.filledQuantity,
          avgFillPrice: terminal.avgFillPrice,
          status: terminal.status,
          filledAt: terminal.updatedTs,
        });
      }
      console.log(
        `[audit] perp position closed user=${userId} exchange=${exchange} order=${pending.id} exOrdId=${placed.orderId} symbol=${req.symbol} side=${side} qty=${quantity} exec=${req.execution} filled=${terminal?.filledQuantity ?? '?'} status=${terminal?.status ?? placed.status} simulated=${account.simulated}`,
      );
      const full =
        terminal?.status === 'filled' &&
        Number(terminal.filledQuantity) + 1e-12 >= heldQty;
      const after = full
        ? await withTimeout(client.getPositions('perp'), READ_TIMEOUT_MS).catch(
            (e) => {
              console.warn(
                `[perp] position read after full close failed account=${account.id} symbol=${req.symbol}, legs left to the sync reaper: ${e instanceof Error ? e.message : e}`,
              );
              return undefined;
            },
          )
        : undefined;
      const flat =
        full &&
        perpSideFlatAfterClose({
          filled: true,
          filledQty: Number(terminal?.filledQuantity),
          heldQty,
          after,
          symbol: req.symbol,
          side: held.side,
          marginMode: held.marginMode,
        });
      if (full && after && !flat) {
        console.log(
          `[audit] perp full close but side still open account=${account.id} symbol=${req.symbol} side=${held.side}: platform legs kept`,
        );
      }
      if (flat) {
        await cancelPerpLegsAfterPositionClosed({
          exchangeAccountId: account.id,
          symbol: req.symbol,
          positionSide: held.side,
          marginMode: held.marginMode,
        }).catch((e) => {
          console.error(
            `[ALERT][perp] cancel legs after full close failed account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
          );
        });
        void opts
          .onSideFlat?.({
            credentials,
            account: { id: account.id, exchange },
            symbol: req.symbol,
            positionSide: held.side,
            marginMode:
              held.marginMode === 'cross' || held.marginMode === 'isolated'
                ? held.marginMode
                : undefined,
          })
          .catch((e) => {
            console.error(
              `[ALERT][perp] plan legs after full close failed account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
            );
          });
      }
      return {
        ok: true,
        result: {
          orderId: pending.id,
          clientOrderId,
          exchangeOrderId: placed.orderId,
          exchange,
          symbol: req.symbol,
          side,
          type: req.execution,
          ...(req.execution === 'limit' && req.price
            ? { price: req.price }
            : {}),
          quantity,
          status: terminal?.status ?? placed.status,
          ...(terminal ? { filledQuantity: terminal.filledQuantity } : {}),
          ...(terminal?.avgFillPrice
            ? { avgFillPrice: terminal.avgFillPrice }
            : {}),
          reduceOnly: true,
          marginMode: held.marginMode ?? 'cross',
          simulated: account.simulated,
          ...(conflicts.canceled
            ? {
                canceledConflicts: conflicts.canceled,
                canceledConflictOrders: conflicts.orders,
              }
            : {}),
          ...(conflicts.complete
            ? {}
            : { conflictCancelIncomplete: true as const }),
        },
      };
    } catch (err) {
      const settled = await finalizeFailedOrder(pending.id, err, userId, {
        client,
        ref,
        clientOrderId,
        replay: () =>
          replayPerpClose(userId, clientOrderId, req, account.simulated, {
            requestDigest,
            marginMode: held.marginMode ?? 'cross',
          }),
      });
      return settled.ok ? settled : withConflicts(settled);
    }
  } catch (e) {
    if (e instanceof PermissionError) {
      return withConflicts(fail(422, 'trade_permission_missing'));
    }
    if (e instanceof AuthError)
      return withConflicts(fail(422, authFailureCode(e)));
    if (e instanceof InvalidOrderError) {
      return withConflicts(fail(422, e.reason));
    }
    return withConflicts(fail(502, upstreamMsg(e)));
  } finally {
    await client.close().catch(() => {});
  }
}

async function replayPerpClose(
  userId: string,
  clientOrderId: string,
  req: ClosePerpPositionRequest,
  simulated: boolean,
  ctx: {
    requestDigest?: string;
    marginMode: 'cross' | 'isolated';
    missing?: Fail;
  },
): Promise<ClosePerpResult> {
  const existing = await db.query.orders.findFirst({
    where: and(
      eq(orders.clientOrderId, clientOrderId),
      eq(orders.userId, userId),
    ),
  });
  if (!existing) return ctx.missing ?? fail(502, 'order_persist_failed');
  if (
    ctx.requestDigest &&
    existing.requestDigest &&
    existing.requestDigest !== ctx.requestDigest
  ) {
    console.warn(
      `[perp] close idempotency conflict user=${userId} clOrdId=${clientOrderId} order=${existing.id}`,
    );
    return fail(409, 'idempotency_conflict');
  }
  console.log(
    `[audit] perp close idempotent replay user=${userId} order=${existing.id} clOrdId=${clientOrderId}`,
  );
  const replayed = replayCloseConflicts(existing.raw);

  const failConflicts: Pick<
    Fail,
    'canceledConflicts' | 'canceledConflictOrders'
  > = replayed.canceledConflictOrders
    ? {
        canceledConflicts: replayed.canceledConflicts,
        canceledConflictOrders: replayed.canceledConflictOrders,
      }
    : {};

  if (existing.status === 'rejected') {
    return {
      ...fail(
        rejectedReplayStatus(existing.rejectReason),
        existing.rejectReason ?? 'order_rejected',
      ),
      ...failConflicts,
    };
  }
  if (!existing.exchangeOrderId) {
    return {
      ...fail(502, 'ack_unknown'),
      ackUnknown: true,
      ...failConflicts,
    };
  }
  return {
    ok: true,
    result: {
      orderId: existing.id,
      clientOrderId,
      exchangeOrderId: existing.exchangeOrderId,
      exchange: req.exchange,
      symbol: req.symbol,
      side: existing.side as 'buy' | 'sell',
      type: existing.type as 'market' | 'limit',
      ...(existing.price ? { price: existing.price } : {}),
      quantity: existing.quantity,
      status: existing.status,
      ...(existing.filledQuantity
        ? { filledQuantity: existing.filledQuantity }
        : {}),
      ...(existing.avgFillPrice ? { avgFillPrice: existing.avgFillPrice } : {}),
      reduceOnly: true,
      marginMode:
        (existing.raw as { marginMode?: 'cross' | 'isolated' } | null)
          ?.marginMode ?? ctx.marginMode,
      simulated,
      ...replayed,
    },
  };
}

export function replayCloseConflicts(raw: unknown): {
  canceledConflicts?: number;
  canceledConflictOrders?: ConflictOrderRef[];
  conflictCancelIncomplete?: true;
} {
  const r = raw as {
    canceledConflicts?: unknown;
    conflictCancelIncomplete?: unknown;
  } | null;
  if (!r || typeof r !== 'object') return {};
  const list = Array.isArray(r.canceledConflicts)
    ? (r.canceledConflicts as ConflictOrderRef[])
    : [];
  return {
    ...(list.length
      ? { canceledConflicts: list.length, canceledConflictOrders: list }
      : {}),
    ...(r.conflictCancelIncomplete === true
      ? { conflictCancelIncomplete: true as const }
      : {}),
  };
}

export async function confirmPerpIocOutcome(
  client: PrivateTradingClient,
  ref: InstrumentRef,
  exchangeOrderId: string,
): Promise<Order | null> {
  let lastPartial: Order | null = null;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 400));
    try {
      const o = await withTimeout(
        client.getOrder(ref, { orderId: exchangeOrderId }),
        READ_TIMEOUT_MS,
      );
      if (isTerminalOrderStatus(o.status)) return o;
      if (o.status === 'partiallyFilled') lastPartial = o;
    } catch (err) {
      console.warn(
        `[perp] ioc outcome check failed exOrdId=${exchangeOrderId}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }
  if (lastPartial) {
    console.warn(
      `[perp] ioc settled as partiallyFilled exOrdId=${exchangeOrderId} filled=${lastPartial.filledQuantity}`,
    );
  }
  return lastPartial;
}

function isTerminalOrderStatus(status: Order['status']): boolean {
  return (
    status === 'filled' ||
    status === 'canceled' ||
    status === 'rejected' ||
    status === 'expired'
  );
}

export type ReversePerpResult = { ok: true; result: PerpReverseResult } | Fail;

export function planReverseLeg(leg: {
  attempted: string;
  filled: string | undefined;
}): { open: true } | { open: false; reason: PerpReverseSkipReason } {
  if (leg.filled === undefined) {
    return { open: false, reason: 'close_outcome_unknown' };
  }
  const filled = Number(leg.filled);
  const attempted = Number(leg.attempted);
  if (!Number.isFinite(filled) || !Number.isFinite(attempted)) {
    return { open: false, reason: 'close_outcome_unknown' };
  }
  if (!(attempted > 0)) return { open: false, reason: 'close_outcome_unknown' };
  if (!(filled > 0)) return { open: false, reason: 'close_not_filled' };
  if (filled < attempted * (1 - 1e-9)) {
    return { open: false, reason: 'close_partially_filled' };
  }
  return { open: true };
}

export async function reversePerpPosition(
  userId: string,
  req: ReversePerpPositionRequest,
): Promise<ReversePerpResult> {
  const { exchange, symbol } = req;
  if (!isPerpTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (await marketCircuitOpen(exchange)) {
    return fail(422, 'exchange_market_unavailable');
  }
  const resolved = await resolveAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  const outcome = await withLock(
    closeLockKey(account.id, symbol),
    CLOSE_LOCK_TTL_MS,
    async (): Promise<ReversePerpResult> => {
      const closed = await doClosePerp(
        userId,
        {
          exchange,
          symbol,
          positionSide: req.positionSide,
          marginMode: req.marginMode,
          execution: 'market',
        },
        account,
        credentials,
        {},
      );
      if (!closed.ok) return closed;
      const close = closed.result;

      const decision = planReverseLeg({
        attempted: close.quantity,
        filled: close.filledQuantity,
      });
      if (!decision.open) {
        console.log(
          `[audit] perp reverse stopped after close user=${userId} exchange=${exchange} order=${close.orderId} symbol=${symbol} attempted=${close.quantity} filled=${close.filledQuantity ?? '?'} reason=${decision.reason}`,
        );
        return { ok: true, result: { close, skipped: decision.reason } };
      }

      markMirrorPatched('positions', account.id);
      const opened = await placePerpOrder(userId, {
        exchange,
        accountId: account.id,
        symbol,
        side: close.side,
        type: 'market',
        quantity: close.quantity,
        marginMode: close.marginMode,
      });
      if (!opened.ok) {
        console.warn(
          `[perp] reverse open failed user=${userId} exchange=${exchange} symbol=${symbol} qty=${close.quantity} error=${opened.error} ackUnknown=${opened.ackUnknown ?? false}`,
        );
        return {
          ok: true,
          result: {
            close,
            skipped: 'open_failed',
            openError: opened.error,
            ...(opened.ackUnknown ? { openAckUnknown: true } : {}),
          },
        };
      }
      console.log(
        `[audit] perp position reversed user=${userId} exchange=${exchange} symbol=${symbol} from=${req.positionSide} qty=${close.quantity} closeOrder=${close.orderId} openOrder=${opened.result.orderId} simulated=${account.simulated}`,
      );
      return { ok: true, result: { close, open: opened.result } };
    },
  );
  if (!outcome.acquired) return fail(422, 'close_in_progress');
  return outcome.value;
}

export function leveragePosSide(req: {
  side: 'buy' | 'sell';
  reduceOnly?: boolean;
}): 'long' | 'short' {
  const long = req.reduceOnly ? req.side === 'sell' : req.side === 'buy';
  return long ? 'long' : 'short';
}

export async function setPerpLeverage(
  userId: string,
  req: SetPerpLeverageRequest,
): Promise<PerpMutationResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveAccount(userId, req.exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;
  try {
    const meta = await perpInstrumentMeta(
      req.exchange,
      req.symbol,
      account.simulated,
    );
    if (isInversePerp(meta)) {
      return fail(422, 'inverse_contract_not_supported');
    }
    if (
      meta.maxLeverage > 0 &&
      Math.max(req.long, req.short) > meta.maxLeverage
    ) {
      return fail(422, 'LEVERAGE_EXCEEDED');
    }
  } catch (e) {
    if (e instanceof InstrumentNotFound) return fail(422, 'contract_not_found');
    return fail(502, upstreamMsg(e));
  }
  const client = privateClient(req.exchange, credentials);
  const ref = perpRef(req.exchange, req.symbol);
  try {
    if (req.long === req.short) {
      await withTimeout(
        client.setLeverage(ref, req.long, req.marginMode),
        READ_TIMEOUT_MS,
      );
      return { ok: true };
    }
    const current = client.getLeverage
      ? await withTimeout(
          client.getLeverage(ref, req.marginMode),
          READ_TIMEOUT_MS,
        )
      : undefined;
    if (!current?.perSide) return fail(422, 'per_side_leverage_unsupported');
    await withTimeout(
      client.setLeverage(ref, req.long, req.marginMode, 'long'),
      READ_TIMEOUT_MS,
    );
    try {
      await withTimeout(
        client.setLeverage(ref, req.short, req.marginMode, 'short'),
        READ_TIMEOUT_MS,
      );
    } catch (e) {
      console.warn(
        `[perp] set leverage partially applied user=${userId} exchange=${req.exchange} symbol=${req.symbol} long=${req.long} applied, short=${req.short} failed: ${e instanceof Error ? `${e.name}: ${e.message}` : e}`,
      );
      captureLeverageFailure(e, {
        reason: 'leverage_partially_applied',
        exchange: req.exchange,
        symbol: req.symbol,
        marginMode: req.marginMode,
        leverage: req.short,
      });
      return fail(422, 'leverage_partially_applied');
    }
    return { ok: true };
  } catch (e) {
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return fail(502, upstreamMsg(e));
  } finally {
    await client.close().catch(() => {});
  }
}

export async function getPerpLeverage(
  userId: string,
  req: PerpLeverageQuery,
): Promise<PerpLeverageInfo> {
  if (!isPerpTradeExchange(req.exchange)) {
    return { error: 'exchange_not_supported' };
  }
  const resolved = await resolveAccount(userId, req.exchange, req.accountId);
  if ('ok' in resolved) return { error: resolved.error };
  const { row: account, credentials } = resolved;
  const client = privateClient(req.exchange, credentials);
  try {
    if (!client.getLeverage) return { marginMode: req.marginMode };
    const setting = await withTimeout(
      client.getLeverage(perpRef(req.exchange, req.symbol), req.marginMode),
      READ_TIMEOUT_MS,
    );
    const clean = (lever: number | undefined) => {
      if (lever === undefined) return undefined;
      const parsed = perpLeverage.safeParse(Math.floor(lever));
      return parsed.success ? parsed.data : undefined;
    };
    const long = clean(setting.long);
    const short = clean(setting.short);
    return {
      marginMode: req.marginMode,
      perSide: setting.perSide,
      ...(setting.reduceOnlySupported !== undefined
        ? { reduceOnlySupported: setting.reduceOnlySupported }
        : {}),
      ...(setting.planReduceOnlySupported !== undefined
        ? { planReduceOnlySupported: setting.planReduceOnlySupported }
        : {}),
      ...(long !== undefined ? { long } : {}),
      ...(short !== undefined ? { short } : {}),
    };
  } catch (e) {
    console.warn(
      `[perp] leverage-info unavailable account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return { marginMode: req.marginMode, error: readErrorCode(e) };
  } finally {
    await client.close().catch(() => {});
  }
}

const FEE_RATE_TTL_MS = 60 * 60_000;

export async function readTakerFeeRate(
  client: Pick<PrivateTradingClient, 'getTakerFeeRate'>,
  ref: InstrumentRef,
  timeoutMs = READ_TIMEOUT_MS,
): Promise<number | null> {
  if (!client.getTakerFeeRate) return null;
  const r = await withTimeout(client.getTakerFeeRate(ref), timeoutMs);
  if (r === undefined || !Number.isFinite(r) || r < 0) {
    throw new Error(`taker fee rate unreadable: ${r}`);
  }
  return r;
}

export async function getPerpFeeRate(
  userId: string,
  req: PerpFeeRateQuery,
): Promise<PerpFeeRateInfo> {
  const { exchange } = req;
  if (!isPerpTradeExchange(exchange)) return {};
  const resolved = await resolveAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return {};
  const { row: account, credentials } = resolved;
  try {
    const rate = await cached(
      ['perp:fee-rate', account.id, req.symbol].join(':'),
      FEE_RATE_TTL_MS,
      async () => {
        const client = privateClient(exchange, credentials);
        try {
          return await readTakerFeeRate(client, perpRef(exchange, req.symbol));
        } finally {
          await client.close().catch(() => {});
        }
      },
    );
    return rate === null ? {} : { takerFeeRate: rate };
  } catch (e) {
    console.warn(
      `[perp] fee-rate unavailable account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return {};
  }
}

export async function getPerpMaxOpen(
  userId: string,
  req: PerpMaxOpenRequest,
): Promise<PerpMaxOpenInfo> {
  const { exchange } = req;
  if (!isPerpTradeExchange(exchange)) return {};
  const resolved = await resolveAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return {};
  const { row: account, credentials } = resolved;
  const key = [
    'perp:max-open',
    account.id,
    req.symbol,
    req.marginMode,
    req.orderType,
    req.price ?? '',
    req.longLeverage,
    req.shortLeverage,
  ].join(':');
  return await cached(key, 3_000, async () => {
    const client = privateClient(exchange, credentials);
    try {
      if (!client.getPerpMaxOpen) return {};
      const r = await withTimeout(
        client.getPerpMaxOpen(perpRef(exchange, req.symbol), {
          marginMode: req.marginMode,
          orderType: req.orderType,
          ...(req.price !== undefined ? { price: req.price } : {}),
          leverage: { long: req.longLeverage, short: req.shortLeverage },
        }),
        READ_TIMEOUT_MS,
      );
      return {
        ...(r?.buy !== undefined ? { buy: r.buy } : {}),
        ...(r?.sell !== undefined ? { sell: r.sell } : {}),
      };
    } catch (e) {
      console.warn(
        `[perp] max-open unavailable account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
      );
      return {};
    } finally {
      await client.close().catch(() => {});
    }
  });
}

export async function adjustPerpMargin(
  userId: string,
  req: AdjustPerpMarginRequest,
): Promise<PerpMutationResult> {
  if (!isPerpTradeExchange(req.exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveAccount(userId, req.exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;
  try {
    const meta = await perpInstrumentMeta(
      req.exchange,
      req.symbol,
      account.simulated,
    );
    if (isInversePerp(meta)) {
      return fail(422, 'inverse_contract_not_supported');
    }
  } catch (e) {
    if (e instanceof InstrumentNotFound) return fail(422, 'contract_not_found');
    return fail(502, upstreamMsg(e));
  }
  const client = privateClient(req.exchange, credentials);
  try {
    if (!client.adjustPositionMargin) {
      return fail(501, 'margin_adjust_not_supported');
    }
    await withTimeout(
      client.adjustPositionMargin(perpRef(req.exchange, req.symbol), {
        positionSide: req.positionSide,
        type: req.type,
        amount: req.amount,
      }),
      READ_TIMEOUT_MS,
    );
    console.info(
      `[audit] perp margin adjusted user=${userId} exchange=${req.exchange} symbol=${req.symbol} side=${req.positionSide} type=${req.type} amount=${req.amount} simulated=${account.simulated}`,
    );
    markMirrorPatched('positions', account.id);
    return { ok: true };
  } catch (e) {
    if (e instanceof InvalidOrderError) return fail(422, e.reason);
    if (e instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (e instanceof AuthError) return fail(422, authFailureCode(e));
    return fail(502, upstreamMsg(e));
  } finally {
    await client.close().catch(() => {});
  }
}

export { InstrumentNotFound };
