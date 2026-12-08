import {
  applyAlertPatch,
  moveLineAnchors,
  pauseAlert,
  rearmAlert,
  resumeAlert,
} from '@hoko/price-alerts';
import {
  type PriceAlert,
  type PriceAlertAnchor,
  type PriceAlertCreateRequest,
  type PriceAlertDrawingAnchorsRequest,
  type PriceAlertDrawingRemoveRequest,
  type PriceAlertImportResult,
  type PriceAlertLineTarget,
  type PriceAlertListResult,
  priceAlert,
  type PriceAlertPatch as ServerPatch,
} from '@hoko/schemas';
import { useEffect } from 'react';
import { toast } from 'react-toastify';
import { create } from 'zustand';
import { t } from '@/i18n';
import { setFiringLog } from './log';

const KEY_PREFIX = 'hoko:price-alerts:v2:';
const V1_PREFIX = 'hoko:price-alerts:v1:';
const BACKUP_PREFIX = 'hoko:price-alerts:imported:';

export function priceAlertsKey(userId: string): string {
  return `${KEY_PREFIX}${userId}`;
}

export function priceAlertsV1Key(userId: string): string {
  return `${V1_PREFIX}${userId}`;
}

export function priceAlertsBackupKey(userId: string): string {
  return `${BACKUP_PREFIX}${userId}`;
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

export function localAlertsToImport(userId: string): PriceAlert[] {
  const s = storage();
  if (!s) return [];
  try {
    const v2 = s.getItem(priceAlertsKey(userId));
    if (v2 !== null) return parseStoredAlerts(v2);
    return parseStoredAlerts(s.getItem(priceAlertsV1Key(userId)));
  } catch {
    return [];
  }
}

function markImported(userId: string, alerts: readonly PriceAlert[]): void {
  const s = storage();
  if (!s) return;
  try {
    const before = parseStoredAlerts(s.getItem(priceAlertsBackupKey(userId)));
    const ids = new Set(alerts.map((a) => a.id));
    s.setItem(
      priceAlertsBackupKey(userId),
      JSON.stringify([...before.filter((a) => !ids.has(a.id)), ...alerts]),
    );
    s.setItem(priceAlertsKey(userId), '[]');
  } catch (err) {
    console.warn('[price-alerts] could not mark the import', err);
  }
}

export type PriceAlertAction = 'pause' | 'resume' | 'rearm';

export interface PriceAlertsTransport {
  list(): Promise<PriceAlertListResult>;
  create(req: PriceAlertCreateRequest): Promise<PriceAlert>;
  patch(id: string, patch: ServerPatch): Promise<PriceAlert>;
  action(id: string, action: PriceAlertAction): Promise<PriceAlert>;
  remove(id: string): Promise<void>;
  import(alerts: readonly PriceAlert[]): Promise<PriceAlertImportResult>;
  moveDrawing(req: PriceAlertDrawingAnchorsRequest): Promise<PriceAlert[]>;
  removeDrawing(req: PriceAlertDrawingRemoveRequest): Promise<PriceAlert[]>;
  clearFirings(): Promise<void>;
}

let transport: PriceAlertsTransport | undefined;

export function setPriceAlertsTransport(next: PriceAlertsTransport): void {
  transport = next;
}

function server(): PriceAlertsTransport {
  if (!transport) throw new Error('price alerts transport not installed');
  return transport;
}

interface PriceAlertsState {
  userId: string | null;
  alerts: PriceAlert[];
  loaded: boolean;
}

export const usePriceAlertsStore = create<PriceAlertsState>(() => ({
  userId: null,
  alerts: [],
  loaded: false,
}));

let queue: Promise<unknown> = Promise.resolve();
let pending = 0;
let generation = 0;

const CHANNEL = 'hoko:price-alerts';
let broadcast: BroadcastChannel | undefined;
function announce(userId: string): void {
  try {
    broadcast ??= new BroadcastChannel(CHANNEL);
    broadcast.postMessage({ userId });
  } catch {}
}

function enqueue<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

function send<T>(run: () => Promise<T>, apply?: (result: T) => void): void {
  const { userId } = usePriceAlertsStore.getState();
  if (!userId) return;
  const gen = generation;
  pending += 1;
  void enqueue(run).then(
    (result) => {
      pending -= 1;
      if (gen !== generation) return;
      apply?.(result);
      announce(userId);
    },
    (err: unknown) => {
      pending -= 1;
      if (gen !== generation) return;
      console.warn('[price-alerts] write failed', err);
      toast.error(t('price-alert-sync-failed'), {
        toastId: 'price-alert-sync-failed',
      });
      void refresh();
    },
  );
}

function applyServer(alert: PriceAlert): void {
  if (pending > 0) return;
  usePriceAlertsStore.setState((s) => ({
    alerts: s.alerts.map((a) => (a.id === alert.id ? alert : a)),
  }));
}

export function refresh(): Promise<void> {
  const { userId } = usePriceAlertsStore.getState();
  if (!userId || !transport) return Promise.resolve();
  const gen = generation;
  return enqueue(() => server().list()).then(
    (r) => {
      if (gen !== generation || pending > 0) return;
      usePriceAlertsStore.setState({ alerts: r.alerts, loaded: true });
      setFiringLog(r.firings);
    },
    (err: unknown) => {
      console.warn('[price-alerts] could not load alerts', err);
    },
  );
}

async function importLocal(userId: string): Promise<void> {
  const local = localAlertsToImport(userId);
  if (local.length === 0) return;
  const gen = generation;
  try {
    const r = await enqueue(() => server().import(local));
    if (gen !== generation) return;
    markImported(userId, local);
    if (r.skipped.length > 0) {
      toast.warn(
        t('price-alert-import-skipped', { n: String(r.skipped.length) }),
      );
    }
    if (r.added.length > 0) await refresh();
  } catch (err) {
    console.warn('[price-alerts] import failed', err);
  }
}

export async function loadPriceAlerts(userId: string | null): Promise<void> {
  generation += 1;
  pending = 0;
  usePriceAlertsStore.setState({ userId, alerts: [], loaded: false });
  setFiringLog([]);
  if (!userId) return;
  await refresh();
  await importLocal(userId);
}

const REFRESH_MS = 60_000;

export function usePriceAlertsUser(userId: string | null): void {
  useEffect(() => {
    void loadPriceAlerts(userId);
    if (!userId || typeof window === 'undefined') return;
    const visible = () => document.visibilityState === 'visible';
    const onVisible = () => {
      if (visible()) void refresh();
    };
    const tick = setInterval(() => {
      if (visible()) void refresh();
    }, REFRESH_MS);
    document.addEventListener('visibilitychange', onVisible);
    let channel: BroadcastChannel | undefined;
    try {
      channel = new BroadcastChannel(CHANNEL);
      channel.onmessage = (e: MessageEvent<{ userId?: string }>) => {
        if (e.data?.userId === userId) void refresh();
      };
    } catch {
      channel = undefined;
    }
    return () => {
      clearInterval(tick);
      document.removeEventListener('visibilitychange', onVisible);
      channel?.close();
      void loadPriceAlerts(null);
    };
  }, [userId]);
}

function mutate(fn: (alerts: PriceAlert[]) => PriceAlert[] | null): boolean {
  const { userId, alerts } = usePriceAlertsStore.getState();
  if (!userId) return false;
  const next = fn(alerts);
  if (next === null) return false;
  for (const a of next) {
    const parsed = priceAlert.safeParse(a);
    if (!parsed.success) {
      console.warn('[price-alerts] refused an invalid alert', {
        id: a.id,
        error: parsed.error,
      });
      return false;
    }
  }
  usePriceAlertsStore.setState({ alerts: next });
  return true;
}

function mutateOne(
  id: string,
  fn: (a: PriceAlert) => PriceAlert | null,
): PriceAlert | undefined {
  let changed: PriceAlert | undefined;
  const ok = mutate((list) => {
    const i = list.findIndex((a) => a.id === id);
    const cur = list[i];
    if (!cur) return null;
    const next = fn(cur);
    if (!next) return null;
    changed = next;
    const out = [...list];
    out[i] = next;
    return out;
  });
  return ok ? changed : undefined;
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
  if (!mutate((list) => [...list, created])) return undefined;
  const { status: _s, createdAt: _c, ...req } = created;
  send(() => server().create(req), applyServer);
  return created;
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
    | 'channels'
  >
>;

const CLEARABLE = ['name', 'note', 'activeWindow', 'end'] as const;

export function serverPatchOf(patch: PriceAlertPatch): ServerPatch {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch)) {
    if (v !== undefined) out[k] = v;
  }
  for (const k of CLEARABLE) {
    if (k in patch && !patch[k]) out[k] = null;
  }
  return out as ServerPatch;
}

