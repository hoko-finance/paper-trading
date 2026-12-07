import { cn } from '@hoko/ui';
import { X } from 'lucide-react';
import {
  type CSSProperties,
  createContext,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useContext,
  useEffect,
  useRef,
} from 'react';
import { createPortal } from 'react-dom';
import { t } from '@/i18n';

export const MODAL_BODY =
  'overflow-y-auto px-4 pt-1 pb-[max(1rem,env(safe-area-inset-bottom))] md:px-5 md:pt-4 md:pb-4';

export const MODAL_HEAD = 'shrink-0 px-4 pt-1 md:px-5 md:pt-4';
export const MODAL_SCROLL =
  'min-h-0 flex-1 overflow-y-auto px-4 scrollbar-styled md:px-5';
export const MODAL_FOOT =
  'shrink-0 border-t border-input px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-5';

export const MODAL_GUTTER =
  'overflow-hidden [scrollbar-gutter:stable] scrollbar-styled';
export const MODAL_GUTTER_SCROLL = '[scrollbar-gutter:stable]';

let scrollLocks = 0;
let unlockedOverflow = '';

export function lockBodyScroll(): () => void {
  const body = document.body;
  if (scrollLocks++ === 0) {
    unlockedOverflow = body.style.overflow;
    body.style.overflow = 'hidden';
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--scrollLocks === 0) body.style.overflow = unlockedOverflow;
  };
}

const openSheets: object[] = [];

function radixLayerOpen(): boolean {
  return (
    document.querySelector(
      '[data-radix-popper-content-wrapper], [role="alertdialog"]',
    ) !== null
  );
}

export const ModalSheetHost = createContext<HTMLElement | null>(null);

export function ModalSheet({
  onClose,
  closable = true,
  className = '',
  bare = false,
  style,
  dismissible = false,
  children,
}: {
  onClose: () => void;
  closable?: boolean;
  dismissible?: boolean;
  className?: string;
  bare?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const host = useContext(ModalSheetHost);
  useEffect(lockBodyScroll, []);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const closableRef = useRef(closable);
  closableRef.current = closable;
  useEffect(() => {
    const token = {};
    openSheets.push(token);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      if (openSheets[openSheets.length - 1] !== token) return;
      if (radixLayerOpen()) return;
      e.preventDefault();
      if (closableRef.current) onCloseRef.current();
    };
    if (dismissible) window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      openSheets.splice(openSheets.indexOf(token), 1);
    };
  }, [dismissible]);
  const pressedBackdrop = useRef(false);
  const backdropProps = dismissible
    ? {
        onPointerDown: (e: PointerEvent<HTMLDivElement>) => {
          pressedBackdrop.current =
            e.target === e.currentTarget && !radixLayerOpen();
        },
        onClick: (e: MouseEvent<HTMLDivElement>) => {
          const own = pressedBackdrop.current && e.target === e.currentTarget;
          pressedBackdrop.current = false;
          if (own && closable) onClose();
        },
      }
    : {};
  return createPortal(
    <div className='fixed inset-0 z-50 flex items-end justify-center text-left md:items-center'>
      <div
        className='fade-in absolute inset-0 animate-in bg-black/70 duration-200'
        {...backdropProps}
      />
      <div
        className={cn(
          'max-md:slide-in-from-bottom md:zoom-in-95 relative flex max-h-[88svh] w-full animate-in flex-col rounded-t-[18px] border border-input bg-card duration-200 md:rounded-lg',
          host && 'max-h-[88%] max-w-md',
          className,
        )}
        style={style}
      >
        {bare ? null : (
          <div className='mx-auto mt-3.5 mb-1 h-1 w-9 shrink-0 rounded-full bg-input md:hidden' />
        )}
        {bare ? null : (
          <button
            type='button'
            aria-label={t('order-close')}
            onClick={onClose}
            disabled={!closable}
            className='absolute top-1 right-1 z-10 rounded p-3 text-muted-foreground hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40'
          >
            <X size={16} />
          </button>
        )}
        {children}
      </div>
    </div>,
    host ?? document.body,
  );
}
