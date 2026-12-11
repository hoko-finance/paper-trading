import type {
  OAuthAuthRequestView,
  OAuthGrantView,
  OAuthScope,
} from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from './api';

const oauth = () => api.oauth;

export type OAuthRequestGone =
  | 'missing'
  | 'not_found'
  | 'request_not_pending'
  | 'request_expired';

export type OAuthRequestState =
  | { kind: 'ok'; view: OAuthAuthRequestView }
  | { kind: 'gone'; reason: OAuthRequestGone };

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function consentRequestId(search: string): string | null {
  const id = new URLSearchParams(search).get('req');
  return id && UUID_RE.test(id) ? id : null;
}

function goneFromStatus(status: number): OAuthRequestGone | null {
  if (status === 404 || status === 400) return 'not_found';
  if (status === 409) return 'request_not_pending';
  if (status === 410) return 'request_expired';
  return null;
}

export function useOAuthRequest(id: string | null) {
  return useQuery({
    queryKey: ['oauth-request', id],
    enabled: id !== null,
    staleTime: Number.POSITIVE_INFINITY,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }): Promise<OAuthRequestState> => {
      if (id === null) return { kind: 'gone', reason: 'missing' };
      const res = await oauth().requests[':id'].$get(
        { param: { id } },
        queryInit(signal),
      );
      if (res.status === 200) return { kind: 'ok', view: await res.json() };
      const gone = goneFromStatus(res.status);
      if (gone) return { kind: 'gone', reason: gone };
      throw new Error(`oauth request ${res.status}`);
    },
  });
}

export type ConsentDecisionResult =
  | { kind: 'redirect'; redirectTo: string }
  | { kind: 'gone'; reason: OAuthRequestGone }
  | { kind: 'error'; message: string };

export function approvedScopes(notes: boolean): OAuthScope[] {
  return notes ? ['read', 'read:notes'] : ['read'];
}

export async function decideConsent(
  id: string,
  decision: { approve: true; notes: boolean } | { approve: false },
): Promise<ConsentDecisionResult> {
  try {
    const req = oauth().requests[':id'];
    const res = decision.approve
      ? await req.approve.$post({
          param: { id },
          json: { scopes: approvedScopes(decision.notes) },
        })
      : await req.deny.$post({ param: { id } });
    if (res.status === 200) {
      const { redirectTo } = (await res.json()) as { redirectTo: string };
      return { kind: 'redirect', redirectTo };
    }
    const gone = goneFromStatus(res.status);
    if (gone) return { kind: 'gone', reason: gone };
    return { kind: 'error', message: t('oauth-consent-action-failed') };
  } catch {
    return { kind: 'error', message: t('oauth-consent-action-failed') };
  }
}

export const OAUTH_GRANTS_KEY = ['oauth-grants'] as const;

export function useOAuthGrants() {
  return useQuery({
    queryKey: OAUTH_GRANTS_KEY,
    queryFn: async ({ signal }) => {
      const res = await oauth().grants.$get(undefined, queryInit(signal));
      if (res.status !== 200) throw new Error(`oauth grants ${res.status}`);
      return (await res.json()).grants as OAuthGrantView[];
    },
  });
}

export function useRevokeOAuthGrant() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['oauth_grant_revoke'],
    retry: 0,
    mutationFn: async (id: string) => {
      const res = await oauth().grants[':id'].$delete({ param: { id } });
      if (res.status !== 200 && res.status !== 404) {
        throw new Error(t('oauth-apps-revoke-failed'));
      }
      return id;
    },
    onSuccess: (id) => {
      qc.setQueryData<OAuthGrantView[]>(OAUTH_GRANTS_KEY, (list) =>
        list?.filter((g) => g.id !== id),
      );
    },
  });
}
