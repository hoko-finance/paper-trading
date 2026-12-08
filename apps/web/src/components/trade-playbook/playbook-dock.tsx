import { cn } from '@hoko/ui';
import { BookMarked, X } from 'lucide-react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  type Ref,
  useRef,
  useState,
} from 'react';
import { ActionHint } from '@/components/hint';
import { t } from '@/i18n';
import { PLAYBOOK_DOCK_MIN } from './playbook-dock-width';

const KEY_STEP = 16;

export function PlaybookDock({
  width,
  maxWidth,
  onResize,
  onClose,
  actions,
  slotRef,
}: {
  width: number;
  maxWidth: number;
  onResize: (width: number) => void;
  onClose: () => void;
  actions?: ReactNode;
  slotRef: Ref<HTMLDivElement>;
}) {
  const [live, setLive] = useState<number | null>(null);
  const drag = useRef<{ x: number; w: number } | null>(null);
  const shown = live ?? width;
  const clamp = (w: number) =>
    Math.round(Math.min(Math.max(w, PLAYBOOK_DOCK_MIN), maxWidth));
  const widthAt = (clientX: number) => {
    const d = drag.current;
    return d ? clamp(d.w + d.x - clientX) : shown;
  };

  const onGripDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, w: shown };
    setLive(shown);
  };
  const onGripMove = (e: PointerEvent<HTMLDivElement>) => {
    if (drag.current) setLive(widthAt(e.clientX));
  };
  const onGripUp = (e: PointerEvent<HTMLDivElement>) => {
    if (!drag.current) return;
    const w = widthAt(e.clientX);
    drag.current = null;
    setLive(null);
    if (w !== width) onResize(w);
  };
  const onGripKey = (e: KeyboardEvent<HTMLDivElement>) => {
    const keyed: Record<string, number> = {
      ArrowLeft: shown + KEY_STEP,
      ArrowRight: shown - KEY_STEP,
      Home: PLAYBOOK_DOCK_MIN,
      End: maxWidth,
    };
    const next = keyed[e.key] ?? null;
    if (next === null) return;
    e.preventDefault();
    const w = clamp(next);
    if (w !== width) onResize(w);
  };

  return (
    <div
      data-playbook-dock=''
      className={cn('relative shrink-0', live !== null && 'select-none')}
      style={{ width: shown }}
    >
      <section
        aria-label={t('trade-playbook-title')}
        className='absolute inset-0 flex flex-col overflow-hidden rounded-lg border border-input bg-card'
      >
        <div className='flex shrink-0 items-center gap-1.5 border-border border-b px-2 py-1.5 text-muted-foreground'>
          <BookMarked size={12} aria-hidden />
          <span className='min-w-0 flex-1 truncate text-foreground text-xs'>
            {t('trade-playbook-title')}
          </span>
          {actions}
          <ActionHint text={t('trade-playbook-close')}>
            <button
              type='button'
              aria-label={t('trade-playbook-close')}
              onClick={onClose}
              className='tap-area rounded p-0.5 hover:bg-accent hover:text-foreground'
            >
              <X size={14} />
            </button>
          </ActionHint>
        </div>
        <div ref={slotRef} className='flex min-h-0 flex-1 flex-col' />
      </section>
      <ActionHint text={t('trade-playbook-dock-resize')} side='left'>
        {/* biome-ignore lint/a11y/useSemanticElements: an <hr> can't hold the pointer and key handlers of a draggable splitter; a focusable separator is the ARIA window splitter pattern */}
        <div
          role='separator'
          aria-orientation='vertical'
          aria-label={t('trade-playbook-dock-resize')}
          aria-valuemin={PLAYBOOK_DOCK_MIN}
          aria-valuemax={maxWidth}
          aria-valuenow={shown}
          tabIndex={0}
          onPointerDown={onGripDown}
          onPointerMove={onGripMove}
          onPointerUp={onGripUp}
          onPointerCancel={onGripUp}
          onKeyDown={onGripKey}
          className='group absolute inset-y-0 -left-3 z-10 flex w-3 cursor-col-resize touch-none justify-center outline-none'
        >
          <span
            className={cn(
              'h-full w-0.5 rounded-full transition-colors group-hover:bg-primary/50 group-focus-visible:bg-primary',
              live !== null && 'bg-primary',
            )}
          />
        </div>
      </ActionHint>
    </div>
  );
}
