import type { TradeNoteView as TradeNoteRecord } from '@hoko/schemas';
import { Button, cn, Popover, PopoverContent, PopoverTrigger } from '@hoko/ui';
import {
  type ReactNode,
  type SyntheticEvent,
  useEffect,
  useRef,
  useState,
} from 'react';
import { MODAL_BODY, ModalSheet } from '@/components/modal-sheet';
import { useMediaQuery } from '@/hooks/use-media-query';
import { t } from '@/i18n';
import {
  ownTradeNote,
  type TradeNoteTarget,
  useSaveTradeNote,
  writeTargetOf,
} from '@/lib/trade-notes';
import {
  preloadTradeNoteEditor,
  TradeNoteDialog,
  type TradeNoteFact,
} from './trade-note-dialog';
import { TradeNoteIcon } from './trade-note-icon';
import { TradeNoteView } from './trade-note-view';

const PHONE_QUERY = '(max-width: 767px)';

const stop = (e: SyntheticEvent) => e.stopPropagation();

export interface TradeNoteEditDialogProps {
  target: TradeNoteTarget;
  notes?: readonly TradeNoteRecord[] | undefined;
  subtitle?: ReactNode;
  facts?: readonly TradeNoteFact[];
  onClose: () => void;
}

export function TradeNoteEditDialog({
  target,
  notes,
  subtitle,
  facts,
  onClose,
}: TradeNoteEditDialogProps) {
  const save = useSaveTradeNote();
  const own = ownTradeNote(target, notes);
  const others = (notes ?? []).filter((n) => n !== own);
  const context =
    others.length > 0 ? (
      <div className='flex flex-col gap-1.5'>
        <TradeNoteView notes={others} compact labels='always' />
        {target.kind === 'position' ? (
          <div className='text-[10px] text-faint leading-snug'>
            {t('trade-note-table-order-notes-read-only')}
          </div>
        ) : null}
      </div>
    ) : undefined;
  return (
    <TradeNoteDialog
      initial={own?.doc ?? null}
      saving={save.isPending}
      error={save.error?.message}
      subtitle={subtitle}
      context={context}
      facts={facts}
      onClose={onClose}
      onSave={(doc) =>
        save.mutate(
          { target: writeTargetOf(target, notes), doc },
          { onSuccess: onClose },
        )
      }
    />
  );
}

export function tradeNoteEditLabel(
  target: TradeNoteTarget,
  notes: readonly TradeNoteRecord[] | undefined,
): string {
  const has = ownTradeNote(target, notes) !== undefined;
  if (target.kind === 'position')
    return has
      ? t('trade-note-table-edit-position')
      : t('trade-note-table-add-position');
  return has ? t('trade-note-table-edit') : t('trade-note-table-add');
}

export interface TradeNoteEntryProps {
  notes?: readonly TradeNoteRecord[] | undefined;
  target?: TradeNoteTarget | undefined;
  editable?: boolean;
  addable?: boolean;
  subtitle?: ReactNode;
  facts?: readonly TradeNoteFact[];
  size?: number;
  className?: string;
  onOpenChange?: (open: boolean) => void;
  opensEditor?: boolean;
}

