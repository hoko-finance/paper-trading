import { z } from 'zod';

export const API_KEY_PREFIX = 'hk_';
export const API_KEY_DISPLAY_PREFIX_LEN = 12;
export const API_KEY_RANDOM_BYTES = 32;
export const API_KEY_LENGTH =
  API_KEY_PREFIX.length + Math.ceil((API_KEY_RANDOM_BYTES * 4) / 3);
export const API_KEY_RE = /^hk_[A-Za-z0-9_-]{43}$/;

export const API_KEY_MAX_PER_USER = 10;
export const API_KEY_NAME_MAX_CHARS = 60;

export const apiKeyScope = z.enum(['read', 'read:notes']);
export type ApiKeyScope = z.infer<typeof apiKeyScope>;

export const API_KEY_EXPIRY_DAYS = [30, 90, 365] as const;
export const API_KEY_DEFAULT_EXPIRY_DAYS = 90;
export const apiKeyExpiresInDays = z.union([
  z.literal(30),
  z.literal(90),
  z.literal(365),
  z.null(),
]);

export const apiKeyName = z
  .string()
  .trim()
  .min(1, { message: 'api_key_name_empty' })
  .refine((s) => Array.from(s).length <= API_KEY_NAME_MAX_CHARS, {
    message: 'api_key_name_too_long',
  });

export const apiKeyCreateRequest = z.strictObject({
  name: apiKeyName,
  scopes: z.array(apiKeyScope).max(apiKeyScope.options.length).optional(),
  expiresInDays: apiKeyExpiresInDays.optional(),
});
export type ApiKeyCreateRequest = z.infer<typeof apiKeyCreateRequest>;

export function normalizeApiKeyScopes(
  scopes: readonly ApiKeyScope[] | undefined,
): ApiKeyScope[] {
  const want = new Set<ApiKeyScope>(['read', ...(scopes ?? [])]);
  return apiKeyScope.options.filter((s) => want.has(s));
}

export const apiKeyView = z.strictObject({
  id: z.uuid(),
  name: z.string(),
  prefix: z.string(),
  scopes: z.array(apiKeyScope),
  createdAt: z.number(),
  lastUsedAt: z.number().nullable(),
  expiresAt: z.number().nullable(),
});
export type ApiKeyView = z.infer<typeof apiKeyView>;

export const apiKeyList = z.object({ keys: z.array(apiKeyView) });

export const apiKeyCreated = apiKeyView.extend({ key: z.string() });
export type ApiKeyCreated = z.infer<typeof apiKeyCreated>;

export const apiKeyLimit = z.object({
  error: z.literal('api_key_limit'),
  limit: z.number(),
});

export const apiKeyAuthError = z.object({
  error: z.enum(['invalid_api_key', 'api_key_expired', 'api_key_revoked']),
});
export type ApiKeyAuthErrorCode = z.infer<typeof apiKeyAuthError>['error'];

export const apiKeyScopeError = z.object({
  error: z.literal('insufficient_scope'),
  required: apiKeyScope,
});
