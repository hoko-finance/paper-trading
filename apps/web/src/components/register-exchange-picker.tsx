import { cn, Popover, PopoverContent, PopoverTrigger } from '@hoko/ui';
import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { t } from '@/i18n';
import { tNodes } from '@/i18n/trans';
import {
  EXCHANGE_SIGNUPS,
  MAX_SIGNUP_REBATE_PCT,
  SIGNUP_EXCHANGE_IDS,
} from '@/lib/exchange-signup';
import { signupBenefitLabel } from '@/lib/exchange-signup-copy';
import { EXCHANGES } from '@/lib/exchanges';

const LOGOS: Record<string, string | undefined> = Object.fromEntries(
  EXCHANGES.map((e) => [e.id, e.logo]),
);

export function RegisterExchangePicker({
  className,
  variant = 'outline',
}: {
  className?: string;
  variant?: 'outline' | 'primary';
}) {
  const [open, setOpen] = useState(false);
  const entries = SIGNUP_EXCHANGE_IDS.map(
    (id) => [id, EXCHANGE_SIGNUPS[id]] as const,
  );
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type='button'
          className={cn(
            'relative flex w-full items-center justify-center gap-1.5 rounded-[10px] px-10 py-3 text-[14px] transition-colors',
            variant === 'primary'
              ? 'bg-primary font-semibold text-primary-foreground hover:brightness-108'
              : [
                  'border border-input bg-card hover:border-primary',
                  open && 'border-primary',
                ],
            className,
          )}
        >
          <span className='flex flex-col items-center gap-0.5 md:flex-row md:gap-1.5 md:whitespace-nowrap'>
            <span>{t('exchange-no-exchange-account-yet')}</span>
            {MAX_SIGNUP_REBATE_PCT !== null && (
              <span
                className={cn(
                  'font-normal text-[12px] md:text-[14px]',
                  variant === 'primary'
                    ? 'text-primary-foreground/85 md:font-semibold md:text-primary-foreground'
                    : 'text-muted-foreground md:text-foreground',
                )}
              >
                {tNodes('signup-offer-save-up-max-pct', {
                  maxPct: MAX_SIGNUP_REBATE_PCT,
                })}
              </span>
            )}
          </span>
          <ChevronDown
            size={15}
            className={cn(
              'absolute top-1/2 right-4 -translate-y-1/2 transition-transform',
              open && 'rotate-180',
            )}
          />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align='center'
        className='w-[var(--radix-popover-trigger-width)] p-1.5'
      >
        {entries.map(([id, ex]) => {
          const benefit = signupBenefitLabel(ex.benefit);
          return (
            <Link
              key={id}
              to={`/register/${id}`}
              target='_blank'
              rel='noopener noreferrer'
              onClick={() => setOpen(false)}
              className='flex items-center gap-2.5 rounded-md px-2.5 py-2.5 text-left hover:bg-accent'
            >
              {LOGOS[id] ? (
                <img
                  src={LOGOS[id]}
                  alt={ex.name}
                  className='size-7 shrink-0 rounded-lg'
                />
              ) : null}
              <span className='min-w-0 flex-1'>
                <span className='block font-semibold text-[13px]'>
                  {ex.name}
                </span>
                {benefit && (
                  <span className='block text-[11px] text-faint'>
                    {tNodes('signup-offer-new-accounts-get-v0', {
                      v0: benefit,
                    })}
                  </span>
                )}
              </span>
            </Link>
          );
        })}
        {MAX_SIGNUP_REBATE_PCT !== null && (
          <div className='px-2.5 pt-1.5 pb-1 text-[10px] text-faint leading-normal'>
            {t('signup-offer-discount-at-order-time-cashback-afterwards')}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
