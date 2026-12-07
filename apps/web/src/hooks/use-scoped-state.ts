import { useCallback, useRef, useState } from 'react';

export function useScopedState<T>(
  scope: string,
): [
  T | undefined,
  (next: T | undefined | ((cur: T | undefined) => T | undefined)) => void,
] {
  const [s, setS] = useState<{ scope: string; value?: T }>({ scope });
  if (s.scope !== scope) setS({ scope });
  const value = s.scope === scope ? s.value : undefined;
  const scopeRef = useRef(scope);
  scopeRef.current = scope;
  const set = useCallback(
    (next: T | undefined | ((cur: T | undefined) => T | undefined)) =>
      setS((prev) => {
        const sc = scopeRef.current;
        const cur = prev.scope === sc ? prev.value : undefined;
        const v =
          typeof next === 'function'
            ? (next as (cur: T | undefined) => T | undefined)(cur)
            : next;
        return v === undefined ? { scope: sc } : { scope: sc, value: v };
      }),
    [],
  );
  return [value, set];
}
