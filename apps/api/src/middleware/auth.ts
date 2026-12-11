import { createPublicKey } from 'node:crypto';
import {
  API_KEY_PREFIX,
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_PREFIX,
} from '@hoko/schemas';
import { trackEvent } from '@hoko/telemetry';
import { PrivyClient } from '@privy-io/server-auth';
import { createMiddleware } from 'hono/factory';
import { collectDailyUserSignals } from '../cloud-hooks';
import { devFallbacksEnabled, env, localAuthMode } from '../lib/env';
import { LOCAL_OWNER_DID, localRequestRejection } from '../lib/local-auth';
import { annotateTelemetryContext } from './trace';

export type AuthEnv = {
  Variables: {
    privyDid: string;
  };
};

export const DEV_LOCAL_DID = 'did:privy:dev-local';

export const devAuthDid = env.DEV_AUTH_DID || DEV_LOCAL_DID;

const privy = new PrivyClient(env.PRIVY_APP_ID, env.PRIVY_APP_SECRET);

const verificationKey = resolveVerificationKey();

function resolveVerificationKey(): string | undefined {
  const raw = env.PRIVY_VERIFICATION_KEY;
  if (!raw) return undefined;
  const body = raw
    .replace(/\\n/g, '\n')
    .replace(/-----(?:BEGIN|END) PUBLIC KEY-----/g, '')
    .replace(/\s+/g, '');
  const pem = `-----BEGIN PUBLIC KEY-----\n${(body.match(/.{1,64}/g) ?? []).join('\n')}\n-----END PUBLIC KEY-----\n`;
  try {
    createPublicKey(pem);
    return pem;
  } catch (e) {
    console.error(
      `[auth] ⚠️ PRIVY_VERIFICATION_KEY 解析失败，回落到远端取公钥（该链路一断即全站 401）：${e instanceof Error ? e.message : e}`,
    );
    return undefined;
  }
}

export async function verifyAccessToken(
  token: string | undefined,
): Promise<string | null> {
  if (localAuthMode) return LOCAL_OWNER_DID;
  if (!env.PRIVY_APP_ID) {
    if (devFallbacksEnabled) return devAuthDid;
    reportAuthFailure('privy_unconfigured', 'websocket');
    return null;
  }
  if (!token) {
    reportAuthFailure('no_token', 'websocket');
    return null;
  }
  try {
    return (await privy.verifyAuthToken(token, verificationKey)).userId;
  } catch {
    reportAuthFailure('invalid_token', 'websocket');
    return null;
  }
}

type AuthFailureReason =
  | 'privy_unconfigured'
  | 'no_token'
  | 'invalid_token'
  | 'local_request_rejected'
  | 'api_key_on_privy_route';

export function reportAuthFailure(
  reason: AuthFailureReason,
  source: 'http' | 'websocket',
  path?: string,
): void {
  trackEvent('auth_failed', { reason, source, ...(path ? { path } : {}) });
}

const API_KEY_BEARER_RE = new RegExp(
  `^bearer\\s+(${API_KEY_PREFIX}|${OAUTH_ACCESS_TOKEN_PREFIX}|${OAUTH_REFRESH_TOKEN_PREFIX})`,
  'i',
);

export const requireAuth = createMiddleware<AuthEnv>(async (c, next) => {
  if (API_KEY_BEARER_RE.test(c.req.header('Authorization') ?? '')) {
    reportAuthFailure('api_key_on_privy_route', 'http', c.req.path);
    return c.json({ error: 'unauthorized' }, 401);
  }
  if (localAuthMode) {
    const rejected = localRequestRejection((name) => c.req.header(name));
    if (rejected) {
      reportAuthFailure('local_request_rejected', 'http', c.req.path);
      return c.json({ error: 'forbidden', reason: rejected }, 403);
    }
    c.set('privyDid', LOCAL_OWNER_DID);
    annotateTelemetryContext({ userId: LOCAL_OWNER_DID });
    await next();
    return;
  }
  if (!env.PRIVY_APP_ID) {
    if (devFallbacksEnabled) {
      c.set('privyDid', devAuthDid);
      annotateTelemetryContext({ userId: devAuthDid });
      await next();
      return;
    }
    reportAuthFailure('privy_unconfigured', 'http', c.req.path);
    return c.json({ error: 'unauthorized' }, 401);
  }

  const authorization = c.req.header('Authorization');
  const token = authorization?.replace(/^Bearer /, '');
  if (!token) {
    reportAuthFailure('no_token', 'http', c.req.path);
    return c.json({ error: 'unauthorized' }, 401);
  }

  try {
    const claims = await privy.verifyAuthToken(token, verificationKey);
    c.set('privyDid', claims.userId);
    annotateTelemetryContext({ userId: claims.userId });
  } catch {
    reportAuthFailure('invalid_token', 'http', c.req.path);
    return c.json({ error: 'invalid token' }, 401);
  }
  await next();
  void collectDailyUserSignals(c, c.var.privyDid);
});

export async function fetchPrivyEmails(
  privyDid: string,
): Promise<string[] | null> {
  if (!env.PRIVY_APP_ID) return null;
  try {
    const user = await privy.getUserById(privyDid);
    return [user.email?.address, user.google?.email].filter(
      (e): e is string => typeof e === 'string' && e.trim() !== '',
    );
  } catch (e) {
    console.error(
      `[auth] 取 Privy 用户邮箱失败：${e instanceof Error ? e.message : e}`,
    );
    return null;
  }
}
