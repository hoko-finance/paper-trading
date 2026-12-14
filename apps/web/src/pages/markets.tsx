import { lazy, Suspense } from 'react';
import { Navigate } from 'react-router-dom';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import { useMarketsAccess } from '@/lib/markets/access';
import { MARKETS_WIDE_QUERY } from '@/lib/markets/nav';

const MarketsChart = lazy(() =>
  Promise.all([
    import('@/components/markets/markets-chart'),
    import('@/lib/vela/locale').then((m) => m.loadVelaLocale()),
  ]).then(([m]) => ({ default: m.MarketsChart })),
);

export function MarketsPage() {
  const allowed = useMarketsAccess();
  const wide = useMediaQuery(MARKETS_WIDE_QUERY);
  if (allowed === undefined) return <Pending />;
  if (!allowed) return <Navigate to='/' replace />;
  if (!wide) {
    return (
      <div className='mx-auto max-w-md px-4 py-16 text-center text-muted-foreground text-sm'>
        {t('markets-wide-screen-only')}
      </div>
    );
  }
  return (
    <div className='relative h-[max(480px,calc(100dvh_-_var(--desktop-topbar-h)_-_var(--statusbar-h)))] w-full'>
      <Suspense fallback={<Pending />}>
        <MarketsChart />
      </Suspense>
    </div>
  );
}

function Pending() {
  return (
    <div className='flex min-h-[50vh] items-center justify-center text-muted-foreground text-sm'>
      {t('shell-loading')}
    </div>
  );
}
