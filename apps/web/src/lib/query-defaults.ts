import type { DefaultOptions } from '@tanstack/react-query';
import { useSessionStore } from '@/lib/auth';

export const queryClientDefaults: DefaultOptions = {
  queries: {
    retry: (failureCount: number) =>
      !useSessionStore.getState().expired && failureCount < 3,
    networkMode: 'always',
  },
  mutations: {
    networkMode: 'always',
    retry: 0,
  },
};
