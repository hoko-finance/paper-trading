import { Alert, AlertDescription, AlertTitle, cn } from '@hoko/ui';
import { onlineManager } from '@tanstack/react-query';
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { joinList, t } from '@/i18n';

type LoadErrorEntry = {
  id: string;
  label: string;
  retry: () => void;
};

type LoadErrorCtx = {
  entries: readonly LoadErrorEntry[];
  report: (id: string, entry: LoadErrorEntry | null) => void;
};

const Ctx = createContext<LoadErrorCtx | null>(null);

export function LoadErrorProvider({ children }: { children: ReactNode }) {
  const [map, setMap] = useState<Record<string, LoadErrorEntry>>({});

  const report = useCallback((id: string, entry: LoadErrorEntry | null) => {
    setMap((prev) => {
      if (!entry) {
        if (!(id in prev)) return prev;
        const next = { ...prev };
        delete next[id];
        return next;
      }
      const cur = prev[id];
      if (cur && cur.label === entry.label) return prev;
      return { ...prev, [id]: entry };
    });
  }, []);

  const entries = useMemo(() => Object.values(map), [map]);
  const value = useMemo<LoadErrorCtx>(
    () => ({ entries, report }),
    [entries, report],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useReportLoadError(
  id: string,
  label: string,
  q: { isError: boolean; refetch: () => unknown },
): void {
  const ctx = useContext(Ctx);
  const retryRef = useRef(q.refetch);
  retryRef.current = q.refetch;

  const active = q.isError;

  const report = ctx?.report;

  useEffect(() => {
    if (!report) return;
    if (!active) {
      report(id, null);
      return;
    }
    report(id, {
      id,
      label,
      retry: () => {
        retryRef.current();
      },
    });
    return () => report(id, null);
  }, [report, id, label, active]);
}

export function LoadErrorLine({
  onRetry,
  className,
  label,
}: {
  onRetry: () => void;
  className?: string;
  label?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap font-normal font-sans text-muted-foreground text-xs',
        className,
      )}
    >
      {label ?? t('shell-unavailable-right-now')}
      <button
        type='button'
        onClick={onRetry}
        className='tap-h font-semibold text-primary underline underline-offset-2 hover:brightness-108'
      >
        {t('shell-retry')}
      </button>
    </span>
  );
}

export function PageLoadAlert({ className }: { className?: string }) {
  const ctx = useContext(Ctx);
  const entries = ctx?.entries ?? [];
  const online = useOnline();
  if (entries.length < 2) return null;

  return (
    <Alert variant='warning' className={cn('flex flex-col gap-2', className)}>
      <div>
        <AlertTitle>
          {t('shell-count-sections-failed-load', { count: entries.length })}
        </AlertTitle>
        <AlertDescription>
          {joinList(entries.map((e) => e.label))}
          {online ? null : (
            <div className='mt-1'>{t('shell-device-appears-offline')}</div>
          )}
        </AlertDescription>
      </div>
      <button
        type='button'
        onClick={() => {
          for (const e of entries) e.retry();
        }}
        className='tap-h self-start rounded-md border border-input bg-card px-3 py-1.5 font-semibold text-xs hover:border-primary'
      >
        {t('shell-retry-all')}
      </button>
    </Alert>
  );
}

function useOnline(): boolean {
  return useSyncExternalStore(
    (onChange) => onlineManager.subscribe(onChange),
    () => onlineManager.isOnline(),
    () => true,
  );
}
