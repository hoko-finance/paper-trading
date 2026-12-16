import {
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Switch,
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@hoko/ui';
import { lazy, Suspense, useId, useState, useSyncExternalStore } from 'react';
import {
  ChartPickLineToggleRow,
  ConfirmSettingsHeader,
  ConfirmSettingsList,
} from '@/components/confirm-settings';
import { DraftRiskSettings } from '@/components/draft-risk-settings';
import {
  MODAL_GUTTER,
  MODAL_GUTTER_SCROLL,
  MODAL_HEAD,
  MODAL_SCROLL,
  ModalSheet,
} from '@/components/modal-sheet';
import { QuickTradeToggleRow } from '@/components/quick-trade-toggle';
import { SettingLabel } from '@/components/setting-label';
import { SettingsGroup } from '@/components/settings-group';
import { SlippageSettingRow } from '@/components/slippage-setting';
import {
  AlertSoundToggleRow,
  FillSoundToggleRow,
  SilentModeSoundRow,
  TpslSoundToggleRow,
} from '@/components/sound-toggles';
import { type MessageKey, t } from '@/i18n';
import { BRAND } from '@/lib/product-brand';
import type { ChartShortcuts } from '@/lib/vela/chart-shortcuts';
import type {
  ChartVisibility,
  VisibilityKind,
} from '@/lib/vela/chart-visibility';
import { favoritesBarShown } from '@/lib/vela/drawing-favorites';
import {
  type PerpChartLayers,
  resolveTpSplitPct,
  TP_SPLIT_PCTS,
  usePerpChartLayers,
  usePerpTpSplitPct,
  useUiStore,
} from '@/stores/ui';

export const TRADE_SETTINGS_TABS = [
  'chart',
  'orders',
  'shortcuts',
  'presets',
] as const;
export type TradeSettingsTab = (typeof TRADE_SETTINGS_TABS)[number];

const WATCH_TABS: readonly TradeSettingsTab[] = ['chart', 'shortcuts'];
const WATCH_LAYERS: ReadonlySet<string> = new Set(['symbolWatermark']);

const TAB_LABEL = {
  chart: 'perp-trade-settings-tab-chart',
  orders: 'perp-trade-settings-tab-orders',
  shortcuts: 'perp-trade-settings-tab-shortcuts',
  presets: 'perp-trade-settings-tab-presets',
} as const satisfies Record<TradeSettingsTab, MessageKey>;

const VISIBILITY_ROWS: readonly {
  kind: VisibilityKind;
  label: MessageKey;
  hint: MessageKey;
}[] = [
  {
    kind: 'indicators',
    label: 'perp-chart-indicators',
    hint: 'perp-chart-indicators-hint',
  },
  {
    kind: 'drawings',
    label: 'perp-chart-drawings',
    hint: 'perp-chart-drawings-hint',
  },
];

const NO_VISIBILITY = {
  subscribe: () => () => {},
  snapshot: () => null,
};

interface LayerRow {
  layer: keyof PerpChartLayers;
  label: MessageKey;
  hint: MessageKey;
  desktopOnly?: boolean;
  sheetOnly?: boolean;
  paperOnly?: boolean;
}

const TRADING_LAYER_ROWS: readonly LayerRow[] = [
  {
    layer: 'entryButtons',
    label: 'perp-chart-entry-buttons',
    hint: 'perp-chart-entry-buttons-hint',
    desktopOnly: true,
  },
];

const DISPLAY_LAYER_ROWS: readonly LayerRow[] = [
  {
    layer: 'orders',
    label: 'perp-chart-open-orders',
    hint: 'perp-chart-open-orders-hint',
  },
  {
    layer: 'positions',
    label: 'perp-chart-positions',
    hint: 'perp-chart-positions-hint',
  },
  {
    layer: 'sheetLines',
    label: 'perp-chart-sheet-lines',
    hint: 'perp-chart-sheet-lines-hint',
    sheetOnly: true,
  },
  {
    layer: 'breakeven',
    label: 'perp-chart-break-even-price',
    hint: 'perp-chart-break-even-price-hint',
  },
  {
    layer: 'tpsl',
    label: 'perp-chart-tpsl',
    hint: 'perp-chart-tpsl-hint',
  },
  { layer: 'fills', label: 'perp-chart-fills', hint: 'perp-chart-fills-hint' },
  {
    layer: 'highLow',
    label: 'perp-chart-high-low',
    hint: 'perp-chart-high-low-hint',
  },
  {
    layer: 'bidAskLabels',
    label: 'perp-chart-bid-ask-labels',
    hint: 'perp-chart-bid-ask-labels-hint',
  },
  {
    layer: 'bidAskLines',
    label: 'perp-chart-bid-ask-lines',
    hint: 'perp-chart-bid-ask-lines-hint',
  },
  {
    layer: 'symbolWatermark',
    label: 'perp-chart-symbol-watermark',
    hint: 'perp-chart-symbol-watermark-hint',
  },
  {
    layer: 'paperWatermark',
    label: 'paper-chart-watermark-toggle',
    hint: 'paper-chart-watermark-toggle-hint',
    paperOnly: true,
  },
];

export interface TradeSettingsChartContext {
  sheet: boolean;
  visibility?: ChartVisibility | undefined;
  trading?: boolean;
  shortcuts?: ChartShortcuts | undefined;
}

export function TradeSettingsDialog({
  initialTab,
  chart,
  onClose,
}: {
  initialTab: TradeSettingsTab;
  chart: TradeSettingsChartContext;
  onClose: () => void;
}) {
  const tabs: readonly TradeSettingsTab[] =
    chart.trading === false ? WATCH_TABS : TRADE_SETTINGS_TABS;
  const [tab, setTab] = useState<TradeSettingsTab>(
    tabs.includes(initialTab) ? initialTab : 'chart',
  );
  const [shortcutsBusy, setShortcutsBusy] = useState(false);
  const [tabsByPointer, setTabsByPointer] = useState(false);
  return (
    <ModalSheet
      onClose={onClose}
      dismissible={!shortcutsBusy}
      className='h-[85svh] md:h-[min(720px,85svh)] md:w-[520px]'
    >
      <Tabs
        value={tab}
        onValueChange={(v) => {
          const next = tabs.find((x) => x === v);
          if (next) setTab(next);
        }}
        className='min-h-0 flex-1 gap-0'
      >
        <div className={cn(MODAL_HEAD, MODAL_GUTTER, 'pb-3')}>
          <h2 className='pr-10 font-semibold text-base'>
            {t(
              chart.trading === false
                ? 'perp-chart-settings'
                : 'perp-trade-settings',
            )}
          </h2>
          <p className='mt-1 text-muted-foreground text-xs'>
            {t('perp-trade-settings-desc')}
          </p>
          <TabsList
            className='mt-3 w-full'
            data-pointer={tabsByPointer ? '' : undefined}
            onPointerDown={() => setTabsByPointer(true)}
            onKeyDown={() => setTabsByPointer(false)}
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
                setTabsByPointer(false);
              }
            }}
          >
            {tabs.map((k) => (
              <TabsTrigger key={k} value={k} className={TAB_TRIGGER}>
                {t(TAB_LABEL[k])}
              </TabsTrigger>
            ))}
          </TabsList>
        </div>
        {tab === 'shortcuts' ? (
          <TabsContent value='shortcuts' className='flex min-h-0 flex-col'>
            <ShortcutsTab
              shortcuts={chart.shortcuts}
              onBusyChange={setShortcutsBusy}
            />
          </TabsContent>
        ) : (
          <div
            key={tab}
            className={cn(
              MODAL_SCROLL,
              MODAL_GUTTER_SCROLL,
              'pb-[max(1rem,env(safe-area-inset-bottom))]',
            )}
          >
            <TabsContent value='chart'>
              <ChartTab chart={chart} />
            </TabsContent>
            <TabsContent value='orders'>
              <OrdersTab />
            </TabsContent>
            <TabsContent value='presets'>
              <PresetsTab />
            </TabsContent>
          </div>
        )}
      </Tabs>
    </ModalSheet>
  );
}

