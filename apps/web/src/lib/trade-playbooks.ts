import type {
  TradePlaybookSummary,
  TradePlaybookUpdateRequest,
  TradePlaybookView,
} from '@hoko/schemas';
import {
  type QueryClient,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from './api';

export const PLAYBOOK_LIST_KEY = ['trade-playbooks'] as const;
export const playbookKey = (id: string) => ['trade-playbook', id] as const;

export class PlaybookNotFoundError extends Error {
  constructor() {
    super(t('trade-playbook-not-found'));
    this.name = 'PlaybookNotFoundError';
  }
}

const playbooks = () => api['trade-playbooks'];

export function sortPlaybooks(
  list: readonly TradePlaybookSummary[],
): TradePlaybookSummary[] {
  return [...list].sort((a, b) => b.updatedAt - a.updatedAt);
}

export function useTradePlaybooks(enabled = true) {
  return useQuery({
    queryKey: PLAYBOOK_LIST_KEY,
    enabled,
    queryFn: async ({ signal }) => {
      const res = await playbooks().$get(undefined, queryInit(signal));
      if (res.status !== 200) throw new Error(`playbooks ${res.status}`);
      return (await res.json()).playbooks;
    },
  });
}

export function useTradePlaybook(id: string | null) {
  return useQuery({
    queryKey: playbookKey(id ?? ''),
    enabled: id !== null,
    queryFn: async ({ signal }) => {
      const res = await playbooks()[':id'].$get(
        { param: { id: id ?? '' } },
        queryInit(signal),
      );
      if (res.status === 404) throw new PlaybookNotFoundError();
      if (res.status !== 200) throw new Error(`playbook ${res.status}`);
      return (await res.json()) as TradePlaybookView;
    },
    retry: (n, e) => !(e instanceof PlaybookNotFoundError) && n < 3,
    refetchOnWindowFocus: true,
  });
}

export type PutPlaybookResult =
  | { kind: 'ok'; playbook: TradePlaybookView }
  | { kind: 'conflict'; playbook: TradePlaybookView }
  | { kind: 'not-found' }
  | { kind: 'error' };

export async function putPlaybook(
  id: string,
  req: TradePlaybookUpdateRequest,
): Promise<PutPlaybookResult> {
  try {
    const res = await playbooks()[':id'].$put({ param: { id }, json: req });
    if (res.status === 200) {
      return { kind: 'ok', playbook: (await res.json()) as TradePlaybookView };
    }
    if (res.status === 409) {
      const body = (await res.json()) as { playbook: TradePlaybookView };
      return { kind: 'conflict', playbook: body.playbook };
    }
    if (res.status === 404) return { kind: 'not-found' };
    return { kind: 'error' };
  } catch {
    return { kind: 'error' };
  }
}

export function cachePlaybook(qc: QueryClient, p: TradePlaybookView): void {
  qc.setQueryData(playbookKey(p.id), p);
  qc.setQueryData<TradePlaybookSummary[]>(PLAYBOOK_LIST_KEY, (list) => {
    if (!list) return list;
    const row = { id: p.id, title: p.title, updatedAt: p.updatedAt };
    const others = list.filter((r) => r.id !== p.id);
    return sortPlaybooks([row, ...others]);
  });
}

export class PlaybookLimitError extends Error {
  constructor(readonly limit: number) {
    super(t('trade-playbook-limit', { limit: String(limit) }));
    this.name = 'PlaybookLimitError';
  }
}

export function useCreatePlaybook() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['trade_playbook_create'],
    retry: 0,
    mutationFn: async (title: string) => {
      const res = await playbooks().$post({ json: { title } });
      if (res.status === 201) return (await res.json()) as TradePlaybookView;
      if (res.status === 409) {
        const body = (await res.json()) as { limit: number };
        throw new PlaybookLimitError(body.limit);
      }
      throw new Error(t('trade-playbook-create-failed'));
    },
    onSuccess: (p) => cachePlaybook(qc, p),
  });
}

export function useDeletePlaybook() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['trade_playbook_delete'],
    retry: 0,
    mutationFn: async (id: string) => {
      const res = await playbooks()[':id'].$delete({ param: { id } });
      if (res.status !== 200 && res.status !== 404) {
        throw new Error(t('trade-playbook-delete-failed'));
      }
      return id;
    },
    onSuccess: (id) => {
      qc.setQueryData<TradePlaybookSummary[]>(PLAYBOOK_LIST_KEY, (list) =>
        list?.filter((r) => r.id !== id),
      );
      qc.removeQueries({ queryKey: playbookKey(id) });
    },
  });
}
