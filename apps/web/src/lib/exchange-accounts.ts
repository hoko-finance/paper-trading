import {
  type AccountLimits,
  DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE,
  DEFAULT_MAX_ACCOUNTS_PER_USER,
  type EquityErrorCode,
  type ExchangeId,
} from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';
import { missingIpsFor } from '@/lib/egress';
import {
  pickTradeAccountId,
  useTradeAccountStore,
} from '@/lib/trade-account-store';

export const EQUITY_ERROR_LABEL: Record<EquityErrorCode, string> = {
  ip_rejected: t('exchange-ip-not-allowlisted'),
  invalid_key: t('exchange-key-no-longer-valid'),
  unsupported: t('exchange-reads-not-supported-yet'),
  unavailable: t('exchange-temporarily-unreachable'),
};

export function useExchangeAccounts() {
  return useQuery({
    queryKey: ['exchange-accounts'],
    queryFn: async ({ signal }) => {
      const res = await api['exchange-accounts'].$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok)
        throw new Error(t('exchange-failed-load-connected-accounts'));
      return res.json();
    },
    refetchInterval: (query) =>
      query.state.status === 'error' ? 15_000 : false,
  });
}

export function useSimulatedAccess(): boolean | undefined {
  return useBindCapabilities().data?.simulated;
}

export function useAccountLimits(): AccountLimits {
  return (
    useBindCapabilities().data?.limits ?? {
      perExchange: DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE,
      perUser: DEFAULT_MAX_ACCOUNTS_PER_USER,
    }
  );
}

function useBindCapabilities() {
  return useQuery({
    queryKey: ['exchange-capabilities'],
    queryFn: async ({ signal }) => {
      const res = await api['exchange-accounts'].capabilities.$get(
        undefined,
        queryInit(signal),
      );
      if (!res.ok)
        throw new Error(t('exchange-failed-load-connection-options'));
      return res.json();
    },
    staleTime: 5 * 60_000,
  });
}

export function usePendingActivity(accountIds: string[]) {
  return useQuery({
    queryKey: ['pending-activity', [...accountIds].sort()],
    enabled: accountIds.length > 0,
    staleTime: 0,
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const counts = await Promise.all(
        accountIds.map(async (id) => {
          const res = await api['exchange-accounts'][':id'][
            'pending-activity'
          ].$get({ param: { id } }, queryInit(signal, 12_000));
          if (!res.ok)
            throw new Error(t('exchange-failed-check-orders-positions-flight'));
          return res.json();
        }),
      );
      return counts.reduce(
        (acc, c) => ({
          openOrders: acc.openOrders + c.openOrders,
          positions: acc.positions + c.positions,
        }),
        { openOrders: 0, positions: 0 },
      );
    },
  });
}

export function useRenameExchangeAccount() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['exchange_rename'],
    mutationFn: async (args: { id: string; label: string }) => {
      const res = await api['exchange-accounts'][':id'].$patch({
        param: { id: args.id },
        json: { label: args.label },
      });
      if (!res.ok) throw new Error(t('exchange-rename-failed'));
      return res.json();
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['exchange-accounts'] });
    },
  });
}

export function useUnbindExchange() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: ['exchange_unbind'],
    mutationFn: async (accountIds: string[]) => {
      const results = await Promise.allSettled(
        accountIds.map(async (id) => {
          const res = await api['exchange-accounts'][':id'].$delete({
            param: { id },
          });
          if (!res.ok) throw new Error(t('exchange-failed-disconnect'));
        }),
      );
      if (results.some((r) => r.status === 'rejected'))
        throw new Error(t('exchange-failed-disconnect'));
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ['exchange-accounts'] });
      void queryClient.invalidateQueries({ queryKey: ['portfolio'] });
    },
  });
}

export function useExchangeSimulated(
  exchange: ExchangeId,
): boolean | undefined {
  const { data } = useExchangeAccounts();
  const stored = useTradeAccountStore((s) => s.byExchange[exchange]);
  if (data === undefined) return undefined;
  const accountId = pickTradeAccountId(data, exchange, stored);
  return data.find((a) => a.id === accountId)?.simulated ?? false;
}

export function useMarketEnvError(): { retry: () => void } | undefined {
  const q = useExchangeAccounts();
  if (!q.isError || q.data !== undefined) return undefined;
  return { retry: () => void q.refetch() };
}

export function useBoundExchangeCount(): number {
  const { data } = useExchangeAccounts();
  return new Set((data ?? []).map((a) => a.exchange)).size;
}

export function useWhitelistGaps(): {
  exchange: ExchangeId;
  missing: string[];
}[] {
  const { data } = useExchangeAccounts();
  const byExchange = new Map<ExchangeId, string[]>();
  for (const account of data ?? []) {
    const missing = missingIpsFor(account);
    if (!missing.length) continue;
    const merged = new Set([
      ...(byExchange.get(account.exchange) ?? []),
      ...missing,
    ]);
    byExchange.set(account.exchange, [...merged]);
  }
  return [...byExchange].map(([exchange, missing]) => ({ exchange, missing }));
}

export function useExchangeConnectionStatus(): {
  count: number;
  failedCount: number;
  whitelistGaps: { exchange: ExchangeId; missing: string[] }[];
  tone: 'faint' | 'up' | 'warning' | 'down';
} {
  const count = useBoundExchangeCount();
  const { data } = usePortfolio();
  const whitelistGaps = useWhitelistGaps();
  const failed = new Set(
    (data?.accounts ?? []).filter((a) => a.equityError).map((a) => a.exchange),
  );
  const failedCount = failed.size;
  if (count === 0)
    return { count, failedCount: 0, whitelistGaps: [], tone: 'faint' };
  const base = { count, failedCount, whitelistGaps };
  if (failedCount === 0)
    return { ...base, tone: whitelistGaps.length ? 'warning' : 'up' };
  return { ...base, tone: count === 1 ? 'down' : 'warning' };
}

export function usePortfolio() {
  return useQuery({
    queryKey: ['portfolio'],
    queryFn: async ({ signal }) => {
      const res = await api['exchange-accounts'].portfolio.$get(
        undefined,
        queryInit(signal, 15_000),
      );
      if (!res.ok) throw new Error(t('exchange-failed-load-balances'));
      return res.json();
    },
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
}

export function usePositions() {
  return useQuery({
    queryKey: ['positions'],
    queryFn: async ({ signal }) => {
      const res = await api['exchange-accounts'].positions.$get(
        undefined,
        queryInit(signal, 15_000),
      );
      if (!res.ok) throw new Error(t('exchange-failed-load-positions'));
      return res.json();
    },
    staleTime: 15_000,
    refetchInterval: 30_000,
  });
}
