import { useEffect, useState } from 'react';
import { Hint } from '@/components/hint';
import { t } from '@/i18n';
import { fmtHms } from '@/lib/display-time';

const SYNC_CYCLE_MS = 30_000;

const STALLED_AFTER_MS = SYNC_CYCLE_MS * 2;

export function fmtAgo(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return t('perp-sec-ago', { sec });
  const min = Math.round(sec / 60);
  if (min < 60) return t('perp-min-min-ago', { min });
  return t('misc-v0-h-ago', { v0: Math.round(min / 60) });
}

export function fmtClock(ts: number): string {
  return fmtHms(ts);
}

function useNowTick(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);
  return now;
}

export function SyncCountdown({
  syncedAt,
  syncing,
  className,
}: {
  syncedAt?: number;
  syncing: boolean;
  className?: string;
}) {
  const now = useNowTick();
  if (syncedAt === undefined) {
    return <span className={className}>{t('perp-not-synced-yet')}</span>;
  }
  const left = Math.min(
    Math.ceil((syncedAt + SYNC_CYCLE_MS - now) / 1000),
    SYNC_CYCLE_MS / 1000,
  );
  const stalled = now - syncedAt >= STALLED_AFTER_MS;
  const label =
    !syncing && left > 0
      ? t('perp-updates-sec', { sec: left })
      : stalled && !syncing
        ? t('perp-updated-v0', { v0: fmtAgo(syncedAt) })
        : t('perp-updating');
  return (
    <Hint
      text={t('perp-updated-v0', { v0: fmtClock(syncedAt) })}
      className={className}
    >
      {label}
    </Hint>
  );
}
