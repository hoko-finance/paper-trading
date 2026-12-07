import {
  type ConditionalOrderView,
  formatDecimal,
  isBreakevenBackstop,
} from '@hoko/schemas';
import { t } from '../i18n';
import { platformLegQty } from './perp-leg-drafts';
import { labelOf } from './trigger-source-labels';

export const CONDITIONAL_KIND_TEXT: Record<
  ConditionalOrderView['kind'],
  string
> = {
  entry: t('positions-entry-trigger'),
  timed_close: t('positions-scheduled-close'),
  tp: t('perp-take-profit'),
  sl: t('perp-stop-loss'),
};

export function conditionalKindText(l: ConditionalOrderView): string {
  return isBreakevenBackstop(l)
    ? t('tpsl-breakeven-backstop')
    : CONDITIONAL_KIND_TEXT[l.kind];
}

export const CONDITIONAL_STATUS_TEXT: Record<
  ConditionalOrderView['status'],
  string
> = {
  pending: t('perp-pending-activation'),
  active: t('tpsl-monitoring'),
  triggered: t('perp-executing'),
  done: t('option-executed'),
  canceled: t('order-canceled'),
  failed: t('option-execution-failed'),
  expired: t('order-expired'),
};

const TERMINATED: ReadonlySet<ConditionalOrderView['status']> = new Set([
  'failed',
  'expired',
  'canceled',
]);

export function isTerminatedLeg(l: ConditionalOrderView): boolean {
  return TERMINATED.has(l.status);
}

const FAIL_REASON_TEXT: Record<string, string> = {
  no_position: t('tpsl-no-matching-position-may-already-closed'),
  position_gone: t('tpsl-no-matching-position-may-already-closed'),
  position_closed: t('tpsl-position-closed-manually-hoko-so-protection'),
  nothing_closable: t('tpsl-nothing-closable-right-now-orders-flight'),
  close_locked: t('tpsl-another-close-contract-still-processing'),
  close_lock_lost: t('tpsl-close-lock-lapsed-before-placing'),
  price_band_blocked: t('tpsl-opposite-price-outside-price-band'),
  meta_unavailable: t('tpsl-contract-parameters-unavailable'),
  no_liquidity: t('tpsl-no-tradable-quote-other-side'),
  book_unavailable: t('tpsl-order-book-unavailable'),
  no_mark: t('tpsl-mark-price-unavailable'),
  no_multiplier: t('tpsl-contract-multiplier-unavailable'),
  insufficient_balance: t('perp-insufficient-available-margin'),
  invalid_limit_price: t('tpsl-order-price-not-valid'),
  custom_price_missing: t('tpsl-strategy-has-no-custom-order-price'),
  price_option_missing: t(
    'tpsl-order-price-source-strategy-specifies-unavailable',
  ),
  contract_expired: t('tpsl-contract-has-expired'),
  contract_not_found: t('tpsl-contract-delisted-not-tradable'),
  no_trade_permission: t('tpsl-api-key-lacks-trade-permission'),
  market_circuit_open: t('tpsl-exchange-market-data-connection-unhealthy'),
  persist_failed: t('tpsl-order-could-not-persisted'),
  attempt_id_burnt: t('tpsl-previous-submission-had-unknown-outcome-resending'),
  pre_write_timeout: t('tpsl-exchange-timed-out-before-order-sent'),
  entry_cancel_failed: t('tpsl-trigger-order-same-group-could-not'),
  source_cancel_failed: t('tpsl-entry-orders-unfilled-remainder-could-not'),
  source_fill_unverified: t('tpsl-entry-order-canceled-but-fill-could'),
  source_gone_unverified: t('tpsl-exchange-reports-entry-order-no-longer'),
  ioc_fill_unverified: t('tpsl-order-accepted-but-fill-could-not'),
  execute_threw: t(
    'tpsl-internal-error-interrupted-execution-retrying-shortly',
  ),
  entry_in_flight_timeout: t('tpsl-timed-out-waiting-trigger-order-same'),
  account_inactive: t('tpsl-exchange-account-has-unlinked'),
  plan_request_missing: t('tpsl-owning-trigger-order-record-no-longer'),
  plan_rejected: t('tpsl-owning-trigger-order-rejected-exchange'),
};

export function conditionalFailReason(
  l: ConditionalOrderView,
): string | undefined {
  if (l.status === 'expired')
    return t('tpsl-contract-expired-before-triggered');
  if (!isTerminatedLeg(l)) return undefined;
  return l.error ? FAIL_REASON_TEXT[l.error] : undefined;
}

export function triggerSourceLabel(
  trigger: NonNullable<ConditionalOrderView['trigger']>,
): string {
  return labelOf(trigger);
}

export function conditionalTriggerBrief(
  l: ConditionalOrderView,
): string | undefined {
  if (!l.trigger) return undefined;
  const src = triggerSourceLabel(l.trigger);
  return `${src} ${l.trigger.direction === 'risesTo' ? '≥' : '≤'} ${l.trigger.price}`;
}

export function conditionalQtyBrief(l: ConditionalOrderView): string {
  if (l.quantity === undefined) return '—';
  if (l.kind !== 'tp' && l.kind !== 'sl') return l.quantity;
  if (isBreakevenBackstop(l)) return t('tpsl-breakeven-backstop-remaining');
  if (l.baseQty) {
    const size = platformLegQty(l, 0);
    if (Number.isFinite(size) && size > 0) return formatDecimal(size, 8);
  }
  return `${l.quantity}%`;
}
