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
  type PriceLimit,
  type PrivateTradingClient,
} from '@hoko/exchange-adapters';
import type {
  ApiKeyCheckResult,
  ConflictOrderRef,
  ExchangeId,
  InstrumentRef,
  NoviceMatchCard,
  NoviceMatchRequest,
  NoviceOrderRequest,
  NoviceOrderResult,
  OptionQuote,
  Order,
  OrderTpslSnapshot,
  Position,
  ProOrderRequest,
  ProOrderScheduledResult,
  TpslSkippedStage,
} from '@hoko/schemas';
import {
  canonicalJson,
  effectiveTtlMinutes,
  isRetiredSingleLegStrategy,
  optionStrategyOfTemplateRow,
  optionTickStepIndex,
  proOrderDigestInput,
  warnRetiredStrategy,
} from '@hoko/schemas';
import { captureError, trackEvent } from '@hoko/telemetry';
import { childOrdersForSymbol } from '@hoko/tpsl-domain';
import { and, eq, inArray, ne, notInArray } from 'drizzle-orm';
import { lockUserBinding } from './account-bind-guard';
import { pickAccountRow } from './account-pick';
import { authFailureCode } from './auth-failure';
import {
  cancelLegsAfterPositionClosed,
  createDeferredTpslConditionals,
  createEntryConditional,
  createTimedCloseConditional,
  replayEntryConditional,
} from './conditional-orders';
import { decryptCredentials, encryptCredentials } from './crypto';
import { db } from './db';
import { decimalString, gridDecimalString, PRICE_DP } from './decimal';
import {
  DUPLICATE_REASON,
  isDuplicateClientOrderId,
  reconcileDuplicateOrder,
} from './duplicate-clordid';
import { devFallbacksEnabled, env } from './env';
import { closeLockKey, withLock } from './lock';
import {
  cached,
  getPublicClient,
  marketEnvTag,
  optionChainCacheKey,
} from './market';
import { notifyInlineFill } from './notify-events';
import { auditCandidateAsk } from './option-match';
import { settleOrdersWithFillNotify } from './order-settle';
import { amendAckUnknown } from './perp-tpsl-amendments';
import { envCredentialsFor } from './platform-credentials';
import {
  isPreWriteTimeout,
  PRE_WRITE_TIMEOUT,
  PRE_WRITE_TIMEOUT_STATUS,
  rejectedReplayStatus,
} from './pre-write-timeout';
import { redis } from './redis';
import { markMirrorPatched } from './snapshot-watermark';
import { planOptionTpsl, type TpslPlan } from './tpsl-attach';

const { exchangeAccounts, optionMatchRecords, orders, tpslTemplates } = schema;

export const OPTION_TRADE_EXCHANGES = ['okx', 'deribit'] as const;
export type OptionTradeExchange = (typeof OPTION_TRADE_EXCHANGES)[number];

export type PrivateTradeExchange = OptionTradeExchange | 'bitget';

export function isOptionTradeExchange(
  exchange: ExchangeId,
): exchange is OptionTradeExchange {
  return (OPTION_TRADE_EXCHANGES as readonly ExchangeId[]).includes(exchange);
}

export const OPEN_STATUSES = ['pending', 'open', 'partiallyFilled'] as const;

export function optionAdapterConfig(
  exchange: PrivateTradeExchange,
): { broker: { code: string } } | undefined {
  const code =
    exchange === 'okx'
      ? env.BROKER_CODE_OKX
      : exchange === 'bitget'
        ? env.BROKER_CODE_BITGET
        : '';
  return code ? { broker: { code } } : undefined;
}

const MARKET_STATUS_TIMEOUT_MS = 2_000;

export async function marketCircuitOpen(
  exchange: ExchangeId,
): Promise<boolean> {
  try {
    const raw = await withTimeout(
      redis.get(`engine:market-status:${exchange}`),
      MARKET_STATUS_TIMEOUT_MS,
    );
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { state?: string };
    return parsed.state === 'disconnected';
  } catch {
    return false;
  }
}

export type Fail = {
  ok: false;
  status: 409 | 422 | 500 | 501 | 502;
  error: string;
  ackUnknown?: boolean;
  canceledConflicts?: number;
  canceledConflictOrders?: ConflictOrderRef[];
  skippedProtective?: ConflictOrderRef[];
  premium?: { previous: string; current: string };
};
export type PlaceOptionOrderResult =
  | { ok: true; result: NoviceOrderResult }
  | Fail;
export type PlaceProOptionOrderResult =
  | PlaceOptionOrderResult
  | { ok: true; scheduled: ProOrderScheduledResult };

const fail = (status: Fail['status'], error: string): Fail => ({
  ok: false,
  status,
  error,
});

const AUDIT_MAX_AGE_MS = 15 * 60_000;

export const MIN_LOTS = 1e-6;
const MIN_BASE_QTY = 1e-9;

const DEFAULT_TTL_MINUTES = 30;

export function isUniqueViolation(err: unknown): boolean {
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

export const MATCH_RECORD_PENDING_UQ = 'orders_match_record_pending_uq';

export function uniqueViolationConstraint(err: unknown): string | undefined {
  const e = err as {
    constraint_name?: string;
    constraint?: string;
    message?: string;
    cause?: {
      constraint_name?: string;
      constraint?: string;
      message?: string;
    };
  } | null;
  const direct =
    e?.constraint_name ??
    e?.constraint ??
    e?.cause?.constraint_name ??
    e?.cause?.constraint;
  if (direct) return direct;
  for (const msg of [e?.message, e?.cause?.message]) {
    const m =
      typeof msg === 'string' ? msg.match(/unique constraint "([^"]+)"/) : null;
    if (m?.[1]) return m[1];
  }
  return undefined;
}

export async function resolveOptionAccount(
  userId: string,
  exchange: PrivateTradeExchange,
  accountId: string | undefined,
): Promise<
  | {
      row: typeof exchangeAccounts.$inferSelect;
      credentials: ExchangeCredentials;
    }
  | Fail
> {
  const rows = await db.query.exchangeAccounts.findMany({
    where: and(
      eq(exchangeAccounts.userId, userId),
      eq(exchangeAccounts.exchange, exchange),
      eq(exchangeAccounts.status, 'active'),
      ...(accountId ? [eq(exchangeAccounts.id, accountId)] : []),
    ),
    limit: 2,
  });
  const row = pickAccountRow(rows, accountId);
  if (row === 'account_required') return fail(422, row);
  if (row) {
    if (row.lastCheck && !row.lastCheck.permissions.trade) {
      return fail(422, 'trade_permission_missing');
    }
    try {
      return { row, credentials: decryptCredentials<ExchangeCredentials>(row) };
    } catch (err) {
      console.error(
        `[option-order] credentials undecryptable account=${row.id} exchange=${row.exchange}: ${err instanceof Error ? err.message : err}`,
      );
      return fail(500, 'internal_error');
    }
  }

  if (accountId) return fail(422, 'no_exchange_account');

  const fromEnv = devFallbacksEnabled ? envCredentialsFor(exchange) : null;
  if (!fromEnv) return fail(422, 'no_exchange_account');
  if (!fromEnv.simulated && !env.CREDENTIALS_MASTER_KEY) {
    console.error(
      `[option-order] dev 托管拒绝：${exchange} 平台 Key 是实盘，而 CREDENTIALS_MASTER_KEY 未配置——` +
        '派生主密钥公开可推导，实盘 Key 不许用它落库（配一把真实主密钥，或把平台 Key 换成模拟盘）',
    );
    return fail(422, 'no_exchange_account');
  }

  const lastCheck: ApiKeyCheckResult = {
    valid: true,
    permissions: { read: true, trade: true, withdraw: false },
    ipWhitelisted: 'unknown',
  };
  const outcome = await db.transaction(async (tx) => {
    await lockUserBinding(tx, userId);
    const already = await tx.query.exchangeAccounts.findFirst({
      columns: { id: true, status: true },
      where: and(
        eq(exchangeAccounts.userId, userId),
        eq(exchangeAccounts.exchange, exchange),
        ne(exchangeAccounts.status, 'unbound'),
      ),
    });
    if (already) return already.status === 'active' ? 'raced' : 'blocked';
    const newId = crypto.randomUUID();
    const [provisioned] = await tx
      .insert(exchangeAccounts)
      .values({
        id: newId,
        userId,
        exchange,
        label: 'dev-env 托管',
        simulated: fromEnv.simulated,
        ...encryptCredentials(fromEnv.credentials, {
          userId,
          exchange,
          accountId: newId,
        }),
        apiKeyMasked: `${fromEnv.credentials.apiKey.slice(0, 5)}*****`,
        lastCheck,
      })
      .returning();
    return provisioned;
  });
  if (outcome === 'raced')
    return resolveOptionAccount(userId, exchange, undefined);
  if (outcome === 'blocked') return fail(422, 'no_exchange_account');
  const inserted = outcome;
  if (!inserted) return fail(422, 'no_exchange_account');
  console.log(
    `[audit] ${exchange} dev account provisioned from env user=${userId} simulated=${fromEnv.simulated}`,
  );
  return { row: inserted, credentials: fromEnv.credentials };
}

export async function resolveMarketSimulated(
  userId: string,
  exchange: ExchangeId,
  accountId: string | undefined,
): Promise<boolean> {
  if (!isOptionTradeExchange(exchange)) return false;
  const row = await db.query.exchangeAccounts.findFirst({
    where: and(
      eq(exchangeAccounts.userId, userId),
      eq(exchangeAccounts.exchange, exchange),
      eq(exchangeAccounts.status, 'active'),
      ...(accountId ? [eq(exchangeAccounts.id, accountId)] : []),
    ),
    orderBy: (t, { asc }) => asc(t.createdAt),
  });
  if (row) return row.simulated;
  return devFallbacksEnabled
    ? (envCredentialsFor(exchange)?.simulated ?? false)
    : false;
}

function pickLimitPrice(
  req: NoviceOrderRequest,
  book: { bids: [string, string][]; asks: [string, string][] },
): string | Fail {
  switch (req.priceOption) {
    case 'custom': {
      const px = req.customPrice;
      if (!px || !(Number(px) > 0)) return fail(422, 'custom_price_required');
      return px;
    }
    case 'bid': {
      const bid = book.bids[0]?.[0];
      return bid && Number(bid) > 0 ? bid : fail(422, 'no_liquidity');
    }
    case 'best':
    case 'ask_chase': {
      const ask = book.asks[0]?.[0];
      return ask && Number(ask) > 0 ? ask : fail(422, 'no_liquidity');
    }
  }
}

export const OPTION_BOOK_DEPTH = 10;

function execBook(
  exchange: OptionTradeExchange,
  simulated: boolean,
  ref: InstrumentRef,
): Promise<{ bids: [string, string][]; asks: [string, string][] }> {
  const tag = marketEnvTag(exchange, simulated);
  return cached(`opt:book:${exchange}${tag}:${ref.symbol}`, 1_500, () =>
    getPublicClient(exchange, { simulated }).getOrderBook(
      ref,
      OPTION_BOOK_DEPTH,
    ),
  );
}

export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    p,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`timeout after ${ms}ms`)), ms),
    ),
  ]);
}

const decStr = decimalString;

function upstreamCallSite(): string | undefined {
  const frames = (new Error().stack ?? '').split('\n').slice(1);
  const frame = frames.find(
    (f) => !f.includes('upstreamCallSite') && !f.includes('upstreamMsg'),
  );
  return frame
    ?.trim()
    .replace(/\(?(?:\/[^\s()]*\/)([^\s()]+)\)?$/, '($1)')
    .slice(0, 200);
}

