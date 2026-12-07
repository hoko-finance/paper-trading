import { schema } from '@hoko/db';
import type { PositionChange, Subscription } from '@hoko/exchange-adapters';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { noteEngineAuthFailure } from '../lib/account-fault';
import { type AccountRow, privateClientFor } from '../lib/clients';
import { db } from '../lib/db';
import { publisher, redis } from '../lib/redis';
import { inAccountContext } from '../lib/telemetry-context';
import { errMsg } from '../lib/util';

const { exchangeAccounts, users } = schema;

const DEMAND_KEY_PREFIX = 'acct:demand:positions:';
const ACCOUNT_DEMAND_KEY_PREFIX = 'acct:demand:positions-acct:';
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SWEEP_MS = 5_000;
const LINGER_MS = 150_000;
const AUTH_FAIL_BACKOFF_MS = 10 * 60_000;
const LEADER_KEY = 'lock:account-stream:leader';
const LEADER_TTL_MS = 30_000;
export const POSITIONS_CHANGED_CHANNEL = 'perp-positions:changed';
const STREAM_EXCHANGES = ['okx', 'bitget'] as const;

const RENEW_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('pexpire', KEYS[1], ARGV[2])
end
return 0
`;
const RELEASE_LUA = `
if redis.call('get', KEYS[1]) == ARGV[1] then
  return redis.call('del', KEYS[1])
