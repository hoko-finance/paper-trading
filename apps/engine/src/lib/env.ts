import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  keyringConfigIssues,
  retiredKeySecretForms,
} from '@hoko/credential-crypto';
import { ENGINE_POOL_MAX } from '@hoko/db';
import {
  brokerCodeEnv,
  setClientOrderIdEdition,
} from '@hoko/exchange-adapters';
import { scrubPaperNotificationEnv } from '@hoko/paper-venue/env';
import { hokoEditionEnv, PAPER_ONLY_BUILD } from '@hoko/schemas';
import { registerSecret } from '@hoko/telemetry';
import { z } from 'zod';

function loadRootDotenv(): void {
  let text: string;
  try {
    text = readFileSync(
      fileURLToPath(new URL('../../../../.env', import.meta.url)),
      'utf8',
    );
  } catch {
    return;
  }
  for (const [key, value] of Object.entries(parseDotenv(text))) {
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

export function parseDotenv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split('\n')) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(
      line,
    );
    if (!m?.[1] || m[2] === undefined || m[1] in out) continue;
    out[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}
loadRootDotenv();

export const paperScrubbedNotificationKeys = scrubPaperNotificationEnv(
  process.env,
);

export const envSchema = z
  .object({
    NODE_ENV: z.string().default('development'),
    HOKO_PAPER: z
      .string()
      .default('')
      .transform(
        (v) => PAPER_ONLY_BUILD || v === '1' || v.toLowerCase() === 'true',
      ),
    DATABASE_URL: z
      .string()
      .default('postgres://hoko:hoko@localhost:5432/hoko'),
    ENGINE_DB_POOL_MAX: z.coerce
      .number()
      .int()
      .positive()
      .default(ENGINE_POOL_MAX),
    REDIS_URL: z.string().default('redis://localhost:6379'),
    ENGINE_HEALTH_FILE: z.string().default(''),
    KMS_KEY_ID: z.string().default(''),
    CREDENTIALS_MASTER_KEY: z.string().default(''),
    CREDENTIALS_RETIRED_KEYS: z.string().default(''),
    BUN_CONFIG_VERBOSE_FETCH: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    ALLOW_DEV_FALLBACKS: z
      .string()
      .default('')
      .transform((v) => v === '1' || v.toLowerCase() === 'true'),
    POSTHOG_PROJECT_TOKEN: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    POSTHOG_API_HOST: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    TELEMETRY_DISABLED: z
      .string()
      .default('')
      .transform((v) => v === '1' || v.toLowerCase() === 'true'),
    BROKER_CODE_OKX: brokerCodeEnv('okx'),
    BROKER_CODE_BITGET: brokerCodeEnv('bitget'),
    BROKER_CODE_DERIBIT: brokerCodeEnv('deribit'),
    HOKO_EDITION: hokoEditionEnv(),
  })
  .superRefine((e, ctx) => {
    if (e.ALLOW_DEV_FALLBACKS && e.NODE_ENV === 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['ALLOW_DEV_FALLBACKS'],
        message: '生产环境禁止开启 ALLOW_DEV_FALLBACKS',
      });
    }
    if (
      e.BUN_CONFIG_VERBOSE_FETCH &&
      !['0', 'false'].includes(e.BUN_CONFIG_VERBOSE_FETCH.toLowerCase())
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['BUN_CONFIG_VERBOSE_FETCH'],
        message:
          'BUN_CONFIG_VERBOSE_FETCH 会把每个请求的签名头与 URL 打到 stderr（含交易所凭证），' +
          '本进程拒绝在它开启时启动（#682）',
      });
    }
    for (const issue of keyringConfigIssues(e)) {
      ctx.addIssue({
        code: 'custom',
        path: [issue.path],
        message: issue.message,
      });
    }
    if (e.NODE_ENV !== 'production') return;
    if (!e.CREDENTIALS_MASTER_KEY) {
      ctx.addIssue({
        code: 'custom',
        path: ['CREDENTIALS_MASTER_KEY'],
        message: 'CREDENTIALS_MASTER_KEY 为生产环境必填项',
      });
    }
  });

export const env = envSchema.parse(process.env);

setClientOrderIdEdition(env.HOKO_EDITION);

registerSecret(env.CREDENTIALS_MASTER_KEY);
for (const form of retiredKeySecretForms(env.CREDENTIALS_RETIRED_KEYS)) {
  registerSecret(form);
}

export const devFallbacksEnabled =
  env.ALLOW_DEV_FALLBACKS && env.NODE_ENV !== 'production';