const TAB_TRIGGER = cn(
  'text-xs',
  'focus-visible:border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/40',
  'group-data-[pointer]/tabs-list:focus-visible:ring-0',
);

function ChartTab({ chart }: { chart: TradeSettingsChartContext }) {
  const id = useId();
  const { sheet, visibility } = chart;
  const trading = chart.trading !== false;
  const layers = usePerpChartLayers();
  const shown = useSyncExternalStore(
    (visibility ?? NO_VISIBILITY).subscribe,
    (visibility ?? NO_VISIBILITY).snapshot,
  );
  const setLayer = useUiStore((s) => s.setPerpChartLayer);
  const applies = (r: LayerRow) =>
    (!r.paperOnly || BRAND.paper) && (sheet ? !r.desktopOnly : !r.sheetOnly);
  const layerRow = (r: LayerRow) => (
    <div key={r.layer} className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={`${id}-${r.layer}`}
        label={t(r.label)}
        help={t(r.hint)}
      />
      <Switch
        id={`${id}-${r.layer}`}
        checked={layers[r.layer]}
        onCheckedChange={(on) => setLayer(r.layer, on)}
      />
    </div>
  );
  return (
    <>
      {trading ? (
        <SettingsGroup title={t('perp-trade-settings-chart-trading')}>
          <QuickTradeToggleRow id={`${id}-quick-trade`} />
          {sheet ? null : <ChartPickLineToggleRow id={`${id}-pick-line`} />}
          {TRADING_LAYER_ROWS.filter(applies).map(layerRow)}
        </SettingsGroup>
      ) : null}
      <SettingsGroup title={t('perp-trade-settings-chart-display')}>
        {shown && visibility
          ? VISIBILITY_ROWS.map((r) => (
              <div
                key={r.kind}
                className='flex items-center justify-between gap-4 py-3'
              >
                <SettingLabel
                  htmlFor={`${id}-${r.kind}`}
                  label={t(r.label)}
                  help={t(r.hint)}
                />
                <Switch
                  id={`${id}-${r.kind}`}
                  checked={shown[r.kind] !== 'hidden'}
                  disabled={shown[r.kind] === 'empty'}
                  onCheckedChange={(on) => visibility.set(r.kind, on)}
                />
              </div>
            ))
          : null}
        {DISPLAY_LAYER_ROWS.filter((r) =>
          trading ? applies(r) : WATCH_LAYERS.has(r.layer),
        ).map(layerRow)}
        <FavoritesBarToggleRow id={`${id}-favorites-bar`} />
        <IndicatorsAboveToggleRow id={`${id}-indicators-above`} />
      </SettingsGroup>
    </>
  );
}

