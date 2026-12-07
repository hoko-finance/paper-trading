import { useEffect } from 'react';
import { UP_DOWN_VARS, upDownStyleVars } from '@/lib/chart-up-down';
import { useChartUpDown } from '@/stores/chart-colors';

export function useApplyUpDownColors(): void {
  const pref = useChartUpDown();
  useEffect(() => {
    const style = document.documentElement.style;
    const vars = upDownStyleVars(pref);
    for (const name of UP_DOWN_VARS) {
      if (vars) style.setProperty(name, vars[name]);
      else style.removeProperty(name);
    }
  }, [pref]);
}
