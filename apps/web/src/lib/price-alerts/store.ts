import { expireIfDue } from '@hoko/price-alerts';
import {
  type PriceAlert,
  type PriceAlertAnchor,
  type PriceAlertLineTarget,
  priceAlert,
} from '@hoko/schemas';
import { useEffect } from 'react';
import { create } from 'zustand';
import { firingLogKey, loadFiringLog } from './log';

const KEY_PREFIX = 'hoko:price-alerts:v2:';
const V1_PREFIX = 'hoko:price-alerts:v1:';

export function priceAlertsKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export function priceAlertsV1Key(userId: string): string {
  return `${V1_PREFIX}${userId}`;
}

function storage(): Storage | undefined {
  try {
    return globalThis.localStorage ?? undefined;
  } catch {
    return undefined;
  }
}

export function parseStoredAlerts(raw: string | null): PriceAlert[] {
  if (raw === null) return [];
  let data: unknown;
  try {
    data = JSON.parse(raw);
  } catch {
    console.warn('[price-alerts] stored value is not JSON; ignoring it');
    return [];
  }
  if (!Array.isArray(data)) {
    console.warn('[price-alerts] stored value is not a list; ignoring it');
    return [];
  }
  const out: PriceAlert[] = [];
  const seen = new Set<string>();
  for (const item of data) {
    const parsed = priceAlert.safeParse(item);
    if (!parsed.success) {
      console.warn('[price-alerts] dropped an invalid alert', parsed.error);
      continue;
    }
    if (seen.has(parsed.data.id)) continue;
    seen.add(parsed.data.id);
    out.push(parsed.data);
  }
  return out;
}

function readStored(userId: string): PriceAlert[] {
  const s = storage();
  if (!s) return [];
  try {
    const raw = s.getItem(priceAlertsKey(userId));
    if (raw !== null) return parseStoredAlerts(raw);
    const v1 = parseStoredAlerts(s.getItem(priceAlertsV1Key(userId)));
    if (v1.length > 0) writeStored(userId, v1);
    return v1;
  } catch {
    return [];
  }
}

function writeStored(userId: string, alerts: PriceAlert[]): boolean {
  const s = storage();
  if (!s) return false;
  try {
    s.setItem(priceAlertsKey(userId), JSON.stringify(alerts));
    return true;
  } catch (err) {
    console.warn('[price-alerts] could not save alerts', err);
    return false;
  }
}

interface PriceAlertsState {
  userId: string | null;
  alerts: PriceAlert[];
}

export const usePriceAlertsStore = create<PriceAlertsState>(() => ({
  userId: null,
  alerts: [],
}));

export function loadPriceAlerts(userId: string | null): void {
  usePriceAlertsStore.setState({
    userId,
    alerts: userId ? readStored(userId) : [],
  });
}

export function usePriceAlertsUser(userId: string | null): void {
  useEffect(() => {
    loadPriceAlerts(userId);
    loadFiringLog(userId);
    if (!userId || typeof window === 'undefined') return;
    const key = priceAlertsKey(userId);
    const logKey = firingLogKey(userId);
    const onStorage = (e: StorageEvent) => {
      if (e.key === key || e.key === null) loadPriceAlerts(userId);
      if (e.key === logKey || e.key === null) loadFiringLog(userId);
    };
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener('storage', onStorage);
      loadPriceAlerts(null);
      loadFiringLog(null);
    };
  }, [userId]);
}

function mutate(fn: (alerts: PriceAlert[]) => PriceAlert[] | null): boolean {
  const { userId } = usePriceAlertsStore.getState();
  if (!userId) return false;
  const next = fn(readStored(userId));
  if (next === null) return false;
  for (const a of next) {
    const parsed = priceAlert.safeParse(a);
    if (!parsed.success) {
      console.warn('[price-alerts] refused to save an invalid alert', {
        id: a.id,
        error: parsed.error,
      });
      return false;
    }
  }
  if (!writeStored(userId, next)) return false;
  usePriceAlertsStore.setState({ alerts: next });
  return true;
}

function mutateOne(
  id: string,
  fn: (a: PriceAlert) => PriceAlert | null,
): boolean {
  return mutate((list) => {
    const i = list.findIndex((a) => a.id === id);
    const cur = list[i];
    if (!cur) return null;
    const changed = fn(cur);
    if (!changed) return null;
    const next = [...list];
    next[i] = changed;
    return next;
  });
}

export type NewPriceAlert = Omit<
  PriceAlert,
  | 'id'
  | 'status'
  | 'createdAt'
  | 'triggeredAt'
  | 'lastTriggeredAt'
  | 'triggerCount'
  | 'lastBarStart'
  | 'armedAt'
>;

export function createPriceAlert(
  input: NewPriceAlert,
  now: number = Date.now(),
): PriceAlert | undefined {
  const parsed = priceAlert.safeParse({
    ...input,
    id: crypto.randomUUID(),
    status: 'active',
    createdAt: now,
  });
  if (!parsed.success) {
    console.warn('[price-alerts] invalid new alert', parsed.error);
    return undefined;
  }
  const created = parsed.data;
  return mutate((list) => [...list, created]) ? created : undefined;
}

