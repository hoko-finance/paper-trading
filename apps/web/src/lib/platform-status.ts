import { useQuery } from '@tanstack/react-query';
import { api, queryInit } from '@/lib/api';
import { type MonitorIndicator, monitorIndicator } from '@/lib/monitor-status';

const POLL_MS = 30_000;

export const PLATFORM_STATUS_KEY = ['platform-status'] as const;

export function usePlatformStatus() {
  return useQuery({
    queryKey: PLATFORM_STATUS_KEY,
    queryFn: async ({ signal }) => {
      const res = await api.platform.status.$get(
        undefined,
        queryInit(signal, 5_000),
      );
      if (!res.ok) throw new Error(`platform status: http ${res.status}`);
      return res.json();
    },
    refetchInterval: POLL_MS,
    refetchIntervalInBackground: false,
    retry: 1,
  });
}

export function useMonitorIndicator(): MonitorIndicator {
  const q = usePlatformStatus();
  return monitorIndicator({ data: q.data, isError: q.isError });
}
