import { cn } from '@hoko/ui';
import { BookMarked, PanelRight, PictureInPicture2 } from 'lucide-react';
import {
  Component,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { ActionHint } from '@/components/hint';
import { MODAL_HEAD, ModalSheet } from '@/components/modal-sheet';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import {
  type PlaybookView,
  useTradePlaybookStore,
} from '@/stores/trade-playbook';
import { PlaybookDock } from './playbook-dock';
import {
  dockFits,
  dockMaxWidth,
  fitDockWidth,
  readPlaybookDockWidth,
  writePlaybookDockWidth,
} from './playbook-dock-width';
import { preloadPlaybookEditor } from './playbook-editor';
import { PlaybookFloat } from './playbook-float';
import {
  PlaybookPanel,
  type PlaybookPanelHandle,
  type PlaybookPanelProps,
} from './playbook-panel';

export const PLAYBOOK_SHEET_QUERY = '(max-width: 1023px)';

export function PlaybookButton({ size }: { size: number }) {
  const open = useTradePlaybookStore((s) => s.open);
  const toggle = useTradePlaybookStore((s) => s.toggle);
  const label = open ? t('trade-playbook-close') : t('trade-playbook-open');
  return (
    <ActionHint text={label}>
      <button
        type='button'
        aria-label={label}
        aria-pressed={open}
        onClick={toggle}
        onPointerEnter={preloadPlaybookEditor}
        onFocus={preloadPlaybookEditor}
        className={cn('tap-area hover:text-foreground', open && 'text-primary')}
      >
        <BookMarked size={size} />
      </button>
    </ActionHint>
  );
}

export function PlaybookSheetHost() {
  const open = useTradePlaybookStore((s) => s.open);
  const setOpen = useTradePlaybookStore((s) => s.setOpen);
  const small = useMediaQuery(PLAYBOOK_SHEET_QUERY);
  const [mounted, setMounted] = useState(false);
  useEffect(() => setMounted(true), []);
  if (!open || !small || !mounted) return null;
  return (
    <ModalSheet
      onClose={() => setOpen(false)}
      className='h-[80svh] md:h-[70vh] md:w-160'
    >
      <div className={cn(MODAL_HEAD, 'pb-2')}>
        <h2 className='flex items-center gap-1.5 font-semibold text-sm'>
          <BookMarked size={14} aria-hidden />
          {t('trade-playbook-title')}
        </h2>
      </div>
      <PlaybookPanel className='min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]' />
    </ModalSheet>
  );
}

export function PlaybookDesktopHost({
  children,
  className,
  panel,
}: {
  children: ReactNode;
  className?: string;
  panel?: Pick<PlaybookPanelProps, 'editor' | 'saveDelayMs'>;
}) {
  const open = useTradePlaybookStore((s) => s.open);
  const view = useTradePlaybookStore((s) => s.view);
  const setOpen = useTradePlaybookStore((s) => s.setOpen);
  const setView = useTradePlaybookStore((s) => s.setView);

  const frameRef = useRef<HTMLDivElement>(null);
  const [areaWidth, setAreaWidth] = useState(0);
  useLayoutEffect(() => {
    const el = frameRef.current;
    if (!el) return;
    const read = () =>
      setAreaWidth(Math.round(el.getBoundingClientRect().width));
    read();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const canDock = dockFits(areaWidth);
  const where: PlaybookView | null = !open
    ? null
    : view === 'dock' && canDock
      ? 'dock'
      : 'float';

  const [storedWidth, setStoredWidth] = useState(readPlaybookDockWidth);
  const [node] = useState(() => {
    const el = document.createElement('div');
    el.className = 'flex min-h-0 flex-1 flex-col';
    return el;
  });
  const slotRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<PlaybookPanelHandle>(null);

  const refocusToggle = useRef(false);
  const switchTo = (next: PlaybookView) => {
    panelRef.current?.flush();
    refocusToggle.current =
      document.activeElement instanceof HTMLElement &&
      document.activeElement.dataset.playbookViewToggle !== undefined;
    setView(next);
  };
  useEffect(() => {
    if (!where || !refocusToggle.current) return;
    refocusToggle.current = false;
    document.querySelector<HTMLElement>('[data-playbook-view-toggle]')?.focus();
  }, [where]);

  const close = () => setOpen(false);
  const toggle =
    where && canDock ? (
      <ViewToggle
        docked={where === 'dock'}
        onSwitch={() => switchTo(where === 'dock' ? 'float' : 'dock')}
      />
    ) : null;

  return (
    <>
      <div
        ref={frameRef}
        className={cn('flex h-full min-w-0 gap-3', className)}
      >
        <div className='h-full min-w-0 flex-1'>{children}</div>
        {where === 'dock' ? (
          <PlaybookDock
            width={fitDockWidth(storedWidth, areaWidth)}
            maxWidth={dockMaxWidth(areaWidth)}
            onResize={(w) => {
              setStoredWidth(w);
              writePlaybookDockWidth(w);
            }}
            onClose={close}
            actions={toggle}
            slotRef={slotRef}
          />
        ) : null}
      </div>
      {where === 'float' ? (
        <PlaybookFloat onClose={close} actions={toggle}>
          <div ref={slotRef} className='flex min-h-0 flex-1 flex-col' />
        </PlaybookFloat>
      ) : null}
      {open ? (
        <PanelMount
          node={node}
          slotRef={slotRef}
          onRestoreFocus={() => panelRef.current?.restoreFocus()}
        >
          <PlaybookPanel
            ref={panelRef}
            autoFocus
            className='min-h-0 flex-1'
            {...panel}
          />
        </PanelMount>
      ) : null}
    </>
  );
}

function ViewToggle({
  docked,
  onSwitch,
}: {
  docked: boolean;
  onSwitch: () => void;
}) {
  const label = docked ? t('trade-playbook-undock') : t('trade-playbook-dock');
  return (
    <ActionHint text={label}>
      <button
        type='button'
        aria-label={label}
        data-playbook-view-toggle=''
        onPointerDown={(e) => e.stopPropagation()}
        onMouseDown={(e) => e.preventDefault()}
        onClick={onSwitch}
        className='tap-area rounded p-0.5 hover:bg-accent hover:text-foreground'
      >
        {docked ? <PictureInPicture2 size={14} /> : <PanelRight size={14} />}
      </button>
    </ActionHint>
  );
}

interface MoveSnapshot {
  active: HTMLElement | null;
  scroll: [Element, number][];
}

function snapshotOf(node: HTMLElement): MoveSnapshot {
  const a = document.activeElement;
  return {
    active: a instanceof HTMLElement && node.contains(a) ? a : null,
    scroll: Array.from(
      node.querySelectorAll('.overflow-y-auto, .overflow-auto'),
    )
      .filter((el) => el.scrollTop > 0)
      .map((el) => [el, el.scrollTop]),
  };
}

class PanelMount extends Component<{
  node: HTMLElement;
  slotRef: RefObject<HTMLDivElement | null>;
  onRestoreFocus: () => void;
  children: ReactNode;
}> {
  private pending: MoveSnapshot | null = null;

  getSnapshotBeforeUpdate(): null {
    if (this.props.node.isConnected) {
      this.pending = snapshotOf(this.props.node);
    }
    return null;
  }

  componentDidMount(): void {
    this.place();
  }

  componentDidUpdate(): void {
    this.place();
  }

  private place(): void {
    const { node, slotRef, onRestoreFocus } = this.props;
    const slot = slotRef.current;
    const snap = this.pending;
    this.pending = null;
    if (!slot || node.parentNode === slot) return;
    slot.appendChild(node);
    if (!snap) return;
    for (const [el, top] of snap.scroll) el.scrollTop = top;
    const { active } = snap;
    if (!active) return;
    if (active.isContentEditable) {
      onRestoreFocus();
    } else if (active.isConnected) {
      active.focus({ preventScroll: true });
    }
  }

  render(): ReactNode {
    return createPortal(this.props.children, this.props.node);
  }
}
