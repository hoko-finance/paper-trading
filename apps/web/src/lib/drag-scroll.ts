import { useEffect, useState } from 'react';

export const DRAG_SCROLL_SLOP_PX = 4;

export function useDragScroll(el: HTMLElement | null, enabled = true) {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!el || !enabled) return;
    let press: {
      id: number;
      x: number;
      left: number;
      active: boolean;
      snap: string;
      select: string;
    } | null = null;
    let swallowClick = false;

    const end = () => {
      if (!press) return;
      if (press.active) {
        el.style.scrollSnapType = press.snap;
        el.style.userSelect = press.select;
        if (el.hasPointerCapture(press.id)) el.releasePointerCapture(press.id);
        setDragging(false);
      }
      press = null;
    };

    const down = (e: PointerEvent) => {
      if (e.pointerType !== 'mouse' || e.button !== 0) return;
      if (el.scrollWidth - el.clientWidth <= 1) return;
      swallowClick = false;
      press = {
        id: e.pointerId,
        x: e.clientX,
        left: el.scrollLeft,
        active: false,
        snap: el.style.scrollSnapType,
        select: el.style.userSelect,
      };
    };

    const move = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      if ((e.buttons & 1) === 0) return end();
      const dx = e.clientX - press.x;
      if (!press.active) {
        if (Math.abs(dx) < DRAG_SCROLL_SLOP_PX) return;
        press.active = true;
        el.setPointerCapture(press.id);
        el.style.scrollSnapType = 'none';
        el.style.userSelect = 'none';
        window.getSelection()?.removeAllRanges();
        setDragging(true);
      }
      e.preventDefault();
      el.scrollLeft = press.left - dx;
    };

    const up = (e: PointerEvent) => {
      if (!press || e.pointerId !== press.id) return;
      swallowClick = press.active;
      end();
    };

    const click = (e: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      e.preventDefault();
      e.stopPropagation();
    };

    const dragstart = (e: DragEvent) => {
      if (press) e.preventDefault();
    };

    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', end);
    el.addEventListener('lostpointercapture', end);
    el.addEventListener('click', click, true);
    el.addEventListener('dragstart', dragstart);
    return () => {
      end();
      el.removeEventListener('pointerdown', down);
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', end);
      el.removeEventListener('lostpointercapture', end);
      el.removeEventListener('click', click, true);
      el.removeEventListener('dragstart', dragstart);
    };
  }, [el, enabled]);

  return dragging;
}

export function dragScrollCursor(scrollable: boolean, dragging: boolean) {
  if (dragging) return 'cursor-grabbing **:cursor-grabbing!';
  return scrollable ? 'pointer-fine:cursor-grab' : '';
}