export function updatePriceAlert(
  id: string,
  patch: PriceAlertPatch,
  now: number = Date.now(),
): boolean {
  const body = serverPatchOf(patch);
  const changed = mutateOne(id, (a) => applyAlertPatch(a, body, now));
  if (!changed) return false;
  send(() => server().patch(id, body), applyServer);
  return true;
}

export function removePriceAlert(id: string): boolean {
  const ok = mutate((list) =>
    list.some((a) => a.id === id) ? list.filter((a) => a.id !== id) : null,
  );
  if (ok) send(() => server().remove(id));
  return ok;
}

function action(
  id: string,
  name: PriceAlertAction,
  fn: (a: PriceAlert) => PriceAlert | null,
): boolean {
  if (!mutateOne(id, fn)) return false;
  send(() => server().action(id, name), applyServer);
  return true;
}

export function pausePriceAlert(id: string): boolean {
  return action(id, 'pause', pauseAlert);
}

export function resumePriceAlert(id: string): boolean {
  return action(id, 'resume', resumeAlert);
}

export function rearmPriceAlert(id: string, now: number = Date.now()): boolean {
  return action(id, 'rearm', (a) => rearmAlert(a, now));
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
  const ok = mutate((list) => {
    let hit = false;
    const next = list.map((a) => {
      if (!onDrawing(a, scope, drawingId)) return a;
      const moved = moveLineAnchors(a, anchors, extra);
      if (!moved) return a;
      hit = true;
      return moved;
    });
    return hit ? next : null;
  });
  if (ok) {
    send(() =>
      server().moveDrawing({ ...scope, drawingId, anchors, ...extra }),
    );
  }
  return ok;
}

