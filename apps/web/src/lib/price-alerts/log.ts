import { exchangeId, priceAlertEnv } from '@hoko/schemas';
import { z } from 'zod';
import { create } from 'zustand';

export const FIRING_LOG_MAX = 50;

const KEY_PREFIX = 'hoko:price-alert-log:v1:';

export function firingLogKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export const firingLogEntry = z.strictObject({
  alertId: z.string().min(1).max(64),
  firedAt: z.number().int().nonnegative(),
  exchange: exchangeId,
  env: priceAlertEnv,
  symbol: z.string().min(1).max(64),
  price: z.number().positive(),
  direction: z.enum(['up', 'down']),
});
export type FiringLogEntry = z.infer<typeof firingLogEntry>;

export function appendToLog(
  log: readonly FiringLogEntry[],
  entry: FiringLogEntry,
): FiringLogEntry[] {
  return [entry, ...log].slice(0, FIRING_LOG_MAX);
}

export function parseFiringLog(raw: string | null): FiringLogEntry[] {
  if (raw === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(data)) return [];
  const out: FiringLogEntry[] = [];
  for (const item of data) {
    const parsed = firingLogEntry.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out.slice(0, FIRING_LOG_MAX);
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

function readLog(userId: string): FiringLogEntry[] {
  try {
    return parseFiringLog(storage()?.getItem(firingLogKey(userId)) ?? null);
  } catch {
    return [];
  }
}

function writeLog(userId: string, log: FiringLogEntry[]): boolean {
  const s = storage();
  if (!s) return false;
  try {
    if (log.length) s.setItem(firingLogKey(userId), JSON.stringify(log));
    else s.removeItem(firingLogKey(userId));
    return true;
  } catch (err) {
    console.warn('[price-alerts] could not save the firing log', err);
    return false;
  }
}

interface FiringLogState {
  userId: string | null;
  log: FiringLogEntry[];
}

export const useFiringLogStore = create<FiringLogState>(() => ({
  userId: null,
  log: [],
}));

export function loadFiringLog(userId: string | null): void {
  useFiringLogStore.setState({
    userId,
    log: userId ? readLog(userId) : [],
  });
}

export function recordFiringLog(userId: string, entry: FiringLogEntry): void {
  const parsed = firingLogEntry.safeParse(entry);
  if (!parsed.success) {
    console.warn('[price-alerts] invalid firing log entry', parsed.error);
    return;
  }
  const next = appendToLog(readLog(userId), parsed.data);
  if (!writeLog(userId, next)) return;
  if (useFiringLogStore.getState().userId === userId) {
    useFiringLogStore.setState({ log: next });
  }
}

export function clearFiringLog(): boolean {
  const { userId } = useFiringLogStore.getState();
  if (!userId || !writeLog(userId, [])) return false;
  useFiringLogStore.setState({ log: [] });
  return true;
}
