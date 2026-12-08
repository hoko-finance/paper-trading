import {
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  useRef,
  useState,
} from 'react';
import {
  type Bounds,
  type Rect,
  type ResizeDir,
  resizeCursor,
  resizeRect,
  type Size,
} from './geometry';

export interface FloatingResizeOptions {
  rect: Rect;
  bounds: Bounds;
  min: Size;
  onCommit: (rect: Rect) => void;
}

export interface FloatingResize {
  live: Rect | null;
  grip: (dir: ResizeDir) => {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
    style: CSSProperties;
  };
}

export function useFloatingResize(o: FloatingResizeOptions): FloatingResize {
  const [live, setLive] = useState<Rect | null>(null);
  const active = useRef<{
    dir: ResizeDir;
    id: number;
    x0: number;
    y0: number;
    start: Rect;
    last: Rect;
  } | null>(null);
  const grip = (dir: ResizeDir) => ({
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.currentTarget.setPointerCapture?.(e.pointerId);
      active.current = {
        dir,
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        start: o.rect,
        last: o.rect,
      };
      setLive(o.rect);
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const a = active.current;
      if (!a || a.id !== e.pointerId) return;
      a.last = resizeRect(
        a.start,
        a.dir,
        e.clientX - a.x0,
        e.clientY - a.y0,
        o.bounds,
        o.min,
      );
      setLive(a.last);
    },
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => {
      const a = active.current;
      if (!a || a.id !== e.pointerId) return;
      active.current = null;
      setLive(null);
      const { start, last } = a;
      if (
        last.x !== start.x ||
        last.y !== start.y ||
        last.width !== start.width ||
        last.height !== start.height
      ) {
        o.onCommit(last);
      }
    },
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => {
      const a = active.current;
      if (!a || a.id !== e.pointerId) return;
      active.current = null;
      setLive(null);
      o.onCommit(a.last);
    },
    style: { cursor: resizeCursor(dir) },
  });
  return { live, grip };
}
