import {
  DISPLAY_PREFS_KEY,
  type DisplayPrefsDoc,
  type DisplayTimeZone,
  displayPrefsDoc,
} from '@hoko/schemas';
import { useEffect } from 'react';
import { create } from 'zustand';
import { useAuth } from '@/lib/auth';
import { setDisplayTimeZone } from '@/lib/display-time';
import {
  browserStore,
  type KeyValueStore,
  type RemoteChartStore,
  scopedStore,
} from '@/lib/vela/chart-persistence';
import { sharedRemoteChartStore } from '@/lib/vela/chart-remote';

export const EMPTY_DISPLAY_PREFS: DisplayPrefsDoc = {};

export function resolveDisplayPrefsDoc(raw: unknown): DisplayPrefsDoc {
  const parsed = displayPrefsDoc.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_DISPLAY_PREFS;
}

const useDisplayPrefsStore = create<{ doc: DisplayPrefsDoc }>(() => ({
  doc: EMPTY_DISPLAY_PREFS,
}));

function apply(doc: DisplayPrefsDoc): void {
  setDisplayTimeZone(doc.timeZone);
  useDisplayPrefsStore.setState({ doc });
}

let channel: {
  cache: KeyValueStore | null;
  remote: RemoteChartStore | null;
  touched: boolean;
} | null = null;

export function useDisplayTimeZoneChoice(): DisplayTimeZone {
  return useDisplayPrefsStore((s) => s.doc.timeZone ?? 'browser');
}

export function updateDisplayTimeZone(tz: DisplayTimeZone): void {
  const doc = resolveDisplayPrefsDoc(tz === 'browser' ? {} : { timeZone: tz });
  apply(doc);
  if (!channel) return;
  channel.touched = true;
  writeCache(channel.cache, doc);
  channel.remote?.write(DISPLAY_PREFS_KEY, doc);
  channel.remote?.flush();
}

function readCache(cache: KeyValueStore | null): DisplayPrefsDoc {
  try {
    const raw = cache?.getItem(DISPLAY_PREFS_KEY);
    return raw == null
      ? EMPTY_DISPLAY_PREFS
      : resolveDisplayPrefsDoc(JSON.parse(raw));
  } catch {
    return EMPTY_DISPLAY_PREFS;
  }
}

function writeCache(cache: KeyValueStore | null, doc: DisplayPrefsDoc): void {
  try {
    cache?.setItem(DISPLAY_PREFS_KEY, JSON.stringify(doc));
  } catch {}
}

export async function pullDisplayPrefs(
  remote: RemoteChartStore,
  local: DisplayPrefsDoc,
  stillWanted: () => boolean,
): Promise<DisplayPrefsDoc | undefined> {
  if (remote.pending(DISPLAY_PREFS_KEY)) {
    remote.write(DISPLAY_PREFS_KEY, local);
    remote.flush();
    return undefined;
  }
  let got: Map<string, unknown>;
  try {
    got = await remote.read([DISPLAY_PREFS_KEY]);
  } catch {
    return undefined;
  }
  if (!stillWanted() || remote.pending(DISPLAY_PREFS_KEY)) return undefined;
  if (got.has(DISPLAY_PREFS_KEY)) {
    return resolveDisplayPrefsDoc(got.get(DISPLAY_PREFS_KEY));
  }
  if (Object.keys(local).length > 0) {
    remote.write(DISPLAY_PREFS_KEY, local);
    remote.flush();
  }
  return undefined;
}

export function useDisplayPrefsSync(): void {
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
    apply(local);
    if (remote) {
      void pullDisplayPrefs(
        remote,
        local,
        () => channel === mine && !mine.touched,
      ).then((doc) => {
        if (!doc || channel !== mine || mine.touched) return;
        writeCache(cache, doc);
        apply(doc);
      });
    }
    return () => {
      if (channel === mine) channel = null;
    };
  }, [scope, online]);
}
