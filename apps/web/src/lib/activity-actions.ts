import type { ActivityOrder, ExchangeId } from '@hoko/schemas';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { invalidateActivity } from '@/lib/activity';
import { api } from '@/lib/api';
import { useCancelOptionOrder } from '@/lib/option-orders';
import { useCancelPerpOrder, useCancelPerpPlanOrder } from '@/lib/perp-orders';

export function useCancelActivityOrder() {
  const perp = useCancelPerpOrder();
  const option = useCancelOptionOrder();
  return {
    isPending: perp.isPending || option.isPending,
    cancel: (row: ActivityOrder, onSuccess?: () => void) => {
      const req = {
        exchange: row.ref.exchange,
        accountId: row.accountId,
        symbol: row.ref.symbol,
        orderId: row.orderId,
      };
      const opts = onSuccess ? { onSuccess } : {};
      if (row.ref.marketType === 'perp') {
        perp.mutate(req, opts);
      } else {
        option.mutate(req, opts);
      }
    },
  };
}

export function useCancelTriggerOrder() {
  const plan = useCancelPerpPlanOrder();
  const queryClient = useQueryClient();
  const cancelOne = async (id: string) => {
    const res = await api.positions['trigger-orders'][':id'].cancel.$post({
      param: { id },
    });
    if (!res.ok) {
      const body = await res.json().catch(() => undefined);
      const code = body && 'error' in body ? body.error : undefined;
      throw new Error(
        code === 'not_cancelable'
          ? t('order-conditional-order-has-already-triggered-has')
          : code === 'position_protection_active'
            ? t('tpsl-position-protection-active')
            : t('order-cancel-failed-please-try-again-shortly'),
      );
    }
    return res.json();
  };
  const platform = useMutation({
    mutationKey: ['activity_trigger_cancel'],
    mutationFn: cancelOne,
    onSuccess: (body) => {
      invalidateActivity(queryClient);
      const siblings =
        body && 'canceledSiblings' in body ? body.canceledSiblings : undefined;
      toast.success(
        siblings
          ? t('order-conditional-order-canceled-siblings-scheduled-close', {
              siblings,
            })
          : t('order-conditional-order-canceled'),
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });
  const platformGroup = useMutation({
    mutationKey: ['activity_trigger_cancel_group'],
    mutationFn: async (ids: string[]) => {
      let done = 0;
      const failures: string[] = [];
      for (const id of ids) {
        try {
          await cancelOne(id);
          done++;
        } catch (e) {
          failures.push(e instanceof Error ? e.message : String(e));
        }
      }
      return { done, failures };
    },
    onSuccess: ({ done, failures }) => {
      invalidateActivity(queryClient);
      if (failures.length === 0) {
        toast.success(t('tpsl-done-protective-leg-canceled', { done }));
        return;
      }
      toast.error(
        t('tpsl-done-canceled-failed-could-not-canceled', {
          done,
          failed: failures.length,
        }),
      );
    },
    onError: (e: Error) => toast.error(e.message),
  });

  return {
    isPending: plan.isPending || platform.isPending || platformGroup.isPending,
    cancelExchangeSide: (
      o: {
        exchange: ExchangeId;
        accountId: string;
        symbol: string;
        planOrderId: string;
      },
      opts?: { onSuccess?: () => void; onError?: (e: Error) => void },
    ) =>
      plan.mutate(
        {
          exchange: o.exchange,
          accountId: o.accountId,
          symbol: o.symbol,
          planOrderId: o.planOrderId,
        },
        opts,
      ),
    cancelPlatformSide: (
      id: string,
      opts?: { onSuccess?: () => void; onError?: (e: Error) => void },
    ) => platform.mutate(id, opts),
    cancelPlatformGroup: (
      ids: string[],
      opts?: { onSuccess?: () => void; onError?: (e: Error) => void },
    ) => platformGroup.mutate(ids, opts),
  };
}
