import { Settings2 } from 'lucide-react';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { ActionHint } from '@/components/hint';
import { TradeSettingsDialog } from '@/components/trade-settings-dialog';
import { t } from '@/i18n';
import { useAuth } from '@/lib/auth';
import { ChartLayersSync } from '@/lib/vela/chart-layers-sync';
import {
  ChartLayoutSync,
  type LayoutDoc,
  sharedChartLayoutState,
} from '@/lib/vela/chart-layout-sync';
import {
  browserStore,
  type KeyValueStore,
  scopedStore,
} from '@/lib/vela/chart-persistence';
import {
  ChartPrefsSync,
  PREFS_MIGRATED_KEY,
} from '@/lib/vela/chart-prefs-sync';
import {
  type SyncedRemoteChartStore,
  sharedRemoteChartStore,
} from '@/lib/vela/chart-remote';
import { resolveSessionMode } from '@/lib/vela/chart-session';
import type { ChartShortcuts } from '@/lib/vela/chart-shortcuts';
import type { ChartVisibility } from '@/lib/vela/chart-visibility';
import {
  QuickTradePrefsSync,
  useQuickTradePrefsStore,
} from '@/lib/vela/quick-trade-prefs';
import {
  perpChartPrefsOf,
  resolvePerpChartLayers,
  useUiStore,
} from '@/stores/ui';

export function PerpChartSettings({
  sheet,
  visibility,
  shortcuts,
}: {
  sheet?: boolean;
  visibility?: ChartVisibility;
  shortcuts?: ChartShortcuts;
}) {
  const [open, setOpen] = useState<'gear' | 'shortcuts' | null>(null);
  useEffect(
    () => shortcuts?.setOpener(() => setOpen('shortcuts')),
    [shortcuts],
  );
  const label = t('perp-chart-settings');
  return (
    <>
      <ActionHint text={label}>
        <button
          type='button'
          aria-label={label}
          onClick={() => setOpen('gear')}
          className='tap-area hover:text-foreground'
        >
          <Settings2 size={sheet ? 14 : 12} />
        </button>
      </ActionHint>
      {open ? (
        <TradeSettingsDialog
          initialTab={open === 'shortcuts' ? 'shortcuts' : 'chart'}
          chart={{ sheet: Boolean(sheet), visibility, shortcuts }}
          onClose={() => {
            setOpen(null);
            if (open === 'shortcuts') shortcuts?.refocus();
          }}
        />
      ) : null}
    </>
  );
}

export function useChartLayersSync(): void {
  useAccountSync((remote) => {
    const sync = new ChartLayersSync(
      {
        get: () =>
          resolvePerpChartLayers(useUiStore.getState().perpChartLayers),
        set: (layers) => useUiStore.setState({ perpChartLayers: layers }),
        onChange: (cb) =>
          useUiStore.subscribe((st, prev) => {
            if (st.perpChartLayers !== prev.perpChartLayers) {
              cb(resolvePerpChartLayers(st.perpChartLayers));
            }
          }),
      },
      remote,
    );
    return sync;
  });
}

export function useChartPrefsSync(): void {
  useAccountSync((remote, raw) => {
    const sync = new ChartPrefsSync(
      {
        get: () => perpChartPrefsOf(useUiStore.getState()),
        set: (p) =>
          useUiStore.setState({
            perpDefaultTimeframe: p.defaultTimeframe,
            perpChartStyle: p.chartStyle,
            perpPinnedTimeframes: p.pinnedTimeframes,
            perpCandlePriceType: p.candlePriceType,
            perpChartSession: resolveSessionMode(p.chartSession),
            perpDrawingFavorites: p.drawingFavorites,
            perpIndicatorFavorites: p.indicatorFavorites,
            perpShortcutOverrides: p.shortcutOverrides,
            perpDrawingTemplates: p.drawingTemplates,
            perpIndicatorPresets: p.indicatorPresets,
            perpTpSplitPct: p.tpSplitPct,
          }),
        onChange: (cb) =>
          useUiStore.subscribe((st, prev) => {
            if (
              st.perpDefaultTimeframe !== prev.perpDefaultTimeframe ||
              st.perpChartStyle !== prev.perpChartStyle ||
              st.perpPinnedTimeframes !== prev.perpPinnedTimeframes ||
              st.perpCandlePriceType !== prev.perpCandlePriceType ||
              st.perpChartSession !== prev.perpChartSession ||
              st.perpDrawingFavorites !== prev.perpDrawingFavorites ||
              st.perpIndicatorFavorites !== prev.perpIndicatorFavorites ||
              st.perpShortcutOverrides !== prev.perpShortcutOverrides ||
              st.perpDrawingTemplates !== prev.perpDrawingTemplates ||
              st.perpIndicatorPresets !== prev.perpIndicatorPresets ||
              st.perpTpSplitPct !== prev.perpTpSplitPct
            ) {
              cb(perpChartPrefsOf(st));
            }
          }),
      },
      remote,
      {
        done: () => {
          try {
            return raw == null || raw.getItem(PREFS_MIGRATED_KEY) != null;
          } catch {
            return true;
          }
        },
        mark: () => {
          try {
            raw?.setItem(PREFS_MIGRATED_KEY, '1');
          } catch {}
        },
      },
    );
    return sync;
  });
}

export function useQuickTradePrefsSync(): void {
  useAccountSync(
    (remote) =>
      new QuickTradePrefsSync(
        {
          get: () => useQuickTradePrefsStore.getState().prefs,
          set: (prefs) => useQuickTradePrefsStore.setState({ prefs }),
          onChange: (cb) =>
            useQuickTradePrefsStore.subscribe((st, prev) => {
              if (st.prefs !== prev.prefs) cb(st.prefs);
            }),
        },
        remote,
      ),
  );
}

export function useChartLayout(
  readOnly: boolean,
): [LayoutDoc, (doc: LayoutDoc) => void] {
  const scope = useAuth().did ?? 'local';
  const state = useMemo(() => {
    const raw = browserStore();
    return sharedChartLayoutState(scope, raw ? scopedStore(raw, scope) : null);
  }, [scope]);
  const doc = useSyncExternalStore(state.subscribe, state.get);
  useAccountSync(
    (remote) =>
      new ChartLayoutSync(
        {
          get: state.get,
          set: (d) => state.set(d),
          onChange: state.subscribe,
        },
        remote,
        { readOnly },
      ),
  );
  const set = useCallback(
    (d: LayoutDoc) => {
      if (!readOnly) state.set(d);
    },
    [state, readOnly],
  );
  return [doc, set];
}

function useAccountSync(
  make: (
    remote: SyncedRemoteChartStore,
    raw: KeyValueStore | null,
  ) => {
    pull(): Promise<void>;
    flush(keepalive: boolean): void;
    dispose(): void;
  },
): void {
  const scope = useAuth().did ?? 'local';
  const makeRef = useRef(make);
  makeRef.current = make;
  useEffect(() => {
    const raw = browserStore();
    const remote = sharedRemoteChartStore(
      scope,
      raw ? scopedStore(raw, scope) : null,
    );
    const sync = makeRef.current(remote, raw);
    void sync.pull();
    const flush = () => sync.flush(true);
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', onVisibility);
      sync.dispose();
    };
  }, [scope]);
}
