import { cn } from '@hoko/ui';
import { Fragment } from 'react';
import { t } from '@/i18n';
import { fmtDateMinute } from '@/lib/display-time';
import { LoadErrorLine, useReportLoadError } from '@/lib/load-errors';
import { usePaperStatus } from '@/lib/paper-api';
import { fmtCcyAmount, fmtUsd } from '@/lib/perp-format';

export function PaperWalletSummary() {
  const status = usePaperStatus();
  useReportLoadError('paper-wallet', t('paper-wallet-balance'), status);
  const s = status.data;
  if (status.isError && !s) {
    return (
      <div className='rounded-lg border border-input bg-card p-3.5'>
        <LoadErrorLine onRetry={() => void status.refetch()} />
      </div>
    );
  }
  const dash = '—';
  return (
    <div data-paper-wallet-summary=''>
      <div className='grid grid-cols-2 gap-3 md:grid-cols-4'>
        <WalletCard
          label={t('paper-wallet-balance')}
          value={s ? fmtUsd(s.balance) : dash}
          note={
            s
              ? t('paper-wallet-initial', { initial: fmtUsd(s.initialBalance) })
              : undefined
          }
        />
        <WalletCard
          label={t('paper-wallet-equity')}
          value={s ? fmtUsd(s.equity) : dash}
          note={t('paper-wallet-includes-unrealized')}
        />
        <WalletCard
          label={t('paper-wallet-available')}
          value={s ? fmtUsd(s.available) : dash}
        />
        <WalletCard
          label={t('paper-wallet-round')}
          value={s ? String(s.epoch) : dash}
          note={
            s?.resetAt
              ? t('paper-wallet-last-reset', {
                  when: fmtDateMinute(Date.parse(s.resetAt)),
                })
              : undefined
          }
        />
      </div>
      <div className='mt-2 text-[11px] text-faint'>
        {t('paper-wallet-shared')}
      </div>
      {s?.coins && s.coins.length > 0 ? (
        <>
          <div className='mt-3 grid grid-cols-2 gap-3 md:grid-cols-4'>
            {s.coins.flatMap((c) => [
              <WalletCard
                key={`${c.currency}:balance`}
                label={t('paper-wallet-coin-balance', { ccy: c.currency })}
                value={fmtCoin(c.balance, c.currency)}
                note={t('paper-wallet-initial', {
                  initial: fmtCcyAmount(c.initial, c.currency, {
                    min: 0,
                    max: 8,
                  }),
                })}
              />,
              <WalletCard
                key={`${c.currency}:equity`}
                label={t('paper-wallet-coin-equity', { ccy: c.currency })}
                value={fmtCoin(c.equity, c.currency)}
                note={t('paper-wallet-coin-equity-note')}
              />,
            ])}
          </div>
          <div className='mt-2 text-[11px] text-faint'>
            {t('paper-wallet-coins-note')}
          </div>
        </>
      ) : null}
    </div>
  );
}

function fmtCoin(v: string, ccy: string): string {
  return fmtCcyAmount(v, ccy, { min: 4, max: 8 });
}

function WalletCard({
  label,
  value,
  note,
}: {
  label: string;
  value: string;
  note?: string;
}) {
  return (
    <div className='rounded-lg border border-input bg-card p-3.5'>
      <div className='text-[11px] text-faint'>{label}</div>
      <div className='mt-1 font-mono font-semibold text-[17px]'>{value}</div>
      {note ? (
        <div className='mt-0.5 text-[10px] text-faint'>{note}</div>
      ) : null}
    </div>
  );
}

export function PaperEquityBlock() {
  const status = usePaperStatus();
  useReportLoadError('dash-equity', t('paper-wallet-equity'), status);
  const s = status.data;
  return (
    <div data-paper-equity='' className='flex min-w-0 flex-col justify-center'>
      <div className='text-[12px] text-muted-foreground'>
        {t('paper-wallet-equity')}
      </div>
      <div
        className={`mt-1 font-mono font-semibold text-[28px] leading-tight md:text-[30px] ${status.isPending ? 'animate-pulse text-faint' : ''}`}
      >
        {s ? fmtUsd(s.equity) : status.isPending ? '$--' : '—'}
      </div>
      {status.isError && !s ? (
        <LoadErrorLine
          className='mt-1.5 text-[12px]'
          onRetry={() => void status.refetch()}
        />
      ) : (
        <div className='mt-1 text-[11px] text-faint'>
          {t('paper-wallet-includes-unrealized')}
        </div>
      )}
    </div>
  );
}

export function PaperWalletCard({ className }: { className?: string }) {
  const status = usePaperStatus();
  const s = status.data;
  return (
    <section
      data-paper-wallet-card=''
      className={cn(
        'min-w-0 rounded-lg border border-input bg-card p-4 md:p-4.5',
        className,
      )}
    >
      <h2 className='mb-3 font-semibold text-[14px] md:text-[15px]'>
        {t('paper-wallet-card-title')}
      </h2>
      {s ? (
        <div className='grid grid-cols-3 gap-2 text-[12px]'>
          <div className='min-w-0'>
            <div className='text-faint'>{t('paper-wallet-balance')}</div>
            <div className='truncate font-mono'>{fmtUsd(s.balance)}</div>
          </div>
          <div className='min-w-0'>
            <div className='text-faint'>{t('paper-wallet-available')}</div>
            <div className='truncate font-mono'>{fmtUsd(s.available)}</div>
          </div>
          <div className='min-w-0'>
            <div className='text-faint'>{t('paper-wallet-round')}</div>
            <div className='font-mono'>{s.epoch}</div>
          </div>
        </div>
      ) : (
        <div
          className={`text-[12px] text-faint ${status.isPending ? 'animate-pulse' : ''}`}
        >
          {status.isPending ? '…' : '—'}
        </div>
      )}
      {s?.coins && s.coins.length > 0 ? (
        <div
          data-paper-coins=''
          className='mt-3 grid grid-cols-3 gap-x-2 gap-y-1 border-input border-t pt-3 text-[12px]'
        >
          <div />
          <div className='text-faint'>{t('paper-wallet-coin-col-balance')}</div>
          <div className='text-faint'>{t('paper-wallet-coin-col-equity')}</div>
          {s.coins.map((c) => (
            <Fragment key={c.currency}>
              <div className='text-faint'>{c.currency}</div>
              <div className='truncate font-mono'>
                {fmtCoin(c.balance, c.currency)}
              </div>
              <div className='truncate font-mono'>
                {fmtCoin(c.equity, c.currency)}
              </div>
            </Fragment>
          ))}
        </div>
      ) : null}
      <div className='mt-3 text-[11px] text-faint'>
        {t('paper-wallet-shared')}
      </div>
    </section>
  );
}
