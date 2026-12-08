export interface Pos {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export type Rect = Pos & Size;

export interface Bounds {
  left?: number;
  top?: number;
  width: number;
  height: number;
}

export function clampFloatPos(pos: Pos, bounds: Bounds, size: Size): Pos {
  const minX = bounds.left ?? 0;
  const minY = bounds.top ?? 0;
  const maxX = Math.max(minX, minX + bounds.width - size.width);
  const maxY = Math.max(minY, minY + bounds.height - size.height);
  return {
    x: Math.min(Math.max(minX, Math.round(pos.x)), maxX),
    y: Math.min(Math.max(minY, Math.round(pos.y)), maxY),
  };
}

export function clampFloatSize(size: Size, bounds: Bounds, min: Size): Size {
  const bound = (v: number, lo: number, hi: number) =>
    Math.round(Math.max(lo, Math.min(v, hi)));
  return {
    width: bound(size.width, min.width, bounds.width),
    height: bound(size.height, min.height, bounds.height),
  };
}

export function clampFloatRect(rect: Rect, bounds: Bounds, min: Size): Rect {
  const size = clampFloatSize(rect, bounds, min);
  return { ...clampFloatPos(rect, bounds, size), ...size };
}

export type ResizeDir = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

export const RESIZE_DIRS: readonly ResizeDir[] = [
  'n',
  's',
  'e',
  'w',
  'ne',
  'nw',
  'se',
  'sw',
];

export function resizeCursor(dir: ResizeDir): string {
  switch (dir) {
    case 'n':
    case 's':
      return 'ns-resize';
    case 'e':
    case 'w':
      return 'ew-resize';
    case 'nw':
    case 'se':
      return 'nwse-resize';
    case 'ne':
    case 'sw':
      return 'nesw-resize';
  }
}

export function resizeRect(
  start: Rect,
  dir: ResizeDir,
  dx: number,
  dy: number,
  bounds: Bounds,
  min: Size,
): Rect {
  const areaLeft = bounds.left ?? 0;
  const areaTop = bounds.top ?? 0;
  const areaRight = areaLeft + bounds.width;
  const areaBottom = areaTop + bounds.height;
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  if (dir.includes('e')) {
    right = Math.min(Math.max(right + dx, left + min.width), areaRight);
    right = Math.max(right, left + min.width);
  } else if (dir.includes('w')) {
    left = Math.max(Math.min(left + dx, right - min.width), areaLeft);
    left = Math.min(left, right - min.width);
  }
  if (dir.includes('s')) {
    bottom = Math.min(Math.max(bottom + dy, top + min.height), areaBottom);
    bottom = Math.max(bottom, top + min.height);
  } else if (dir.includes('n')) {
    top = Math.max(Math.min(top + dy, bottom - min.height), areaTop);
    top = Math.min(top, bottom - min.height);
  }
  return {
    x: Math.round(left),
    y: Math.round(top),
    width: Math.round(right - left),
    height: Math.round(bottom - top),
  };
}
