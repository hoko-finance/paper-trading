import { schema } from '@hoko/db';
import { accountEventsChannel } from '@hoko/schemas';
import type { ServerWebSocket } from 'bun';
import { and, eq, ne } from 'drizzle-orm';
import type { Context } from 'hono';
import { createBunWebSocket } from 'hono/bun';
import { createMiddleware } from 'hono/factory';
import type { WSContext, WSEvents, WSMessageReceive } from 'hono/ws';
import { z } from 'zod';
import { clientIp } from '../lib/client-ip';
import { db } from '../lib/db';
import { devFallbacksEnabled, env, localAuthMode } from '../lib/env';
import { LOCAL_OWNER_DID, localRequestRejection } from '../lib/local-auth';
import {
  closeRedisConnection,
  createSubscriber,
  redis,
  subscribeWithRetry,
} from '../lib/redis';
import {
  devAuthDid,
  reportAuthFailure,
  verifyAccessToken,
} from '../middleware/auth';
import { publicRateLimit } from '../middleware/rate-limit';
import { UserChannelQuota } from './md-quota';

const { exchangeAccounts, users } = schema;

export const { upgradeWebSocket, websocket } =
  createBunWebSocket<ServerWebSocket>();

const AUTH_TIMEOUT_MS = 10_000;

type Conn = {
  userId: string | null;
  channels: Set<string>;
  ws: WSContext<ServerWebSocket>;
  ip: string;
  quota: 'ip' | 'user';
};

const connections = new Set<Conn>();

const connectionsByIp = new Map<string, number>();
const connectionsByUser = new Map<string, number>();

function acquire(bucket: Map<string, number>, key: string): void {
  bucket.set(key, (bucket.get(key) ?? 0) + 1);
}

function release(bucket: Map<string, number>, key: string): void {
  const left = (bucket.get(key) ?? 1) - 1;
  if (left > 0) bucket.set(key, left);
  else bucket.delete(key);
}

const allowedOrigins = new Set(
  env.CORS_ORIGINS.split(',')
    .map((s) => s.trim())
    .filter(Boolean),
);

export const wsHandshakeRateLimit = publicRateLimit({
  windowMs: 60_000,
  max: 60,
});

export const wsUpgradeGuard = createMiddleware(async (c, next) => {
  const origin = c.req.header('origin');
  if (origin && !allowedOrigins.has(origin)) {
    return c.json({ error: 'origin not allowed' }, 403);
  }
  if (localAuthMode) {
    const rejected = localRequestRejection((name) => c.req.header(name));
    if (rejected) {
      reportAuthFailure('local_request_rejected', 'websocket');
      return c.json({ error: 'forbidden', reason: rejected }, 403);
    }
  }
  if (connections.size >= env.WS_MAX_CONNECTIONS) {
    return c.json({ error: 'too many connections' }, 503);
  }
  if (
    (connectionsByIp.get(clientIp(c)) ?? 0) >= env.WS_MAX_CONNECTIONS_PER_IP
  ) {
    return c.json({ error: 'too many unauthenticated connections' }, 429);
  }
  await next();
});

const clientMessage = z.discriminatedUnion('op', [
  z.object({ op: z.literal('auth'), token: z.string().min(1).max(8192) }),
  z.object({ op: z.literal('subscribe'), channel: z.string().min(1).max(256) }),
  z.object({
    op: z.literal('unsubscribe'),
    channel: z.string().min(1).max(256),
  }),
]);

export const MD_CHANNEL_RE =
  /^md:(?:(?:ticker|book):[a-z0-9]{1,16}:(?:live|demo):[A-Za-z0-9._-]{1,64}|option:[a-z0-9]{1,16}:(?:live|demo):[A-Za-z0-9._-]{1,32}:\d{1,16}|candle:[a-z0-9]{1,16}:(?:live|demo):[A-Z0-9]{1,16}-[A-Z]{1,8}-PERP:(?:1m|5m|15m|1H|4H|1D))$/;

const DEMAND_TTL_S = 30;
const DEMAND_REFRESH_MS = 10_000;

const mdQuota = new UserChannelQuota(env.WS_MAX_MD_CHANNELS_PER_USER);

