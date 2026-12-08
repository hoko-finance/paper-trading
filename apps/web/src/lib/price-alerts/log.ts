import { PRICE_ALERT_FIRINGS_MAX, type PriceAlertFiring } from '@hoko/schemas';
import { create } from 'zustand';

export type FiringLogEntry = PriceAlertFiring;

export const FIRING_LOG_MAX = PRICE_ALERT_FIRINGS_MAX;

interface FiringLogState {
  log: FiringLogEntry[];
}

export const useFiringLogStore = create<FiringLogState>(() => ({ log: [] }));

export function setFiringLog(log: readonly FiringLogEntry[]): void {
  useFiringLogStore.setState({ log: log.slice(0, FIRING_LOG_MAX) });
}

export function prependFiring(entry: FiringLogEntry): void {
  const log = useFiringLogStore.getState().log;
  if (
    log.some((e) => e.alertId === entry.alertId && e.firedAt === entry.firedAt)
  )
    return;
  setFiringLog([entry, ...log]);
}