export type PriceAlertPatch = Partial<
  Pick<
    PriceAlert,
    | 'target'
    | 'condition'
    | 'frequency'
    | 'name'
    | 'note'
    | 'activeWindow'
    | 'end'
  >
>;

export function updatePriceAlert(
  id: string,
  patch: PriceAlertPatch,
  now: number = Date.now(),
): boolean {
  return mutateOne(id, (a) => {
    const merged: PriceAlert = { ...a, ...patch };
    for (const k of OPTIONAL_KEYS) {
      if (k in patch && !patch[k]) delete merged[k];
    }
    const rearmed =
      JSON.stringify(merged.target) !== JSON.stringify(a.target) ||
      merged.condition !== a.condition;
    if (!rearmed) return merged;
    const { lastBarStart: _, ...rest } = merged;
    return { ...rest, armedAt: now };
  });
}
const OPTIONAL_KEYS = ['name', 'note', 'activeWindow', 'end'] as const;

export function removePriceAlert(id: string): boolean {
  return mutate((list) =>
    list.some((a) => a.id === id) ? list.filter((a) => a.id !== id) : null,
  );
}

export function pausePriceAlert(id: string): boolean {
  return mutateOne(id, (a) =>
    a.status === 'active' ? { ...a, status: 'paused' } : null,
  );
}

export function resumePriceAlert(id: string): boolean {
  return mutateOne(id, (a) =>
    a.status === 'paused' ? { ...a, status: 'active' } : null,
  );
}

export function rearmPriceAlert(id: string, now: number = Date.now()): boolean {
  return mutateOne(id, (a) => {
    if (a.status !== 'triggered' && a.status !== 'expired') return null;
    if (a.end?.kind === 'at' && now >= a.end.at) return null;
    const { triggeredAt: _t, lastBarStart: _b, triggerCount: _c, ...rest } = a;
    return { ...rest, status: 'active', armedAt: now };
  });
}

export function expireDuePriceAlerts(now: number = Date.now()): number {
  let n = 0;
  mutate((list) => {
    n = 0;
    const next = list.map((a) => {
      const expired = expireIfDue(a, now);
      if (!expired) return a;
      n += 1;
      return expired;
    });
    return n > 0 ? next : null;
  });
  return n;
}

export interface DrawingScope {
  env: PriceAlert['env'];
  symbol: string;
}

function onDrawing(a: PriceAlert, scope: DrawingScope, drawingId: string) {
  return (
    a.target.kind === 'line' &&
    a.target.drawingId === drawingId &&
    a.env === scope.env &&
    a.symbol === scope.symbol
  );
}

export function updateLineAnchors(
  scope: DrawingScope,
  drawingId: string,
  anchors: PriceAlertAnchor[],
  extra: Partial<Pick<PriceAlertLineTarget, 'extend' | 'scale'>> = {},
): boolean {
  return mutate((list) => {
    let hit = false;
    const next = list.map((a) => {
      if (!onDrawing(a, scope, drawingId) || a.target.kind !== 'line') {
        return a;
      }
      const target = { ...a.target, anchors, ...extra };
      if (JSON.stringify(target) === JSON.stringify(a.target)) return a;
      hit = true;
      return { ...a, target };
    });
    return hit ? next : null;
  });
}

export function removeByDrawing(
  scope: DrawingScope,
  drawingId: string,
): PriceAlert[] {
  let removed: PriceAlert[] = [];
  const saved = mutate((list) => {
    removed = list.filter((a) => onDrawing(a, scope, drawingId));
    return removed.length > 0
      ? list.filter((a) => !onDrawing(a, scope, drawingId))
      : null;
  });
  return saved ? removed : [];
}

export function restorePriceAlerts(alerts: readonly PriceAlert[]): number {
  let added = 0;
  const saved = mutate((list) => {
    const have = new Set(list.map((a) => a.id));
    const back = alerts.filter((a) => !have.has(a.id));
    added = back.length;
    return added > 0 ? [...list, ...back] : null;
  });
  return saved ? added : 0;
}

export function recordFiring(fired: PriceAlert): boolean {
  return mutateOne(fired.id, (cur) => {
    if (cur.status !== 'active') return null;
    if ((cur.armedAt ?? 0) > (fired.lastTriggeredAt ?? 0)) return null;
    const next: PriceAlert = {
      ...cur,
      status: fired.status,
      lastTriggeredAt: fired.lastTriggeredAt,
    };
    if (fired.triggeredAt !== undefined) next.triggeredAt = fired.triggeredAt;
    if (fired.triggerCount !== undefined)
      next.triggerCount = fired.triggerCount;
    if (fired.lastBarStart !== undefined)
      next.lastBarStart = fired.lastBarStart;
    return next;
  });
}