export function upstreamMsg(e: unknown): string {
  captureError(e, { source: 'upstream', call_site: upstreamCallSite() });
  if (isPreWriteTimeout(e)) return PRE_WRITE_TIMEOUT;
  return e instanceof NormalizedError ? e.message : 'exchange upstream error';
}

export function noviceOrderDigestInput(
  req: NoviceOrderRequest,
  ttlMinutes: number | undefined,
): string {
  return canonicalJson({
    kind: 'option.noviceOrder',
    accountId: req.match.accountId,
    auditId: req.auditId,
    symbol: req.symbol,
    priceOption: req.priceOption,
    customPrice: req.priceOption === 'custom' ? req.customPrice : undefined,
    templateId: req.templateId,
    ttlMinutes,
  });
}

export function closeOrderDigestInput(req: CloseOptionRequest): string {
  const market = req.execution === 'market';
  return canonicalJson({
    kind: 'option.close',
    exchange: req.exchange,
    accountId: req.accountId,
    symbol: req.symbol,
    positionSide: req.positionSide,
    quantity: req.baseQty,
    marginMode: req.marginMode,
    price: market ? undefined : req.price,
    execution: req.execution ?? 'limit',
  });
}

type TemplateRow = typeof tpslTemplates.$inferSelect;

async function resolveTemplatePlan(
  userId: string,
  templateId: string | undefined,
  forbiddenMode: 'novice' | 'pro',
  entryPx: string,
): Promise<{ template?: TemplateRow; plan?: TpslPlan } | Fail> {
  if (!templateId) return {};
  const resolved = await resolveTemplateRow(userId, templateId, forbiddenMode);
  if ('ok' in resolved) return resolved;
  const template = resolved.template;
  try {
    return {
      template,
      plan: planOptionTpsl(optionStrategyOfTemplateRow(template), entryPx),
    };
  } catch (e) {
    console.warn(
      `[order] template ${template.id} v${template.version} unusable: ${e instanceof Error ? e.message : e}`,
    );
    return fail(422, 'template_invalid');
  }
}

async function resolveTemplateRow(
  userId: string,
  templateId: string,
  forbiddenMode: 'novice' | 'pro',
): Promise<{ template: TemplateRow } | Fail> {
  const template = await db.query.tpslTemplates.findFirst({
    where: and(
      eq(tpslTemplates.id, templateId),
      eq(tpslTemplates.userId, userId),
    ),
  });
  if (!template || template.deletedAt) return fail(422, 'template_not_found');
  if (template.scope !== 'option') return fail(422, 'template_scope_mismatch');
  if (template.mode === forbiddenMode) {
    return fail(422, 'template_mode_mismatch');
  }
  if (isRetiredSingleLegStrategy(template)) {
    warnRetiredStrategy(`template ${template.id}`);
    return fail(422, 'template_invalid');
  }
  return { template };
}

interface OptionOrderExec {
  account: typeof exchangeAccounts.$inferSelect;
  credentials: ExchangeCredentials;
  ref: InstrumentRef;
  side: 'buy' | 'sell';
  price: string;
  quantity: string;
  baseQty: string;
  marginMode?: 'cross' | 'isolated' | 'cash';
  timeInForce?: 'gtc' | 'ioc' | 'fok' | 'postOnly';
  userPricedLimit?: boolean;
  orderIntent?: 'limit' | 'market';
  requestDigest?: string;
  confirmTerminal?: boolean;
  reduceOnly?: boolean;
  template?: TemplateRow;
  plan?: TpslPlan;
  ttlMinutes?: number;
  matchRecordId?: string;
  priceOption: string;
  expiryTs?: number;
  idempotencyKey?: string;
}

function tpslSnapshot(
  template: TemplateRow,
  anchorPremium: string,
  origin: OrderTpslSnapshot['origin'],
  legs?: Pick<OrderTpslSnapshot, 'attached' | 'deferred'>,
): OrderTpslSnapshot {
  return {
    templateId: template.id,
    templateVersion: template.version,
    name: template.name,
    mode: template.mode,
    rules: optionStrategyOfTemplateRow(template),
    anchorPremium,
    origin,
    anchorSource: 'order_price',
    attached: legs?.attached ?? [],
    deferred: legs?.deferred ?? [],
  };
}

async function executeOptionOrder(
  userId: string,
  exec: OptionOrderExec,
): Promise<PlaceOptionOrderResult> {
  const { account, credentials, ref, price: px, template, plan } = exec;
  const exchange = ref.exchange as OptionTradeExchange;
  const clientOrderId = exec.idempotencyKey
    ? derivedClientOrderId(userId, exec.idempotencyKey)
    : generateClientOrderId();

  let pending: typeof orders.$inferSelect | undefined;
  try {
    [pending] = await db
      .insert(orders)
      .values({
        userId,
        exchangeAccountId: account.id,
        exchange,
        simulated: account.simulated,
        marketType: 'option',
        symbol: ref.symbol,
        clientOrderId,
        side: exec.side,
        type: 'limit',
        timeInForce: exec.timeInForce ?? null,
        orderIntent: exec.orderIntent ?? null,
        requestDigest: exec.requestDigest ?? null,
        price: px,
        quantity: exec.baseQty,
        reduceOnly: exec.reduceOnly ?? false,
        templateId: template?.id,
        templateVersion: template?.version,
        tpsl: template
          ? tpslSnapshot(template, px, 'direct', {
              attached: [],
              deferred: plan?.deferred ?? [],
            })
          : undefined,
        matchRecordId: exec.matchRecordId,
        ttlMinutes: exec.ttlMinutes,
        raw: { priceOption: exec.priceOption, lots: exec.quantity },
      })
      .returning();
  } catch (err) {
    if (!isUniqueViolation(err)) throw err;
    if (uniqueViolationConstraint(err) === MATCH_RECORD_PENDING_UQ) {
      return fail(422, 'audit_already_used');
    }
    return replayExistingOrder(userId, clientOrderId, exec.requestDigest);
  }
  if (!pending) return fail(502, 'order_persist_failed');

  const client = getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
  try {
    const placed = await withTimeout(
      client.placeOrder({
        ref,
        side: exec.side,
        type: 'limit',
        quantity: exec.baseQty,
        price: px,
        timeInForce: exec.timeInForce ?? 'gtc',
        clientOrderId,
        ...(exec.userPricedLimit
          ? {
              priceRounding: (exec.side === 'buy' ? 'down' : 'up') as
                | 'down'
                | 'up',
            }
          : {}),
        ...(exec.marginMode ? { marginMode: exec.marginMode } : {}),
        ...(exec.reduceOnly &&
        getAdapter(exchange).capabilities.orders.optionReduceOnly
          ? { reduceOnly: true }
          : {}),
      }),
      10_000,
    );

    let skippedStages: TpslSkippedStage[] = [];
    if (template && plan?.deferred.length) {
      try {
        const created = await createDeferredTpslConditionals({
          userId,
          account,
          ref,
          orderId: pending.id,
          template: optionStrategyOfTemplateRow(template),
          deferred: plan.deferred,
          anchorPremium: px,
          expiryTs: exec.expiryTs,
        });
        const { unusable } = created;
        skippedStages = created.skippedStages;
        plan.deferred = plan.deferred.map((d) =>
          unusable.includes(d.leg)
            ? { leg: d.leg, reason: 'rule_unusable' }
            : d,
        );
      } catch (e) {
        console.error(
          `[ALERT][conditional] deferred tpsl create FAILED order=${pending.id}: ${e instanceof Error ? e.message : e}`,
        );
        plan.deferred = plan.deferred.map((d) =>
          d.reason === 'sl_beyond_max_loss'
            ? d
            : { leg: d.leg, reason: 'platform_create_failed' },
        );
      }
    }

    await db
      .update(orders)
      .set({
        exchangeOrderId: placed.orderId,
        status: placed.status,
        ...(Number(placed.filledQuantity) > 0
          ? {
              filledQuantity: placed.filledQuantity,
              ...(placed.avgFillPrice
                ? { avgFillPrice: placed.avgFillPrice }
                : {}),
            }
          : {}),
        updatedAt: new Date(),
        ...(template
          ? {
              tpsl: tpslSnapshot(template, px, 'direct', {
                attached: [],
                deferred: plan?.deferred ?? [],
              }),
            }
          : {}),
        raw: {
          priceOption: exec.priceOption,
          lots: exec.quantity,
          exchangeOrder: placed,
        },
      })
      .where(eq(orders.id, pending.id));
    if (template) {
      await db
        .update(tpslTemplates)
        .set({ lastUsedAt: new Date() })
        .where(eq(tpslTemplates.id, template.id));
    }
    console.log(
      `[audit] option order placed user=${userId} exchange=${exchange} order=${pending.id} clOrdId=${clientOrderId} exOrdId=${placed.orderId} symbol=${ref.symbol} px=${px} qty=${exec.quantity} simulated=${account.simulated} template=${template ? `${template.id}@v${template.version}` : '-'}`,
    );

    let terminal: Order | null = null;
    if (
      exec.confirmTerminal &&
      (exec.timeInForce === 'ioc' ||
        exec.timeInForce === 'fok' ||
        exec.timeInForce === 'postOnly')
    ) {
      terminal = await confirmIocOutcome(
        client,
        ref,
        placed.orderId,
        exec.timeInForce,
      );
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
              `[order] ${exec.timeInForce} outcome sync failed order=${pending.id}: ${e instanceof Error ? e.message : e}`,
            );
          });
        console.log(
          `[audit] ${exec.timeInForce} outcome order=${pending.id} status=${terminal.status} filled=${terminal.filledQuantity}/${exec.baseQty} avg=${terminal.avgFillPrice ?? '-'}`,
        );
      }
    }
    const seenFill =
      terminal ?? (Number(placed.filledQuantity) > 0 ? placed : null);
    if (seenFill) {
      notifyInlineFill(pending, {
        filledQuantity: seenFill.filledQuantity,
        avgFillPrice: seenFill.avgFillPrice,
        status: seenFill.status,
        filledAt: seenFill.updatedTs,
      });
    }
    const filledLots = terminal
      ? Number(exec.baseQty) > 0 && Number(exec.quantity) > 0
        ? decStr(
            (Number(terminal.filledQuantity) * Number(exec.quantity)) /
              Number(exec.baseQty),
          )
        : terminal.filledQuantity
      : undefined;

    return {
      ok: true,
      result: {
        orderId: pending.id,
        clientOrderId,
        exchangeOrderId: placed.orderId,
        ref,
        side: exec.side,
        type: 'limit',
        price: px,
        quantity: exec.quantity,
        baseQty: exec.baseQty,
        status: terminal?.status ?? placed.status,
        ...(filledLots !== undefined ? { filledQuantity: filledLots } : {}),
        ...(terminal?.avgFillPrice
          ? { avgFillPrice: terminal.avgFillPrice }
          : {}),
        simulated: account.simulated,
        ...(exec.orderIntent ? { orderType: exec.orderIntent } : {}),
        ...(exec.timeInForce ? { timeInForce: exec.timeInForce } : {}),
        ttlMinutes: exec.ttlMinutes,
        ...(template && plan
          ? {
              tpsl: {
                templateId: template.id,
                templateVersion: template.version,
                attached: [],
                deferred: plan.deferred,
                ...(skippedStages.length ? { skippedStages } : {}),
              },
            }
          : {}),
      },
    };
  } catch (err) {
    if (isDuplicateClientOrderId(err)) {
      if (template) {
        await db
          .update(orders)
          .set({ tpsl: tpslSnapshot(template, px, 'direct') })
          .where(eq(orders.id, pending.id))
          .catch(() => {});
      }
      const lookup = await reconcileDuplicateOrder({
        client,
        ref,
        localOrderId: pending.id,
        clientOrderId,
        err,
        withTimeout: (p) => withTimeout(p, 8_000),
        tag: 'order',
      });
      trackEvent('order_duplicate_reconciled', {
        market_type: 'option',
        state: lookup.state,
      });
      if (lookup.state === 'placed') {
        return replayExistingOrder(userId, clientOrderId, exec.requestDigest);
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
      market_type: 'option',
      reject_reason: rejectReason,
      error_type: err instanceof Error ? err.name : 'unknown',
    });
    await db
      .update(orders)
      .set({
        ...(rejected ? { status: 'rejected' as const } : {}),
        rejectReason,
        updatedAt: new Date(),
        ...(template ? { tpsl: tpslSnapshot(template, px, 'direct') } : {}),
        raw: {
          priceOption: exec.priceOption,
          lots: exec.quantity,
          error: err instanceof Error ? err.message : String(err),
        },
      })
      .where(eq(orders.id, pending.id))
      .catch(() => {});
    console.warn(
      `[order] place failed user=${userId} order=${pending.id} outcome=${rejected ? 'rejected' : 'ack_unknown'} error=${err instanceof Error ? `${err.name}: ${err.message}` : err}`,
    );

    if (notSubmitted) return fail(PRE_WRITE_TIMEOUT_STATUS, PRE_WRITE_TIMEOUT);
    if (err instanceof InvalidOrderError) return fail(422, err.reason);
    if (err instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (err instanceof AuthError) return fail(422, authFailureCode(err));
    return {
      ...fail(502, upstreamMsg(err)),
      ...(rejected ? {} : { ackUnknown: true }),
    };
  } finally {
    await client.close().catch(() => {});
  }
}

