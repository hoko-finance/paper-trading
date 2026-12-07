import { useQuery } from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from '@/lib/api';

export function useOnboardingTasks() {
  return useQuery({
    queryKey: ['onboarding', 'tasks'],
    queryFn: async ({ signal }) => {
      const res = await api.onboarding.tasks.$get(undefined, queryInit(signal));
      if (!res.ok) throw new Error(t('auth-failed-load-getting-started-tasks'));
      return res.json();
    },
    staleTime: 30_000,
  });
}
