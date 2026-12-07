import {
  CONFIRM_PREFS_KEY,
  type ConfirmPrefsDoc,
  confirmPrefsDoc,
} from '@hoko/schemas';
import { useEffect } from 'react';
import { create } from 'zustand';
import { useAuth } from '@/lib/auth';
import {
  browserStore,
  type KeyValueStore,
  type RemoteChartStore,
  scopedStore,
} from '@/lib/vela/chart-persistence';
import { sharedRemoteChartStore } from '@/lib/vela/chart-remote';

export type ConfirmAction =
  | 'perp-order-panel'
  | 'quick-order'
  | 'chart-pick-line'
  | 'cancel-order'
  | 'cancel-all'
  | 'drag-amend'
  | 'close-all'
  | 'reverse'
  | 'cancel-take-profit'
  | 'cancel-stop-loss'
  | 'drag-tpsl'
  | 'protection-preview';

export const LOCKED_CONFIRM_ACTIONS = [
  'cancel-all',
  'cancel-stop-loss',
  'reverse',
] as const satisfies readonly ConfirmAction[];
export type LockedConfirmAction = (typeof LOCKED_CONFIRM_ACTIONS)[number];
export type ToggleableConfirmAction = Exclude<
  ConfirmAction,
  LockedConfirmAction
>;

export const CONFIRM_DEFAULTS: Readonly<
  Record<ToggleableConfirmAction, boolean>
> = {
  'perp-order-panel': false,
  'quick-order': true,
  'chart-pick-line': false,
  'cancel-order': true,
  'drag-amend': true,
  'close-all': true,
  'cancel-take-profit': true,
  'drag-tpsl': true,
  'protection-preview': true,
};

export const EMPTY_CONFIRM_PREFS: ConfirmPrefsDoc = { confirm: {}, acked: [] };

export function isLockedConfirmAction(
  action: ConfirmAction,
): action is LockedConfirmAction {
  return (LOCKED_CONFIRM_ACTIONS as readonly string[]).includes(action);
}

export function needsConfirm(
  doc: ConfirmPrefsDoc,
  action: ConfirmAction,
): boolean {
  if (isLockedConfirmAction(action)) return true;
  const set = doc.confirm[action];
  if (typeof set === 'boolean') return set;
  return CONFIRM_DEFAULTS[action] ?? true;
}

export function resolveConfirmPrefs(raw: unknown): ConfirmPrefsDoc {
  const parsed = confirmPrefsDoc.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_CONFIRM_PREFS;
}

export function withConfirm(
  doc: ConfirmPrefsDoc,
  action: ToggleableConfirmAction,
  on: boolean,
): ConfirmPrefsDoc {
  return { ...doc, confirm: { ...doc.confirm, [action]: on } };
}

export function needsRiskNotice(
  doc: ConfirmPrefsDoc,
  action: ToggleableConfirmAction,
): boolean {
  return !doc.acked.includes(action);
}

export function toggleConfirm(
  doc: ConfirmPrefsDoc,
  action: ConfirmAction,
  next: boolean,
): ConfirmPrefsDoc | 'ask' | null {
  if (isLockedConfirmAction(action)) return null;
  if (!next && needsRiskNotice(doc, action)) return 'ask';
  return withConfirm(doc, action, next);
}

export function turnOffAcked(
  doc: ConfirmPrefsDoc,
  action: ToggleableConfirmAction,
): ConfirmPrefsDoc {
  return withConfirm(withAcked(doc, action), action, false);
}

export function withAcked(
  doc: ConfirmPrefsDoc,
  action: ToggleableConfirmAction,
): ConfirmPrefsDoc {
  if (doc.acked.includes(action)) return doc;
  return { ...doc, acked: [...doc.acked, action] };
}

interface ConfirmPrefsState {
  doc: ConfirmPrefsDoc;
}

const useConfirmPrefsStore = create<ConfirmPrefsState>(() => ({
  doc: EMPTY_CONFIRM_PREFS,
}));

let channel: {
  cache: KeyValueStore | null;
  remote: RemoteChartStore | null;
  touched: boolean;
} | null = null;

export function useNeedsConfirm(action: ConfirmAction): boolean {
  return useConfirmPrefsStore((s) => needsConfirm(s.doc, action));
}

export function needsConfirmNow(action: ConfirmAction): boolean {
  return needsConfirm(useConfirmPrefsStore.getState().doc, action);
}

export function useConfirmPrefs(): ConfirmPrefsDoc {
  return useConfirmPrefsStore((s) => s.doc);
}

export function updateConfirmPrefs(
  next: (doc: ConfirmPrefsDoc) => ConfirmPrefsDoc,
): void {
  const doc = next(useConfirmPrefsStore.getState().doc);
  useConfirmPrefsStore.setState({ doc });
  if (!channel) return;
  channel.touched = true;
  writeCache(channel.cache, doc);
  channel.remote?.write(CONFIRM_PREFS_KEY, doc);
  channel.remote?.flush();
}

function readCache(cache: KeyValueStore | null): ConfirmPrefsDoc {
  try {
    const raw = cache?.getItem(CONFIRM_PREFS_KEY);
    return raw == null
      ? EMPTY_CONFIRM_PREFS
      : resolveConfirmPrefs(JSON.parse(raw));
  } catch {
    return EMPTY_CONFIRM_PREFS;
  }
}

function writeCache(cache: KeyValueStore | null, doc: ConfirmPrefsDoc): void {
  try {
    cache?.setItem(CONFIRM_PREFS_KEY, JSON.stringify(doc));
  } catch {}
}

export async function pullConfirmPrefs(
  remote: RemoteChartStore,
  local: ConfirmPrefsDoc,
  stillWanted: () => boolean,
): Promise<ConfirmPrefsDoc | undefined> {
  if (remote.pending(CONFIRM_PREFS_KEY)) {
    remote.write(CONFIRM_PREFS_KEY, local);
    remote.flush();
    return undefined;
  }
  let got: Map<string, unknown>;
  try {
    got = await remote.read([CONFIRM_PREFS_KEY]);
  } catch {
    return undefined;
  }
  if (!stillWanted() || remote.pending(CONFIRM_PREFS_KEY)) return undefined;
  if (got.has(CONFIRM_PREFS_KEY)) {
    return resolveConfirmPrefs(got.get(CONFIRM_PREFS_KEY));
  }
  if (Object.keys(local.confirm).length > 0 || local.acked.length > 0) {
    remote.write(CONFIRM_PREFS_KEY, local);
    remote.flush();
  }
  return undefined;
}

export function useConfirmPrefsSync(): void {
  const { ready, authenticated, did } = useAuth();
  const scope = did ?? 'local';
  const online = ready && authenticated;
  useEffect(() => {
    const raw = browserStore();
    const cache = raw ? scopedStore(raw, scope) : null;
    const remote = online ? sharedRemoteChartStore(scope, cache) : null;
    const mine = { cache, remote, touched: false };
    channel = mine;
    const local = readCache(cache);
    useConfirmPrefsStore.setState({ doc: local });
    if (remote) {
      void pullConfirmPrefs(
        remote,
        local,
        () => channel === mine && !mine.touched,
      ).then((doc) => {
        if (!doc || channel !== mine || mine.touched) return;
        writeCache(cache, doc);
        useConfirmPrefsStore.setState({ doc });
      });
    }
    return () => {
      if (channel === mine) channel = null;
    };
  }, [scope, online]);
}
