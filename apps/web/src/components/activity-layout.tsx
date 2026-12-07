import { cn, Popover, PopoverContent, PopoverTrigger } from '@hoko/ui';
import { ChevronLeft, ChevronRight, MoreHorizontal } from 'lucide-react';
import type { ReactNode } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { DisabledHint, Hint } from '@/components/hint';
import { t } from '@/i18n';
import { exchangeName } from '@/lib/exchanges';
import { useScrollEdges } from '@/lib/scroll-edges';

export function ScrollXHints({
  actionWidth,
  empty,
  className,
  children,
}: {
  actionWidth: number;
  empty?: boolean;
  className?: string;
  children: ReactNode;
}) {
  const { setEl, edge, page } = useScrollEdges();
  const { setRoot, arrowTop } = useListCenter();
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      setEl(node);
      setRoot(node);
    },
    [setEl, setRoot],
  );

  return (
    <div className='relative'>
      <div
        ref={ref}
        className={cn('scrollbar-styled overflow-x-auto', className)}
      >
        {children}
      </div>
      {edge.left && !empty ? (
        <ScrollArrow
          dir='left'
          offset={{ left: 4 }}
          top={arrowTop}
          onClick={() => page(-1)}
        />
      ) : null}
      {edge.right && !empty ? (
        <ScrollArrow
          dir='right'
          offset={{ right: actionWidth + 4 }}
          top={arrowTop}
          onClick={() => page(1)}
        />
      ) : null}
    </div>
  );
}

function useListCenter() {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const [arrowTop, setArrowTop] = useState<number | null>(null);

  useEffect(() => {
    if (!root) return;
    const header = root.querySelector<HTMLElement>('[data-scroll-header]');
    const sync = () => {
      const h = header?.offsetHeight ?? 0;
      setArrowTop(h + (root.clientHeight - h) / 2);
    };
    sync();
    const ro = new ResizeObserver(sync);
    ro.observe(root);
    if (header) ro.observe(header);
    return () => ro.disconnect();
  }, [root]);

  return { setRoot, arrowTop };
}

function ScrollArrow({
  dir,
  offset,
  top,
  onClick,
}: {
  dir: 'left' | 'right';
  offset: { left: number } | { right: number };
  top: number | null;
  onClick: () => void;
}) {
  const Icon = dir === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type='button'
      onClick={onClick}
      aria-label={
        dir === 'left' ? t('perp-scroll-left') : t('perp-scroll-right')
      }
      style={{ ...offset, top: top ?? '50%' }}
      className='tap-area absolute z-30 hidden size-6 -translate-y-1/2 items-center justify-center rounded-full border border-input bg-card text-muted-foreground shadow-sm transition-colors hover:border-primary/40 hover:text-foreground md:flex'
    >
      <Icon className='size-3.5' />
    </button>
  );
}

export function ActionHeader({ sticky }: { sticky: boolean }) {
  return (
    <span
      className={cn(
        '-mr-3 flex items-center justify-end bg-card py-2 pr-3 pl-2',
        sticky && 'sticky right-0 z-20',
      )}
    >
      {t('order-actions')}
    </span>
  );
}

export function ExchangeTag({
  exchange,
  simulated,
  className = 'ml-1.5',
}: {
  exchange: string;
  simulated: boolean | undefined;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex w-fit shrink-0 items-center gap-1 rounded-sm bg-secondary px-1 py-px align-middle font-normal font-sans text-[10px] text-muted-foreground',
        className,
      )}
    >
      {exchangeName(exchange)}
      {simulated ? (
        <span className='text-warning'>{t('shell-demo')}</span>
      ) : null}
    </span>
  );
}

export const CARD_ACTIONS =
  '-my-1.5 flex flex-wrap items-center gap-x-4 text-[12px] [&_button]:inline-flex [&_button]:min-h-10 [&_button]:items-center';

