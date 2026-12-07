import { useEffect, useState } from 'react';
import { t } from '@/i18n';

export function ttlTotalText(ttlMinutes: number): string {
  return ttlMinutes % 60 === 0
    ? t('perp-v0-h-expiry', { v0: ttlMinutes / 60 })
    : t('perp-v0-min-expiry', { v0: ttlMinutes });
}

export function ttlHintText(ttlMinutes: number): string {
  return t('perp-v0-whatever-still-unfilled-expiry-cancelled', {
    v0: ttlTotalText(ttlMinutes),
  });
}

export function TtlRemaining({
  createdTs,
  ttlMinutes,
}: {
  createdTs: number;
  ttlMinutes: number;
}) {
  const expiresAt = createdTs + ttlMinutes * 60_000;
  const [left, setLeft] = useState(() => expiresAt - Date.now());

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const next = expiresAt - Date.now();
      setLeft(next);
      if (next <= 0) return;
      timer = setTimeout(tick, next <= 60_000 ? next : 30_000);
    };
    tick();
    return () => clearTimeout(timer);
  }, [expiresAt]);

  return (
    <>
      {left <= 0
        ? t('perp-expired-cancelling')
        : left <= 60_000
          ? t('perp-1-min-left')
          : t('perp-v0-min-left', { v0: Math.floor(left / 60_000) })}
    </>
  );
}