async function replayExistingOrder(
  userId: string,
  clientOrderId: string,
  requestDigest: string | undefined,
): Promise<PlaceOptionOrderResult> {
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
      `[order] idempotency conflict user=${userId} clOrdId=${clientOrderId} order=${existing.id}`,
    );
    return fail(409, 'idempotency_conflict');
  }
  console.log(
    `[audit] option order idempotent replay user=${userId} order=${existing.id} clOrdId=${clientOrderId}`,
  );
  if (
    existing.status === 'rejected' &&
    existing.rejectReason === PRE_WRITE_TIMEOUT
  ) {
    return fail(rejectedReplayStatus(existing.rejectReason), PRE_WRITE_TIMEOUT);
  }
  if (!existing.exchangeOrderId) {
    return { ...fail(502, 'order_ack_pending'), ackUnknown: true };
  }
  return { ok: true, result: replayReceipt(existing) };
}

async function replayIfAlreadyPlaced(
  userId: string,
  idempotencyKey: string | undefined,
  requestDigest: string | undefined,
): Promise<PlaceOptionOrderResult | undefined> {
  if (!idempotencyKey) return undefined;
  const clientOrderId = derivedClientOrderId(userId, idempotencyKey);
  const existing = await db.query.orders.findFirst({
    where: and(
      eq(orders.clientOrderId, clientOrderId),
      eq(orders.userId, userId),
    ),
    columns: { id: true },
  });
  if (!existing) return undefined;
  return replayExistingOrder(userId, clientOrderId, requestDigest);
}

export type ReplayRow = Pick<
  typeof orders.$inferSelect,
  | 'id'
  | 'exchange'
  | 'symbol'
  | 'clientOrderId'
  | 'exchangeOrderId'
  | 'side'
  | 'price'
  | 'quantity'
  | 'status'
  | 'simulated'
  | 'orderIntent'
  | 'timeInForce'
  | 'ttlMinutes'
  | 'tpsl'
  | 'raw'
>;

export function replayReceipt(existing: ReplayRow): NoviceOrderResult {
  const rawLots = (existing.raw as { lots?: unknown } | null)?.lots;
  const lots = typeof rawLots === 'string' ? rawLots : existing.quantity;
  return {
    orderId: existing.id,
    clientOrderId: existing.clientOrderId,
    exchangeOrderId: existing.exchangeOrderId as string,
    ref: {
      exchange: existing.exchange,
      marketType: 'option',
      symbol: existing.symbol,
    },
    side: existing.side,
    type: 'limit',
    price: existing.price ?? '0',
    quantity: lots,
    baseQty: existing.quantity,
    status: existing.status,
    simulated: existing.simulated,
    ...(existing.orderIntent
      ? { orderType: existing.orderIntent as 'limit' | 'market' }
      : {}),
    ...(existing.timeInForce
      ? {
          timeInForce: existing.timeInForce as
            | 'gtc'
            | 'ioc'
            | 'fok'
            | 'postOnly',
        }
      : {}),
    ...(existing.ttlMinutes ? { ttlMinutes: existing.ttlMinutes } : {}),
    ...(existing.tpsl?.templateId !== undefined &&
    existing.tpsl.templateVersion !== undefined
      ? {
          tpsl: {
            templateId: existing.tpsl.templateId,
            templateVersion: existing.tpsl.templateVersion,
            attached: existing.tpsl.attached,
            deferred: existing.tpsl.deferred,
          },
        }
      : {}),
  };
}

const PREMIUM_TOLERANCE = 0.005;

function checkPremiumBudget(
  audit: { candidates: unknown; request: NoviceMatchRequest },
  card: NoviceMatchCard,
  px: string,
): Fail | undefined {
  const askAtMatch = auditCandidateAsk(audit.candidates, card.ref.symbol);
  const estPremium = Number(card.estPremium);
  const baseQty = Number(card.baseQty);
  const priceNow = Number(px);
  if (
    askAtMatch === undefined ||
    !(estPremium > 0) ||
    !(baseQty > 0) ||
    !(priceNow > 0)
  ) {
    return undefined;
  }
  const conv = estPremium / (askAtMatch * baseQty);
  const budget = Number(audit.request.budget);
  const budgetUsd =
    audit.request.budgetCcy === 'usd'
      ? budget
      : audit.request.settle === 'coin'
        ? budget * conv
        : undefined;
  if (budgetUsd === undefined || !(budgetUsd > 0)) return undefined;

  const premiumUsd = priceNow * baseQty * conv;
  if (premiumUsd <= budgetUsd * (1 + PREMIUM_TOLERANCE)) return undefined;
  const money = (n: number): string | undefined => {
    const v = Math.round(n * 100) / 100;
    return Number.isFinite(v) && Math.abs(v) < 1e15 ? decStr(v, 2) : undefined;
  };
  const previous = money(estPremium);
  const current = money(premiumUsd);
  return {
    ...fail(422, 'price_moved'),
    ...(previous && current ? { premium: { previous, current } } : {}),
  };
}

