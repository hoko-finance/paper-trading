import {
  type TradeNoteDoc,
  tradeNoteIsEmpty,
  tradeNotePlainText,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import { NotebookPen, NotebookText } from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { useTradeNoteDrafts } from '@/stores/trade-note-drafts';
import { preloadTradeNoteEditor, TradeNoteDialog } from './trade-note-dialog';

export function tradeNoteOneLine(doc: TradeNoteDoc): string {
  return tradeNotePlainText(doc)
    .split('\n')
    .map((s) => s.replace(/^• /, '').trim())
    .filter(Boolean)
    .join(' · ');
}

export interface OrderNoteSnapshot {
  fields: { note?: TradeNoteDoc };
  accepted: (ack: { noteSaved?: boolean }) => void;
}

export function useOrderNoteDraft(key: string | undefined) {
  const doc = useTradeNoteDrafts((s) =>
    key === undefined ? undefined : s.drafts[key],
  );
  const setDraft = useTradeNoteDrafts((s) => s.set);
  const filled = doc !== undefined && !tradeNoteIsEmpty(doc);
  return {
    doc: filled ? doc : undefined,
    set: (next: TradeNoteDoc | null) => {
      if (key !== undefined) setDraft(key, next);
    },
    take: (): OrderNoteSnapshot => {
      const sent = filled ? doc : undefined;
      return {
        fields: sent ? { note: sent } : {},
        accepted: (ack) => {
          if (!sent || key === undefined) return;
          useTradeNoteDrafts.getState().clearIfSent(key, sent);
          if (ack.noteSaved === false)
            toast.warning(t('trade-note-order-not-saved'));
        },
      };
    },
  };
}

export function orderNoteConfirmRow(
  doc: TradeNoteDoc | undefined,
): [string, string][] {
  return doc ? [[t('trade-note-title'), tradeNoteOneLine(doc)]] : [];
}

export function TradeNoteOrderEntry({
  doc,
  onChange,
  subtitle,
  unavailable,
  className,
}: {
  doc: TradeNoteDoc | undefined;
  onChange: (doc: TradeNoteDoc | null) => void;
  subtitle?: ReactNode;
  unavailable?: string;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  if (unavailable)
    return (
      <div
        className={cn(
          'flex min-w-0 items-center gap-1.5 text-[11px] text-faint',
          className,
        )}
      >
        <NotebookPen size={12} aria-hidden className='shrink-0' />
        <span className='truncate'>{unavailable}</span>
      </div>
    );
  return (
    <>
      <button
        type='button'
        onClick={() => setOpen(true)}
        onPointerEnter={preloadTradeNoteEditor}
        onFocus={preloadTradeNoteEditor}
        aria-label={doc ? t('trade-note-order-edit-aria') : undefined}
        className={cn(
          'group flex min-w-0 max-w-full items-center gap-1.5 self-start text-left text-[11px]',
          doc ? 'w-full' : 'text-muted-foreground hover:text-primary',
          className,
        )}
      >
        {doc ? (
          <>
            <NotebookText
              size={12}
              aria-hidden
              className='shrink-0 text-primary'
            />
            <span className='min-w-0 flex-1 truncate text-foreground'>
              {tradeNoteOneLine(doc)}
            </span>
            <span className='shrink-0 text-primary group-hover:underline'>
              {t('trade-note-order-edit')}
            </span>
          </>
        ) : (
          <>
            <NotebookPen size={12} aria-hidden className='shrink-0' />
            <span>{t('trade-note-order-add')}</span>
          </>
        )}
      </button>
      {open ? (
        <TradeNoteDialog
          initial={doc ?? null}
          subtitle={
            subtitle ? (
              <>
                {subtitle} · {t('trade-note-order-sent-with-order')}
              </>
            ) : (
              t('trade-note-order-sent-with-order')
            )
          }
          onSave={(next) => {
            onChange(next);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
}
