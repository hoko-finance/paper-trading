import { useLayoutEffect, useRef } from 'react';

export function useBeforeUnmount(fn: () => void): void {
  const ref = useRef(fn);
  ref.current = fn;
  useLayoutEffect(() => () => ref.current(), []);
}
