import { schema } from '@hoko/db';
import {
  accountLine,
  bodyLines,
  closePnlFromSnapshot,
  emitNotification,
  exchangeChildResultLine,
  type FillProgress,
  type NotificationAccount,
  type NotifyKey,
  type NotifyLang,
  notifyOrderFillInBackground,
  nt,
  optionThreadKey,
  orderThreadKey,
  type PositionThread,
  pnlLine,
  renderPriceAlertFired,
  resolvePositionThreadKey,
} from '@hoko/notifications';
import { closePnl, type StopLossProtection } from '@hoko/position-risk';
import {
  displaySymbol,
  isBreakevenBackstop,
  type PriceAlert,
  priceAlertChannelsOf,
  QTY_DP,
  tpslFiredRoleOfKind,
} from '@hoko/schemas';
import { trackEvent } from '@hoko/telemetry';
import { eq } from 'drizzle-orm';
import { publishAccountEvent } from './account-events';
import { db } from './db';
import { decStr } from './util';

type OrderRow = typeof schema.orders.$inferSelect;

export function notifyEngineOrderFill(
  before: OrderRow,
  next: FillProgress,
): void {
  notifyOrderFillInBackground(db, before, next, {
    onAdvance: (row, fullyFilled) =>
      trackEvent(fullyFilled ? 'order_filled' : 'order_partially_filled', {
        exchange: row.exchange,
        market_type: row.marketType,
        side: row.side,
        simulated: row.simulated,
      }),
  });
}

export function legThreadKey(row: {
  marketType?: string | null;
  exchangeAccountId?: string | null;
  symbol?: string | null;
  groupId?: string | null;
  sourceOrderId?: string | null;
}): string | undefined {
  if (row.marketType === 'option') {
    return row.exchangeAccountId && row.symbol
      ? optionThreadKey(row.exchangeAccountId, row.symbol)
      : undefined;
  }
  return orderThreadKey(row.groupId ?? row.sourceOrderId);
}

const KIND_LABEL: Record<string, NotifyKey> = {
  tp: 'cond-take-profit',
  sl: 'cond-stop-loss',
  entry: 'cond-trigger-order',
  timed_close: 'cond-scheduled-close',
  breakeven_backstop: 'cond-breakeven-backstop',
};

export function notifyKindOf(row: { kind: string; spec: unknown }): string {
  return isBreakevenBackstop(row.spec) ? 'breakeven_backstop' : row.kind;
}

const FAIL_REASON_TEXT: Record<string, NotifyKey> = {
  no_position: 'fail-no-position',
  position_gone: 'fail-no-position',
  nothing_closable: 'fail-nothing-closable',
  close_locked: 'fail-close-locked',
  close_lock_lost: 'fail-close-lock-lost',
  price_band_blocked: 'fail-price-band-blocked',
  meta_unavailable: 'fail-meta-unavailable',
  no_liquidity: 'fail-no-liquidity',
  book_unavailable: 'fail-book-unavailable',
  no_mark: 'fail-no-mark',
  no_multiplier: 'fail-no-multiplier',
  insufficient_balance: 'fail-insufficient-balance',
  invalid_limit_price: 'fail-invalid-limit-price',
  custom_price_missing: 'fail-custom-price-missing',
  price_option_missing: 'fail-price-option-missing',
  contract_expired: 'fail-contract-expired',
  contract_not_found: 'fail-contract-not-found',
  no_trade_permission: 'fail-no-trade-permission',
  market_circuit_open: 'fail-market-circuit-open',
  persist_failed: 'fail-persist-failed',
  attempt_id_burnt: 'fail-attempt-id-burnt',
  pre_write_timeout: 'fail-pre-write-timeout',
  entry_cancel_failed: 'fail-entry-cancel-failed',
  source_cancel_failed: 'fail-source-cancel-failed',
  source_fill_unverified: 'fail-source-fill-unverified',
  source_gone_unverified: 'fail-source-gone-unverified',
  ioc_fill_unverified: 'fail-ioc-fill-unverified',
  carried_short: 'fail-carried-short',
  carried_resting_unverified: 'fail-carried-resting-unverified',
  execute_threw: 'fail-execute-threw',
  entry_in_flight_timeout: 'fail-entry-in-flight-timeout',
  ioc_partial: 'fail-ioc-partial',
  ack_unknown: 'fail-ack-unknown',
};

const FAIL_REASON_TEXT_FINAL: Record<string, NotifyKey> = {
  source_fill_unverified: 'fail-source-fill-unverified-final',
  source_gone_unverified: 'fail-source-gone-unverified-final',
  ioc_fill_unverified: 'fail-ioc-fill-unverified-final',
};

