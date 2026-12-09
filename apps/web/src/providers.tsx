import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query';
import { type ComponentType, type ReactNode, useEffect, useState } from 'react';
import { syncActivityAfterMutation } from '@/lib/activity-sync';
import { syncMarketsFor } from '@/lib/post-mutation-sync';
import { isReloadingForStaleChunk } from '@/lib/preload-error-reload';
import { providePrivyTokenSource } from '@/lib/privy-token';
import { queryClientDefaults } from '@/lib/query-defaults';
import { resolvePrivyAppId } from '@/lib/runtime-config';
import { captureError, trackEvent } from '@/lib/telemetry';
import {
  errorCodeOf,
  httpStatusOf,
  isExpectedFailure,
  mutationTelemetry,
  queryErrorThrottle,
  traceIdOf,
} from '@/lib/telemetry-policy';

const mutationEvents = mutationTelemetry({
  track: trackEvent,
  capture: captureError,
});

const queryErrors = queryErrorThrottle({ windowMs: 60_000 });

const queryClient: QueryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      if (isExpectedFailure(error)) return;
      const queryKey = JSON.stringify(query.queryKey);
      const admitted = queryErrors.admit(
        `${String(query.queryKey[0])}|${errorCodeOf(error) ?? ''}`,
      );
      if (!admitted) return;
      captureError(error, {
        source: 'react-query',
        kind: 'query',
        trace_id: traceIdOf(error),
        status: httpStatusOf(error),
        query_key: queryKey,
        suppressed: admitted.suppressed,
      });
    },
  }),
  mutationCache: new MutationCache({
    onMutate: (_vars, m) => mutationEvents.onMutate(m.options.mutationKey),
    onSuccess: (_d, _v, _c, m) => {
      mutationEvents.onSuccess(m.options.mutationKey);
      syncActivityAfterMutation(
        queryClient,
        syncMarketsFor(m.options.mutationKey),
      );
    },
    onError: (error, _v, _c, m) =>
      mutationEvents.onError(error, m.options.mutationKey),
  }),
  defaultOptions: queryClientDefaults,
});
const privyAppId = resolvePrivyAppId();

type PrivyBridgeComponent = ComponentType<{ appId: string }>;

const privyBridge: Promise<PrivyBridgeComponent | null> = privyAppId
  ? import('./privy-bridge')
      .then((m) => m.PrivyBridge)
      .catch((error: unknown) => {
        if (!isReloadingForStaleChunk()) {
          captureError(error, { source: 'privy-bridge-import' });
        }
        providePrivyTokenSource(null);
        return null;
      })
  : Promise.resolve(null);

function LazyPrivyBridge({ appId }: { appId: string }) {
  const [Bridge, setBridge] = useState<PrivyBridgeComponent | null>(null);
  useEffect(() => {
    let alive = true;
    void privyBridge.then((c) => {
      if (alive && c) setBridge(() => c);
    });
    return () => {
      alive = false;
    };
  }, []);
  return Bridge ? <Bridge appId={appId} /> : null;
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      {children}
      {privyAppId ? <LazyPrivyBridge appId={privyAppId} /> : null}
    </QueryClientProvider>
  );
}
