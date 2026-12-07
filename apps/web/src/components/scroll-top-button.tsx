import { ArrowUp } from 'lucide-react';
import { useEffect, useState } from 'react';
import { t } from '@/i18n';

const SHOW_AFTER_PX = 400;

export const IDLE_HIDE_MS = 2000;

const WIDE_QUERY = '(min-width: 768px)';

export function scrollTopShown(args: {
  wide: boolean;
  y: number;
  lastY: number;
  shown: boolean;
}): boolean {
  if (args.y <= SHOW_AFTER_PX) return false;
  if (args.wide) return true;
  if (args.y === args.lastY) return args.shown;
  return args.y < args.lastY;
}

function scrollToTop() {
  window.scrollTo({ top: 0, behavior: 'smooth' });
  setTimeout(() => {
    if (window.scrollY > 0) window.scrollTo(0, 0);
  }, 600);
}

export function ScrollTopButton() {
  const [shown, setShown] = useState(false);

  useEffect(() => {
    const wide = window.matchMedia(WIDE_QUERY);
    let lastY = window.scrollY;
    let current = false;
    let idle: ReturnType<typeof setTimeout> | undefined;
    const set = (next: boolean) => {
      current = next;
      setShown(next);
    };
    const onScroll = () => {
      const y = window.scrollY;
      const moved = y !== lastY;
      const next = scrollTopShown({
        wide: wide.matches,
        y,
        lastY,
        shown: current,
      });
      lastY = y;
      if (!moved && next === current) return;
      clearTimeout(idle);
      set(next);
      if (next && !wide.matches) {
        idle = setTimeout(() => set(false), IDLE_HIDE_MS);
      }
    };
    const onBreakpoint = () => {
      clearTimeout(idle);
      set(wide.matches && window.scrollY > SHOW_AFTER_PX);
    };
    onBreakpoint();
    window.addEventListener('scroll', onScroll, { passive: true });
    wide.addEventListener('change', onBreakpoint);
    return () => {
      clearTimeout(idle);
      window.removeEventListener('scroll', onScroll);
      wide.removeEventListener('change', onBreakpoint);
    };
  }, []);

  if (!shown) return null;

  return (
    <button
      type='button'
      onClick={scrollToTop}
      aria-label={t('shell-back-top')}
      className='fixed right-4 bottom-[calc(var(--tabbar-h)+3.25rem)] z-30 flex size-11 items-center justify-center rounded-full border border-input bg-card/95 text-muted-foreground shadow-lg backdrop-blur hover:text-foreground md:right-6 md:bottom-[calc(var(--statusbar-h)+1.5rem)] md:size-10'
    >
      <ArrowUp className='size-4' aria-hidden='true' />
    </button>
  );
}
