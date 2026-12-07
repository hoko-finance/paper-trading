import { useEffect, useRef } from 'react';

export const SETTLE_TICK_MS = 1000;

export function useSettleWhileBusy(busy: boolean, settle: () => void): void {
  const ref = useRef(settle);
  ref.current = settle;
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => ref.current(), SETTLE_TICK_MS);
    return () => clearInterval(id);
  }, [busy]);
}
