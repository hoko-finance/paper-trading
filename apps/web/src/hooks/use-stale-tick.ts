import { useEffect, useReducer } from 'react';

export function useStaleTick(active: boolean, ms: number): void {
  const [, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(bump, ms);
    return () => clearInterval(timer);
  }, [active, ms]);
}
