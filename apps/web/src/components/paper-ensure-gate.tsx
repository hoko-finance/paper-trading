import type { ReactNode } from 'react';
import { t } from '@/i18n';
import { LoadErrorLine } from '@/lib/load-errors';
import { PaperAccountLimitError, usePaperEnsure } from '@/lib/paper-api';

export function PaperEnsureGate({ children }: { children: ReactNode }) {
  const ensure = usePaperEnsure();
  if (ensure.isSuccess) return children;
  return (
    <div className='flex min-h-dvh items-center justify-center px-6 text-center text-sm'>
      {ensure.isError ? (
        ensure.error instanceof PaperAccountLimitError ? (
          <span className='text-warning'>{t('paper-account-limit')}</span>
        ) : (
          <LoadErrorLine
            label={t('paper-prepare-failed')}
            onRetry={() => void ensure.refetch()}
          />
        )
      ) : (
        <span className='animate-pulse text-faint'>{t('paper-preparing')}</span>
      )}
    </div>
  );
}