export function failureCode(reason: string): string {
  const i = reason.indexOf(':');
  return (i < 0 ? reason : reason.slice(0, i)).trim();
}

const FAIL_COOLDOWN_MS = 30 * 60_000;

export async function notifyConditionalExecuted(params: {
  userId: string;
  exchangeAccountId?: string | undefined;
  conditionalId: string;
  revision: number;
  kind: string;
  symbol: string;
  localOrderId: string;
  triggerPrice?: number | undefined;
  filledBase?: string | undefined;
  postWorkFailed?: boolean | undefined;
  avgFillPrice?: string | undefined;
  entryPrice?: string | undefined;
  positionSide?: 'long' | 'short' | undefined;
  leverage?: number | undefined;
  marketType?: 'option' | 'perp' | 'spot' | undefined;
  threadKey?: string | undefined;
  account: NotificationAccount;
}): Promise<void> {
  const label = KIND_LABEL[params.kind];
  const filled = Number(params.filledBase ?? 0);
  const total =
    filled > 0
      ? await db.query.orders
          .findFirst({
            columns: { quantity: true },
            where: eq(schema.orders.id, params.localOrderId),
          })
          .then((r) => Number(r?.quantity ?? Number.NaN))
          .catch(() => Number.NaN)
      : Number.NaN;
  const partial = Number.isFinite(total) && filled < total * 0.999;
  const pnl =
    params.kind === 'entry' || !params.positionSide
      ? undefined
      : closePnl({
          ref: {
            marketType: params.marketType ?? 'option',
            symbol: params.symbol,
          },
          positionSide: params.positionSide,
          entryPrice: params.entryPrice,
          closePrice: params.avgFillPrice,
          qty: params.filledBase,
          leverage: params.leverage,
        });
  const dedupeKey = `tpsl:done:${params.conditionalId}:${params.revision}:${params.localOrderId}`;
  const inserted = await safeEmit({
    userId: params.userId,
    category: 'tpsl',
    render: (lang) => {
      const result = partial
        ? nt(lang, 'cond-filled-quantity-total-rest-still-book', {
            quantity: params.filledBase,
            total: decStr(total),
          })
        : filled > 0
          ? nt(lang, 'cond-filled-quantity', { quantity: params.filledBase })
          : nt(lang, 'cond-order-placed-waiting-fill');
      return {
        title: nt(lang, 'cond-kind-executed-symbol', {
          kind: label ? nt(lang, label) : params.kind,
          symbol: displaySymbol(params.symbol),
        }),
        body: bodyLines(
          params.triggerPrice !== undefined
            ? nt(lang, 'cond-trigger-price-result', {
                price: decStr(params.triggerPrice),
                result,
              })
            : nt(lang, 'cond-result-sentence', { result }),
          pnl ? pnlLine(pnl, lang) : undefined,
          params.postWorkFailed
            ? nt(lang, 'cond-tp-sl-could-not-attached-order')
            : undefined,
          accountLine(params.account, lang),
        ),
      };
    },
    url: params.marketType === 'perp' ? '/perps' : '/options',
    dedupeKey,
    ...(params.threadKey ? { threadKey: params.threadKey } : {}),
  });
  const role = tpslFiredRoleOfKind(params.kind);
  const marketType = params.marketType ?? 'option';
  if (
    inserted &&
    filled > 0 &&
    role &&
    params.exchangeAccountId &&
    (marketType === 'perp' || marketType === 'option')
  ) {
    await publishAccountEvent(params.userId, {
      type: 'tpsl-fired',
      id: dedupeKey,
      accountId: params.exchangeAccountId,
      symbol: params.symbol,
      marketType,
      role,
      pnl: pnl?.pnl ?? null,
      ts: Date.now(),
    });
  }
}

