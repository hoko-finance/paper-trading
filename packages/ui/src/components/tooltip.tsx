import * as TooltipPrimitive from '@radix-ui/react-tooltip';
import {
  type ComponentProps,
  createContext,
  type PointerEvent as ReactPointerEvent,
  type SyntheticEvent,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
} from 'react';
import { cn } from '../lib/utils';

type TapHandlers = {
  onTriggerPointerDown: (event: ReactPointerEvent<HTMLElement>) => void;
  onTriggerPointerLeave: () => void;
  onTriggerClick: () => void;
};

const TooltipTapContext = createContext<TapHandlers | null>(null);

export function TooltipProvider({
  delayDuration = 150,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipPrimitive.Provider
      data-slot='tooltip-provider'
      delayDuration={delayDuration}
      {...props}
    />
  );
}

export function Tooltip({
  open: openProp,
  defaultOpen,
  onOpenChange,
  tapToOpen = true,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Root> & {
  tapToOpen?: boolean;
}) {
  const [uncontrolled, setUncontrolled] = useState(defaultOpen ?? false);
  const open = openProp ?? uncontrolled;
  const openRef = useRef(open);
  openRef.current = open;

  const ignoreCloseUntil = useRef(0);
  const lastPointer = useRef({ type: 'mouse', wasOpen: false });

  const setOpen = useCallback(
    (next: boolean) => {
      if (openProp === undefined) setUncontrolled(next);
      onOpenChange?.(next);
    },
    [openProp, onOpenChange],
  );

  const pressedClosed = useRef(false);

  const handleOpenChange = useCallback(
    (next: boolean) => {
      if (!next && Date.now() < ignoreCloseUntil.current) return;
      if (next && pressedClosed.current) return;
      setOpen(next);
    },
    [setOpen],
  );

  const tap = useMemo<TapHandlers>(
    () => ({
      onTriggerPointerDown: (event) => {
        lastPointer.current = {
          type: event.pointerType,
          wasOpen: openRef.current,
        };
        if (event.pointerType !== 'touch') {
          pressedClosed.current = true;
          if (openRef.current) setOpen(false);
        }
      },
      onTriggerPointerLeave: () => {
        pressedClosed.current = false;
      },
      onTriggerClick: () => {
        if (lastPointer.current.type === 'mouse') return;
        if (!tapToOpen) return;
        ignoreCloseUntil.current = Date.now() + 350;
        setOpen(!lastPointer.current.wasOpen);
      },
    }),
    [setOpen, tapToOpen],
  );

  return (
    <TooltipProvider>
      <TooltipTapContext.Provider value={tap}>
        <TooltipPrimitive.Root
          data-slot='tooltip'
          open={open}
          onOpenChange={handleOpenChange}
          {...props}
        />
      </TooltipTapContext.Provider>
    </TooltipProvider>
  );
}

function isKeyboardFocus(el: Element): boolean {
  try {
    return el.matches(':focus-visible');
  } catch {
    return true;
  }
}

function fromPortal(event: SyntheticEvent<HTMLElement>): boolean {
  const target = event.target;
  return target instanceof Node && !event.currentTarget.contains(target);
}

export function TooltipTrigger({
  onPointerDown,
  onPointerMove,
  onPointerLeave,
  onClick,
  onFocus,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const tap = useContext(TooltipTapContext);
  return (
    <TooltipPrimitive.Trigger
      data-slot='tooltip-trigger'
      onPointerDown={(event) => {
        onPointerDown?.(event);
        if (fromPortal(event)) return;
        tap?.onTriggerPointerDown(event);
      }}
      onPointerMove={(event) => {
        onPointerMove?.(event);
        if (fromPortal(event)) event.preventDefault();
      }}
      onPointerLeave={(event) => {
        onPointerLeave?.(event);
        tap?.onTriggerPointerLeave();
      }}
      onClick={(event) => {
        onClick?.(event);
        if (fromPortal(event)) return;
        tap?.onTriggerClick();
      }}
      onFocus={(event) => {
        onFocus?.(event);
        if (fromPortal(event) || !isKeyboardFocus(event.currentTarget))
          event.preventDefault();
      }}
      {...props}
    />
  );
}

export function TooltipContent({
  className,
  sideOffset = 6,
  collisionPadding = 8,
  children,
  ...props
}: ComponentProps<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Portal>
      <TooltipPrimitive.Content
        data-slot='tooltip-content'
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          'z-50 w-fit rounded-md border border-input bg-popover px-2.5 py-1.5 text-[12px] text-popover-foreground shadow-md',
          'data-[state=closed]:fade-out-0 data-[state=delayed-open]:fade-in-0 data-[state=instant-open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=delayed-open]:zoom-in-95 data-[state=instant-open]:zoom-in-95 data-[state=closed]:animate-out data-[state=delayed-open]:animate-in data-[state=instant-open]:animate-in',
          className,
        )}
        {...props}
      >
        {children}
        <TooltipPrimitive.Arrow className='z-50 size-2.5 translate-y-[calc(-50%-1px)] rotate-45 rounded-[2px] border-input border-r border-b bg-popover fill-popover' />
      </TooltipPrimitive.Content>
    </TooltipPrimitive.Portal>
  );
}