function FavoritesBarToggleRow({ id }: { id: string }) {
  const shown = useUiStore((s) =>
    favoritesBarShown(s.perpDrawingFavoritesBarShown),
  );
  const setShown = useUiStore((s) => s.setPerpDrawingFavoritesBarShown);
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-chart-favorites-bar')}
        help={t('perp-chart-favorites-bar-hint')}
      />
      <Switch id={id} checked={shown} onCheckedChange={setShown} />
    </div>
  );
}

function IndicatorsAboveToggleRow({ id }: { id: string }) {
  const on = useUiStore((s) => s.perpIndicatorsAboveCandles === true);
  const setOn = useUiStore((s) => s.setPerpIndicatorsAboveCandles);
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-chart-indicators-above')}
        help={t('perp-chart-indicators-above-hint')}
      />
      <Switch id={id} checked={on} onCheckedChange={setOn} />
    </div>
  );
}

function OrdersTab() {
  const id = useId();
  return (
    <>
      <section className='pt-1'>
        <ConfirmSettingsHeader />
        <ConfirmSettingsList />
      </section>
      <SettingsGroup title={t('perp-trade-settings-feedback')}>
        <FillSoundToggleRow id={`${id}-fill-sound`} />
        <AlertSoundToggleRow id={`${id}-alert-sound`} />
        <TpslSoundToggleRow id={`${id}-tpsl-sound`} />
        <SilentModeSoundRow id={`${id}-silent-mode-sound`} />
      </SettingsGroup>
    </>
  );
}

const ShortcutsPanel = lazy(() =>
  import('@/lib/vela/shortcuts-panel').then((m) => ({
    default: m.ShortcutsPanel,
  })),
);

const NO_SHORTCUTS = {
  subscribe: () => () => {},
  workspace: () => null,
};

function ShortcutsTab({
  shortcuts,
  onBusyChange,
}: {
  shortcuts: ChartShortcuts | undefined;
  onBusyChange: (busy: boolean) => void;
}) {
  const bridge = shortcuts ?? NO_SHORTCUTS;
  const ws = useSyncExternalStore(bridge.subscribe, bridge.workspace);
  const intro = (
    <p className='mb-3 text-muted-foreground text-xs leading-relaxed'>
      {t('perp-trade-settings-shortcuts-desc')}
    </p>
  );
  if (!ws) {
    return (
      <div
        className={cn(
          MODAL_SCROLL,
          MODAL_GUTTER_SCROLL,
          'pt-1 pb-[max(1rem,env(safe-area-inset-bottom))]',
        )}
      >
        {intro}
        <p className='text-faint text-xs'>
          {t('perp-trade-settings-shortcuts-no-chart')}
        </p>
      </div>
    );
  }
  return (
    <Suspense fallback={null}>
      <ShortcutsPanel
        keymap={ws.keymap}
        i18n={ws.i18n}
        header={intro}
        headClassName='pt-1 md:pt-1'
        onBusyChange={onBusyChange}
      />
    </Suspense>
  );
}

function PresetsTab() {
  const id = useId();
  return (
    <>
      <SettingsGroup
        title={t('perp-trade-settings-draft-risk')}
        desc={t('perp-trade-settings-draft-risk-desc')}
      >
        <DraftRiskSettings id={`${id}-draft-risk`} />
      </SettingsGroup>
      <SettingsGroup title={t('perp-trade-settings-drag-tp')}>
        <TpSplitRatioRow id={`${id}-split-ratio`} />
      </SettingsGroup>
      <SettingsGroup title={t('perp-trade-settings-execution')}>
        <SlippageSettingRow id={`${id}-slippage`} />
      </SettingsGroup>
    </>
  );
}

function TpSplitRatioRow({ id }: { id: string }) {
  const splitPct = usePerpTpSplitPct();
  const setSplitPct = useUiStore((s) => s.setPerpTpSplitPct);
  return (
    <div className='flex items-center justify-between gap-4 py-3'>
      <SettingLabel
        htmlFor={id}
        label={t('perp-chart-split-ratio')}
        help={t('perp-chart-split-ratio-hint')}
      />
      <Select
        value={String(splitPct)}
        onValueChange={(v) => setSplitPct(resolveTpSplitPct(Number(v)))}
      >
        <SelectTrigger id={id} className='w-20 shrink-0 font-mono text-xs'>
          <SelectValue />
        </SelectTrigger>
        <SelectContent align='end'>
          {TP_SPLIT_PCTS.map((p) => (
            <SelectItem key={p} value={String(p)} className='font-mono text-xs'>
              {p}%
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}
