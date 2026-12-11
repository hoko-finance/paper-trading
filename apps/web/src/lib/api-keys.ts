import type {
  ApiKeyCreated,
  ApiKeyCreateRequest,
  ApiKeyView,
} from '@hoko/schemas';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { t } from '@/i18n';
import { api, queryInit } from './api';

export const API_KEYS_KEY = ['api-keys'] as const;

const apiKeys = () => api['api-keys'];

export function useApiKeys() {
  return useQuery({
    queryKey: API_KEYS_KEY,
    queryFn: async ({ signal }) => {
      const res = await apiKeys().$get(undefined, queryInit(signal));
      if (res.status !== 200) throw new Error(`api-keys ${res.status}`);
      return (await res.json()).keys as ApiKeyView[];
    },
  });
}

export function apiKeyExpired(k: ApiKeyView, now = Date.now()): boolean {
  return k.expiresAt !== null && k.expiresAt <= now;
}

export type CreateApiKeyResult =
  | { kind: 'ok'; created: ApiKeyCreated }
  | { kind: 'limit'; limit: number }
  | { kind: 'error'; message: string };

export async function createApiKey(
  req: ApiKeyCreateRequest,
): Promise<CreateApiKeyResult> {
  try {
    const res = await apiKeys().$post({ json: req });
    if (res.status === 201) {
      return { kind: 'ok', created: (await res.json()) as ApiKeyCreated };
    }
    if (res.status === 409) {
      const body = (await res.json()) as { limit: number };
      return { kind: 'limit', limit: body.limit };
    }
    if ((res.status as number) === 429) {
      return { kind: 'error', message: t('api-key-create-rate-limited') };
    }
    return { kind: 'error', message: t('api-key-create-failed') };
  } catch {
    return { kind: 'error', message: t('api-key-create-failed') };
  }
}

export function useRevokeApiKey() {
  const qc = useQueryClient();
  return useMutation({
    mutationKey: ['api_key_revoke'],
    retry: 0,
    mutationFn: async (id: string) => {
      const res = await apiKeys()[':id'].$delete({ param: { id } });
      if (res.status !== 200 && res.status !== 404) {
        throw new Error(t('api-key-revoke-failed'));
      }
      return id;
    },
    onSuccess: (id) => {
      qc.setQueryData<ApiKeyView[]>(API_KEYS_KEY, (list) =>
        list?.filter((k) => k.id !== id),
      );
    },
  });
}
