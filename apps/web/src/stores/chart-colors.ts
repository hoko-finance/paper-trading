import {
  CHART_COLORS_KEY,
  type ChartColorsDoc,
  chartColorsDoc,
} from '@hoko/schemas';
import { useEffect, useMemo } from 'react';
import { create } from 'zustand';
import { useAuth } from '@/lib/auth';
import { type ChartUpDownPref, resolveChartUpDown } from '@/lib/chart-up-down';
import {
  browserStore,
  type KeyValueStore,
  type RemoteChartStore,
  scopedStore,
} from '@/lib/vela/chart-persistence';
import { sharedRemoteChartStore } from '@/lib/vela/chart-remote';

export const EMPTY_CHART_COLORS: ChartColorsDoc = {};

export function resolveChartColorsDoc(raw: unknown): ChartColorsDoc {
  const parsed = chartColorsDoc.safeParse(raw);
  return parsed.success ? parsed.data : EMPTY_CHART_COLORS;
}

const useChartColorsStore = create<{ doc: ChartColorsDoc }>(() => ({
  doc: EMPTY_CHART_COLORS,
}));

let channel: {
  cache: KeyValueStore | null;
  remote: RemoteChartStore | null;
  touched: boolean;
} | null = null;

export function useChartUpDown(): ChartUpDownPref {
  const doc = useChartColorsStore((s) => s.doc);
  return useMemo(() => resolveChartUpDown(doc), [doc]);
}

export function updateChartColors(patch: Partial<ChartUpDownPref>): void {
  const doc = resolveChartColorsDoc({
    ...useChartColorsStore.getState().doc,
    ...patch,
  });
  useChartColorsStore.setState({ doc });
  if (!channel) return;
  channel.touched = true;
  writeCache(channel.cache, doc);
  channel.remote?.write(CHART_COLORS_KEY, doc);
}

export function replaceChartColors(pref: ChartUpDownPref): void {
  const doc = resolveChartColorsDoc(pref);
  useChartColorsStore.setState({ doc });
  if (!channel) return;
  channel.touched = true;
  writeCache(channel.cache, doc);
  channel.remote?.write(CHART_COLORS_KEY, doc);
}

export function chartUpDownNow(): ChartUpDownPref {
  return resolveChartUpDown(useChartColorsStore.getState().doc);
}

function readCache(cache: KeyValueStore | null): ChartColorsDoc {
  try {
    const raw = cache?.getItem(CHART_COLORS_KEY);
    return raw == null
      ? EMPTY_CHART_COLORS
      : resolveChartColorsDoc(JSON.parse(raw));
  } catch {
    return EMPTY_CHART_COLORS;
  }
}

function writeCache(cache: KeyValueStore | null, doc: ChartColorsDoc): void {
  try {
    cache?.setItem(CHART_COLORS_KEY, JSON.stringify(doc));
  } catch {}
}

export async function pullChartColors(
  remote: RemoteChartStore,
  local: ChartColorsDoc,
  stillWanted: () => boolean,
): Promise<ChartColorsDoc | undefined> {
  if (remote.pending(CHART_COLORS_KEY)) {
    remote.write(CHART_COLORS_KEY, local);
    remote.flush();
    return undefined;
  }
  let got: Map<string, unknown>;
  try {
    got = await remote.read([CHART_COLORS_KEY]);
  } catch {
    return undefined;
  }
  if (!stillWanted() || remote.pending(CHART_COLORS_KEY)) return undefined;
  if (got.has(CHART_COLORS_KEY)) {
    return resolveChartColorsDoc(got.get(CHART_COLORS_KEY));
  }
  if (Object.keys(local).length > 0) {
    remote.write(CHART_COLORS_KEY, local);
    remote.flush();
  }
  return undefined;
}

export function useChartColorsSync(): void {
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
    useChartColorsStore.setState({ doc: local });
    if (remote) {
      void pullChartColors(
        remote,
        local,
        () => channel === mine && !mine.touched,
      ).then((doc) => {
        if (!doc || channel !== mine || mine.touched) return;
        writeCache(cache, doc);
        useChartColorsStore.setState({ doc });
      });
    }
    return () => {
      if (channel === mine) channel = null;
    };
  }, [scope, online]);
}