const demandCounts = new Map<string, number>();

function demandKey(channel: string): string {
  return `md:demand:${channel.slice('md:'.length)}`;
}

function demandWeight(channel: string): string {
  return String(Math.max(1, mdQuota.watchers(channel)));
}

function addDemand(channel: string): void {
  if (!channel.startsWith('md:')) return;
  demandCounts.set(channel, (demandCounts.get(channel) ?? 0) + 1);
  redis
    .set(demandKey(channel), demandWeight(channel), 'EX', DEMAND_TTL_S)
    .catch(() => {});
}

function removeDemand(channel: string): void {
  const count = demandCounts.get(channel);
  if (count === undefined) return;
  if (count <= 1) demandCounts.delete(channel);
  else demandCounts.set(channel, count - 1);
}

let demandTimer: ReturnType<typeof setInterval> | undefined;

function startDemandRefresher(): void {
  demandTimer = setInterval(() => {
    if (
      demandCounts.size === 0 &&
      acctDemandCounts.size === 0 &&
      acctAccountDemandCounts.size === 0
    )
      return;
    const pipeline = redis.pipeline();
    for (const channel of demandCounts.keys()) {
      pipeline.set(
        demandKey(channel),
        demandWeight(channel),
        'EX',
        DEMAND_TTL_S,
      );
    }
    for (const userId of acctDemandCounts.keys()) {
      pipeline.set(`${ACCT_DEMAND_PREFIX}${userId}`, '1', 'EX', DEMAND_TTL_S);
    }
    for (const accountId of acctAccountDemandCounts.keys()) {
      pipeline.set(
        `${ACCT_ACCOUNT_DEMAND_PREFIX}${accountId}`,
        '1',
        'EX',
        DEMAND_TTL_S,
      );
    }
    pipeline.exec().catch(() => {});
  }, DEMAND_REFRESH_MS);
}

const ACCT_DEMAND_PREFIX = 'acct:demand:positions:';
const acctDemandCounts = new Map<string, number>();

function acctPositionsUser(channel: string): string | undefined {
  const m = /^acct:(.+):positions$/.exec(channel);
  return m?.[1];
}

function addAcctDemand(userId: string): void {
  acctDemandCounts.set(userId, (acctDemandCounts.get(userId) ?? 0) + 1);
  redis
    .set(`${ACCT_DEMAND_PREFIX}${userId}`, '1', 'EX', DEMAND_TTL_S)
    .catch(() => {});
}

function removeAcctDemand(userId: string): void {
  const count = acctDemandCounts.get(userId);
  if (count === undefined) return;
  if (count <= 1) acctDemandCounts.delete(userId);
  else acctDemandCounts.set(userId, count - 1);
}

const ACCT_ACCOUNT_DEMAND_PREFIX = 'acct:demand:positions-acct:';
const acctAccountDemandCounts = new Map<string, number>();
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function perAccountPositionsId(
  channel: string,
  userId: string,
): string | undefined {
  const prefix = `acct:${userId}:positions:`;
  if (!channel.startsWith(prefix)) return undefined;
  const id = channel.slice(prefix.length);
  return UUID_RE.test(id) ? id : undefined;
}

function addAcctAccountDemand(accountId: string): void {
  acctAccountDemandCounts.set(
    accountId,
    (acctAccountDemandCounts.get(accountId) ?? 0) + 1,
  );
  redis
    .set(`${ACCT_ACCOUNT_DEMAND_PREFIX}${accountId}`, '1', 'EX', DEMAND_TTL_S)
    .catch(() => {});
}

function removeAcctAccountDemand(accountId: string): void {
  const count = acctAccountDemandCounts.get(accountId);
  if (count === undefined) return;
  if (count <= 1) acctAccountDemandCounts.delete(accountId);
  else acctAccountDemandCounts.set(accountId, count - 1);
}

