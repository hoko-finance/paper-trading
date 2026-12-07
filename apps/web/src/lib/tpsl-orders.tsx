import type {
  ConditionalAmendRequest,
  OptionProtectionSetReceipt,
  OptionProtectionSetRequestInput,
  ProtectionReceiptItem,
  TpslCancelResult,
} from '@hoko/schemas';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { syncActivityAfterMutation } from '@/lib/activity-sync';
import { api } from '@/lib/api';
import { patchConditionalLegCache } from '@/lib/tpsl-cache-patch';

export const TPSL_ERROR_TEXT: Record<string, string> = {
  order_not_found: t('tpsl-order-not-found-refresh-try-again'),
  not_option_order: t('tpsl-not-option-order'),
  not_open_position_order: t('tpsl-only-entry-orders-can-have-tp'),
  order_not_open_or_filled: t('tpsl-order-canceled-expired-so-tp-sl'),
  tpsl_already_active: t('tpsl-order-already-has-active-tp-sl'),
  exchange_attached_tpsl: t('tpsl-orders-tp-sl-rests-exchange-hoko'),
  position_gone: t('tpsl-there-no-position-contract-any-more'),
  position_lots_ambiguous: t('tpsl-position-contract-does-not-line-up'),
  position_lots_pending: t('perp-just-filled-entry-lot-still-being'),
  scope_not_available: t('tpsl-apply-all-positions-not-supported-yet'),
  position_partially_foreign: t('tpsl-part-position-not-opened-through-hoko'),
  position_ledger_unavailable: t('tpsl-accounts-entry-lot-ledger-still-being'),
  no_position: t('tpsl-no-matching-position-found-sync-try'),
  anchor_unavailable: t('tpsl-no-usable-anchor-order-price-average'),
  tpsl_legs_in_flight: t('tpsl-tp-sl-orders-already-placed-flight'),
  child_order_cancel_failed: t('tpsl-failed-cancel-tp-sl-orders-already'),
  revision_conflict: t('tpsl-leg-just-changed-refresh-try-again'),
  invalid_status: t('tpsl-leg-has-already-triggered-has-ended'),
  field_not_amendable: t('tpsl-field-cannot-amended-staged-ratios-trigger'),
  trailing_activated: t('tpsl-trailing-tp-sl-already-active-so'),
  trigger_price_crossed: t('tpsl-new-trigger-sits-side-would-fire'),
  hard_stop_crossed: t('tpsl-new-hard-stop-side-would-trigger'),
  sl_beyond_liquidation: t('perp-stop-sits-beyond-liquidation-price-so'),
  no_changes: t('tpsl-nothing-changed'),
  trigger_reference_unavailable: t(
    'tpsl-trigger-source-price-unavailable-direction',
  ),
  close_at_in_past: t('option-scheduled-close-time-has-passed-pick'),
  close_at_after_expiry: t(
    'option-scheduled-close-cannot-later-than-contracts',
  ),
  custom_price_required: t('option-enter-valid-custom-order-price'),
  invalid_quantity: t('perp-invalid-order-size-please-enter'),
  min_size_not_met: t('perp-size-below-contracts-minimum-order-size'),
  invalid_quantity_step: t('perp-size-does-not-match-contracts-step'),
  contract_not_found: t('perp-contract-has-delisted-not-tradable-pick'),
  close_in_progress: t('tpsl-close-flight-contract-please-try-again'),
  tpsl_leg_triggering: t('tpsl-tp-sl-just-fired-order-being'),
  lock_lost: t('tpsl-operation-took-too-long-lock-released'),
  tpsl_order_busy: t('tpsl-orders-tp-sl-being-changed-elsewhere'),
  pre_write_timeout: t('tpsl-exchange-timed-out-nothing-sent-safe'),
  lock_unavailable: t('tpsl-service-busy-lock-service-unavailable-please'),
  template_not_found: t('perp-tp-sl-strategy-no-longer-exists'),
  template_scope_mismatch: t('tpsl-selected-strategy-does-not-apply-options'),
  template_mode_mismatch: t('perp-selected-strategy-does-not-apply-pro'),
  template_invalid: t('perp-selected-strategys-rules-unavailable-pick-another'),
  ref_price_unavailable: t(
    'tpsl-trigger-sources-reference-price-underlying-index',
  ),
  invalid_key: t('perp-api-key-no-longer-valid-connect'),
  ip_rejected: t('option-exchange-rejected-hokos-server-ip-add'),
  position_protection_active: t('tpsl-position-protection-active'),
};