end
return 0
`;

export interface PositionsChangedEvent {
  userId: string;
  accountId: string;
  exchange: string;
  kind: PositionChange['kind'];
  symbol?: string;
  ts: number;
}

interface Stream {
  account: AccountRow;
  sub: Subscription<PositionChange>;
  close: () => Promise<void>;
  stopping: boolean;
}

export function planStreams(input: {
  wantedAccountIds: readonly string[];
  streaming: readonly string[];
  retryAt: ReadonlyMap<string, number>;
  now: number;
}): { open: string[]; close: string[] } {
  const wanted = new Set(input.wantedAccountIds);
  const streaming = new Set(input.streaming);
  const open = [...wanted].filter(
    (id) => !streaming.has(id) && (input.retryAt.get(id) ?? 0) <= input.now,
  );
  const close = [...streaming].filter((id) => !wanted.has(id));
  return { open, close };
}

export type Demand =
  | { kind: 'user'; did: string }
  | { kind: 'account'; id: string };

export function demandId(d: Demand): string {
  return d.kind === 'user' ? `user:${d.did}` : `account:${d.id}`;
}

export function parseDemandKey(key: string): Demand | undefined {
  if (key.startsWith(ACCOUNT_DEMAND_KEY_PREFIX)) {
    const id = key.slice(ACCOUNT_DEMAND_KEY_PREFIX.length);
    return UUID_RE.test(id) ? { kind: 'account', id } : undefined;
  }
  if (key.startsWith(DEMAND_KEY_PREFIX)) {
    const did = key.slice(DEMAND_KEY_PREFIX.length);
    return did ? { kind: 'user', did } : undefined;
  }
  return undefined;
}

export function splitDemands(ids: readonly string[]): {
  dids: string[];
  accountIds: string[];
} {
  const dids: string[] = [];
  const accountIds: string[] = [];
  for (const id of ids) {
    if (id.startsWith('user:')) dids.push(id.slice('user:'.length));
    else if (id.startsWith('account:'))
      accountIds.push(id.slice('account:'.length));
  }
  return { dids, accountIds };
}

export function activeDemands(
  lastSeen: ReadonlyMap<string, number>,
  now: number,
  lingerMs: number = LINGER_MS,
): string[] {
  return [...lastSeen.entries()]
    .filter(([, at]) => now - at <= lingerMs)
    .map(([did]) => did);
}

export async function loadWantedAccounts(demands: {
  dids: readonly string[];
  accountIds: readonly string[];
}): Promise<Map<string, AccountRow>> {
  const { dids, accountIds } = demands;
  if (dids.length === 0 && accountIds.length === 0) return new Map();
  const live = and(
    eq(exchangeAccounts.status, 'active'),
    isNull(exchangeAccounts.unboundAt),
    inArray(exchangeAccounts.exchange, [...STREAM_EXCHANGES]),
  );
  const [byUser, byAccount] = await Promise.all([
    dids.length
      ? db
          .select({ account: exchangeAccounts })
          .from(exchangeAccounts)
          .innerJoin(users, eq(exchangeAccounts.userId, users.id))
          .where(and(inArray(users.privyDid, [...dids]), live))
      : Promise.resolve([]),
    accountIds.length
      ? db
          .select({ account: exchangeAccounts })
          .from(exchangeAccounts)
          .where(and(inArray(exchangeAccounts.id, [...accountIds]), live))
      : Promise.resolve([]),
  ]);
  return new Map(
    [...byUser, ...byAccount].map((r) => [r.account.id, r.account]),
  );
}

export class AccountStreamManager {
  private timer: ReturnType<typeof setInterval> | null = null;
  private sweeping = false;
  private readonly streams = new Map<string, Stream>();
  private readonly lastSeen = new Map<string, number>();
  private readonly retryAt = new Map<string, number>();
  private leaderToken: string | null = null;

  async start(): Promise<void> {
    this.timer = setInterval(() => {
      void this.sweep();
    }, SWEEP_MS);
    void this.sweep();
    console.log('[account-stream] started');
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.closeAll();
    await this.releaseLeader();
  }

  private async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      if (!(await this.holdLeader())) {
        if (this.streams.size) await this.closeAll();
        return;
      }
      const now = Date.now();
      for (const d of await this.scanDemands())
        this.lastSeen.set(demandId(d), now);
      for (const [id, at] of this.lastSeen) {
        if (now - at > LINGER_MS) this.lastSeen.delete(id);
      }
      const accounts = await this.wantedAccounts(
        splitDemands(activeDemands(this.lastSeen, now)),
      );
      const plan = planStreams({
        wantedAccountIds: [...accounts.keys()],
        streaming: [...this.streams.keys()],
        retryAt: this.retryAt,
        now,
      });
      for (const id of plan.close) await this.closeStream(id);
      for (const id of plan.open) {
        const account = accounts.get(id);
        if (!account) continue;
        await inAccountContext(account, async () => this.openStream(account));
      }
    } catch (e) {
      console.warn(`[account-stream] sweep failed: ${errMsg(e)}`);
    } finally {
      this.sweeping = false;
    }
  }

  private async holdLeader(): Promise<boolean> {
    try {
      if (this.leaderToken) {
        const renewed = await redis.eval(
          RENEW_LUA,
          1,
          LEADER_KEY,
          this.leaderToken,
          String(LEADER_TTL_MS),
        );
        if (renewed === 1) return true;
        this.leaderToken = null;
      }
      const token = `${process.pid}:${Math.random().toString(36).slice(2)}`;
      const set = await redis.set(LEADER_KEY, token, 'PX', LEADER_TTL_MS, 'NX');
      if (set === 'OK') {
        this.leaderToken = token;
        return true;
      }
      return false;
    } catch (e) {
      console.warn(`[account-stream] leader lease failed: ${errMsg(e)}`);
      return false;
    }
  }

  private async releaseLeader(): Promise<void> {
    if (!this.leaderToken) return;
    try {
      await redis.eval(RELEASE_LUA, 1, LEADER_KEY, this.leaderToken);
    } catch {}
    this.leaderToken = null;
  }

  private async scanDemands(): Promise<Demand[]> {
    const out: Demand[] = [];
    for (const prefix of [DEMAND_KEY_PREFIX, ACCOUNT_DEMAND_KEY_PREFIX]) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(
          cursor,
          'MATCH',
          `${prefix}*`,
          'COUNT',
          100,
        );
        cursor = next;
        for (const key of keys) {
          const d = parseDemandKey(key);
          if (d) out.push(d);
        }
      } while (cursor !== '0');
    }
    return out;
  }

  private wantedAccounts(demands: {
    dids: readonly string[];
    accountIds: readonly string[];
  }): Promise<Map<string, AccountRow>> {
    return loadWantedAccounts(demands);
  }

  private openStream(account: AccountRow): void {
    let client: ReturnType<typeof privateClientFor>;
    try {
      client = privateClientFor(account);
    } catch (e) {
      console.warn(
        `[account-stream] client for account=${account.id} failed: ${errMsg(e)}`,
      );
      this.retryAt.set(account.id, Date.now() + AUTH_FAIL_BACKOFF_MS);
      return;
    }
    if (!client.watchPositionChanges) {
      void client.close().catch(() => {});
      this.retryAt.set(account.id, Number.POSITIVE_INFINITY);
      console.warn(
        `[account-stream] ${account.exchange} has no watchPositionChanges, account=${account.id} skipped`,
      );
      return;
    }
    const sub = client.watchPositionChanges();
    const stream: Stream = {
      account,
      sub,
      close: () => client.close(),
      stopping: false,
    };
    this.streams.set(account.id, stream);
    console.log(
      `[account-stream] open account=${account.id} exchange=${account.exchange}`,
    );
    void this.pump(stream);
  }

  private async pump(stream: Stream): Promise<void> {
    const { account } = stream;
    try {
      for await (const change of stream.sub) {
        await this.publish(account, change);
      }
    } catch (e) {
      console.warn(
        `[account-stream] pump failed account=${account.id}: ${errMsg(e)}`,
      );
      noteEngineAuthFailure(account.id, e, { background: false });
    }
    if (!stream.stopping && this.streams.get(account.id) === stream) {
      this.streams.delete(account.id);
      await stream.close().catch(() => {});
      this.retryAt.set(account.id, Date.now() + AUTH_FAIL_BACKOFF_MS);
      console.warn(
        `[account-stream] stream ended account=${account.id}, backoff ${AUTH_FAIL_BACKOFF_MS}ms`,
      );
    }
  }

  private async publish(
    account: AccountRow,
    change: PositionChange,
  ): Promise<void> {
    const event: PositionsChangedEvent = {
      userId: account.userId,
      accountId: account.id,
      exchange: account.exchange,
      kind: change.kind,
      ...(change.kind === 'update' ? { symbol: change.ref.symbol } : {}),
      ts: change.ts,
    };
    try {
      console.log(
        `[account-stream] change account=${account.id} exchange=${account.exchange} kind=${change.kind}${event.symbol ? ` symbol=${event.symbol}` : ''}`,
      );
      await publisher.publish(POSITIONS_CHANGED_CHANNEL, JSON.stringify(event));
    } catch (e) {
      console.warn(`[account-stream] publish failed: ${errMsg(e)}`);
    }
  }

  private async closeStream(accountId: string): Promise<void> {
    const stream = this.streams.get(accountId);
    if (!stream) return;
    stream.stopping = true;
    this.streams.delete(accountId);
    stream.sub.unsubscribe();
    await stream.close().catch(() => {});
    console.log(`[account-stream] close account=${accountId}`);
  }

  private async closeAll(): Promise<void> {
    for (const id of [...this.streams.keys()]) await this.closeStream(id);
  }
}