export async function accountOwnedBy(
  accountId: string,
  did: string,
): Promise<boolean> {
  const rows = await db
    .select({ id: exchangeAccounts.id })
    .from(exchangeAccounts)
    .innerJoin(users, eq(exchangeAccounts.userId, users.id))
    .where(
      and(
        eq(exchangeAccounts.id, accountId),
        eq(users.privyDid, did),
        ne(exchangeAccounts.status, 'unbound'),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

function addAcctDemands(channel: string, userId: string): void {
  const acctUser = acctPositionsUser(channel);
  if (acctUser) addAcctDemand(acctUser);
  const accountId = perAccountPositionsId(channel, userId);
  if (accountId) addAcctAccountDemand(accountId);
}

function removeAcctDemands(channel: string, userId: string): void {
  const acctUser = acctPositionsUser(channel);
  if (acctUser) removeAcctDemand(acctUser);
  const accountId = perAccountPositionsId(channel, userId);
  if (accountId) removeAcctAccountDemand(accountId);
}

function resolveAlias(channel: string, userId: string): string {
  return channel.startsWith('acct:me:')
    ? `acct:${userId}:${channel.slice('acct:me:'.length)}`
    : channel;
}

export function aliasOf(channel: string): string {
  const m = /^acct:[^:]+(?::[^:]+)*:(orders|positions|events)$/.exec(channel);
  return m ? `acct:me:${m[1]}` : channel;
}

export function perAccountForwards(
  channel: string,
  conn: { userId: string | null; channels: ReadonlySet<string> },
): string[] {
  if (!conn.userId || channel !== `acct:${conn.userId}:positions`) return [];
  const out: string[] = [];
  for (const sub of conn.channels) {
    const id = perAccountPositionsId(sub, conn.userId);
    if (id) out.push(`acct:me:positions:${id}`);
  }
  return out;
}

export function channelAllowed(channel: string, userId: string): boolean {
  if (MD_CHANNEL_RE.test(channel)) return true;
  return (
    channel === `acct:${userId}:orders` ||
    channel === `acct:${userId}:positions` ||
    channel === accountEventsChannel(userId) ||
    perAccountPositionsId(channel, userId) !== undefined
  );
}

export function createWsHandlers(c: Context): WSEvents<ServerWebSocket> {
  const ip = clientIp(c);
  let conn: Conn | undefined;
  let authTimer: ReturnType<typeof setTimeout> | undefined;
  let authInFlight = false;
  let mdQuotaWarned = false;

  const fail = (
    ws: WSContext<ServerWebSocket>,
    error: string,
    close = false,
  ) => {
    ws.send(JSON.stringify({ op: 'error', error }));
    if (close) ws.close(1008, error);
  };

  const handoffToUser = (userId: string): boolean => {
    if (!conn) return false;
    if (
      (connectionsByUser.get(userId) ?? 0) >= env.WS_MAX_CONNECTIONS_PER_USER
    ) {
      return false;
    }
    release(connectionsByIp, conn.ip);
    acquire(connectionsByUser, userId);
    conn.quota = 'user';
    conn.userId = userId;
    return true;
  };

  return {
    onOpen(_evt, ws) {
      conn = { userId: null, channels: new Set(), ws, ip, quota: 'ip' };
      connections.add(conn);
      acquire(connectionsByIp, ip);
      const implicitUser = localAuthMode
        ? LOCAL_OWNER_DID
        : !env.PRIVY_APP_ID && devFallbacksEnabled
          ? devAuthDid
          : null;
      if (implicitUser) {
        if (!handoffToUser(implicitUser)) {
          ws.close(1008, 'connection limit reached');
        }
        return;
      }
      authTimer = setTimeout(
        () => ws.close(1008, 'auth timeout'),
        AUTH_TIMEOUT_MS,
      );
    },

    async onMessage(evt: MessageEvent<WSMessageReceive>, ws) {
      if (!conn) return;
      if (typeof evt.data !== 'string') {
        return fail(ws, 'binary not supported', true);
      }
      let msg: z.infer<typeof clientMessage>;
      try {
        msg = clientMessage.parse(JSON.parse(evt.data));
      } catch {
        return fail(ws, 'malformed message');
      }

      if (msg.op === 'auth') {
        if (conn.userId) return fail(ws, 'already authenticated');
        if (authInFlight) return;
        authInFlight = true;
        const userId = await verifyAccessToken(msg.token);
        authInFlight = false;
        if (!conn) return;
        if (!userId) return fail(ws, 'invalid token', true);
        if (!handoffToUser(userId)) {
          return fail(ws, 'connection limit reached', true);
        }
        if (authTimer) clearTimeout(authTimer);
        ws.send(JSON.stringify({ op: 'auth', ok: true }));
        return;
      }

      if (!conn.userId) return fail(ws, 'unauthenticated');
      const channel = resolveAlias(msg.channel, conn.userId);
      if (msg.op === 'subscribe') {
        if (!channelAllowed(channel, conn.userId)) {
          return fail(ws, 'channel not allowed');
        }
        const ownAccount = perAccountPositionsId(channel, conn.userId);
        if (ownAccount && !conn.channels.has(channel)) {
          const userId = conn.userId;
          let owned = false;
          try {
            owned = await accountOwnedBy(ownAccount, userId);
          } catch (e) {
            console.warn(
              `[ws] account ownership check failed: ${e instanceof Error ? e.message : e}`,
            );
          }
          if (!conn || conn.userId !== userId) return;
          if (!owned) return fail(ws, 'channel not allowed');
        }
        if (
          !conn.channels.has(channel) &&
          conn.channels.size >= env.WS_MAX_SUBSCRIPTIONS
        ) {
          return fail(ws, 'subscription limit reached');
        }
        if (!conn.channels.has(channel)) {
          if (
            channel.startsWith('md:') &&
            !mdQuota.tryAcquire(conn.userId, channel)
          ) {
            if (!mdQuotaWarned) {
              mdQuotaWarned = true;
              console.warn(
                `[ws] market channel quota reached user=${conn.userId} held=${mdQuota.size(conn.userId)} limit=${env.WS_MAX_MD_CHANNELS_PER_USER} first=${channel}`,
              );
            }
            return fail(ws, 'market channel limit reached');
          }
          conn.channels.add(channel);
          addDemand(channel);
          addAcctDemands(channel, conn.userId);
        }
      } else if (conn.channels.delete(channel)) {
        if (channel.startsWith('md:')) mdQuota.release(conn.userId, channel);
        removeDemand(channel);
        removeAcctDemands(channel, conn.userId);
      }
      ws.send(JSON.stringify({ op: msg.op, channel: msg.channel, ok: true }));
    },

    onClose() {
      if (authTimer) clearTimeout(authTimer);
      if (conn) {
        for (const channel of conn.channels) {
          if (conn.userId && channel.startsWith('md:')) {
            mdQuota.release(conn.userId, channel);
          }
          removeDemand(channel);
          if (conn.userId) removeAcctDemands(channel, conn.userId);
        }
        connections.delete(conn);
        if (conn.quota === 'user' && conn.userId) {
          release(connectionsByUser, conn.userId);
        } else {
          release(connectionsByIp, conn.ip);
        }
      }
      conn = undefined;
    },
  };
}

const subscriber = createSubscriber();

export function startRedisFanout(): void {
  startDemandRefresher();
  subscribeWithRetry(subscriber, {
    kind: 'psubscribe',
    channels: ['md:*', 'acct:*'],
    label: 'ws',
  });
  subscriber.on('error', () => {});
  subscriber.on(
    'pmessage',
    (_pattern: string, channel: string, message: string) => {
      const frame = `{"op":"push","channel":"${channel.startsWith('acct:') ? aliasOf(channel) : channel}","data":${message}}`;
      for (const conn of connections) {
        if (conn.userId && conn.channels.has(channel)) {
          try {
            conn.ws.send(frame);
          } catch {}
        }
        for (const alias of perAccountForwards(channel, conn)) {
          try {
            conn.ws.send(
              `{"op":"push","channel":"${alias}","data":${message}}`,
            );
          } catch {}
        }
      }
    },
  );
}

export async function stopRedisFanout(): Promise<void> {
  if (demandTimer) clearInterval(demandTimer);
  demandTimer = undefined;
  for (const conn of [...connections]) {
    try {
      conn.ws.close(1001, 'server shutting down');
    } catch {}
  }
  await closeRedisConnection(subscriber);
}
