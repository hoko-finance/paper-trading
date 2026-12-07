import type { ExchangeId, PerpAccountEligibility } from '@hoko/schemas';
import { useEffect, useState } from 'react';
import { t } from '@/i18n';
import {
  accountModeBlockerLines,
  accountModeGateText,
  useSwitchPerpAccountMode,
} from '@/lib/perp-orders';
import { trackBlocker } from '@/lib/telemetry';
import { useTradeAccountId } from '@/lib/trade-account';

export function AccountModeGate({
  exchange,
  eligibility,
}: {
  exchange: ExchangeId | undefined;
  eligibility: PerpAccountEligibility;
}) {
  const [confirming, setConfirming] = useState(false);
  const switchMode = useSwitchPerpAccountMode();
  const accountId = useTradeAccountId(exchange);

  const { mode, switchable, blockedReason, blockedCodes } = eligibility;
  const codesKey = blockedCodes?.join(',');
  useEffect(() => {
    if (exchange === undefined) return;
    trackBlocker('perp_account_mode_blocked', {
      exchange,
      mode,
      switchable: switchable ?? false,
      reason: blockedReason,
      codes: codesKey,
    });
  }, [exchange, mode, switchable, blockedReason, codesKey]);
  const { hint, guide } = accountModeGateText(exchange, eligibility.mode);
  const blockers = accountModeBlockerLines(blockedCodes);

  return (
    <div className='mt-0.5 flex flex-col gap-2 rounded-md border border-warning/40 bg-warning/8 p-2.5'>
      <div className='text-[11px] text-warning leading-snug'>{hint}</div>

      {eligibility.switchable ? (
        confirming ? (
          <div className='flex flex-col gap-2'>
            <div className='text-[10px] text-muted-foreground leading-snug'>
              {t('perp-switching-puts-whole-exchange-account-futures')}
            </div>
            <div className='flex gap-2'>
              <button
                type='button'
                disabled={switchMode.isPending || exchange === undefined}
                onClick={() => {
                  if (exchange === undefined) return;
                  switchMode.mutate(
                    { exchange, accountId },
                    { onSuccess: () => setConfirming(false) },
                  );
                }}
                className='flex-1 rounded-md bg-primary py-2 text-center font-bold text-[12px] text-primary-foreground transition-[filter] hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50'
              >
                {switchMode.isPending ? t('perp-switching') : t('perp-switch')}
              </button>
              <button
                type='button'
                onClick={() => setConfirming(false)}
                className='rounded-md border border-input px-3 py-2 text-[12px] text-muted-foreground hover:text-foreground'
              >
                {t('order-cancel')}
              </button>
            </div>
          </div>
        ) : (
          <button
            type='button'
            onClick={() => setConfirming(true)}
            className='rounded-md bg-primary py-2.25 text-center font-bold text-[13px] text-primary-foreground transition-[filter] hover:brightness-110'
          >
            {t('perp-switch-account-futures-mode')}
          </button>
        )
      ) : (
        <>
          {blockers.actions.length > 0 && (
            <div className='text-[10px] text-muted-foreground leading-snug'>
              <div>{t('perp-before-switching-exchange-requires')}</div>
              <ul className='mt-0.5 list-disc pl-4'>
                {blockers.actions.map((a) => (
                  <li key={a}>{a}</li>
                ))}
              </ul>
            </div>
          )}
          {blockers.compliance && (
            <div className='text-[10px] text-warning leading-snug'>
              {t(
                'perp-exchange-reports-regional-compliance-restriction-futures',
              )}
            </div>
          )}
          {guide !== undefined && (
            <div className='text-[10px] text-muted-foreground leading-snug'>
              {guide}
            </div>
          )}
        </>
      )}
    </div>
  );
}
