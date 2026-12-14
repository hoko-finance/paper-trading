import { MARKETS_STATE_KEY } from '@hoko/schemas';
import { api } from '@/lib/api';
import {
  browserStore,
  type KeyValueStore,
  scopedStore,
} from '@/lib/vela/chart-persistence';
import { stableJson } from '@/lib/vela/drawing-templates';

const PENDING = `${MARKETS_STATE_KEY}:pending`;
const DEBOUNCE_MS = 1500;
const OPEN_TIMEOUT_MS = 4000;

function docKey(doc: string): string {
  try {
    return stableJson(JSON.parse(doc));
  } catch {
    return doc;
  }
}

export interface MarketsStateRemote {
  get(): Promise<unknown>;
  put(
    value: unknown,
    keepalive: boolean,
  ): Promise<{ ok: boolean; status: number }>;
}

export const accountMarketsRemote: MarketsStateRemote = {
  async get() {
    const res = await api.preferences['chart-states'].$get(
      { query: { keys: MARKETS_STATE_KEY } },
      { init: { signal: AbortSignal.timeout(OPEN_TIMEOUT_MS) } },
    );
    if (!res.ok) throw new Error(`markets state ${res.status}`);
    const { states } = await res.json();
    return states.find((s) => s.key === MARKETS_STATE_KEY)?.value ?? null;
  },
  put: (value, keepalive) =>
    api.preferences['chart-states'].$put(
      { json: { key: MARKETS_STATE_KEY, value } },
      { init: { keepalive, signal: AbortSignal.timeout(10_000) } },
    ),
};

export type MarketsSaveFailure = 'retry' | 'rejected';

export interface MarketsStateStore {
  readonly initial: string | null;
  readonly storage: {
    get(key: string): string | null;
    set(key: string, value: string): void;
  };
  flush(): void;
  dispose(): void;
}

export async function openMarketsState(opts: {
  scope: string;
  remote?: MarketsStateRemote;
  store?: KeyValueStore | null;
  onFailure?: (f: MarketsSaveFailure) => void;
  schedule?: (fn: () => void, ms: number) => () => void;
}): Promise<MarketsStateStore> {
  const remote = opts.remote ?? accountMarketsRemote;
  const raw = opts.store === undefined ? browserStore() : opts.store;
  const cache = raw ? scopedStore(raw, opts.scope) : null;
  const schedule =
    opts.schedule ??
    ((fn, ms) => {
      const id = setTimeout(fn, ms);
      return () => clearTimeout(id);
    });
  const read = (k: string) => {
    try {
      return cache?.getItem(k) ?? null;
    } catch {
      return null;
    }
  };
  const write = (k: string, v: string | null) => {
    try {
      if (v === null) cache?.removeItem(k);
      else cache?.setItem(k, v);
    } catch {}
  };

  const local = read(MARKETS_STATE_KEY);
  const pending = read(PENDING) === '1';
  let server: unknown = null;
  let serverOk = false;
  try {
    server = await remote.get();
    serverOk = true;
  } catch {}

  let initial: string | null;
  let pushInitial = false;
  if (pending && local !== null) {
    initial = local;
    pushInitial = true;
  } else if (serverOk && server !== null && server !== undefined) {
    initial = JSON.stringify(server);
    write(MARKETS_STATE_KEY, initial);
  } else {
    initial = local;
    pushInitial = serverOk && local !== null;
  }

  let latest: string | null = pushInitial ? initial : null;
  let currentKey = initial === null ? null : docKey(initial);
  let cancelTimer: (() => void) | null = null;
  let disposed = false;

  const send = (keepalive: boolean) => {
    cancelTimer?.();
    cancelTimer = null;
    const doc = latest;
    if (doc === null) return;
    let value: unknown;
    try {
      value = JSON.parse(doc);
    } catch {
      latest = null;
      return;
    }
    const put = remote
      .put(value, keepalive)
      .catch((e: unknown) =>
        keepalive ? remote.put(value, false) : Promise.reject(e),
      );
    void put.then(
      (res) => {
        if (res.ok) {
          if (latest === doc) {
            latest = null;
            write(PENDING, null);
          }
          return;
        }
        if (res.status >= 500 || res.status === 401 || res.status === 429) {
          opts.onFailure?.('retry');
          return;
        }
        if (latest === doc) latest = null;
        opts.onFailure?.('rejected');
      },
      () => opts.onFailure?.('retry'),
    );
  };

  const onHide = () => {
    if (document.visibilityState === 'hidden') send(true);
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', onHide);
  }
  if (pushInitial) cancelTimer = schedule(() => send(false), DEBOUNCE_MS);

  return {
    initial,
    storage: {
      get: () => initial,
      set: (_key, value) => {
        if (disposed) return;
        const key = docKey(value);
        if (key === currentKey) return;
        currentKey = key;
        initial = value;
        latest = value;
        write(MARKETS_STATE_KEY, value);
        write(PENDING, '1');
        cancelTimer?.();
        cancelTimer = schedule(() => send(false), DEBOUNCE_MS);
      },
    },
    flush: () => send(true),
    dispose: () => {
      if (disposed) return;
      send(true);
      disposed = true;
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onHide);
      }
    },
  };
}