export function TradeNoteEntry({
  notes,
  target,
  editable = true,
  addable = false,
  subtitle,
  facts,
  size,
  className,
  onOpenChange,
  opensEditor = false,
}: TradeNoteEntryProps) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const layerOpen = open || editing;
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const reported = useRef(false);
  useEffect(() => {
    if (reported.current === layerOpen) return;
    reported.current = layerOpen;
    onOpenChangeRef.current?.(layerOpen);
  }, [layerOpen]);
  useEffect(
    () => () => {
      if (reported.current) onOpenChangeRef.current?.(false);
    },
    [],
  );
  const list = notes ?? [];
  const editTarget = editable ? target : undefined;
  if (list.length === 0 && !(addable && editTarget)) return null;

  const startEdit = () => {
    setOpen(false);
    setEditing(true);
  };
  const editor =
    editing && editTarget ? (
      <TradeNoteEditDialog
        target={editTarget}
        notes={list}
        subtitle={subtitle}
        facts={facts}
        onClose={() => setEditing(false)}
      />
    ) : null;

  if (list.length === 0 || (opensEditor && editTarget)) {
    return (
      // biome-ignore lint/a11y/noStaticElementInteractions: only stops portaled clicks from reaching the row; the button inside is the control
      // biome-ignore lint/a11y/useKeyWithClickEvents: same — no action of its own
      <span className='contents' onClick={stop}>
        <TradeNoteIcon
          hasNote={list.length > 0}
          label={
            list.length > 0 && editTarget
              ? tradeNoteEditLabel(editTarget, list)
              : undefined
          }
          size={size}
          className={className}
          onPointerEnter={preloadTradeNoteEditor}
          onFocus={preloadTradeNoteEditor}
          onClick={startEdit}
        />
        {editor}
      </span>
    );
  }

  const body = (
    <NotesBody
      notes={list}
      target={editTarget}
      compact={!phone}
      onEdit={startEdit}
    />
  );
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: see above
    // biome-ignore lint/a11y/useKeyWithClickEvents: see above
    <span className='contents' onClick={stop}>
      {phone ? (
        <>
          <TradeNoteIcon
            size={size}
            className={className}
            onClick={() => setOpen(true)}
          />
          {open ? (
            <ModalSheet onClose={() => setOpen(false)} dismissible>
              <div className={MODAL_BODY}>
                <div className='mb-3 pr-8'>
                  <div className='font-bold text-base'>
                    {t('trade-note-title')}
                  </div>
                  {subtitle ? (
                    <div className='mt-0.5 text-[11px] text-muted-foreground'>
                      {subtitle}
                    </div>
                  ) : null}
                </div>
                {body}
              </div>
            </ModalSheet>
          ) : null}
        </>
      ) : (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <TradeNoteIcon size={size} className={className} />
          </PopoverTrigger>
          <PopoverContent
            align='start'
            className='w-80 p-3 font-sans'
            onClick={stop}
          >
            {subtitle ? (
              <div className='mb-2 font-mono text-[11px] text-muted-foreground'>
                {subtitle}
              </div>
            ) : null}
            {body}
          </PopoverContent>
        </Popover>
      )}
      {editor}
    </span>
  );
}

function NotesBody({
  notes,
  target,
  compact,
  onEdit,
}: {
  notes: readonly TradeNoteRecord[];
  target: TradeNoteTarget | undefined;
  compact: boolean;
  onEdit: () => void;
}) {
  const orderNotesShown =
    target?.kind === 'position' && notes.some((n) => n.kind !== 'position');
  return (
    <div className='flex flex-col gap-3'>
      <TradeNoteView notes={notes} compact={compact} />
      {target ? (
        <div className='flex flex-col gap-1.5'>
          {orderNotesShown ? (
            <div
              className={cn(
                'text-faint leading-snug',
                compact ? 'text-[10px]' : 'text-[11px]',
              )}
            >
              {t('trade-note-table-order-notes-read-only')}
            </div>
          ) : null}
          <Button
            variant='outline'
            size='sm'
            className='self-start'
            onPointerEnter={preloadTradeNoteEditor}
            onFocus={preloadTradeNoteEditor}
            onClick={onEdit}
          >
            {tradeNoteEditLabel(target, notes)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

export function useTradeNoteAddAction(
  target: TradeNoteTarget | undefined,
  notes: readonly TradeNoteRecord[] | undefined,
  subtitle?: ReactNode,
  facts?: readonly TradeNoteFact[],
): {
  addAction: { key: string; label: string; onSelect: () => void } | undefined;
  dialog: ReactNode;
} {
  const [editing, setEditing] = useState(false);
  const addAction =
    target && !notes?.length
      ? {
          key: 'trade-note',
          label: t('trade-note-table-add'),
          onSelect: () => setEditing(true),
        }
      : undefined;
  const dialog =
    editing && target ? (
      // biome-ignore lint/a11y/noStaticElementInteractions: only stops portaled clicks from reaching the row
      // biome-ignore lint/a11y/useKeyWithClickEvents: same
      <span className='contents' onClick={stop}>
        <TradeNoteEditDialog
          target={target}
          notes={notes}
          subtitle={subtitle}
          facts={facts}
          onClose={() => setEditing(false)}
        />
      </span>
    ) : null;
  return { addAction, dialog };
}