function tpslMessage(
  status: number,
  code: string | undefined,
  texts: Readonly<Record<string, string>> = TPSL_ERROR_TEXT,
): string {
  if (code && texts[code]) return texts[code];
  if (status === 429) return t('perp-too-many-requests-please-try-again');
  if (status === 503) return t('tpsl-service-busy-please-try-again-shortly');
  return t('tpsl-operation-failed-v0-please-try-again', {
    v0: code ? t('option-code', { code }) : '',
  });
}

export class TpslError extends Error {
  constructor(
    message: string,
    readonly code: string | undefined,
    readonly body: {
      inFlight?: TpslCancelResult['inFlight'];
      currentRevision?: number;
      orders?: { localOrderId: string; filledBaseQty: string }[];
    },
  ) {
    super(message);
    this.name = 'TpslError';
  }
}

async function unwrap<T>(
  res: {
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
  },
  texts?: Readonly<Record<string, string>>,
): Promise<T> {
  const body = (await res.json().catch(() => undefined)) as
    | (Record<string, unknown> & { error?: string })
    | undefined;
  if (!res.ok || !body || 'error' in body) {
    const code = body?.error as string | undefined;
    throw new TpslError(tpslMessage(res.status, code, texts), code, {
      ...(body?.inFlight
        ? { inFlight: body.inFlight as TpslCancelResult['inFlight'] }
        : {}),
      ...(typeof body?.currentRevision === 'number'
        ? { currentRevision: body.currentRevision }
        : {}),
      ...(body?.orders
        ? {
            orders: body.orders as {
              localOrderId: string;
              filledBaseQty: string;
            }[],
          }
        : {}),
    });
  }
  return body as T;
}

function useTpslInvalidate() {
  const queryClient = useQueryClient();
  return () => syncActivityAfterMutation(queryClient, ['option']);
}

function useConditionalAmendInvalidate() {
  const queryClient = useQueryClient();
  return () => syncActivityAfterMutation(queryClient, ['perp', 'option']);
}

export function useAmendConditional() {
  const queryClient = useQueryClient();
  const invalidate = useConditionalAmendInvalidate();
  return useMutation({
    mutationKey: ['tpsl_amend'],
    mutationFn: async (args: {
      conditionalOrderId: string;
      patch: ConditionalAmendRequest;
    }) =>
      unwrap<{ ok: true; revision: number }>(
        await api.positions['trigger-orders'][':conditionalOrderId'].$patch({
          param: { conditionalOrderId: args.conditionalOrderId },
          json: args.patch,
        }),
      ),
    onSuccess: (r, args) => {
      void patchConditionalLegCache(queryClient, args, r.revision);
      invalidate();
      toast.success(t('tpsl-updated'));
    },
    onError: (e: Error) => {
      invalidate();
      toast.error(e.message);
    },
  });
}

