import { useCallback, useEffect, useState } from 'react';
import { dragScrollCursor, useDragScroll } from './drag-scroll';

export function useScrollEdges({ drag = false }: { drag?: boolean } = {}) {
  const [el, setEl] = useState<HTMLElement | null>(null);
  const [edge, setEdge] = useState({ left: false, right: false });

  useEffect(() => {
    if (!el) return;
    const sync = () => {
      const max = el.scrollWidth - el.clientWidth;
      setEdge({ left: el.scrollLeft > 1, right: el.scrollLeft < max - 1 });
    };
    sync();
    el.addEventListener('scroll', sync, { passive: true });
    const ro = new ResizeObserver(sync);
    ro.observe(el);
    for (const child of el.children) ro.observe(child);
    return () => {
      el.removeEventListener('scroll', sync);
      ro.disconnect();
    };
  }, [el]);

  const page = useCallback(
    (dir: 1 | -1) =>
      el?.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' }),
    [el],
  );

  const dragging = useDragScroll(el, drag);
  const dragClass = drag
    ? dragScrollCursor(edge.left || edge.right, dragging)
    : '';

  return { setEl, edge, page, dragClass };
}