export async function notifyConditionalExpired(params: {
  userId: string;
  conditionalId: string;
  kind: string;
  symbol: string;
  triggerPrice?: string | undefined;
  marketType?: 'option' | 'perp' | 'spot' | undefined;
  threadKey?: string | undefined;
  account: NotificationAccount;
}): Promise<void> {
  const label = KIND_LABEL[params.kind];
  await safeEmit({
    userId: params.userId,
    category: 'tpsl',
    render: (lang) => ({
      title: nt(lang, 'void-kind-expired-symbol', {
        kind: label ? nt(lang, label) : params.kind,
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        params.triggerPrice !== undefined
          ? nt(lang, 'void-contract-has-expired-trigger-price-price', {
              price: params.triggerPrice,
            })
          : nt(lang, 'void-contract-has-expired-trigger-condition-never'),
        nt(lang, 'void-order-void-not-placed'),
        accountLine(params.account, lang),
      ),
    }),
    url: params.marketType === 'perp' ? '/perps' : '/options',
    dedupeKey: `tpsl:expired:${params.conditionalId}`,
    ...(params.threadKey ? { threadKey: params.threadKey } : {}),
  });
}

export async function notifyOrderTtlExpired(params: {
  userId: string;
  orderId: string;
  symbol: string;
  marketType: 'option' | 'perp' | 'spot';
  ttlMinutes: number;
  filledBase?: string | undefined;
  quantity: string;
  exchangeAccountId: string;
  account: NotificationAccount;
}): Promise<void> {
  const filledNum = Number(params.filledBase ?? 0);
  const filled = decStr(filledNum);
  const rest = decStr(Number(params.quantity) - filledNum, QTY_DP);
  const threadKey =
    params.marketType === 'option'
      ? optionThreadKey(params.exchangeAccountId, params.symbol)
      : orderThreadKey(params.orderId);
  await safeEmit({
    userId: params.userId,
    category: 'expiry',
    render: (lang) => ({
      title: nt(lang, 'ttl-order-expired-symbol', {
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        filledNum > 0
          ? nt(lang, 'ttl-expired-partially-filled', {
              ttl: params.ttlMinutes,
              filled,
              rest,
            })
          : nt(lang, 'ttl-expired-unfilled', {
              ttl: params.ttlMinutes,
            }),
        accountLine(params.account, lang),
      ),
    }),
    url: params.marketType === 'perp' ? '/perps' : '/options',
    dedupeKey: `ttl:${params.orderId}`,
    ...(threadKey ? { threadKey } : {}),
  });
}

export async function notifyConditionalFailed(params: {
  userId: string;
  conditionalId: string;
  revision: number;
  kind: string;
  symbol: string;
  reason: string;
  keepMonitoring: boolean;
  marketType?: 'option' | 'perp' | 'spot' | undefined;
  triggerPrice?: number | undefined;
  threadKey?: string | undefined;
  account: NotificationAccount;
}): Promise<void> {
  const label = KIND_LABEL[params.kind];
  const code = failureCode(params.reason);
  const why =
    (!params.keepMonitoring ? FAIL_REASON_TEXT_FINAL[code] : undefined) ??
    FAIL_REASON_TEXT[code];
  const bucket = Math.floor(Date.now() / FAIL_COOLDOWN_MS);
  const final = !params.keepMonitoring;
  await safeEmit({
    userId: params.userId,
    category: 'tpsl',
    render: (lang) => {
      const reason = why
        ? nt(lang, 'cond-reason-reason', { reason: nt(lang, why) })
        : nt(lang, 'cond-exchange-did-not-accept-order');
      return {
        title: nt(lang, 'cond-kind-failed-symbol', {
          kind: label ? nt(lang, label) : params.kind,
          symbol: displaySymbol(params.symbol),
        }),
        body: bodyLines(
          params.triggerPrice !== undefined
            ? nt(lang, 'cond-trigger-price-why', {
                price: decStr(params.triggerPrice),
                why: reason,
              })
            : reason,
          params.keepMonitoring
            ? nt(lang, 'cond-monitoring-continues-try-again-keep-eye')
            : nt(lang, 'cond-conditional-order-has-stopped-please-check'),
          accountLine(params.account, lang),
        ),
      };
    },
    url: params.marketType === 'perp' ? '/perps' : '/options',
    dedupeKey: final
      ? `tpsl:fail-final:${params.conditionalId}:${params.revision}`
      : `tpsl:fail:${params.conditionalId}:${params.revision}:${bucket}`,
    ...(final
      ? {}
      : {
          cooldown: {
            keyPrefix: `tpsl:fail:${params.conditionalId}:`,
            windowMs: FAIL_COOLDOWN_MS,
          },
        }),
    ...(params.threadKey ? { threadKey: params.threadKey } : {}),
  });
}

function protectionFlawLine(
  lang: NotifyLang,
  protection: StopLossProtection,
): string | undefined {
  switch (protection.flaws[0]) {
    case 'wrong_side':
      return nt(lang, 'liq-stop-loss-sits-far-side-liquidation');
    case 'too_close':
      return nt(lang, 'liq-stop-loss-so-close-liquidation-price');
    case 'limit_execution':
      return nt(lang, 'liq-stop-loss-executes-limit-order-which');
    case 'paused':
      return nt(lang, 'liq-stop-loss-currently-paused-not-fire');
    case 'partial_coverage':
      return nt(lang, 'liq-stop-loss-covers-only-about-covered', {
        covered: (protection.coveredPct ?? 0).toFixed(0),
      });
    case 'already_passed':
      return nt(lang, 'liq-price-has-already-crossed-stop-loss');
    default:
      return undefined;
  }
}

export async function notifyLiquidationRisk(params: {
  userId: string;
  positionKey: string;
  symbol: string;
  bucketPct: number;
  distancePct: number;
  bufferUsedPct?: number;
  liquidationPrice: string;
  protection?: StopLossProtection;
  account: NotificationAccount;
}): Promise<void> {
  const round = await resolvePositionThreadKey(db, params.positionKey);
  if (!round.send) return;
  const day = new Date().toISOString().slice(0, 10);
  const used = params.bufferUsedPct;
  const stopPrice =
    params.protection?.triggerPrice !== undefined
      ? decStr(params.protection.triggerPrice)
      : undefined;
  const degraded =
    params.protection?.effective === true && stopPrice !== undefined;
  await safeEmit({
    userId: params.userId,
    category: 'liq',
    render: (lang) => ({
      title: nt(lang, 'liq-liquidation-warning-symbol', {
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        used === undefined
          ? nt(lang, 'liq-current-price-about-distance-from-liquidation', {
              distance: params.distancePct.toFixed(1),
              price: params.liquidationPrice,
            })
          : nt(lang, 'liq-about-used-margin-buffer-used-up', {
              used: used.toFixed(0),
              distance: params.distancePct.toFixed(1),
              price: params.liquidationPrice,
            }),
        degraded
          ? nt(lang, 'liq-stop-loss-price-full-size-market', {
              price: stopPrice,
            })
          : params.protection
            ? protectionFlawLine(lang, params.protection)
            : undefined,
        degraded ? undefined : nt(lang, 'liq-add-margin-reduce-position'),
        accountLine(params.account, lang),
      ),
    }),
    url: '/perps',
    dedupeKey: degraded
      ? `liq:sl:${params.positionKey}:${day}`
      : `liq:${params.positionKey}:${params.bucketPct}:${day}`,
    ...(round.threadKey ? { threadKey: round.threadKey } : {}),
  });
}

const WRONG_SIDE_COOLDOWN_MS = 6 * 60 * 60_000;

export async function notifyStopLossWrongSide(params: {
  userId: string;
  positionKey: string;
  symbol: string;
  side: 'long' | 'short';
  triggerPrices: string[];
  liquidationPrice: string;
  fingerprint: string;
  account: NotificationAccount;
}): Promise<void> {
  const round = await resolvePositionThreadKey(db, params.positionKey);
  if (!round.send) return;
  const day = new Date().toISOString().slice(0, 10);
  await safeEmit({
    userId: params.userId,
    category: 'liq',
    render: (lang) => ({
      title: nt(lang, 'wrong-sl-stop-loss-wrong-side-liquidation-symbol', {
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        nt(lang, 'wrong-sl-stop-loss-triggers-trigger-but-position', {
          trigger: params.triggerPrices.join(lang === 'en' ? ', ' : '、'),
          liq: params.liquidationPrice,
        }),
        params.side === 'long'
          ? nt(lang, 'wrong-sl-long-positions-stop-has-sit-above')
          : nt(lang, 'wrong-sl-short-positions-stop-has-sit-below'),
        nt(lang, 'wrong-sl-move-trigger-other-side-liquidation-price'),
        accountLine(params.account, lang),
      ),
    }),
    url: '/perps',
    dedupeKey: `liq:wrongside:${params.positionKey}:${params.fingerprint}:${day}`,
    cooldown: {
      keyPrefix: `liq:wrongside:${params.positionKey}:`,
      windowMs: WRONG_SIDE_COOLDOWN_MS,
    },
    ...(round.threadKey ? { threadKey: round.threadKey } : {}),
  });
}

export async function notifyCopyFailure(params: {
  userId: string;
  followId: string;
  traderName: string;
  consecutiveFailures: number;
  maxFailures: number;
  reason: string;
  account: NotificationAccount;
}): Promise<void> {
  const paused = params.consecutiveFailures >= params.maxFailures;
  await safeEmit({
    userId: params.userId,
    category: 'copy',
    render: (lang) => ({
      title: paused
        ? nt(lang, 'copy-copying-paused-automatically-trader', {
            trader: params.traderName,
          })
        : nt(lang, 'copy-copy-order-failed-trader-n-max', {
            trader: params.traderName,
            n: params.consecutiveFailures,
            max: params.maxFailures,
          }),
      body: bodyLines(
        paused
          ? nt(lang, 'copy-stopped-following-after-max-consecutive-failures', {
              max: params.maxFailures,
              reason: params.reason,
            })
          : nt(lang, 'copy-reason-copying-pauses-automatically-after-max', {
              reason: params.reason,
              max: params.maxFailures,
            }),
        accountLine(params.account, lang),
      ),
    }),
    url: '/copy-trading',
    dedupeKey: `copy:${params.followId}:${params.consecutiveFailures}`,
  });
}

export async function notifyExchangeTriggerExecuted(params: {
  userId: string;
  exchangeAccountId: string;
  symbol: string;
  exchangeOrderId: string;
  reduceOnly: boolean;
  side?: 'buy' | 'sell' | undefined;
  filledQuantity: string;
  avgFillPrice?: string | undefined;
  status?: string | undefined;
  filledAt?: number | undefined;
  positionThread: PositionThread;
  account: NotificationAccount;
}): Promise<void> {
  if (!params.positionThread.send) return;
  const { threadKey } = params.positionThread;
  const pnl = params.reduceOnly
    ? await closePnlFromSnapshot(db, {
        exchangeAccountId: params.exchangeAccountId,
        marketType: 'perp',
        symbol: params.symbol,
        closeSide: params.side,
        closePrice: params.avgFillPrice,
        qty: params.filledQuantity,
        filledAt: params.filledAt,
      })
    : undefined;
  const inserted = await safeEmit({
    userId: params.userId,
    category: 'tpsl',
    render: (lang) => ({
      title: nt(lang, 'claim-kind-triggered-symbol', {
        kind: nt(
          lang,
          params.reduceOnly ? 'claim-protective-order' : 'cond-trigger-order',
        ),
        symbol: displaySymbol(params.symbol),
      }),
      body: bodyLines(
        exchangeChildResultLine(lang, {
          reduceOnly: params.reduceOnly,
          filledQuantity: params.filledQuantity,
          avgFillPrice: params.avgFillPrice,
          status: params.status,
        }),
        pnl ? pnlLine(pnl, lang) : undefined,
        accountLine(params.account, lang),
      ),
    }),
    url: '/perps',
    dedupeKey: `tpsl:exchange-exec:${params.exchangeAccountId}:${params.exchangeOrderId}`,
    ...(threadKey ? { threadKey } : {}),
  });
  if (inserted && params.reduceOnly && Number(params.filledQuantity) > 0) {
    await publishAccountEvent(params.userId, {
      type: 'tpsl-fired',
      id: `tpsl:exchange-exec:${params.exchangeAccountId}:${params.exchangeOrderId}`,
      accountId: params.exchangeAccountId,
      symbol: params.symbol,
      marketType: 'perp',
      role: null,
      pnl: pnl?.pnl ?? null,
      ts: Date.now(),
    });
  }
}

export async function notifyPriceAlertFired(params: {
  userId: string;
  alert: PriceAlert;
  firedAt: number;
  direction: 'up' | 'down';
  level: number;
  price: number;
  late: boolean;
}): Promise<void> {
  const { alert } = params;
  const dedupeKey = `price:${alert.id}:${params.firedAt}`;
  const query = new URLSearchParams({
    ex: alert.exchange,
    symbol: alert.symbol,
  });
  const inserted = await safeEmit({
    userId: params.userId,
    category: 'price',
    render: (lang) => renderPriceAlertFired(lang, params),
    url: `/perps?${query.toString()}`,
    dedupeKey,
    channels: priceAlertChannelsOf(alert),
  });
  if (!inserted) return;
  await publishAccountEvent(params.userId, {
    type: 'price-alert-fired',
    id: dedupeKey,
    alert,
    direction: params.direction,
    level: params.level,
    price: params.price,
    late: params.late,
    ts: params.firedAt,
  });
}

async function safeEmit(
  event: Parameters<typeof emitNotification>[1],
): Promise<boolean> {
  try {
    return await emitNotification(db, event);
  } catch (error) {
    console.warn(
      `[notify] emit failed category=${event.category} key=${event.dedupeKey}: ${
        error instanceof Error ? error.message : error
      }`,
    );
    return false;
  }
}

export function failReasonHasText(code: string): boolean {
  return FAIL_REASON_TEXT[code] !== undefined;
}
