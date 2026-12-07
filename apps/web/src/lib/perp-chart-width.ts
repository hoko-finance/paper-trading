import type { ChartGrid } from '@/lib/vela/chart-grids';

export function multiCellOf(grid: ChartGrid, sheet: boolean): boolean {
  return !sheet && grid !== '1';
}

export function spansWindow(p: {
  expanded: boolean;
  multiCell: boolean;
}): boolean {
  return p.expanded && p.multiCell;
}

export function pageWidthClass(wide: boolean): string | false {
  return !wide && 'max-w-360';
}
