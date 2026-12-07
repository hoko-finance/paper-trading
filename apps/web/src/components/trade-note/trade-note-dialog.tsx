import {
  TRADE_NOTE_MAX_CHARS,
  type TradeNoteDoc,
  tradeNoteDoc,
  tradeNoteIsEmpty,
  tradeNoteLength,
} from '@hoko/schemas';
import { cn } from '@hoko/ui';
import {
  Component,
  type ErrorInfo,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useState,
} from 'react';
import { MODAL_BODY, ModalSheet } from '@/components/modal-sheet';
import { t } from '@/i18n';
import { isReloadingForStaleChunk } from '@/lib/preload-error-reload';
import { captureError } from '@/lib/telemetry';
import { normalizeTradeNoteJson } from './normalize';

const loadEditor = () => import('./trade-note-editor');
const TradeNoteEditor = lazy(() =>
  loadEditor().then((m) => ({ default: m.TradeNoteEditor })),
);

export function preloadTradeNoteEditor(): void {
  void loadEditor().catch(() => {});
}

export interface TradeNoteFact {
  label: ReactNode;
  value: ReactNode;
}

export interface TradeNoteDialogProps {
  initial?: TradeNoteDoc | null;
  onSave: (doc: TradeNoteDoc | null) => void;
  onClose: () => void;
  saving?: boolean;
  error?: ReactNode;
  title?: ReactNode;
  subtitle?: ReactNode;
  context?: ReactNode;
  facts?: readonly TradeNoteFact[];
}

export function TradeNoteDialog({
  initial,
  onSave,
  onClose,
  saving = false,
  error,
  title,
  subtitle,
  context,
  facts,
}: TradeNoteDialogProps) {
  const [seed] = useState(() =>
    initial ? normalizeTradeNoteJson(initial) : null,
  );
  const hadNote = seed !== null && !tradeNoteIsEmpty(seed);
  const [doc, setDoc] = useState<TradeNoteDoc>(
    () => seed ?? normalizeTradeNoteJson(null),
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  useEffect(() => {
    if (saving) setConfirmDelete(false);
  }, [saving]);

  const empty = tradeNoteIsEmpty(doc);
  const length = tradeNoteLength(doc);
  const over = length > TRADE_NOTE_MAX_CHARS;
  const invalid = !over && !empty && !tradeNoteDoc.safeParse(doc).success;
  const blocked = over || invalid;

  const save = () => {
    if (saving || blocked) return;
    onSave(empty ? null : doc);
  };

  return (
    <ModalSheet onClose={onClose} closable={!saving} className='md:w-120'>
      <div className={MODAL_BODY}>
        <div className='mb-3 pr-8'>
          <div className='font-bold text-base'>
            {title ?? t('trade-note-title')}
          </div>
          {subtitle ? (
            <div className='mt-0.5 text-[11px] text-muted-foreground'>
              {subtitle}
            </div>
          ) : null}
        </div>

        {facts?.length ? (
          <dl className='mb-3 grid grid-cols-3 gap-x-3 gap-y-2 rounded-md border border-border bg-secondary/30 px-2.5 py-2'>
            {facts.map((f, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: see above
              <div key={i} className='min-w-0'>
                <dt className='truncate text-[10px] text-muted-foreground'>
                  {f.label}
                </dt>
                <dd className='truncate font-mono text-[12px]'>{f.value}</dd>
              </div>
            ))}
          </dl>
        ) : null}

        {context ? (
          <div className='mb-3 rounded-md border border-border bg-secondary/30 p-2.5'>
            {context}
          </div>
        ) : null}

        <EditorBoundary>
          <Suspense fallback={<EditorFallback />}>
            <TradeNoteEditor
              initial={seed}
              onChange={setDoc}
              disabled={saving}
              autoFocus
            />
          </Suspense>
        </EditorBoundary>

        {over ? (
          <div className='mt-1.5 text-[11px] text-destructive leading-relaxed'>
            {t('trade-note-too-long', { max: TRADE_NOTE_MAX_CHARS })}
          </div>
        ) : invalid ? (
          <div className='mt-1.5 text-[11px] text-destructive leading-relaxed'>
            {t('trade-note-invalid')}
          </div>
        ) : hadNote && empty ? (
          <div className='mt-1.5 text-[11px] text-faint leading-relaxed'>
            {t('trade-note-empty-saves-as-delete')}
          </div>
        ) : null}
        {error ? (
          <div className='mt-3 text-[11px] text-destructive leading-relaxed'>
            {error}
          </div>
        ) : null}

        <div className='mt-4 flex gap-2.5'>
          {hadNote ? (
            <button
              type='button'
              disabled={saving}
              onClick={() => {
                if (confirmDelete) onSave(null);
                else setConfirmDelete(true);
              }}
              className={cn(
                'rounded-lg border py-2.5 text-sm disabled:opacity-60',
                confirmDelete
                  ? 'basis-28 border-destructive bg-destructive/10 font-bold text-destructive'
                  : 'basis-20 border-input text-destructive',
              )}
            >
              {confirmDelete
                ? t('trade-note-confirm-delete')
                : t('trade-note-delete')}
            </button>
          ) : null}
          <button
            type='button'
            onClick={onClose}
            disabled={saving}
            className='basis-20 rounded-lg border border-input py-2.5 text-muted-foreground text-sm disabled:opacity-60'
          >
            {t('order-cancel')}
          </button>
          <button
            type='button'
            onClick={save}
            disabled={saving || blocked}
            className='flex-1 rounded-lg bg-primary py-2.5 font-bold text-primary-foreground text-sm hover:brightness-108 disabled:opacity-60'
          >
            {saving ? t('trade-note-saving') : t('trade-note-save')}
          </button>
        </div>
      </div>
    </ModalSheet>
  );
}

function EditorFallback() {
  return (
    <div className='flex h-[10.6rem] items-center justify-center rounded-md border border-input text-[11px] text-faint'>
      {t('trade-note-loading-editor')}
    </div>
  );
}

class EditorBoundary extends Component<
  { children: ReactNode },
  { failed: boolean }
> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isReloadingForStaleChunk()) return;
    captureError(error, {
      source: 'react',
      component_stack: info.componentStack,
    });
  }
  render() {
    if (!this.state.failed) return this.props.children;
    if (isReloadingForStaleChunk()) return null;
    return (
      <div className='flex h-[10.6rem] items-center justify-center rounded-md border border-destructive/50 px-4 text-center text-[11px] text-destructive'>
        {t('trade-note-editor-load-failed')}
      </div>
    );
  }
}
