import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from 'react';
import { type Bounds, clampFloatPos, type Pos, type Size } from './geometry';
import { floatViewportBounds } from './viewport';

const DRAG_SLOP = 3;

export interface FloatingDragOptions {
  elRef: RefObject<HTMLElement | null>;
  anchor?: () => HTMLElement | null | undefined;
  stored: Pos | null;
  fallback: (anchor: HTMLElement | null | undefined) => Pos;
  onCommit: (pos: Pos) => void;
  size?: Size;
}

export interface FloatingDrag {
  pos: Pos;
  origin: Pos;
  bounds: Required<Bounds>;
  dragging: boolean;
  handle: {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerUp: (e: ReactPointerEvent<HTMLElement>) => void;
    onPointerCancel: (e: ReactPointerEvent<HTMLElement>) => void;
  };
  relayout: () => void;
}

export function useFloatingDrag(o: FloatingDragOptions): FloatingDrag {
  const [dragPos, setDragPos] = useState<Pos | null>(null);
  const [, relayout] = useReducer((n: number) => n + 1, 0);
  const anchorRef = useRef(o.anchor);
  anchorRef.current = o.anchor;
  useLayoutEffect(() => {
    const box = anchorRef.current?.();
    const ro = box ? new ResizeObserver(relayout) : null;
    if (box) ro?.observe(box);
    window.addEventListener('resize', relayout);
    window.addEventListener('scroll', relayout, {
      capture: true,
      passive: true,
    });
    return () => {
      ro?.disconnect();
      window.removeEventListener('resize', relayout);
      window.removeEventListener('scroll', relayout, { capture: true });
    };
  }, []);

  const box = o.anchor?.();
  const boxRect = box?.getBoundingClientRect();
  const origin = { x: boxRect?.left ?? 0, y: boxRect?.top ?? 0 };
  const view = floatViewportBounds();
  const bounds: Required<Bounds> = {
    left: view.left - origin.x,
    top: view.top - origin.y,
    width: view.width,
    height: view.height,
  };
  const el = o.elRef.current;
  const size =
    o.size ?? (el ? { width: el.offsetWidth, height: el.offsetHeight } : null);
  const want = dragPos ?? o.stored ?? o.fallback(box);
  const pos =
    !size || (o.anchor && !box) ? want : clampFloatPos(want, bounds, size);

  const drag = useRef<{
    dx: number;
    dy: number;
    id: number;
    x0: number;
    y0: number;
    moved: boolean;
  } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.currentTarget.setPointerCapture?.(e.pointerId);
    drag.current = {
      dx: e.clientX - pos.x,
      dy: e.clientY - pos.y,
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      moved: false,
    };
    setDragPos(pos);
  };
  const onPointerMove = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    if (Math.abs(e.clientX - d.x0) + Math.abs(e.clientY - d.y0) > DRAG_SLOP) {
      d.moved = true;
    }
    setDragPos({ x: e.clientX - d.dx, y: e.clientY - d.dy });
  };
  const onPointerUp = (e: ReactPointerEvent<HTMLElement>) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    setDragPos(null);
    if (!d.moved) return;
    o.onCommit(pos);
  };
  return {
    pos,
    origin,
    bounds,
    dragging: dragPos !== null,
    handle: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onPointerCancel: onPointerUp,
    },
    relayout,
  };
}
