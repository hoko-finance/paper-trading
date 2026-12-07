import { useEffect, useRef } from 'react';

const MARK = 'hokoLayer';

export function useCloseOnBack(onClose: () => void): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const id = `${Date.now()}-${Math.random()}`;
    const ours = () =>
      (history.state as Record<string, unknown> | null)?.[MARK] === id;
    let pushed = false;
    let popped = false;
    const onPop = () => {
      if (!pushed || ours()) return;
      popped = true;
      onCloseRef.current();
    };
    const timer = setTimeout(() => {
      history.pushState({ ...(history.state ?? {}), [MARK]: id }, '');
      pushed = true;
      window.addEventListener('popstate', onPop);
    }, 0);
    return () => {
      clearTimeout(timer);
      window.removeEventListener('popstate', onPop);
      if (pushed && !popped && ours()) history.back();
    };
  }, []);
}