export function OrderCard({
  name,
  meta,
  chips,
  children,
  actions,
  nameOwnLine,
}: {
  name: ReactNode;
  meta?: ReactNode;
  nameOwnLine?: boolean;
  chips: ReactNode;
  children: ReactNode;
  actions?: ReactNode;
}) {
  const metaNode = meta ? (
    <span className='shrink-0 pt-0.5 font-mono text-[11px] text-faint'>
      {meta}
    </span>
  ) : null;
  return (
    <div className='flex flex-col gap-2.5 p-3 md:hidden'>
      <div className='flex items-start justify-between gap-3'>
        <span className='min-w-0 truncate font-mono font-semibold text-[15px]'>
          {name}
        </span>
        {nameOwnLine ? null : metaNode}
      </div>
      <div className='flex flex-wrap items-center gap-1.5'>
        {chips}
        {nameOwnLine ? <span className='ml-auto'>{metaNode}</span> : null}
      </div>
      {children}
      {actions ? <CardActions>{actions}</CardActions> : null}
    </div>
  );
}

export function CardActions({ children }: { children: ReactNode }) {
  return <div className='flex items-stretch gap-2 pt-0.5'>{children}</div>;
}

export interface CardAction {
  key: string;
  label: ReactNode;
  onSelect: () => void;
  disabled?: boolean;
}

export function CardActionItems({
  actions,
  hint,
}: {
  actions: CardAction[];
  hint?: string | undefined;
}) {
  if (actions.length === 0) return null;
  const overflow = actions.length > 3 ? actions.slice(0, -2) : [];
  const main = actions.length > 3 ? actions.slice(-2) : actions;
  return (
    <>
      {overflow.length > 0 ? (
        <CardMoreMenu items={overflow} hint={hint} />
      ) : null}
      {main.map((a) => (
        <CardButton
          key={a.key}
          onClick={a.onSelect}
          disabled={a.disabled}
          hint={hint}
        >
          {a.label}
        </CardButton>
      ))}
    </>
  );
}

export const CHIP_SIZE = 'rounded px-1.5 py-0.5 text-[11px] leading-4';

export type ChipTone =
  | 'neutral'
  | 'up'
  | 'down'
  | 'accent'
  | 'warning'
  | 'danger';

const CHIP_TONE: Record<ChipTone, string> = {
  neutral: 'bg-secondary text-muted-foreground',
  up: 'bg-up/12 text-up',
  down: 'bg-down/12 text-down',
  accent: 'bg-primary/12 text-primary',
  warning: 'bg-warning/15 text-warning',
  danger: 'bg-destructive/15 text-destructive',
};

