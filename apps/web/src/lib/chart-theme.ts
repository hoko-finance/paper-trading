import { useEffect, useMemo, useState } from 'react';
import {
  applyChartUpDown,
  type CandleColors,
  docFromCandleColors,
} from '@/lib/chart-up-down';
import {
  chartUpDownNow,
  replaceChartColors,
  useChartUpDown,
} from '@/stores/chart-colors';

export function readThemeColors() {
  const root = document.documentElement;
  const s = getComputedStyle(root);
  const v = (name: string, fallback: string) =>
    s.getPropertyValue(name).trim() || fallback;
  const up = v('--success', '#2ebd85');
  const down = v('--destructive', '#f6465d');
  return {
    dark: root.classList.contains('dark'),
    up,
    down,
    borderUp: up,
    borderDown: down,
    wickUp: up,
    wickDown: down,
    text: v('--muted-foreground', '#a3aebb'),
    border: v('--border', '#283240'),
    card: v('--card', '#161d26'),
    warning: v('--warning', '#f0a840'),
    danger: v('--destructive', '#f6465d'),
    alert: v('--primary', '#3dc2ce'),
  };
}

export type ThemeColors = ReturnType<typeof readThemeColors>;

export function useChartColors(): ThemeColors {
  const [theme, setColors] = useState<ThemeColors>(readThemeColors);
  const upDown = useChartUpDown();
  useEffect(() => {
    const sync = () => setColors(readThemeColors());
    sync();
    const ob = new MutationObserver(sync);
    ob.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class'],
    });
    return () => ob.disconnect();
  }, []);
  return useMemo(
    () => ({ ...theme, ...applyChartUpDown(theme, upDown) }),
    [theme, upDown],
  );
}

export function commitChartColorEdit(six: CandleColors): void {
  const next = docFromCandleColors(six, readThemeColors(), chartUpDownNow());
  replaceChartColors(next);
}
