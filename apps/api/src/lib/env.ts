import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  keyringConfigIssues,
  retiredKeySecretForms,
} from '@hoko/credential-crypto';
import { API_POOL_MAX } from '@hoko/db';
import {
  brokerCodeEnv,
  setClientOrderIdEdition,
} from '@hoko/exchange-adapters';
import {
  DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE,
  DEFAULT_MAX_ACCOUNTS_PER_USER,
  hokoEditionEnv,
  PAPER_ONLY_BUILD,
} from '@hoko/schemas';
import { registerSecret } from '@hoko/telemetry';
import { z } from 'zod';
import { parseDotenv } from './dotenv';
import { scrubPaperNotificationEnv } from './paper-env';

export { parseDotenv };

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

loadRootDotenv();

export const paperScrubbedNotificationKeys = scrubPaperNotificationEnv(
  process.env,
);

export const envSchema = z
  .object({
    NODE_ENV: z.string().default('development'),
    PORT: z.coerce.number().default(3001),
    HOST: z
      .string()
      .default('127.0.0.1')
      .transform((v) => v || '127.0.0.1'),
    ALLOW_DEV_FALLBACKS: z
      .string()
      .default('')
      .transform((v) => v === '1' || v.toLowerCase() === 'true'),
    DEV_AUTH_DID: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    AUTH_MODE: z.preprocess(
      (v) => (typeof v === 'string' ? v.trim().toLowerCase() || undefined : v),
      z.enum(['privy', 'local']).default('privy'),
    ),
    DATABASE_URL: z
      .string()
      .default('postgres://hoko:hoko@localhost:5432/hoko'),
    API_DB_POOL_MAX: z.coerce.number().int().positive().default(API_POOL_MAX),
    REDIS_URL: z.string().default('redis://localhost:6379'),
    PRIVY_APP_ID: z.string().default(''),
    PRIVY_APP_SECRET: z.string().default(''),
    PRIVY_VERIFICATION_KEY: z.string().default(''),
    VITE_PRIVY_APP_ID: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    SIMULATED_ALLOWED_EMAILS: z.string().default(''),
    KMS_KEY_ID: z.string().default(''),
    CREDENTIALS_MASTER_KEY: z.string().default(''),
    CREDENTIALS_RETIRED_KEYS: z.string().default(''),
    BUN_CONFIG_VERBOSE_FETCH: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    PUBLIC_WEB_ORIGIN: z
      .string()
      .default('')
      .transform((v) => v.trim().replace(/\/+$/, ''))
      .pipe(z.union([z.literal(''), z.url()])),
    PUBLIC_MCP_ORIGIN: z
      .string()
      .default('')
      .transform((v) => v.trim().replace(/\/+$/, ''))
      .pipe(z.union([z.literal(''), z.url()])),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173,http://127.0.0.1:5173'),
    EXPOSE_OPENAPI_DOC: z
      .string()
      .default('')
      .transform((v) => v === '1' || v.toLowerCase() === 'true'),
    VITE_EGRESS_IP: z.string().default(''),
    TRUST_PROXY: z
      .string()
      .default('')
      .transform((v) => v === '1' || v.toLowerCase() === 'true'),
    HOKO_PAPER: z
      .string()
      .default('')
      .transform(
        (v) => PAPER_ONLY_BUILD || v === '1' || v.toLowerCase() === 'true',
      ),
    WS_MAX_CONNECTIONS: z.coerce.number().int().positive().default(512),
    WS_MAX_SUBSCRIPTIONS: z.coerce.number().int().positive().default(32),
    WS_MAX_CONNECTIONS_PER_IP: z.coerce.number().int().positive().default(32),
    WS_MAX_CONNECTIONS_PER_USER: z.coerce.number().int().positive().default(8),
    WS_MAX_MD_CHANNELS_PER_USER: z.coerce.number().int().positive().default(64),
    MAX_ACCOUNTS_PER_EXCHANGE: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce
        .number()
        .int()
        .positive()
        .default(DEFAULT_MAX_ACCOUNTS_PER_EXCHANGE),
    ),
    MAX_ACCOUNTS_PER_USER: z.preprocess(
      (v) => (v === '' ? undefined : v),
      z.coerce.number().int().positive().default(DEFAULT_MAX_ACCOUNTS_PER_USER),
    ),
    BROKER_CODE_OKX: brokerCodeEnv('okx'),
    BROKER_CODE_BITGET: brokerCodeEnv('bitget'),
    BROKER_CODE_DERIBIT: brokerCodeEnv('deribit'),
    HOKO_EDITION: hokoEditionEnv(),
    OKX_API_KEY: z.string().default(''),
    OKX_API_SECRET: z.string().default(''),
    OKX_API_PASSPHRASE: z.string().default(''),
    OKX_SIMULATED: z
      .string()
      .default('')
      .transform((v) => v === '1' || v.toLowerCase() === 'true'),
    DERIBIT_API_KEY: z.string().default(''),
    DERIBIT_API_SECRET: z.string().default(''),
    DERIBIT_SIMULATED: z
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
    TELEGRAM_BOT_TOKEN: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    TELEGRAM_WEBHOOK_URL: z
      .string()
      .default('')
      .transform((v) => v.trim()),
    TELEGRAM_WEBHOOK_SECRET_TOKEN: z
      .string()
      .default('')
      .transform((v) => v.trim()),
  })
  .superRefine((e, ctx) => {
    if (e.PUBLIC_MCP_ORIGIN && !e.PUBLIC_WEB_ORIGIN) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUBLIC_WEB_ORIGIN'],
        message:
          '设了 PUBLIC_MCP_ORIGIN 就必须显式设 PUBLIC_WEB_ORIGIN（授权确认页在 web 上，缺省值 http://localhost:5173 在线上是死链）',
      });
    }
    if (e.ALLOW_DEV_FALLBACKS) {
      if (e.NODE_ENV === 'production') {
        ctx.addIssue({
          code: 'custom',
          path: ['ALLOW_DEV_FALLBACKS'],
          message: '生产环境禁止开启 ALLOW_DEV_FALLBACKS',
        });
      }
      if (!isLoopbackHost(e.HOST)) {
        ctx.addIssue({
          code: 'custom',
          path: ['ALLOW_DEV_FALLBACKS'],
          message: `ALLOW_DEV_FALLBACKS 仅允许环回监听（当前 HOST=${e.HOST}）`,
        });
      }
      if (e.TRUST_PROXY) {
        ctx.addIssue({
          code: 'custom',
          path: ['ALLOW_DEV_FALLBACKS'],
          message:
            'ALLOW_DEV_FALLBACKS 与 TRUST_PROXY 不可同时开启：dev 共享身份的限速分桶依赖不可伪造的 socket IP，' +
            '信任 x-forwarded-for 后每请求换一个 XFF 即可绕过全部限速',
        });
      }
    }
    if (e.AUTH_MODE === 'local') {
      if (!isLoopbackHost(e.HOST)) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_MODE'],
          message: `AUTH_MODE=local 仅允许环回监听（当前 HOST=${e.HOST}）：local 模式不验身份，监听到网卡上就是把账户交给局域网`,
        });
      }
      for (const key of [
        'PRIVY_APP_ID',
        'PRIVY_APP_SECRET',
        'PRIVY_VERIFICATION_KEY',
        'VITE_PRIVY_APP_ID',
      ] as const) {
        if (e[key]) {
          ctx.addIssue({
            code: 'custom',
            path: [key],
            message: `AUTH_MODE=local 不校验 Privy，${key} 却配着：要用 Privy 就去掉 AUTH_MODE，要用 local 就清空 Privy 的键`,
          });
        }
      }
      if (e.ALLOW_DEV_FALLBACKS) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_MODE'],
          message:
            'AUTH_MODE=local 不可与 ALLOW_DEV_FALLBACKS 同开：local 只放开鉴权，' +
            '平台凭证托管与派生主密钥两处降级不能跟着打开',
        });
      }
      if (e.TRUST_PROXY) {
        ctx.addIssue({
          code: 'custom',
          path: ['AUTH_MODE'],
          message:
            'AUTH_MODE=local 不可与 TRUST_PROXY 同开：local 模式不验身份，只适合本机使用，' +
            '套反向代理等于把所有者身份交给代理背后的所有人',
        });
      }
      if (!e.CREDENTIALS_MASTER_KEY) {
        ctx.addIssue({
          code: 'custom',
          path: ['CREDENTIALS_MASTER_KEY'],
          message:
            'AUTH_MODE=local 必须配 CREDENTIALS_MASTER_KEY（openssl rand -base64 32）',
        });
      }
    }
    if (
      e.TELEGRAM_BOT_TOKEN &&
      e.TELEGRAM_WEBHOOK_URL &&
      !e.TELEGRAM_WEBHOOK_SECRET_TOKEN
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['TELEGRAM_WEBHOOK_SECRET_TOKEN'],
        message:
          '配置了 TELEGRAM_WEBHOOK_URL 就必须配 TELEGRAM_WEBHOOK_SECRET_TOKEN：' +
          'webhook 端点刻意不鉴权，secret token 是它唯一的真实性校验，' +
          '缺失即等于把「解除任意绑定」暴露成无鉴权入口',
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
    if (e.WS_MAX_MD_CHANNELS_PER_USER < e.WS_MAX_SUBSCRIPTIONS) {
      ctx.addIssue({
        code: 'custom',
        path: ['WS_MAX_MD_CHANNELS_PER_USER'],
        message:
          `WS_MAX_MD_CHANNELS_PER_USER（${e.WS_MAX_MD_CHANNELS_PER_USER}）不能低于 ` +
          `WS_MAX_SUBSCRIPTIONS（${e.WS_MAX_SUBSCRIPTIONS}）：` +
          '否则单个页面就订不满，多出的行情频道被静默拒掉',
      });
    }
    if (e.NODE_ENV !== 'production') return;
    for (const key of [
      ...(e.AUTH_MODE === 'privy'
        ? (['PRIVY_APP_ID', 'PRIVY_APP_SECRET'] as const)
        : []),
      'CREDENTIALS_MASTER_KEY',
    ] as const) {
      if (!e[key]) {
        ctx.addIssue({
          code: 'custom',
          path: [key],
          message: `${key} 为生产环境必填项`,
        });
      }
    }
  });

function isLoopbackHost(host: string): boolean {
  return (
    host === 'localhost' || host === '::1' || /^127(\.\d{1,3}){3}$/.test(host)
  );
}

export const env = envSchema.parse(process.env);

setClientOrderIdEdition(env.HOKO_EDITION);

for (const secret of [
  env.CREDENTIALS_MASTER_KEY,
  env.PRIVY_APP_SECRET,
  env.OKX_API_KEY,
  env.OKX_API_SECRET,
  env.OKX_API_PASSPHRASE,
  env.DERIBIT_API_KEY,
  env.DERIBIT_API_SECRET,
]) {
  registerSecret(secret);
}
for (const form of retiredKeySecretForms(env.CREDENTIALS_RETIRED_KEYS)) {
  registerSecret(form);
}

export const devFallbacksEnabled = env.ALLOW_DEV_FALLBACKS;

export const localAuthMode = env.AUTH_MODE === 'local';
