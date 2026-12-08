import {
  TRADE_PLAYBOOK_MAX_CHARS,
  TRADE_PLAYBOOK_TITLE_MAX_CHARS,
  type TradePlaybookSummary,
  type TradePlaybookView,
  tradePlaybookLength,
} from '@hoko/schemas';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  cn,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@hoko/ui';
import { useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import {
  type ComponentType,
  type ReactNode,
  type Ref,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import { toast } from 'react-toastify';
import { ActionHint } from '@/components/hint';
import { t } from '@/i18n';
import { LoadErrorLine } from '@/lib/load-errors';
import {
  cachePlaybook,
  PLAYBOOK_LIST_KEY,
  PlaybookNotFoundError,
  playbookKey,
  putPlaybook,
  useCreatePlaybook,
  useDeletePlaybook,
  useTradePlaybook,
  useTradePlaybooks,
} from '@/lib/trade-playbooks';
import { useTradePlaybookStore } from '@/stores/trade-playbook';
import { PlaybookEditor } from './playbook-editor';
import { PlaybookSaver, type PlaybookSaveStatus } from './playbook-saver';
import type { PlaybookEditorHandle, PlaybookEditorProps } from './types';

export interface PlaybookPanelHandle {
  flush: () => void;
  restoreFocus: () => void;
}

export interface PlaybookPanelProps {
  className?: string;
  autoFocus?: boolean;
  editor?: ComponentType<PlaybookEditorProps>;
  saveDelayMs?: number;
  ref?: Ref<PlaybookPanelHandle>;
}

interface Session {
  id: string;
  saver: PlaybookSaver;
  seed: TradePlaybookView;
  version: number;
}

export function PlaybookPanel({
  className,
  autoFocus = false,
  editor: Editor = PlaybookEditor,
  saveDelayMs,
  ref,
}: PlaybookPanelProps) {
  const qc = useQueryClient();
  const list = useTradePlaybooks();
  const rows = list.data;
  const storedId = useTradePlaybookStore((s) => s.playbookId);
  const select = useTradePlaybookStore((s) => s.select);
  const id = rows
    ? rows.some((r) => r.id === storedId)
      ? storedId
      : (rows[0]?.id ?? null)
    : storedId;
  useEffect(() => {
    if (rows && id !== storedId) select(id);
  }, [rows, id, storedId, select]);

  const detail = useTradePlaybook(id);
  const [session, setSession] = useState<Session | null>(null);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const [status, setStatus] = useState<PlaybookSaveStatus>({ kind: 'idle' });

  const lostToast = (title: string) => () =>
    toast.error(t('trade-playbook-not-saved', { title }));

  // biome-ignore lint/correctness/useExhaustiveDependencies: keyed on the selection and its data; the rest is read
  useEffect(() => {
    const cur = sessionRef.current;
    const data = detail.data;
    if (cur && cur.id !== id) {
      cur.saver.detach(lostToast(cur.seed.title));
      setSession(null);
      setStatus({ kind: 'idle' });
    }
    if (!id || !data || data.id !== id) return;
    if (cur?.id === id) {
      if (cur.saver.adopt(data)) {
        setSession({ ...cur, seed: data, version: cur.version + 1 });
      }
      return;
    }
    const saver = new PlaybookSaver(id, data.updatedAt, {
      put: putPlaybook,
      onSaved: (p) => cachePlaybook(qc, p),
      tooLong: (doc) => tradePlaybookLength(doc) > TRADE_PLAYBOOK_MAX_CHARS,
      ...(saveDelayMs !== undefined ? { delayMs: saveDelayMs } : {}),
    });
    setSession({ id, saver, seed: data, version: 0 });
    setStatus(saver.state);
  }, [id, detail.data]);

  useEffect(() => session?.saver.subscribe(setStatus), [session?.saver]);

  const editorRef = useRef<PlaybookEditorHandle>(null);
  useImperativeHandle(
    ref,
    () => ({
      flush: () => sessionRef.current?.saver.flush(),
      restoreFocus: () => editorRef.current?.restoreFocus(),
    }),
    [],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: mount / unmount only
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        sessionRef.current?.saver.flush();
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      const cur = sessionRef.current;
      cur?.saver.detach(lostToast(cur.seed.title));
    };
  }, []);

  const gone =
    status.kind === 'gone' || detail.error instanceof PlaybookNotFoundError;
  useEffect(() => {
    if (!gone) return;
    toast.info(t('trade-playbook-not-found'));
    void qc.invalidateQueries({ queryKey: PLAYBOOK_LIST_KEY });
  }, [gone, qc]);

  const create = useCreatePlaybook();
  const remove = useDeletePlaybook();
  const [renaming, setRenaming] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<TradePlaybookSummary | null>(null);

  const onCreate = () => {
    create.mutate(t('trade-playbook-untitled'), {
      onSuccess: (p) => {
        select(p.id);
        setRenaming(p.id);
      },
      onError: (e) => toast.error(e.message),
    });
  };

  const onRename = (row: TradePlaybookSummary, raw: string) => {
    setRenaming(null);
    const title = raw.trim();
    if (!title || title === row.title) return;
    qc.setQueryData<TradePlaybookSummary[]>(PLAYBOOK_LIST_KEY, (l) =>
      l?.map((r) => (r.id === row.id ? { ...r, title } : r)),
    );
    if (session?.id === row.id) {
      session.saver.rename(title);
      return;
    }
    void renameClosed(row, title).then((ok) => {
      if (ok) return;
      toast.error(t('trade-playbook-rename-failed'));
      void qc.invalidateQueries({ queryKey: PLAYBOOK_LIST_KEY });
    });
  };

  const renameClosed = async (row: TradePlaybookSummary, title: string) => {
    let r = await putPlaybook(row.id, { title, baseUpdatedAt: row.updatedAt });
    if (r.kind === 'conflict') {
      r = await putPlaybook(row.id, {
        title,
        baseUpdatedAt: r.playbook.updatedAt,
      });
    }
    if (r.kind !== 'ok') return false;
    cachePlaybook(qc, r.playbook);
    return true;
  };

  const onDelete = (row: TradePlaybookSummary) => {
    setDeleting(null);
    if (session?.id === row.id) session.saver.discard();
    remove.mutate(row.id, {
      onError: (e) => {
        toast.error(e.message);
        if (session?.id === row.id) {
          setSession(null);
          void qc.resetQueries({ queryKey: playbookKey(row.id) });
        }
      },
    });
  };

  const box = cn('@container flex min-h-0 flex-col', className);

  if (list.isPending) {
    return (
      <div className={box}>
        <p className='p-4 text-muted-foreground text-xs'>
          {t('trade-playbook-loading')}
        </p>
      </div>
    );
  }
  if (list.isError || !rows) {
    return (
      <div className={box}>
        <div className='p-4'>
          <LoadErrorLine onRetry={() => void list.refetch()} />
        </div>
      </div>
    );
  }
  if (rows.length === 0) {
    return (
      <div className={cn(box, 'items-center justify-center gap-3 p-6')}>
        <p className='max-w-72 text-center text-muted-foreground text-xs leading-relaxed'>
          {t('trade-playbook-empty')}
        </p>
        <Button size='sm' onClick={onCreate} disabled={create.isPending}>
          <Plus size={14} />
          {t('trade-playbook-new')}
        </Button>
      </div>
    );
  }

  const current = rows.find((r) => r.id === id);
  const newButton = (
    <ActionHint text={t('trade-playbook-new')}>
      <button
        type='button'
        aria-label={t('trade-playbook-new')}
        onClick={onCreate}
        disabled={create.isPending}
        className='tap-area shrink-0 rounded p-1 text-muted-foreground hover:bg-accent hover:text-foreground disabled:opacity-50'
      >
        <Plus size={14} />
      </button>
    </ActionHint>
  );

  return (
    <div className={box}>
      <div className='flex min-h-0 flex-1 @lg:flex-row flex-col'>
        <aside className='@lg:flex hidden min-h-0 w-48 shrink-0 flex-col border-border border-r'>
          <div className='flex items-center justify-between gap-2 px-2 py-1.5'>
            <span className='text-[11px] text-muted-foreground'>
              {t('trade-playbook-list', { n: String(rows.length) })}
            </span>
            {newButton}
          </div>
          <ul className='scrollbar-styled min-h-0 flex-1 overflow-y-auto px-1 pb-1'>
            {rows.map((row) => (
              <li key={row.id}>
                {renaming === row.id ? (
                  <TitleInput
                    initial={row.title}
                    onDone={(v) => onRename(row, v)}
                    onCancel={() => setRenaming(null)}
                  />
                ) : (
                  <PlaybookRow
                    row={row}
                    selected={row.id === id}
                    onSelect={() => select(row.id)}
                    onRename={() => setRenaming(row.id)}
                    onDelete={() => setDeleting(row)}
                  />
                )}
              </li>
            ))}
          </ul>
        </aside>

        <div className='flex @lg:hidden shrink-0 items-center gap-1 border-border border-b px-2 py-1.5'>
          {renaming && current && renaming === current.id ? (
            <TitleInput
              initial={current.title}
              onDone={(v) => onRename(current, v)}
              onCancel={() => setRenaming(null)}
            />
          ) : (
            <>
              <Select value={id ?? undefined} onValueChange={select}>
                <SelectTrigger
                  aria-label={t('trade-playbook-select')}
                  className='h-7 min-w-0 flex-1 py-0 text-xs [&>span]:truncate'
                >
                  <SelectValue placeholder={t('trade-playbook-select')} />
                </SelectTrigger>
                <SelectContent>
                  {rows.map((row) => (
                    <SelectItem key={row.id} value={row.id}>
                      {row.title}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {current ? (
                <>
                  <IconAction
                    label={t('trade-playbook-rename')}
                    onClick={() => setRenaming(current.id)}
                  >
                    <Pencil size={13} />
                  </IconAction>
                  <IconAction
                    label={t('trade-playbook-delete')}
                    onClick={() => setDeleting(current)}
                  >
                    <Trash2 size={13} />
                  </IconAction>
                </>
              ) : null}
              {newButton}
            </>
          )}
        </div>

        <section className='flex min-h-0 min-w-0 flex-1 flex-col'>
          <div className='flex min-h-7 shrink-0 items-center @lg:justify-start justify-end gap-2 px-3 pt-1.5 pb-1'>
            <h3 className='@lg:block hidden min-w-0 truncate font-medium text-sm'>
              {current?.title ?? ''}
            </h3>
            <SaveStatus
              status={status}
              onRetry={() => session?.saver.flush()}
            />
          </div>
          {status.kind === 'conflict' && session ? (
            <Notice tone='warning'>
              <span>{t('trade-playbook-conflict')}</span>
              <span className='flex gap-2'>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-6 px-2'
                  onClick={() => {
                    const latest = session.saver.takeLatest();
                    if (latest) {
                      setSession({
                        ...session,
                        seed: latest,
                        version: session.version + 1,
                      });
                    }
                  }}
                >
                  {t('trade-playbook-conflict-load')}
                </Button>
                <Button
                  size='sm'
                  variant='outline'
                  className='h-6 px-2'
                  onClick={() => session.saver.overwrite()}
                >
                  {t('trade-playbook-conflict-overwrite')}
                </Button>
              </span>
            </Notice>
          ) : null}
          {status.kind === 'too-long' ? (
            <Notice tone='destructive'>
              {t('trade-playbook-too-long', {
                max: String(TRADE_PLAYBOOK_MAX_CHARS),
              })}
            </Notice>
          ) : null}
          {session && session.id === id ? (
            <Editor
              key={`${session.id}:${session.version}`}
              ref={editorRef}
              initial={session.seed.body}
              onChange={(doc) => session.saver.edit(doc)}
              disabled={status.kind === 'gone'}
              autoFocus={autoFocus && renaming === null}
              className='min-h-0 flex-1 px-3 pb-2'
            />
          ) : detail.isError && !gone ? (
            <div className='px-3 py-2'>
              <LoadErrorLine onRetry={() => void detail.refetch()} />
            </div>
          ) : (
            <p className='px-3 py-2 text-muted-foreground text-xs'>
              {t('trade-playbook-loading')}
            </p>
          )}
        </section>
      </div>

      <AlertDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t('trade-playbook-delete-title', {
                title: deleting?.title ?? '',
              })}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {t('trade-playbook-delete-desc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>
              {t('trade-playbook-delete-cancel')}
            </AlertDialogCancel>
            <AlertDialogAction
              className='bg-destructive text-destructive-foreground hover:bg-destructive/90'
              onClick={() => {
                if (deleting) onDelete(deleting);
              }}
            >
              {t('trade-playbook-delete-confirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function PlaybookRow({
  row,
  selected,
  onSelect,
  onRename,
  onDelete,
}: {
  row: TradePlaybookSummary;
  selected: boolean;
  onSelect: () => void;
  onRename: () => void;
  onDelete: () => void;
}) {
  return (
    <div
      className={cn(
        'group flex items-center rounded',
        selected ? 'bg-accent text-foreground' : 'hover:bg-accent/60',
      )}
    >
      <button
        type='button'
        onClick={onSelect}
        aria-current={selected ? 'true' : undefined}
        className={cn(
          'min-w-0 flex-1 truncate px-2 py-1.5 text-left text-xs',
          selected ? 'font-medium' : 'text-muted-foreground',
        )}
      >
        {row.title}
      </button>
      <span className='flex shrink-0 pr-1 opacity-100 pointer-fine:opacity-0 pointer-fine:group-focus-within:opacity-100 pointer-fine:group-hover:opacity-100'>
        <IconAction label={t('trade-playbook-rename')} onClick={onRename}>
          <Pencil size={12} />
        </IconAction>
        <IconAction label={t('trade-playbook-delete')} onClick={onDelete}>
          <Trash2 size={12} />
        </IconAction>
      </span>
    </div>
  );
}

function IconAction({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <ActionHint text={label}>
      <button
        type='button'
        aria-label={label}
        onClick={onClick}
        className='tap-area shrink-0 rounded p-1 text-muted-foreground hover:text-foreground'
      >
        {children}
      </button>
    </ActionHint>
  );
}

function TitleInput({
  initial,
  onDone,
  onCancel,
}: {
  initial: string;
  onDone: (title: string) => void;
  onCancel: () => void;
}) {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const finish = (save: boolean) => {
    if (done.current) return;
    done.current = true;
    if (save) onDone(value);
    else onCancel();
  };
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: the user just asked to rename
      autoFocus
      aria-label={t('trade-playbook-name')}
      value={value}
      onFocus={(e) => e.currentTarget.select()}
      onChange={(e) =>
        setValue(
          Array.from(e.target.value)
            .slice(0, TRADE_PLAYBOOK_TITLE_MAX_CHARS)
            .join(''),
        )
      }
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
      className='h-7 w-full min-w-0 flex-1 rounded border border-primary bg-background px-2 text-xs outline-none'
    />
  );
}

function SaveStatus({
  status,
  onRetry,
}: {
  status: PlaybookSaveStatus;
  onRetry: () => void;
}) {
  const text =
    status.kind === 'pending' || status.kind === 'saving'
      ? t('trade-playbook-saving')
      : status.kind === 'saved'
        ? t('trade-playbook-saved')
        : null;
  if (status.kind === 'error') {
    return (
      <span
        role='status'
        className='flex shrink-0 items-center gap-1.5 text-[11px] text-destructive'
      >
        {t('trade-playbook-save-failed')}
        <button
          type='button'
          onClick={onRetry}
          className='tap-h font-semibold text-primary underline underline-offset-2'
        >
          {t('trade-playbook-retry')}
        </button>
      </span>
    );
  }
  return (
    <span role='status' className='shrink-0 text-[11px] text-faint'>
      {text}
    </span>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: 'warning' | 'destructive';
  children: ReactNode;
}) {
  return (
    <div
      role='alert'
      className={cn(
        'mx-3 mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2 rounded border px-2 py-1.5 text-[11px]',
        tone === 'warning'
          ? 'border-warning/40 bg-warning/10 text-warning'
          : 'border-destructive/40 bg-destructive/10 text-destructive',
      )}
    >
      {children}
    </div>
  );
}
