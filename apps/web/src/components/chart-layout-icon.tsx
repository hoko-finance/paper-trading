import {
  type ChartGrid,
  chartGridDef,
  layoutIconRects,
} from '@/lib/vela/chart-grids';

const SIZE = 16;

export function ChartLayoutIcon({
  grid,
  className,
}: {
  grid: ChartGrid;
  className?: string;
}) {
  const rects = layoutIconRects(chartGridDef(grid), SIZE, 0);
  return (
    <svg
      viewBox={`-1 -1 ${SIZE + 2} ${SIZE + 2}`}
      className={className}
      fill='none'
      stroke='currentColor'
      strokeWidth={1.25}
      strokeLinejoin='round'
      aria-hidden='true'
    >
      {rects.map((r) => (
        <rect key={`${r.x},${r.y}`} x={r.x} y={r.y} width={r.w} height={r.h} />
      ))}
    </svg>
  );
}
