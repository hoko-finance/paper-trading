import { type RefObject, useEffect, useState } from 'react';
import { ToastContainer, type ToastContainerProps } from 'react-toastify';
import { PRICE_ALERT_TOAST_CONTAINER } from '@/lib/price-alerts/alert-toasts';

function useStackHeight(host: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const root = host.current;
    if (!root || typeof ResizeObserver === 'undefined') return;
    let stack: Element | null = null;
    const measure = () =>
      setHeight(stack ? stack.getBoundingClientRect().height : 0);
    const resize = new ResizeObserver(measure);
    const track = () => {
      const next = root.querySelector('.Toastify__toast-container');
      if (next === stack) return;
      if (stack) resize.unobserve(stack);
      stack = next;
      if (stack) resize.observe(stack);
      measure();
    };
    const mutations = new MutationObserver(track);
    mutations.observe(root, { childList: true, subtree: true });
    track();
    return () => {
      mutations.disconnect();
      resize.disconnect();
    };
  }, [host]);
  return height;
}

export function PriceAlertToastContainer({
  appToasts,
  position,
  theme,
}: {
  appToasts: RefObject<HTMLElement | null>;
  position: ToastContainerProps['position'];
  theme: ToastContainerProps['theme'];
}) {
  const offset = useStackHeight(appToasts);
  return (
    <ToastContainer
      containerId={PRICE_ALERT_TOAST_CONTAINER}
      position={position}
      autoClose={false}
      newestOnTop
      closeOnClick
      pauseOnFocusLoss={false}
      theme={theme}
      style={{ marginTop: offset }}
    />
  );
}
