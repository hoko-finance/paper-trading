import type { TpslTemplateUpsert } from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from 'react-toastify';
import { t } from '@/i18n';
import { api } from '@/lib/api';

export interface InflightOrderRow {
  localOrderId: string;
  symbol: string;
  legs: number;
}

export interface InflightSummary {
  count: number;
  cursor?: string;
  orders: InflightOrderRow[];
  excluded: {
    triggered: number;
    tpslCanceled: number;
    noLegs: number;
    exchangeAttached: number;
    perpUnsupported?: number;
  };
}

export function useTemplateInflight(templateId: string | undefined) {
  return useQuery({
    queryKey: ['template-inflight', templateId],
    enabled: Boolean(templateId),
    staleTime: 5_000,
    queryFn: async (): Promise<InflightSummary> => {
      const res = await api.templates[':id'].inflight.$get({
        param: { id: templateId as string },
        query: {},
      });
      if (!res.ok) throw new Error(t('tpsl-could-not-fetch-orders-flight'));
      return (await res.json()) as InflightSummary;
    },
  });
}

export async function fetchInflightPage(
  templateId: string,
  cursor: string,
): Promise<InflightSummary> {
  const res = await api.templates[':id'].inflight.$get({
    param: { id: templateId },
    query: { cursor },
  });
  if (!res.ok) throw new Error(t('tpsl-could-not-fetch-orders-flight'));
  return (await res.json()) as InflightSummary;
}

const PROPAGATE_ERROR_TEXT: Record<string, string> = {
  template_version_conflict: t(
    'tpsl-strategy-changed-elsewhere-refresh-try-again',
  ),
  precondition_required: t('tpsl-page-out-date-refresh-try-again'),
  propagation_in_progress: t('tpsl-previous-sync-has-not-finished-check'),
  run_not_retryable: t('tpsl-sync-has-finished-abandoned-cannot-retried'),
  run_not_abandonable: t('tpsl-sync-has-finished'),
  not_found: t('tpsl-strategy-no-longer-exists'),
};

async function unwrapPropagate<T>(res: {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}): Promise<T> {
  const body = (await res.json().catch(() => undefined)) as
    | Record<string, unknown>
    | undefined;
  if (!res.ok || (body && 'error' in body)) {
    const code = body?.error as string | undefined;
    throw new Error(
      (code && PROPAGATE_ERROR_TEXT[code]) ??
        t('tpsl-operation-failed-please-try-again-shortly'),
    );
  }
  return body as T;
}

interface Accepted {
  runId: string;
  templateVersion: number;
  items: number;
}

export function usePropagateWithEdit() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['tpsl_propagate'],
    mutationFn: async (args: {
      templateId: string;
      expectedVersion: number;
      input: TpslTemplateUpsert;
    }) =>
      unwrapPropagate<Accepted>(
        await api.templates[':id']['propagate-with-edit'].$post({
          param: { id: args.templateId },
          json: { ...args.input, expectedVersion: args.expectedVersion },
        }),
      ),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ['tpsl-templates'] });
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function usePropagationRun(runId: string | undefined) {
  return useQuery({
    queryKey: ['propagation-run', runId],
    enabled: Boolean(runId),
    refetchInterval: (q) => {
      const s = (q.state.data as { status?: string } | undefined)?.status;
      return s === 'done' || s === 'abandoned' ? false : 2_000;
    },
    queryFn: async () => {
      const res = await api.templates.propagations[':runId'].$get({
        param: { runId: runId as string },
        query: {},
      });
      if (!res.ok) throw new Error(t('tpsl-could-not-fetch-sync-progress'));
      return (await res.json()) as {
        runId: string;
        status: string;
        counts: Record<string, number>;
        items: {
          localOrderId: string;
          status: string;
          error?: string;
          partial?: boolean;
        }[];
      };
    },
  });
}

export function useRetryPropagation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['tpsl_propagate_retry'],
    mutationFn: async (runId: string) =>
      unwrapPropagate<{ ok: true }>(
        await api.templates.propagations[':runId'].retry.$post({
          param: { runId },
        }),
      ),
    onSuccess: (_r, runId) => {
      void queryClient.invalidateQueries({
        queryKey: ['propagation-run', runId],
      });
      toast.success(t('tpsl-requeued'));
    },
    onError: (e: Error) => toast.error(e.message),
  });
}

export function useAbandonPropagation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['tpsl_propagate_abandon'],
    mutationFn: async (runId: string) =>
      unwrapPropagate<{ ok: true }>(
        await api.templates.propagations[':runId'].abandon.$post({
          param: { runId },
        }),
      ),
    onSuccess: (_r, runId) => {
      void queryClient.invalidateQueries({
        queryKey: ['propagation-run', runId],
      });
      toast.info(t('tpsl-sync-abandoned'));
    },
    onError: (e: Error) => toast.error(e.message),
  });
}