export function CardChip({
  tone = 'neutral',
  hint,
  className,
  children,
}: {
  tone?: ChipTone;
  hint?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const cls = cn(
    'inline-flex shrink-0 items-center font-sans font-normal',
    CHIP_SIZE,
    CHIP_TONE[tone],
    className,
  );
  if (hint) {
    return (
      <Hint text={hint} className={cls}>
        {children}
      </Hint>
    );
  }
  return <span className={cls}>{children}</span>;
}

export function CardFields({
  cols = 2,
  children,
}: {
  cols?: 2 | 3;
  children: ReactNode;
}) {
  return (
    <div
      className={cn(
        'grid gap-x-3 gap-y-2.5',
        cols === 3 ? 'grid-cols-3' : 'grid-cols-2',
      )}
    >
      {children}
    </div>
  );
}

export function CardField({
  label,
  value,
  align = 'start',
  span,
  tone,
  wrap,
}: {
  label: ReactNode;
  value: ReactNode;
  align?: 'start' | 'end';
  span?: 2 | 3;
  tone?: string;
  wrap?: boolean;
}) {
  return (
    <span
      className={cn(
        'flex min-w-0 flex-col gap-0.5',
        align === 'end' && 'items-end text-right',
        span === 2 && 'col-span-2',
        span === 3 && 'col-span-3',
      )}
    >
      <span className='text-[11px] text-faint'>{label}</span>
      <span
        className={cn(
          'min-w-0 max-w-full font-mono font-semibold text-[13px]',
          wrap ? 'break-words' : 'truncate',
          tone,
        )}
      >
        {value}
      </span>
    </span>
  );
}

export function CardButton({
  onClick,
  disabled,
  hint,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  hint?: string | undefined;
  children: ReactNode;
}) {
  const button = (
    <button
      type='button'
      onClick={onClick}
      disabled={disabled || Boolean(hint)}
      className='flex h-8 min-w-0 flex-1 items-center justify-center rounded-lg bg-secondary px-3 font-medium font-sans text-[13px] text-foreground transition-colors hover:bg-secondary/80 disabled:opacity-40'
    >
      {children}
    </button>
  );
  if (!hint) return button;
  return (
    <DisabledHint text={hint} className='flex flex-1'>
      {button}
    </DisabledHint>
  );
}

export function CardMoreMenu({
  items,
  hint,
}: {
  items: CardAction[];
  hint?: string | undefined;
}) {
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  const trigger = (
    <button
      type='button'
      aria-label={t('perp-more-actions')}
      disabled={Boolean(hint)}
      className='flex h-8 w-12 shrink-0 items-center justify-center rounded-lg bg-secondary text-foreground transition-colors hover:bg-secondary/80 disabled:opacity-40'
    >
      <MoreHorizontal className='size-4' />
    </button>
  );
  if (hint) {
    return (
      <DisabledHint text={hint} className='flex'>
        {trigger}
      </DisabledHint>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent align='start' side='top' className='w-36 p-1'>
        {items.map((item) => (
          <button
            key={item.key}
            type='button'
            disabled={item.disabled}
            onClick={() => {
              setOpen(false);
              item.onSelect();
            }}
            className='tap-h flex w-full items-center rounded-md px-3 py-2 text-left font-sans text-[13px] hover:bg-secondary disabled:opacity-40'
          >
            {item.label}
          </button>
        ))}
      </PopoverContent>
    </Popover>
  );
}

export function Cell({
  label,
  value,
  tone,
  action,
  align = 'start',
  span,
}: {
  label: ReactNode;
  value: ReactNode;
  tone?: string;
  action?: ReactNode;
  span?: 2 | 3;
  align?: 'start' | 'end';
}) {
  return (
    <span
      className={cn(
        'flex min-w-0 flex-col gap-0.5',
        align === 'end' && 'items-end text-right',
        span === 2 && 'col-span-2',
        span === 3 && 'col-span-3',
      )}
    >
      <span className='text-[10px] text-faint'>{label}</span>
      <span
        className={cn(
          'flex min-w-0 items-center gap-1 font-mono text-xs',
          tone,
        )}
      >
        {value}
        {action}
      </span>
    </span>
  );
}

export function LabelHint({
  text,
  side,
  nested,
  children,
}: {
  text: ReactNode;
  side?: 'top' | 'bottom' | 'left' | 'right';
  nested?: boolean;
  children: ReactNode;
}) {
  return (
    <Hint
      text={text}
      {...(side ? { side } : {})}
      {...(nested ? { nested } : {})}
      className='underline decoration-faint decoration-dotted underline-offset-4'
    >
      {children}
    </Hint>
  );
}

export function TabScrollX({
  className,
  trackClassName,
  scrollRef,
  children,
}: {
  className?: string;
  trackClassName?: string;
  scrollRef?: { current: HTMLDivElement | null };
  children: ReactNode;
}) {
  const { setEl, edge, page, dragClass } = useScrollEdges({ drag: true });
  const ref = useCallback(
    (node: HTMLDivElement | null) => {
      setEl(node);
      if (scrollRef) scrollRef.current = node;
    },
    [setEl, scrollRef],
  );
  return (
    <div className={cn('relative', className)}>
      <div
        ref={ref}
        className={cn(
          'scroll-x-only scrollbar-none',
          trackClassName,
          dragClass,
        )}
      >
        {children}
      </div>
      {edge.left ? (
        <TabScrollArrow dir='left' onClick={() => page(-1)} />
      ) : null}
      {edge.right ? (
        <TabScrollArrow dir='right' onClick={() => page(1)} />
      ) : null}
    </div>
  );
}

function TabScrollArrow({
  dir,
  onClick,
}: {
  dir: 'left' | 'right';
  onClick: () => void;
}) {
  const Icon = dir === 'left' ? ChevronLeft : ChevronRight;
  return (
    <button
      type='button'
      onClick={onClick}
      aria-label={
        dir === 'left' ? t('perp-scroll-left') : t('perp-scroll-right')
      }
      className={cn(
        'absolute inset-y-0 z-10 flex items-center text-muted-foreground transition-colors hover:text-foreground',
        dir === 'left'
          ? 'left-0 bg-card pr-1.5 pl-0.5'
          : 'right-0 bg-card pr-0.5 pl-1.5',
      )}
    >
      <Icon className='size-4' />
    </button>
  );
}