export function removeByDrawing(
  scope: DrawingScope,
  drawingId: string,
): PriceAlert[] {
  let removed: PriceAlert[] = [];
  const ok = mutate((list) => {
    removed = list.filter((a) => onDrawing(a, scope, drawingId));
    return removed.length > 0
      ? list.filter((a) => !onDrawing(a, scope, drawingId))
      : null;
  });
  if (!ok) return [];
  send(() => server().removeDrawing({ ...scope, drawingId }));
  return removed;
}

export function restorePriceAlerts(alerts: readonly PriceAlert[]): number {
  let back: PriceAlert[] = [];
  const ok = mutate((list) => {
    const have = new Set(list.map((a) => a.id));
    back = alerts.filter((a) => !have.has(a.id));
    return back.length > 0 ? [...list, ...back] : null;
  });
  if (!ok) return 0;
  send(() => server().import(back));
  return back.length;
}

export function applyFiredAlert(alert: PriceAlert): void {
  if (pending > 0) return;
  usePriceAlertsStore.setState((s) => ({
    alerts: s.alerts.map((a) => (a.id === alert.id ? alert : a)),
  }));
}

export function clearFiringLog(): boolean {
  if (!usePriceAlertsStore.getState().userId) return false;
  setFiringLog([]);
  send(() => server().clearFirings());
  return true;
}
