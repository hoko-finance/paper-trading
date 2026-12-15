const LEGEND_KEY = 'hoko-vela-legend-folded:v1';
const PANE_KEY = 'hoko-vela-pane-maximized:v1';
const CELL_KEY = 'hoko-vela-cell-maximized:v1';
const EXPANDED_KEY = 'hoko-chart-expanded:v1';

const MAX_ENTRIES = 50;

export interface ViewStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

function defaultStorage(): ViewStorage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

function readRaw(key: string, store: ViewStorage | null): string | null {
  if (!store) return null;
  try {
    return store.getItem(key);
  } catch {
    return null;
  }
}

function writeRaw(
  key: string,
  value: string | null,
  store: ViewStorage | null,
): void {
  if (!store) return;
  try {
    if (value === null) store.removeItem(key);
    else store.setItem(key, value);
  } catch {}
}

function readMap(
  key: string,
  store: ViewStorage | null,
): Record<string, unknown> {
  const raw = readRaw(key, store);
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function writeMapEntry(
  key: string,
  entry: string,
  value: unknown,
  store: ViewStorage | null,
): void {
  const map = readMap(key, store);
  delete map[entry];
  if (value !== undefined) map[entry] = value;
  const keys = Object.keys(map);
  for (const k of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) {
    delete map[k];
  }
  writeRaw(key, Object.keys(map).length ? JSON.stringify(map) : null, store);
}

export type ChartScope = 'perp' | 'option' | 'markets';

export function cellViewKey(scope: ChartScope, cellId: string): string {
  return `${scope}:${cellId}`;
}

export function readLegendFolded(
  key: string,
  store = defaultStorage(),
): boolean | null {
  const v = readMap(LEGEND_KEY, store)[key];
  return typeof v === 'boolean' ? v : null;
}

export function writeLegendFolded(
  key: string,
  folded: boolean,
  store = defaultStorage(),
): void {
  writeMapEntry(LEGEND_KEY, key, folded, store);
}

export function readMaximizedPane(
  key: string,
  store = defaultStorage(),
): string | null {
  const v = readMap(PANE_KEY, store)[key];
  return typeof v === 'string' && v ? v : null;
}

export function writeMaximizedPane(
  key: string,
  paneId: string | null,
  store = defaultStorage(),
): void {
  writeMapEntry(PANE_KEY, key, paneId ?? undefined, store);
}

export type GridScope = 'perp' | 'markets';
const cellKeyOf = (scope: GridScope) =>
  scope === 'perp' ? CELL_KEY : `hoko-vela-cell-maximized:${scope}:v1`;

export function readMaximizedCell(
  store = defaultStorage(),
  scope: GridScope = 'perp',
): string | null {
  const v = readRaw(cellKeyOf(scope), store);
  return v ? v : null;
}

export function writeMaximizedCell(
  id: string | null,
  store = defaultStorage(),
  scope: GridScope = 'perp',
): void {
  writeRaw(cellKeyOf(scope), id, store);
}

export function readChartExpanded(store = defaultStorage()): boolean {
  return readRaw(EXPANDED_KEY, store) === '1';
}

export function writeChartExpanded(
  expanded: boolean,
  store = defaultStorage(),
): void {
  writeRaw(EXPANDED_KEY, expanded ? '1' : null, store);
}
