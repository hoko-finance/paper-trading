import { ChartCandlestick, ChevronLeft, ChevronRight } from 'lucide-react';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { t } from '@/i18n';
import { dragScrollCursor, useDragScroll } from '@/lib/drag-scroll';

export interface OptionStat {
  key: string;
  label: string;
  value: ReactNode;
}

const SCROLL_ROW =
  'scrollbar-none flex min-w-0 flex-1 touch-pan-x items-stretch gap-4 overflow-x-auto overflow-y-hidden overscroll-x-contain';

function StatCells({ stats }: { stats: readonly OptionStat[] }) {
  return stats.map((s) => (
    <div key={s.key} className='shrink-0'>
      <dt className='whitespace-nowrap text-[10px] text-muted-foreground'>
        {s.label}
      </dt>
      <dd className='mt-0.5 whitespace-nowrap font-mono text-[10px] [&_*]:text-[10px]'>
        {s.value}
      </dd>
    </div>
  ));
}

export function OptionStatStrip({
  stats,
  onOpenChart,
}: {
  stats: readonly OptionStat[];
  onOpenChart: () => void;
}) {
  return (
    <div className='flex items-stretch border-border border-b'>
      <dl className={`${SCROLL_ROW} px-3.5 py-2`}>
        <StatCells stats={stats} />
      </dl>
      <button
        type='button'
        aria-label={t('option-chart')}
        title={t('option-chart')}
        onClick={onOpenChart}
        className='tap-h flex shrink-0 items-center border-border border-l px-3 text-muted-foreground hover:text-foreground'
      >
        <ChartCandlestick size={18} />
      </button>
    </div>
  );
}

export function OptionStatScroller({
  stats,
  className = '',
}: {
  stats: readonly OptionStat[];
  className?: string;
}) {
  const ref = useRef<HTMLDListElement>(null);
  const [node, setNode] = useState<HTMLDListElement | null>(null);
  const setRef = useCallback((el: HTMLDListElement | null) => {
    ref.current = el;
    setNode(el);
  }, []);
  const dragging = useDragScroll(node);
  const [edge, setEdge] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setEdge((p) =>
      p.left === left && p.right === right ? p : { left, right },
    );
  }, []);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [measure]);
  useEffect(measure);
  const page = (dir: -1 | 1) => {
    const el = ref.current;
    if (!el) return;
    el.scrollBy({ left: dir * el.clientWidth * 0.8, behavior: 'smooth' });
  };
  const arrow = (dir: -1 | 1, show: boolean) => (
    <button
      type='button'
      aria-label={t(
        dir < 0 ? 'option-stat-scroll-left' : 'option-stat-scroll-right',
      )}
      onClick={() => page(dir)}
      className={`flex shrink-0 items-center self-stretch px-0.5 text-muted-foreground hover:text-foreground ${
        show ? '' : 'invisible'
      }`}
    >
      {dir < 0 ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
    </button>
  );
  return (
    <div className={`flex min-w-0 items-stretch ${className}`}>
      {arrow(-1, edge.left)}
      <dl
        ref={setRef}
        onScroll={measure}
        className={`${SCROLL_ROW} px-1 py-1.5 ${dragScrollCursor(edge.left || edge.right, dragging)}`}
      >
        <StatCells stats={stats} />
      </dl>
      {arrow(1, edge.right)}
    </div>
  );
}