export const OPTION_PROTECTION_ERROR_TEXT: Record<string, string> = {
  ...TPSL_ERROR_TEXT,
  protection_stale: t('tpsl-protection-changed-elsewhere-reloaded'),
  idempotency_conflict: t('perp-order-contents-changed-within-same-submission'),
  exchange_not_supported: t('tpsl-option-protection-exchange-not-supported'),
  contract_expiry_unknown: t('tpsl-option-protection-expiry-unknown'),
  contract_expired: t('tpsl-option-protection-contract-expired'),
  instrument_meta_unavailable: t(
    'tpsl-option-protection-instrument-unavailable',
  ),
  position_check_unavailable: t('tpsl-option-protection-position-unavailable'),
  short_position_unsupported: t('tpsl-option-protection-short-unsupported'),
  leg_not_adoptable: t('tpsl-option-protection-leg-not-adoptable'),
  trigger_source_not_amendable: t(
    'tpsl-option-protection-source-not-amendable',
  ),
  leg_kind_not_amendable: t('tpsl-option-protection-kind-not-amendable'),
  qty_exceeds_position: t('perp-leg-size-exceeds-position'),
  qty_off_grid: t('perp-leg-size-off-lot-grid'),
  qty_below_min_size: t('perp-leg-size-below-min-size'),
  duplicate_leg_price: t('perp-leg-duplicate-price'),
  mixed_trigger_sources: t('tpsl-option-protection-one-source-per-side'),
  multiple_trailing: t('tpsl-several-trailing-rules-one-side-cannot'),
  mixed_kinds: t('tpsl-fixed-trailing-rules-cannot-mixed-trailing'),
  partial_ratio: t('tpsl-lone-trailing-rule-must-close-100'),
  too_many_stages: t('tpsl-staged-exits-allow-most-6-fixed'),
  staged_limit_unsupported: t('tpsl-staged-stop-loss-rules-must-execute'),
  breakeven_without_tp: t('perp-breakeven-needs-take-profit'),
  breakeven_tp_closes_all: t('perp-breakeven-tp-closes-all'),
  breakeven_requires_premium: t('tpsl-break-even-requires-option-mark-price'),
  trigger_reference_unavailable: t(
    'tpsl-option-protection-reference-unavailable',
  ),
  activation_not_favorable: t(
    'tpsl-option-protection-activation-not-favorable',
  ),
  leg_unplannable: t('tpsl-option-protection-leg-unplannable'),
  spread_callback_unsupported: t(
    'tpsl-spread-retracement-cannot-used-orders-yet',
  ),
  order_gone: t('tpsl-option-protection-leg-gone'),
  layout_missing: t('perp-service-error-please-try-again-shortly'),
  platform_write_rolled_back: t('perp-platform-write-rolled-back'),
  platform_create_failed: t('perp-platform-write-rolled-back'),
  skipped_after_failure: t('perp-skipped-after-failure'),
  carrier_unsupported: t('perp-service-error-please-try-again-shortly'),
  internal_error: t('perp-service-error-please-try-again-shortly'),
};

export function optionProtectionErrorText(
  code: string | undefined,
  status = 422,
): string {
  return tpslMessage(status, code, OPTION_PROTECTION_ERROR_TEXT);
}

export function optionProtectionItemText(i: ProtectionReceiptItem): string {
  return i.ackUnknown
    ? t('tpsl-option-protection-item-outcome-unknown')
    : optionProtectionErrorText(i.error);
}

export function useSetOptionProtection() {
  const invalidate = useTpslInvalidate();
  return useMutation({
    mutationKey: ['tpsl_position_protection'],
    mutationFn: async (
      req: OptionProtectionSetRequestInput & { accountId: string },
    ) =>
      unwrap<OptionProtectionSetReceipt>(
        await api.options.positions.protection.$put({ json: req }),
        OPTION_PROTECTION_ERROR_TEXT,
      ),
    onSuccess: (r) => {
      invalidate();
      if (r.ok) {
        toast.success(t('tpsl-option-protection-updated'));
        return;
      }
      const missed = r.items.filter((i) => !i.ok);
      toast.warning(
        missed.length && missed.every((i) => i.ackUnknown === true)
          ? t('tpsl-option-protection-outcome-unknown-refreshed', {
              unknown: missed.length,
            })
          : t('tpsl-option-protection-partly-updated'),
      );
    },
    onError: (e: Error) => {
      invalidate();
      if (e instanceof TpslError && e.code === 'protection_stale') return;
      toast.error(e.message);
    },
  });
}