export async function placeNoviceOptionOrder(
  userId: string,
  req: NoviceOrderRequest,
  opts?: { idempotencyKey?: string },
): Promise<PlaceOptionOrderResult> {
  const exchange = req.match.exchange;
  if (!isOptionTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const ttlMinutes =
    req.priceOption === 'ask_chase'
      ? undefined
      : (req.ttlMinutes ?? DEFAULT_TTL_MINUTES);
  const requestDigest = opts?.idempotencyKey
    ? createHash('sha256')
        .update(noviceOrderDigestInput(req, ttlMinutes))
        .digest('hex')
    : undefined;
  const replayed = await replayIfAlreadyPlaced(
    userId,
    opts?.idempotencyKey,
    requestDigest,
  );
  if (replayed) return replayed;
  if (await marketCircuitOpen(exchange)) {
    return fail(502, 'exchange_market_unavailable');
  }

  const audit = await db.query.optionMatchRecords.findFirst({
    where: and(
      eq(optionMatchRecords.id, req.auditId),
      eq(optionMatchRecords.userId, userId),
    ),
  });
  if (!audit) return fail(422, 'audit_not_found');
  const cards = audit.cards ?? (audit.selected ? [audit.selected] : []);
  const card: NoviceMatchCard | undefined = cards.find(
    (c) => c.ref.symbol === req.symbol,
  );
  if (!cards.length) return fail(422, 'audit_not_matched');
  if (!card) return fail(422, 'card_not_in_audit');
  const a = audit.request;
  const m = req.match;
  if (
    a.exchange !== m.exchange ||
    a.underlying !== m.underlying ||
    a.settle !== m.settle ||
    a.direction !== m.direction ||
    a.expiryTs !== m.expiryTs ||
    (a.accountId ?? null) !== (m.accountId ?? null)
  ) {
    return fail(422, 'audit_mismatch');
  }
  if (Date.now() - audit.createdAt.getTime() > AUDIT_MAX_AGE_MS) {
    return fail(422, 'audit_expired');
  }
  if (card.expiryTs <= Date.now()) return fail(422, 'contract_expired');

  const used = await db.query.orders.findFirst({
    where: and(
      eq(orders.userId, userId),
      eq(orders.matchRecordId, audit.id),
      notInArray(orders.status, ['rejected', 'canceled']),
    ),
    columns: { id: true },
  });
  if (used) return fail(422, 'audit_already_used');

  const resolved = await resolveOptionAccount(
    userId,
    exchange,
    req.match.accountId,
  );
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  let book: Awaited<ReturnType<typeof execBook>>;
  try {
    book = await execBook(exchange, account.simulated, card.ref);
  } catch (e) {
    return fail(
      502,
      e instanceof NormalizedError ? e.message : 'exchange upstream error',
    );
  }
  const px = pickLimitPrice(req, book);
  if (typeof px !== 'string') return px;

  const priced = checkPremiumBudget(audit, card, px);
  if (priced) return priced;

  {
    const client = getAdapter(exchange).createPrivateClient(
      credentials,
      optionAdapterConfig(exchange),
    );
    try {
      const open = await withTimeout(client.getOpenOrders('option'), 8_000);
      const crossing = crossingOwnSells(open, card.ref.symbol, Number(px));
      if (crossing.length) {
        console.log(
          `[audit] novice order blocked by stp_conflict user=${userId} symbol=${card.ref.symbol} px=${px} crossing=${crossing.map((o) => o.orderId).join(',')}`,
        );
        return {
          ...fail(422, 'stp_conflict'),
          skippedProtective: crossing.map((o) => conflictRef(o, false)),
        };
      }
    } catch (e) {
      console.warn(
        `[order] novice stp scan failed (fail-open) user=${userId} symbol=${card.ref.symbol}: ${e instanceof Error ? e.message : e}`,
      );
    } finally {
      await client.close().catch(() => {});
    }
  }

  const tpl = await resolveTemplatePlan(userId, req.templateId, 'pro', px);
  if ('ok' in tpl) return tpl;

  return executeOptionOrder(userId, {
    account,
    credentials,
    ref: card.ref,
    side: 'buy',
    price: px,
    quantity: card.quantity,
    baseQty: card.baseQty,
    ...tpl,
    ttlMinutes,
    matchRecordId: audit.id,
    priceOption: req.priceOption,
    ...(req.priceOption === 'custom' ? { userPricedLimit: true } : {}),
    expiryTs: card.expiryTs,
    idempotencyKey: opts?.idempotencyKey,
    ...(requestDigest ? { requestDigest } : {}),
  });
}

interface OptionCloseMeta {
  lotSize: number;
  minTradeSize: number;
}

export interface OptionTickStep {
  abovePrice: number;
  tickSize: number;
}

interface OptionMeta extends OptionCloseMeta {
  tickSize: number;
  tickSizeSteps: OptionTickStep[];
}

export function optionPriceTick(
  meta: { tickSize: number; tickSizeSteps: readonly OptionTickStep[] },
  price: number,
): number {
  const base = meta.tickSize > 0 ? meta.tickSize : 0;
  const i = optionTickStepIndex(meta.tickSizeSteps, price, base);
  return i < 0 ? base : (meta.tickSizeSteps[i]?.tickSize ?? base);
}

export function alignOptionPrice(
  price: string,
  tick: number,
  side: 'buy' | 'sell',
): string {
  const v = Number(price);
  if (!(tick > 0) || !Number.isFinite(v)) return price;
  const eps = 1e-9;
  const steps = v / tick;
  const up = side === 'sell';
  const aligned =
    (up ? Math.ceil(steps - eps) : Math.floor(steps + eps)) * tick;
  if (!(aligned > 0)) return price;
  try {
    return gridDecimalString(aligned, tick, PRICE_DP);
  } catch {
    return price;
  }
}

export async function optionInstrumentMeta(
  exchange: OptionTradeExchange,
  symbol: string,
  simulated: boolean,
): Promise<OptionMeta> {
  const tag = marketEnvTag(exchange, simulated);
  return cached(
    `opt:inst-rules:${exchange}${tag}:${symbol}`,
    60_000,
    async () => {
      const found = (
        await getPublicClient(exchange, { simulated }).getInstruments('option')
      ).find((i) => i.ref.symbol === symbol);
      if (!found) throw new Error(`option instrument not found: ${symbol}`);
      return {
        lotSize: Number(found.lotSize),
        minTradeSize: Number(found.minTradeSize),
        tickSize: Number(found.tickSize),
        tickSizeSteps: (found.tickSizeSteps ?? []).map((s) => ({
          abovePrice: Number(s.abovePrice),
          tickSize: Number(s.tickSize),
        })),
      };
    },
  );
}

export async function optionLotBaseQty(
  exchange: ExchangeId,
  symbol: string,
  simulated: boolean,
): Promise<number | undefined> {
  if (!isOptionTradeExchange(exchange)) return undefined;
  try {
    const { lotSize } = await optionInstrumentMeta(exchange, symbol, simulated);
    return lotSize > 0 ? lotSize : undefined;
  } catch {
    return undefined;
  }
}

export function alignCloseBaseQty(
  qty: number,
  meta: OptionCloseMeta,
):
  | { ok: true; qty: number }
  | { ok: false; code: 'no_closable_quantity' | 'MIN_SIZE_NOT_MET' } {
  let out = qty;
  if (meta.lotSize > 0) {
    out = Math.floor(out / meta.lotSize + 1e-9) * meta.lotSize;
  }
  if (!(out > MIN_BASE_QTY)) return { ok: false, code: 'no_closable_quantity' };
  if (meta.minTradeSize > 0 && out < meta.minTradeSize * (1 - 1e-9)) {
    return { ok: false, code: 'MIN_SIZE_NOT_MET' };
  }
  return { ok: true, qty: out };
}

export function validateOptionBaseQty(
  baseQty: number,
  meta: { minTradeSize?: string; lotSize?: string },
): 'min_size_not_met' | 'invalid_quantity_step' | undefined {
  const min = Number(meta.minTradeSize ?? 0);
  if (min > 0 && baseQty < min * (1 - 1e-9)) return 'min_size_not_met';
  const step = Number(meta.lotSize ?? 0);
  if (step > 0) {
    const units = baseQty / step;
    if (Math.abs(units - Math.round(units)) > 1e-6) {
      return 'invalid_quantity_step';
    }
  }
  return undefined;
}

export function crossingOwnSells(
  open: readonly Order[],
  symbol: string,
  buyPrice: number,
): Order[] {
  if (!(buyPrice > 0)) return [];
  return open.filter(
    (o) =>
      o.ref.symbol === symbol &&
      o.side === 'sell' &&
      o.price !== undefined &&
      Number(o.price) > 0 &&
      Number(o.price) <= buyPrice * (1 + 1e-9),
  );
}

export async function placeProOptionOrder(
  userId: string,
  req: ProOrderRequest,
  opts?: { idempotencyKey?: string },
): Promise<PlaceProOptionOrderResult> {
  const exchange = req.exchange;
  if (!isOptionTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const requestDigest = opts?.idempotencyKey
    ? createHash('sha256').update(proOrderDigestInput(req)).digest('hex')
    : undefined;
  const replayed = await replayIfAlreadyPlaced(
    userId,
    opts?.idempotencyKey,
    requestDigest,
  );
  if (replayed) return replayed;
  if (req.expiryTs <= Date.now()) return fail(422, 'contract_expired');
  const lots = Number(req.quantity);
  if (!(lots >= MIN_LOTS)) return fail(422, 'invalid_quantity');
  const orderType = req.orderType ?? 'limit';
  const ttlMinutes = effectiveTtlMinutes(req);
  if (req.closeAt !== undefined) {
    if (req.closeAt <= Date.now()) return fail(422, 'close_at_in_past');
    if (req.closeAt > req.expiryTs) return fail(422, 'close_at_after_expiry');
  }

  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  if (req.entryTrigger) {
    const replayedEntry = await replayEntryConditional({
      userId,
      idempotencyKey: opts?.idempotencyKey,
      simulated: account.simulated,
      ...(requestDigest ? { requestDigest } : {}),
    });
    if (replayedEntry) return replayedEntry;
  }

  if (await marketCircuitOpen(exchange)) {
    return fail(502, 'exchange_market_unavailable');
  }

  let quote: OptionQuote | undefined;
  try {
    const chain = await cached(
      optionChainCacheKey(
        exchange,
        account.simulated,
        req.underlying,
        req.settle,
        req.expiryTs,
      ),
      3_000,
      () =>
        getPublicClient(exchange, {
          simulated: account.simulated,
        }).getOptionChain(req.underlying, req.expiryTs, req.settle),
    );
    quote = chain.quotes.find((q) => q.ref.symbol === req.symbol);
  } catch (e) {
    return fail(502, upstreamMsg(e));
  }
  if (!quote) return fail(422, 'contract_not_found');
  const multiplier = Number(quote.contractMultiplier ?? 0);
  if (!(multiplier > 0)) return fail(502, 'exchange upstream error');

  if (req.entryTrigger) {
    const invalidQty = validateOptionBaseQty(lots * multiplier, quote);
    if (invalidQty) return fail(422, invalidQty);
    if (req.priceOption === 'custom' && !(Number(req.customPrice) > 0)) {
      return fail(422, 'custom_price_required');
    }
    let template: TemplateRow | undefined;
    if (req.templateId) {
      const t = await resolveTemplateRow(userId, req.templateId, 'novice');
      if ('ok' in t) return t;
      template = t.template;
    }
    return createEntryConditional({
      userId,
      account,
      req,
      template,
      optionMarkPrice: quote.markPrice,
      ...(opts?.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
      ...(requestDigest ? { requestDigest } : {}),
    });
  }

  let px: string;
  if (orderType === 'market') {
    px = '';
  } else {
    switch (req.priceOption) {
      case 'custom': {
        const p = req.customPrice;
        if (!p || !(Number(p) > 0)) return fail(422, 'custom_price_required');
        px = p;
        break;
      }
      case 'mark': {
        const mark = Math.round(Number(quote.markPrice) * 1e6) / 1e6;
        if (!(mark > 0)) return fail(422, 'no_liquidity');
        px = decStr(mark, PRICE_DP);
        break;
      }
      case 'bid':
      case 'ask': {
        let book: Awaited<ReturnType<typeof execBook>>;
        try {
          book = await execBook(exchange, account.simulated, quote.ref);
        } catch (e) {
          return fail(502, upstreamMsg(e));
        }
        const top = (req.priceOption === 'bid' ? book.bids : book.asks)[0]?.[0];
        if (!top || !(Number(top) > 0)) return fail(422, 'no_liquidity');
        px = top;
        break;
      }
      default:
        return fail(422, 'price_option_required');
    }
  }

  if (req.templateId) {
    const t = await resolveTemplateRow(userId, req.templateId, 'novice');
    if ('ok' in t) return t;
  }

  const stp = await runStpPreflight({
    userId,
    account,
    credentials,
    ref: quote.ref,
    exchange,
    ...(orderType === 'market' ? {} : { limitPrice: px }),
    cancelConflicts: req.cancelConflicts === true,
  });
  if (!stp.ok) return stp;
  px = stp.outcome.price;
  const withStp = <T extends Fail>(f: T): T =>
    stp.outcome.canceled.length || stp.outcome.skippedProtective.length
      ? {
          ...f,
          canceledConflicts: stp.outcome.canceled.length,
          canceledConflictOrders: stp.outcome.canceled,
          ...(stp.outcome.skippedProtective.length
            ? { skippedProtective: stp.outcome.skippedProtective }
            : {}),
        }
      : f;

  const tpl = await resolveTemplatePlan(userId, req.templateId, 'novice', px);
  if ('ok' in tpl) return withStp(tpl);

  const placed = await executeOptionOrder(userId, {
    account,
    credentials,
    ref: quote.ref,
    side: 'buy',
    price: px,
    quantity: req.quantity,
    baseQty: decStr(lots * multiplier),
    ...tpl,
    timeInForce: req.timeInForce ?? 'gtc',
    orderIntent: orderType,
    ...(orderType !== 'market' && req.priceOption === 'custom'
      ? { userPricedLimit: true }
      : {}),
    ...(ttlMinutes !== null && ttlMinutes !== undefined ? { ttlMinutes } : {}),
    priceOption: orderType === 'market' ? 'market' : (req.priceOption ?? ''),
    expiryTs: req.expiryTs,
    idempotencyKey: opts?.idempotencyKey,
    ...(requestDigest ? { requestDigest } : {}),
    confirmTerminal:
      req.timeInForce === 'ioc' ||
      req.timeInForce === 'fok' ||
      req.timeInForce === 'postOnly',
  });
  if (!placed.ok) return withStp(placed);

  const zeroFilled =
    placed.result.filledQuantity !== undefined &&
    !(Number(placed.result.filledQuantity) > 0);
  if (req.closeAt !== undefined && !zeroFilled) {
    try {
      await createTimedCloseConditional({
        userId,
        account,
        ref: quote.ref,
        orderId: placed.result.orderId,
        closeAt: req.closeAt,
        expiryTs: req.expiryTs,
      });
    } catch (e) {
      console.error(
        `[conditional] timed close create FAILED order=${placed.result.orderId}: ${e instanceof Error ? e.message : e}`,
      );
    }
  }
  return {
    ok: true,
    result: {
      ...placed.result,
      ...(stp.outcome.canceled.length
        ? {
            canceledConflicts: stp.outcome.canceled.length,
            canceledConflictOrders: stp.outcome.canceled,
          }
        : {}),
      ...(stp.outcome.skippedProtective.length
        ? { skippedProtective: stp.outcome.skippedProtective }
        : {}),
    },
  };
}

export type CancelOptionOrderResult = { ok: true } | Fail;

export async function cancelOptionOrder(
  userId: string,
  req: {
    exchange: ExchangeId;
    accountId?: string | undefined;
    symbol: string;
    orderId: string;
  },
): Promise<CancelOptionOrderResult> {
  const exchange = req.exchange;
  if (!isOptionTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  const ref: InstrumentRef = {
    exchange,
    marketType: 'option',
    symbol: req.symbol,
  };
  const client = getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
  try {
    await withTimeout(
      client.cancelOrder(ref, { orderId: req.orderId }),
      10_000,
    );
    await settleCanceledOrder(
      userId,
      account.id,
      exchange,
      client,
      ref,
      req.orderId,
    );
  } catch (err) {
    console.warn(
      `[order] cancel failed user=${userId} exchange=${exchange} exOrdId=${req.orderId}: ${err instanceof Error ? `${err.name}: ${err.message}` : err}`,
    );
    if (err instanceof OrderGoneError) {
      await settleGoneOrder(
        userId,
        account.id,
        exchange,
        client,
        ref,
        req.orderId,
      );
      return fail(422, 'order_gone');
    }
    if (err instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (err instanceof AuthError) return fail(422, authFailureCode(err));
    return fail(502, upstreamMsg(err));
  } finally {
    await client.close().catch(() => {});
  }

  console.log(
    `[audit] option order canceled user=${userId} exchange=${exchange} exOrdId=${req.orderId} symbol=${req.symbol} simulated=${account.simulated}`,
  );
  return { ok: true };
}

const TERMINAL_STATUSES = [
  'filled',
  'canceled',
  'rejected',
  'expired',
] as const;

async function settleCanceledOrder(
  userId: string,
  accountId: string,
  exchange: ExchangeId,
  client: PrivateTradingClient,
  ref: InstrumentRef,
  exchangeOrderId: string,
): Promise<void> {
  const target = and(
    eq(orders.userId, userId),
    eq(orders.exchangeAccountId, accountId),
    eq(orders.exchange, exchange),
    eq(orders.marketType, 'option'),
    eq(orders.exchangeOrderId, exchangeOrderId),
    inArray(orders.status, [...OPEN_STATUSES]),
  );
  let final: Order | undefined;
  let gone = false;
  for (let attempt = 0; attempt < 2 && !final && !gone; attempt++) {
    try {
      final = await withTimeout(
        client.getOrder(ref, { orderId: exchangeOrderId }),
        8_000,
      );
    } catch (err) {
      if (err instanceof OrderGoneError) {
        gone = true;
        break;
      }
      console.warn(
        `[order] cancel read-back failed (attempt ${attempt + 1}/2) exOrdId=${exchangeOrderId}: ${errMsg(err)}`,
      );
    }
  }
  if (
    !gone &&
    !(final && (TERMINAL_STATUSES as readonly string[]).includes(final.status))
  ) {
    console.warn(
      `[order] cancel acked but no terminal read-back exOrdId=${exchangeOrderId} readStatus=${final?.status ?? 'unreadable'}, leaving in flight for reconcile`,
    );
    return;
  }
  const status = final ? final.status : 'canceled';
  const set = {
    status,
    ...(final
      ? {
          filledQuantity: final.filledQuantity,
          avgFillPrice: final.avgFillPrice ?? null,
        }
      : {}),
    updatedAt: new Date(),
  };
  await (final
    ? settleOrdersWithFillNotify(target, set, {
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice,
        status,
        filledAt: final.updatedTs,
      })
    : db.update(orders).set(set).where(target)
  ).catch((e) => {
    console.warn(
      `[order] cancel local sync failed exOrdId=${exchangeOrderId}: ${errMsg(e)}`,
    );
  });
  if (final) {
    console.log(
      `[order] canceled order settled exOrdId=${exchangeOrderId} status=${status} filled=${final.filledQuantity}`,
    );
  }
}

async function settleGoneOrder(
  userId: string,
  accountId: string,
  exchange: ExchangeId,
  client: PrivateTradingClient,
  ref: InstrumentRef,
  exchangeOrderId: string,
): Promise<void> {
  const target = and(
    eq(orders.userId, userId),
    eq(orders.exchangeAccountId, accountId),
    eq(orders.exchange, exchange),
    eq(orders.marketType, 'option'),
    eq(orders.exchangeOrderId, exchangeOrderId),
    inArray(orders.status, [...OPEN_STATUSES]),
  );
  try {
    const final = await withTimeout(
      client.getOrder(ref, { orderId: exchangeOrderId }),
      8_000,
    );
    await settleOrdersWithFillNotify(
      target,
      {
        status: final.status,
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice ?? null,
        updatedAt: new Date(),
      },
      {
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice,
        status: final.status,
        filledAt: final.updatedTs,
      },
    );
    console.log(
      `[order] settled gone order exOrdId=${exchangeOrderId} status=${final.status} filled=${final.filledQuantity}`,
    );
  } catch (err) {
    if (err instanceof OrderGoneError) {
      await db
        .update(orders)
        .set({ status: 'canceled', updatedAt: new Date() })
        .where(target)
        .catch((e) => {
          console.warn(
            `[order] settle gone order write failed exOrdId=${exchangeOrderId}: ${errMsg(e)}`,
          );
        });
      return;
    }
    console.warn(
      `[order] settle gone order failed exOrdId=${exchangeOrderId}: ${errMsg(err)}`,
    );
  }
}

function errMsg(e: unknown): string {
  return e instanceof Error ? `${e.name}: ${e.message}` : String(e);
}

async function guardAmendCloseQty(
  userId: string,
  account: typeof exchangeAccounts.$inferSelect,
  credentials: ExchangeCredentials,
  req: {
    exchange: OptionTradeExchange;
    symbol: string;
    orderId: string;
    newQuantity?: string;
  },
): Promise<Fail | undefined> {
  const next = Number(req.newQuantity);
  if (!req.newQuantity || !(next > 0)) return undefined;

  const local = await db.query.orders.findFirst({
    where: and(
      eq(orders.userId, userId),
      eq(orders.exchangeAccountId, account.id),
      eq(orders.exchange, req.exchange),
      eq(orders.marketType, 'option'),
      eq(orders.symbol, req.symbol),
      eq(orders.exchangeOrderId, req.orderId),
    ),
    columns: {
      side: true,
      quantity: true,
      filledQuantity: true,
      exchangeOrderId: true,
      clientOrderId: true,
    },
  });
  if (local?.side !== 'sell') return undefined;
  if (!(next > Number(local.quantity))) return undefined;

  const ref: InstrumentRef = {
    exchange: req.exchange,
    marketType: 'option',
    symbol: req.symbol,
  };
  const locked = await withLock(
    closeLockKey(account.id, req.symbol),
    CLOSE_LOCK_TTL_MS,
    async (): Promise<Fail | undefined> => {
      const client = getAdapter(req.exchange).createPrivateClient(
        credentials,
        optionAdapterConfig(req.exchange),
      );
      try {
        let livePositions: Position[];
        try {
          livePositions = await withTimeout(
            client.getPositions('option'),
            8_000,
          );
        } catch (e) {
          return fail(502, upstreamMsg(e));
        }
        const pos = livePositions.find(
          (p) => p.ref.symbol === ref.symbol && p.side === 'long',
        );
        if (!pos || !(Number(pos.quantity) > 0))
          return fail(422, 'no_position');

        let exchangeOpen: Order[] | undefined;
        try {
          exchangeOpen = await withTimeout(
            client.getOpenOrders('option'),
            8_000,
          );
        } catch (e) {
          console.warn(
            `[order] amend guard open-order scan failed (fail-closed) user=${userId} symbol=${ref.symbol}: ${e instanceof Error ? e.message : e}`,
          );
          return fail(502, 'position_check_unavailable');
        }
        const reservedAll = await reservedCloseQty(
          account.id,
          ref.symbol,
          'sell',
          exchangeOpen,
        );
        const own = Math.max(
          0,
          Number(local.quantity) - Number(local.filledQuantity),
        );
        const closable = Number(pos.quantity) - Math.max(0, reservedAll - own);
        if (next > closable + MIN_BASE_QTY) {
          console.log(
            `[audit] amend qty rejected user=${userId} symbol=${ref.symbol} requested=${req.newQuantity} closable=${decStr(closable)} position=${pos.quantity} reserved=${decStr(reservedAll)} own=${decStr(own)}`,
          );
          return fail(422, 'no_closable_quantity');
        }
        return undefined;
      } finally {
        await client.close().catch(() => {});
      }
    },
  );
  if (!locked.acquired) return fail(422, 'close_in_progress');
  return locked.value;
}

interface AmendRefValue {
  price?: string | null;
  quantity?: string | null;
  side?: string | null;
}

export function amendFieldChanges(
  next: { newPrice?: string; newQuantity?: string },
  refs: AmendRefValue[],
): { noop: boolean; price: boolean; quantity: boolean } {
  if (next.newPrice === undefined && next.newQuantity === undefined) {
    return { noop: true, price: false, quantity: false };
  }
  const same = (v: string | undefined, cur: string | null | undefined) =>
    v === undefined ||
    (cur !== null && cur !== undefined && Number(v) === Number(cur));
  const samePx = (r: AmendRefValue) => same(next.newPrice, r.price);
  const sameQty = (r: AmendRefValue) => same(next.newQuantity, r.quantity);
  if (!refs.length) {
    return {
      noop: false,
      price: next.newPrice !== undefined,
      quantity: next.newQuantity !== undefined,
    };
  }
  return {
    noop: refs.some((r) => samePx(r) && sameQty(r)),
    price: next.newPrice !== undefined && !refs.every(samePx),
    quantity: next.newQuantity !== undefined && !refs.every(sameQty),
  };
}

function amendSideOf(refs: AmendRefValue[]): 'buy' | 'sell' | undefined {
  for (const r of refs) {
    if (r.side === 'buy' || r.side === 'sell') return r.side;
  }
  return undefined;
}

async function amendRefValues(
  userId: string,
  accountId: string,
  exchange: OptionTradeExchange,
  client: PrivateTradingClient,
  ref: InstrumentRef,
  orderId: string,
): Promise<AmendRefValue[]> {
  const localRow = async () =>
    db.query.orders.findFirst({
      where: and(
        eq(orders.userId, userId),
        eq(orders.exchangeAccountId, accountId),
        eq(orders.exchange, exchange),
        eq(orders.marketType, 'option'),
        eq(orders.symbol, ref.symbol),
        eq(orders.exchangeOrderId, orderId),
      ),
      columns: { price: true, quantity: true, side: true },
    });
  const refs: AmendRefValue[] = [];
  try {
    const live = await withTimeout(client.getOrder(ref, { orderId }), 8_000);
    if (!(OPEN_STATUSES as readonly string[]).includes(live.status)) {
      return [];
    }
    refs.push(live);
    const local = await localRow();
    if (local) refs.push(local);
  } catch (e) {
    if (e instanceof OrderGoneError) return [];
    console.warn(
      `[order] amend no-op check falls back to local snapshot exOrdId=${orderId}: ${e instanceof Error ? e.message : e}`,
    );
    const local = await localRow().catch((err) => {
      console.warn(
        `[order] amend no-op check local row unavailable exOrdId=${orderId}: ${err instanceof Error ? err.message : err}`,
      );
      return undefined;
    });
    if (local) refs.push(local);
  }
  return refs;
}

export type AmendOptionOrderResult = { ok: true } | Fail;

export async function amendOptionOrder(
  userId: string,
  req: {
    exchange: ExchangeId;
    accountId?: string | undefined;
    symbol: string;
    orderId: string;
    newPrice?: string;
    newQuantity?: string;
  },
): Promise<AmendOptionOrderResult> {
  const exchange = req.exchange;
  if (!isOptionTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;

  const ref: InstrumentRef = {
    exchange,
    marketType: 'option',
    symbol: req.symbol,
  };

  const guard = await guardAmendCloseQty(userId, account, credentials, {
    ...req,
    exchange,
  });
  if (guard) return guard;

  const client = getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
  let sentPrice = req.newPrice;
  let sentQuantity = req.newQuantity;
  try {
    const refs = await amendRefValues(
      userId,
      account.id,
      exchange,
      client,
      ref,
      req.orderId,
    );
    const side = amendSideOf(refs);
    if (req.newPrice !== undefined && side) {
      let tick = 0;
      try {
        tick = optionPriceTick(
          await optionInstrumentMeta(exchange, req.symbol, account.simulated),
          Number(req.newPrice),
        );
      } catch (e) {
        console.warn(
          `[order] amend instrument meta unavailable (skip tick align) exchange=${exchange} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
        );
      }
      sentPrice = alignOptionPrice(req.newPrice, tick, side);
    }
    const changes = amendFieldChanges(
      { newPrice: sentPrice, newQuantity: req.newQuantity },
      refs,
    );
    if (changes.noop) return fail(422, 'no_changes');
    if (!changes.price) sentPrice = undefined;
    if (!changes.quantity) sentQuantity = undefined;
    await withTimeout(
      client.amendOrder({
        ref,
        orderId: req.orderId,
        ...(sentPrice !== undefined ? { newPrice: sentPrice } : {}),
        ...(sentQuantity !== undefined ? { newQuantity: sentQuantity } : {}),
        ...(side ? { priceRounding: side === 'buy' ? 'down' : 'up' } : {}),
      }),
      10_000,
    );
  } catch (err) {
    console.warn(
      `[order] amend failed user=${userId} exchange=${exchange} exOrdId=${req.orderId}: ${err instanceof Error ? `${err.name}: ${err.message}` : err}`,
    );
    if (err instanceof OrderGoneError) {
      await settleGoneOrder(
        userId,
        account.id,
        exchange,
        client,
        ref,
        req.orderId,
      );
      return fail(422, 'order_gone');
    }
    if (err instanceof InvalidOrderError) return fail(422, err.reason);
    if (err instanceof PermissionError) {
      return fail(422, 'trade_permission_missing');
    }
    if (err instanceof AuthError) return fail(422, authFailureCode(err));
    return { ...fail(502, upstreamMsg(err)), ...amendAckUnknown(err) };
  } finally {
    await client.close().catch(() => {});
  }

  if (sentPrice || sentQuantity) {
    markMirrorPatched('orders', account.id);
    await db
      .update(orders)
      .set({
        ...(sentPrice ? { price: sentPrice } : {}),
        ...(sentQuantity ? { quantity: sentQuantity } : {}),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(orders.userId, userId),
          eq(orders.exchangeAccountId, account.id),
          eq(orders.exchange, exchange),
          eq(orders.marketType, 'option'),
          eq(orders.exchangeOrderId, req.orderId),
        ),
      )
      .catch((e) => {
        console.warn(
          `[order] amend local sync failed exOrdId=${req.orderId}: ${e instanceof Error ? e.message : e}`,
        );
      });
  }
  console.log(
    `[audit] option order amended user=${userId} exchange=${exchange} exOrdId=${req.orderId} symbol=${req.symbol} newPx=${sentPrice ?? '-'} newQty=${sentQuantity ?? '-'} reqPx=${req.newPrice ?? '-'} simulated=${account.simulated}`,
  );
  return { ok: true };
}

const CLOSE_MARKET_SLIPPAGE = 0.1;

const SWEEP_DEPTH = 5;

function sweepPrice(
  levels: [string, string][],
  baseQty: number,
  side: 'buy' | 'sell',
): string {
  let acc = 0;
  let worst = Number(levels[0]?.[0]);
  for (const [px, size] of levels) {
    const p = Number(px);
    if (!(p > 0)) break;
    worst = p;
    acc += Number(size) || 0;
    if (acc >= baseQty) break;
  }
  const slipped =
    side === 'sell'
      ? worst * (1 - CLOSE_MARKET_SLIPPAGE)
      : worst * (1 + CLOSE_MARKET_SLIPPAGE);
  return decStr(slipped > 0 ? slipped : worst, PRICE_DP);
}

export function clampToPriceBand(
  px: string,
  side: 'buy' | 'sell',
  band: PriceLimit | undefined,
): string {
  const p = Number(px);
  if (!(p > 0)) return px;
  const edge = Number(
    (side === 'sell' ? band?.minSell : band?.maxBuy) ?? Number.NaN,
  );
  if (!(edge > 0)) return px;
  if (side === 'sell') return p >= edge ? px : decStr(edge, PRICE_DP);
  return p <= edge ? px : decStr(edge, PRICE_DP);
}

function bookTopOutsideBand(
  top: string,
  side: 'buy' | 'sell',
  band: PriceLimit | undefined,
): boolean {
  const t = Number(top);
  const edge = Number(
    (side === 'sell' ? band?.minSell : band?.maxBuy) ?? Number.NaN,
  );
  if (!(t > 0) || !(edge > 0)) return false;
  return side === 'sell' ? t < edge : t > edge;
}

async function execPriceBand(
  exchange: OptionTradeExchange,
  simulated: boolean,
  ref: InstrumentRef,
): Promise<PriceLimit | undefined> {
  const tag = marketEnvTag(exchange, simulated);
  try {
    return await cached(
      `opt:band:${exchange}${tag}:${ref.symbol}`,
      3_000,
      () => {
        const client = getPublicClient(exchange, { simulated });
        return client.getPriceLimit
          ? client.getPriceLimit(ref)
          : Promise.resolve({});
      },
    );
  } catch (e) {
    console.warn(
      `[order] price band unavailable ${exchange} ${ref.symbol}: ${e instanceof Error ? e.message : e}`,
    );
    return undefined;
  }
}

export async function closeOptionPosition(
  userId: string,
  req: CloseOptionRequest,
  opts?: { idempotencyKey?: string },
): Promise<PlaceOptionOrderResult> {
  const exchange = req.exchange;
  if (!isOptionTradeExchange(exchange)) {
    return fail(501, 'exchange_not_supported');
  }
  if (!(Number(req.baseQty) >= MIN_BASE_QTY)) {
    return fail(422, 'invalid_quantity');
  }
  const resolved = await resolveOptionAccount(userId, exchange, req.accountId);
  if ('ok' in resolved) return resolved;
  const { row: account, credentials } = resolved;
  const requestDigest = opts?.idempotencyKey
    ? createHash('sha256').update(closeOrderDigestInput(req)).digest('hex')
    : undefined;
  const replayed = await replayIfAlreadyPlaced(
    userId,
    opts?.idempotencyKey,
    requestDigest,
  );
  if (replayed) return replayed;
  const locked = await withLock(
    closeLockKey(account.id, req.symbol),
    CLOSE_LOCK_TTL_MS,
    () =>
      doClose(userId, exchange, req, account, credentials, {
        ...(opts?.idempotencyKey
          ? { idempotencyKey: opts.idempotencyKey }
          : {}),
        ...(requestDigest ? { requestDigest } : {}),
      }),
  );
  if (locked.acquired) {
    if (locked.value.ok) markMirrorPatched('positions', account.id);
    return locked.value;
  }
  return fail(422, 'close_in_progress');
}

interface CloseOptionRequest {
  exchange: ExchangeId;
  accountId?: string | undefined;
  symbol: string;
  positionSide: 'long' | 'short';
  baseQty: string;
  contracts?: string;
  marginMode?: 'cross' | 'isolated';
  price?: string;
  execution?: 'limit' | 'market';
}

const CLOSE_LOCK_TTL_MS = 150_000;

const CONFLICT_CANCEL_MAX = 5;

async function reservedCloseQty(
  accountId: string,
  symbol: string,
  side: 'buy' | 'sell',
  exchangeOpen: Order[] | undefined,
): Promise<number> {
  const rows = await db.query.orders.findMany({
    where: and(
      eq(orders.exchangeAccountId, accountId),
      eq(orders.marketType, 'option'),
      eq(orders.symbol, symbol),
      eq(orders.side, side),
      inArray(orders.status, [...OPEN_STATUSES]),
    ),
    columns: {
      quantity: true,
      filledQuantity: true,
      exchangeOrderId: true,
      clientOrderId: true,
    },
  });
  const local = rows.reduce(
    (acc, r) =>
      acc + Math.max(0, Number(r.quantity) - Number(r.filledQuantity)),
    0,
  );
  if (!exchangeOpen) return local;
  return (
    local +
    foreignReservedQty(exchangeOpen, symbol, side, {
      exchangeOrderIds: new Set(
        rows
          .map((r) => r.exchangeOrderId)
          .filter((id): id is string => Boolean(id)),
      ),
      clientOrderIds: new Set(rows.map((r) => r.clientOrderId)),
    })
  );
}

export function foreignReservedQty(
  exchangeOpen: readonly Order[],
  symbol: string,
  side: 'buy' | 'sell',
  known: {
    exchangeOrderIds: ReadonlySet<string>;
    clientOrderIds: ReadonlySet<string>;
  },
): number {
  let sum = 0;
  for (const o of exchangeOpen) {
    if (o.ref.symbol !== symbol || o.side !== side) continue;
    if (
      known.exchangeOrderIds.has(o.orderId) ||
      (o.clientOrderId && known.clientOrderIds.has(o.clientOrderId))
    ) {
      continue;
    }
    sum += Math.max(0, Number(o.quantity) - Number(o.filledQuantity));
  }
  return sum;
}

async function doClose(
  userId: string,
  exchange: OptionTradeExchange,
  req: CloseOptionRequest,
  account: typeof exchangeAccounts.$inferSelect,
  credentials: ExchangeCredentials,
  opts?: { idempotencyKey?: string; requestDigest?: string },
): Promise<PlaceOptionOrderResult> {
  const ref: InstrumentRef = {
    exchange,
    marketType: 'option',
    symbol: req.symbol,
  };
  const closeSide = req.positionSide === 'long' ? 'sell' : 'buy';
  const market = req.execution === 'market';

  const client = getAdapter(exchange).createPrivateClient(
    credentials,
    optionAdapterConfig(exchange),
  );
  try {
    let livePositions: Position[];
    try {
      livePositions = await withTimeout(client.getPositions('option'), 8_000);
    } catch (e) {
      return fail(502, upstreamMsg(e));
    }
    const pos = livePositions.find(
      (p) => p.ref.symbol === req.symbol && p.side === req.positionSide,
    );
    if (!pos || !(Number(pos.quantity) > 0)) return fail(422, 'no_position');

    let exchangeOpen: Order[] | undefined;
    try {
      exchangeOpen = await withTimeout(client.getOpenOrders('option'), 8_000);
    } catch (e) {
      console.warn(
        `[order] close open-order scan failed user=${userId} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
      );
      if (!getAdapter(exchange).capabilities.orders.optionReduceOnly) {
        try {
          exchangeOpen = await withTimeout(
            client.getOpenOrders('option'),
            8_000,
          );
        } catch (retry) {
          console.warn(
            `[order] close open-order scan retry failed (fail-closed) user=${userId} symbol=${req.symbol}: ${retry instanceof Error ? retry.message : retry}`,
          );
          return fail(502, 'position_check_unavailable');
        }
      }
    }

    const reserved = await reservedCloseQty(
      account.id,
      req.symbol,
      closeSide,
      exchangeOpen,
    );
    const closable = Number(pos.quantity) - reserved;
    if (!(closable >= MIN_BASE_QTY)) return fail(422, 'no_closable_quantity');
    let baseQty = Math.min(Number(req.baseQty), closable);
    const clamped = baseQty < Number(req.baseQty);
    if (clamped) {
      console.log(
        `[audit] close qty clamped user=${userId} symbol=${req.symbol} requested=${req.baseQty} clamped=${decStr(baseQty)} position=${pos.quantity} reserved=${decStr(reserved)}`,
      );
    }

    const closeMeta = await optionInstrumentMeta(
      exchange,
      req.symbol,
      account.simulated,
    ).catch((e) => {
      console.warn(
        `[order] close instrument meta unavailable (skip grid) user=${userId} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
      );
      return undefined;
    });
    if (closeMeta) {
      const aligned = alignCloseBaseQty(baseQty, closeMeta);
      if (!aligned.ok) return fail(422, aligned.code);
      if (aligned.qty < baseQty) {
        console.log(
          `[audit] close qty floored to lot step user=${userId} symbol=${req.symbol} from=${decStr(baseQty)} to=${decStr(aligned.qty)} step=${closeMeta.lotSize}`,
        );
      }
      baseQty = aligned.qty;
    }
    const contracts =
      pos.contracts && Number(pos.quantity) > 0
        ? decStr((baseQty * Number(pos.contracts)) / Number(pos.quantity))
        : undefined;

    const conflicts: ConflictCancelOutcome = await cancelCloseConflicts(
      userId,
      account.id,
      client,
      ref,
      closeSide === 'sell' ? 'buy' : 'sell',
      {
        ...(exchangeOpen ? { openOrders: exchangeOpen } : {}),
        max: CONFLICT_CANCEL_MAX,
      },
    );

    const withCanceled = (f: Fail): Fail =>
      conflicts.canceled ? { ...f, canceledConflicts: conflicts.canceled } : f;

    let px: string;
    let bandClamped = false;
    if (!market && req.price !== undefined) {
      if (!(Number(req.price) > 0)) {
        return withCanceled(fail(422, 'custom_price_required'));
      }
      px = req.price;
    } else {
      let book: Awaited<ReturnType<typeof execBook>>;
      try {
        book = await execBook(exchange, account.simulated, ref);
      } catch (e) {
        return withCanceled(fail(502, upstreamMsg(e)));
      }
      const levels = subtractRemnants(
        closeSide === 'sell' ? book.bids : book.asks,
        conflicts.remnants,
      );
      const top = levels[0]?.[0];
      if (!top || !(Number(top) > 0)) {
        return withCanceled(fail(422, 'no_liquidity'));
      }
      const band = await execPriceBand(exchange, account.simulated, ref);
      if (market && bookTopOutsideBand(top, closeSide, band)) {
        console.log(
          `[audit] close blocked by price band user=${userId} symbol=${ref.symbol} side=${closeSide} top=${top} band=${band?.minSell ?? '-'}/${band?.maxBuy ?? '-'}`,
        );
        return withCanceled(fail(422, 'price_band_blocked'));
      }
      const raw = market
        ? sweepPrice(levels.slice(0, SWEEP_DEPTH), baseQty, closeSide)
        : top;
      px = clampToPriceBand(raw, closeSide, band);
      bandClamped = px !== raw;
    }

    const placed = await executeOptionOrder(userId, {
      account,
      credentials,
      ref,
      side: closeSide,
      price: px,
      quantity: contracts ?? decStr(baseQty),
      baseQty: decStr(baseQty),
      ...(exchange === 'okx'
        ? {
            marginMode:
              req.marginMode ??
              pos.marginMode ??
              (closeSide === 'sell' ? 'cash' : 'isolated'),
          }
        : {}),
      reduceOnly: true,
      timeInForce: market ? 'ioc' : 'gtc',
      priceOption: market
        ? 'close_market_ioc'
        : req.price !== undefined
          ? 'close_custom'
          : 'close_book_top',
      ...((!market && req.price !== undefined) || bandClamped
        ? { userPricedLimit: true }
        : {}),
      idempotencyKey: opts?.idempotencyKey,
      ...(opts?.requestDigest ? { requestDigest: opts.requestDigest } : {}),
    });
    if (!placed.ok) return withCanceled(placed);
    if (!market) {
      return conflicts.canceled
        ? {
            ok: true,
            result: {
              ...placed.result,
              canceledConflicts: conflicts.canceled,
            },
          }
        : placed;
    }

    const final = await confirmIocOutcome(
      client,
      ref,
      placed.result.exchangeOrderId,
    );
    const withConflicts = conflicts.canceled
      ? { canceledConflicts: conflicts.canceled }
      : {};
    if (!final) {
      return { ok: true, result: { ...placed.result, ...withConflicts } };
    }

    await settleOrdersWithFillNotify(
      eq(orders.id, placed.result.orderId),
      {
        status: final.status,
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice ?? null,
        updatedAt: new Date(),
      },
      {
        filledQuantity: final.filledQuantity,
        avgFillPrice: final.avgFillPrice,
        status: final.status,
        filledAt: final.updatedTs,
      },
    ).catch((e) => {
      console.warn(
        `[order] market close local sync failed order=${placed.result.orderId}: ${e instanceof Error ? e.message : e}`,
      );
    });

    if (
      final.status === 'filled' &&
      Number(final.filledQuantity) + 1e-9 >= Number(pos.quantity)
    ) {
      await cancelLegsAfterPositionClosed({
        exchangeAccountId: account.id,
        marketType: 'option',
        symbol: req.symbol,
      }).catch((e) => {
        console.error(
          `[ALERT][order] cancel legs after full close failed account=${account.id} symbol=${req.symbol}: ${e instanceof Error ? e.message : e}`,
        );
      });
    }

    const lots = Number(placed.result.quantity);
    const base = Number(placed.result.baseQty);
    const filledLots =
      base > 0 && lots > 0
        ? (Number(final.filledQuantity) * lots) / base
        : Number(final.filledQuantity);
    console.log(
      `[audit] market close outcome user=${userId} order=${placed.result.orderId} status=${final.status} filled=${final.filledQuantity}/${placed.result.baseQty} avg=${final.avgFillPrice ?? '-'} conflictsCanceled=${conflicts.canceled}`,
    );
    return {
      ok: true,
      result: {
        ...placed.result,
        status: final.status,
        filledQuantity: decStr(filledLots),
        ...(final.avgFillPrice ? { avgFillPrice: final.avgFillPrice } : {}),
        ...withConflicts,
      },
    };
  } finally {
    await client.close().catch(() => {});
  }
}

type PrivateOptionClient = ReturnType<
  ReturnType<typeof getAdapter>['createPrivateClient']
>;

interface ConflictCancelOutcome {
  complete: boolean;
  canceled: number;
  remnants: { price: string; base: number }[];
  orders: ConflictOrderRef[];
  skippedProtective: ConflictOrderRef[];
}

interface ConflictCancelOpts {
  maxPrice?: number;
  isProtective?: (order: Order) => boolean;
  openOrders?: Order[];
  max?: number;
}

async function cancelCloseConflicts(
  userId: string,
  accountId: string,
  client: PrivateOptionClient,
  ref: InstrumentRef,
  conflictSide: 'buy' | 'sell',
  opts?: ConflictCancelOpts,
): Promise<ConflictCancelOutcome> {
  let open: Order[];
  if (opts?.openOrders) {
    open = opts.openOrders;
  } else {
    try {
      open = await withTimeout(client.getOpenOrders('option'), 8_000);
    } catch (e) {
      console.warn(
        `[order] close conflict scan failed user=${userId} symbol=${ref.symbol}: ${e instanceof Error ? e.message : e}`,
      );
      return {
        complete: false,
        canceled: 0,
        remnants: [],
        orders: [],
        skippedProtective: [],
      };
    }
  }
  const outcome: ConflictCancelOutcome = {
    complete: true,
    canceled: 0,
    remnants: [],
    orders: [],
    skippedProtective: [],
  };
  const candidates: Order[] = [];
  for (const o of open) {
    if (o.ref.symbol !== ref.symbol || o.side !== conflictSide) continue;
    if (
      opts?.maxPrice !== undefined &&
      !(o.price !== undefined && Number(o.price) <= opts.maxPrice)
    ) {
      continue;
    }
    if (opts?.isProtective?.(o)) {
      outcome.skippedProtective.push(conflictRef(o, true));
      continue;
    }
    candidates.push(o);
  }
  const ranked = candidates
    .map((o, i) => {
      const px = Number(o.price);
      const r = !(px > 0)
        ? Number.POSITIVE_INFINITY
        : conflictSide === 'buy'
          ? -px
          : px;
      return { o, i, r };
    })
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.o);
  const limit = opts?.max ?? ranked.length;
  if (ranked.length > limit) {
    outcome.complete = false;
    console.warn(
      `[order] close conflicts truncated user=${userId} symbol=${ref.symbol} total=${ranked.length} cancelling=${limit}（临界区必须有界，余量下一次接着清）`,
    );
  }
  for (const o of ranked.slice(0, limit)) {
    try {
      await withTimeout(
        client.cancelOrder(ref, { orderId: o.orderId }),
        10_000,
      );
    } catch (err) {
      if (!(err instanceof OrderGoneError)) {
        outcome.complete = false;
        console.warn(
          `[order] close conflict cancel failed user=${userId} exOrdId=${o.orderId}: ${err instanceof Error ? err.message : err}`,
        );
      }
      continue;
    }
    outcome.canceled += 1;
    const remnant = Math.max(0, Number(o.quantity) - Number(o.filledQuantity));
    if (o.price && remnant > 0) {
      outcome.remnants.push({ price: o.price, base: remnant });
    }
    outcome.orders.push(conflictRef(o, false));
    await settleOrdersWithFillNotify(
      and(
        eq(orders.userId, userId),
        eq(orders.exchangeAccountId, accountId),
        eq(orders.exchange, ref.exchange),
        eq(orders.marketType, 'option'),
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
      `[audit] close conflict canceled user=${userId} exOrdId=${o.orderId} symbol=${ref.symbol} side=${o.side} remnant=${remnant}`,
    );
  }
  return outcome;
}

function conflictRef(o: Order, protective: boolean): ConflictOrderRef {
  const remnant = Math.max(0, Number(o.quantity) - Number(o.filledQuantity));
  return {
    exchangeOrderId: o.orderId,
    ...(o.price ? { price: o.price } : {}),
    ...(remnant > 0 ? { remnant: decStr(remnant) } : {}),
    ...(protective ? { protective: true } : {}),
  };
}

function samePrice(a: number, b: number): boolean {
  return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b), 1) * 1e-9;
}

const STP_MAX_ROUNDS = 3;

export interface OwnSell {
  order: Order;
  protective: boolean;
}

export type StpSimulation =
  | { kind: 'converged'; ask: string; toCancel: OwnSell[]; rounds: number }
  | { kind: 'no_liquidity' }
  | { kind: 'blocked_protective'; blocking: OwnSell[] }
  | { kind: 'unconverged' };

export function simulateStp(
  asks: [string, string][],
  own: OwnSell[],
  maxRounds = STP_MAX_ROUNDS,
): StpSimulation {
  const removed: { price: string; base: number }[] = [];
  const toCancel: OwnSell[] = [];
  const done = new Set<string>();
  for (let round = 1; round <= maxRounds; round++) {
    const levels = subtractRemnants(asks, removed);
    const top = levels[0]?.[0];
    if (!top || !(Number(top) > 0)) return { kind: 'no_liquidity' };
    const ask = Number(top);
    const mine = own.filter(
      (o) =>
        !done.has(o.order.orderId) &&
        o.order.price !== undefined &&
        samePrice(Number(o.order.price), ask),
    );
    if (!mine.length)
      return { kind: 'converged', ask: top, toCancel, rounds: round - 1 };
    const cancelable = own.filter(
      (o) =>
        !done.has(o.order.orderId) &&
        !o.protective &&
        o.order.price !== undefined &&
        Number(o.order.price) <= ask * (1 + 1e-9),
    );
    if (!cancelable.length) {
      return { kind: 'blocked_protective', blocking: mine };
    }
    for (const c of cancelable) {
      done.add(c.order.orderId);
      toCancel.push(c);
      const remnant = Math.max(
        0,
        Number(c.order.quantity) - Number(c.order.filledQuantity),
      );
      if (c.order.price && remnant > 0) {
        removed.push({ price: c.order.price, base: remnant });
      }
    }
  }
  return { kind: 'unconverged' };
}

interface StpOutcome {
  price: string;
  canceled: ConflictOrderRef[];
  skippedProtective: ConflictOrderRef[];
  rounds: number;
}

async function runStpPreflight(args: {
  userId: string;
  account: typeof exchangeAccounts.$inferSelect;
  credentials: ExchangeCredentials;
  ref: InstrumentRef;
  exchange: OptionTradeExchange;
  limitPrice?: string;
  cancelConflicts: boolean;
}): Promise<{ ok: true; outcome: StpOutcome } | Fail> {
  const { ref, exchange, account } = args;
  const isMarket = args.limitPrice === undefined;

  const readAsk = async (
    fresh: boolean,
  ): Promise<[string, string][] | Fail> => {
    try {
      const book = fresh
        ? await getPublicClient(exchange, {
            simulated: account.simulated,
          }).getOrderBook(ref, OPTION_BOOK_DEPTH)
        : await execBook(exchange, account.simulated, ref);
      return book.asks;
    } catch (e) {
      return fail(502, upstreamMsg(e));
    }
  };

  if (!args.cancelConflicts) {
    if (!isMarket) {
      return {
        ok: true,
        outcome: {
          price: args.limitPrice as string,
          canceled: [],
          skippedProtective: [],
          rounds: 0,
        },
      };
    }
    const asks = await readAsk(false);
    if (!Array.isArray(asks)) return asks;
    const top = asks[0]?.[0];
    if (!top || !(Number(top) > 0)) return fail(422, 'no_liquidity');
    return {
      ok: true,
      outcome: { price: top, canceled: [], skippedProtective: [], rounds: 0 },
    };
  }

  const client = getAdapter(exchange).createPrivateClient(
    args.credentials,
    optionAdapterConfig(exchange),
  );
  try {
    let openOrders: Order[];
    try {
      openOrders = await withTimeout(client.getOpenOrders('option'), 8_000);
    } catch (e) {
      return fail(502, upstreamMsg(e));
    }
    const children = await childOrdersForSymbol(db, {
      exchangeAccountId: account.id,
      symbol: ref.symbol,
    });
    const protectiveIds = new Set(
      children
        .map((c) => c.exchangeOrderId)
        .filter((id): id is string => Boolean(id)),
    );
    const protectiveClientIds = new Set(children.map((c) => c.clientOrderId));
    if (children.some((c) => !c.exchangeOrderId)) {
      return fail(409, 'protective_order_pending');
    }
    const isProtective = (o: Order) =>
      protectiveIds.has(o.orderId) || protectiveClientIds.has(o.clientOrderId);
    const own: OwnSell[] = openOrders
      .filter((o) => o.ref.symbol === ref.symbol && o.side === 'sell')
      .map((o) => ({ order: o, protective: isProtective(o) }));

    if (!isMarket) {
      const px = args.limitPrice as string;
      const outcome = await cancelCloseConflicts(
        args.userId,
        account.id,
        client,
        ref,
        'sell',
        { maxPrice: Number(px), isProtective },
      );
      if (!outcome.complete || outcome.skippedProtective.length) {
        console.error(
          `[ALERT][order] stp incomplete on limit path user=${args.userId} symbol=${ref.symbol} complete=${outcome.complete} canceled=${outcome.orders.length} protective=${outcome.skippedProtective.length}`,
        );
        return {
          ...fail(409, 'self_cross_unresolved'),
          canceledConflictOrders: outcome.orders,
          ...(outcome.skippedProtective.length
            ? { skippedProtective: outcome.skippedProtective }
            : {}),
        };
      }
      return {
        ok: true,
        outcome: {
          price: px,
          canceled: outcome.orders,
          skippedProtective: outcome.skippedProtective,
          rounds: outcome.canceled ? 1 : 0,
        },
      };
    }

    const asks = await readAsk(false);
    if (!Array.isArray(asks)) return asks;
    const sim = simulateStp(asks, own);
    if (sim.kind === 'no_liquidity') return fail(422, 'no_liquidity');
    if (sim.kind === 'blocked_protective') {
      return {
        ...fail(409, 'self_cross_unresolved'),
        skippedProtective: sim.blocking.map((o) => conflictRef(o.order, true)),
      };
    }
    if (sim.kind === 'unconverged') {
      return {
        ...fail(409, 'self_cross_unresolved'),
        canceledConflictOrders: [],
        skippedProtective: own
          .filter((o) => o.protective)
          .map((o) => conflictRef(o.order, true)),
      };
    }
    if (!sim.toCancel.length) {
      return {
        ok: true,
        outcome: {
          price: sim.ask,
          canceled: [],
          skippedProtective: [],
          rounds: 0,
        },
      };
    }

    const maxPrice = Math.max(
      ...sim.toCancel.map((o) => Number(o.order.price ?? 0)),
    );
    const done = await cancelCloseConflicts(
      args.userId,
      account.id,
      client,
      ref,
      'sell',
      {
        maxPrice,
        isProtective,
      },
    );
    const freshAsks = await readAsk(true);
    if (!Array.isArray(freshAsks)) {
      return { ...freshAsks, canceledConflictOrders: done.orders };
    }
    const top = freshAsks[0]?.[0];
    if (!top || !(Number(top) > 0)) {
      return {
        ...fail(422, 'no_liquidity'),
        canceledConflictOrders: done.orders,
      };
    }
    const canceledIds = new Set(done.orders.map((o) => o.exchangeOrderId));
    const stillMine = own.filter(
      (o) =>
        !canceledIds.has(o.order.orderId) &&
        o.order.price !== undefined &&
        samePrice(Number(o.order.price), Number(top)),
    );
    if (stillMine.length) {
      console.error(
        `[ALERT][order] stp unresolved after cancel user=${args.userId} symbol=${ref.symbol} canceled=${done.orders.length}`,
      );
      return {
        ...fail(409, 'self_cross_unresolved'),
        canceledConflictOrders: done.orders,
        skippedProtective: stillMine.map((o) =>
          conflictRef(o.order, o.protective),
        ),
      };
    }
    return {
      ok: true,
      outcome: {
        price: top,
        canceled: done.orders,
        skippedProtective: done.skippedProtective,
        rounds: sim.rounds + 1,
      },
    };
  } finally {
    await client.close().catch(() => {});
  }
}

function subtractRemnants(
  levels: [string, string][],
  remnants: { price: string; base: number }[],
): [string, string][] {
  if (!remnants.length) return levels;
  const left = remnants.map((r) => ({ price: Number(r.price), base: r.base }));
  const out: [string, string][] = [];
  for (const [px, size] of levels) {
    let sz = Number(size) || 0;
    for (const r of left) {
      if (r.base > 0 && Number(px) === r.price) {
        const take = Math.min(sz, r.base);
        sz -= take;
        r.base -= take;
      }
    }
    if (sz >= MIN_BASE_QTY) out.push([px, decStr(sz)]);
  }
  return out;
}

async function confirmIocOutcome(
  client: PrivateOptionClient,
  ref: InstrumentRef,
  exchangeOrderId: string,
  mode: 'ioc' | 'fok' | 'postOnly' = 'ioc',
): Promise<Order | null> {
  let lastPartial: Order | null = null;
  const attempts = mode === 'postOnly' ? 1 : 3;
  for (let attempt = 0; attempt < attempts; attempt++) {
    if (attempt) await new Promise((r) => setTimeout(r, 400));
    try {
      const o = await withTimeout(
        client.getOrder(ref, { orderId: exchangeOrderId }),
        8_000,
      );
      if (
        o.status === 'filled' ||
        o.status === 'canceled' ||
        o.status === 'rejected' ||
        o.status === 'expired'
      ) {
        return o;
      }
      if (mode === 'postOnly') return null;
      if (o.status === 'partiallyFilled') lastPartial = o;
    } catch (err) {
      console.warn(
        `[order] ioc outcome check failed exOrdId=${exchangeOrderId}: ${err instanceof Error ? err.message : err}`,
      );
      return null;
    }
  }
  if (lastPartial) {
    console.warn(
      `[order] ioc settled as partiallyFilled exOrdId=${exchangeOrderId} filled=${lastPartial.filledQuantity}`,
    );
  }
  return lastPartial;
}

export async function optionMaxAvailable(
  userId: string,
  exchange: PrivateTradeExchange,
  accountId: string | undefined,
  symbol: string,
): Promise<{ available: string } | undefined> {
  const resolved = await resolveOptionAccount(userId, exchange, accountId);
  if ('ok' in resolved) return undefined;
  const { row: account, credentials } = resolved;
  return await cached(
    `option:max-avail:${account.id}:${symbol}`,
    3_000,
    async () => {
      const client = getAdapter(exchange).createPrivateClient(
        credentials,
        optionAdapterConfig(exchange),
      );
      try {
        if (!client.getMaxAvailable) return undefined;
        const r = await withTimeout(
          client.getMaxAvailable({
            exchange,
            marketType: 'option',
            symbol,
          }),
          8_000,
        );
        return r?.buy !== undefined ? { available: r.buy } : undefined;
      } catch (err) {
        console.warn(
          `[option-order] max-avail unavailable account=${account.id} symbol=${symbol}: ${err instanceof Error ? err.message : err}`,
        );
        return undefined;
      } finally {
        await client.close?.().catch(() => {});
      }
    },
  );
}

export async function optionTradingEligibility(
  userId: string,
  exchange: PrivateTradeExchange,
  accountId: string | undefined,
): Promise<{ eligible: boolean }> {
  const resolved = await resolveOptionAccount(userId, exchange, accountId);
  if ('ok' in resolved) return { eligible: true };
  const { row: account, credentials } = resolved;
  return await cached(`option:eligibility:${account.id}`, 60_000, async () => {
    const client = getAdapter(exchange).createPrivateClient(
      credentials,
      optionAdapterConfig(exchange),
    );
    try {
      if (!client.getTradingEligibility) return { eligible: true };
      const e = await withTimeout(
        client.getTradingEligibility('option'),
        8_000,
      );
      return { eligible: e.eligible };
    } catch (err) {
      console.warn(
        `[option-order] eligibility unavailable account=${account.id}: ${err instanceof Error ? err.message : err}`,
      );
      return { eligible: true };
    } finally {
      await client.close?.().catch(() => {});
    }
  });
}
