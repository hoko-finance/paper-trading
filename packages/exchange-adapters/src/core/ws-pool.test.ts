import { describe, expect, test } from 'bun:test';
import type { ConnectionStatus } from './subscription';
import { type PooledConn, WsConnPool } from './ws-pool';

const MAX = 3;
const IDLE_MS = 40;
const PAST_WINDOW_MS = IDLE_MS * 3;

class FakeConn implements PooledConn {
  readonly topics = new Set<string>();
  closeCalls = 0;
  ws: { currentStatus: ConnectionStatus } = {
    currentStatus: { state: 'connecting', since: Date.now() },
  };

  constructor(
    readonly label: string,
    private readonly onStatus: () => void,
  ) {}

  setState(state: ConnectionStatus['state']): void {
    this.ws.currentStatus = { state, since: Date.now() };
    this.onStatus();
  }

  close(): void {
    this.closeCalls += 1;
    this.setState('disconnected');
  }
}

function makePool() {
  const opened: FakeConn[] = [];
  const pool = new WsConnPool<FakeConn>({
    name: 'test',
    maxTopicsPerConn: MAX,
    idleReapMs: IDLE_MS,
    open: (label, onStatus) => {
      const conn = new FakeConn(label, onStatus);
      opened.push(conn);
      return conn;
    },
  });
  let n = 0;
  const sub = (): { conn: FakeConn; unsub: () => void } => {
    const topic = `t${n++}`;
    const conn = pool.pick();
    conn.topics.add(topic);
    return {
      conn,
      unsub: () => {
        conn.topics.delete(topic);
        pool.released(conn);
      },
    };
  };
  const labels = () => pool.connections.map((c) => c.label);
  return { pool, opened, sub, labels };
}

const sleep = (ms: number) => Bun.sleep(ms);

describe('idle connection reaping', () => {
  test('a second connection opened past the cap → unsubscribed to empty → closed and removed after the window', async () => {
    const { pool, sub, labels } = makePool();
    for (let i = 0; i < MAX; i++) sub();
    const overflow = sub();
    expect(labels()).toEqual(['test#0', 'test#1']);
    expect(overflow.conn.label).toBe('test#1');

    overflow.unsub();
    expect(pool.connections).toContain(overflow.conn);
    await sleep(PAST_WINDOW_MS);
    expect(overflow.conn.closeCalls).toBe(1);
    expect(labels()).toEqual(['test#0']);
    pool.close();
  });

  test('connections opened after removal never reuse the name of a live connection (monotonic sequence, not computed from index)', async () => {
    const { pool, sub, labels } = makePool();
    const all = Array.from({ length: MAX * 2 + 1 }, () => sub());
    expect(labels()).toEqual(['test#0', 'test#1', 'test#2']);

    for (const s of all.filter((s) => s.conn.label === 'test#1')) s.unsub();
    await sleep(PAST_WINDOW_MS);
    expect(labels()).toEqual(['test#0', 'test#2']);

    for (let i = 0; i < MAX - 1; i++) sub();
    const fresh = sub();
    expect(fresh.conn.label).toBe('test#3');
    expect(new Set(labels()).size).toBe(labels().length);
    pool.close();
  });

  test('"unsubscribe one, subscribe one" within the hysteresis window does not trigger a close', async () => {
    const { pool, opened, sub, labels } = makePool();
    for (let i = 0; i < MAX; i++) sub();
    const overflow = sub();

    overflow.unsub();
    await sleep(IDLE_MS / 2);
    const again = sub();
    expect(again.conn).toBe(overflow.conn);
    await sleep(PAST_WINDOW_MS);

    expect(overflow.conn.closeCalls).toBe(0);
    expect(labels()).toEqual(['test#0', 'test#1']);
    expect(opened).toHaveLength(2);
    pool.close();
  });

  test('timer starts from the last time it became empty: resubscribed then emptied midway resets the window', async () => {
    const { pool, sub } = makePool();
    for (let i = 0; i < MAX; i++) sub();
    const a = sub();
    a.unsub();
    await sleep(IDLE_MS * 0.6);
    const b = sub();
    b.unsub();
    await sleep(IDLE_MS * 0.6);
    expect(a.conn.closeCalls).toBe(0);
    await sleep(PAST_WINDOW_MS);
    expect(a.conn.closeCalls).toBe(1);
    pool.close();
  });

  test('always keeps the last one (watchStatus needs a connection as witness)', async () => {
    const { pool, sub, labels } = makePool();
    const only = sub();
    only.unsub();
    await sleep(PAST_WINDOW_MS);
    expect(only.conn.closeCalls).toBe(0);
    expect(labels()).toEqual(['test#0']);
    pool.close();
  });

  test('when everything is unsubscribed it converges to one connection, not zero', async () => {
    const { pool, sub } = makePool();
    const all = Array.from({ length: MAX * 2 + 1 }, () => sub());
    for (const s of all) s.unsub();
    await sleep(PAST_WINDOW_MS);
    expect(pool.connections).toHaveLength(1);
    pool.close();
  });

  test('reaping never makes the aggregate status flash disconnected', async () => {
    const { pool, sub } = makePool();
    for (let i = 0; i < MAX; i++) sub();
    const overflow = sub();
    for (const c of pool.connections) c.setState('connected');
    const seen: ConnectionStatus['state'][] = [];
    pool.onStatus((s) => seen.push(s.state));

    overflow.unsub();
    await sleep(PAST_WINDOW_MS);
    expect(overflow.conn.closeCalls).toBe(1);
    expect(seen).not.toContain('disconnected');
    expect(pool.status.state).toBe('connected');
    pool.close();
  });

  test('new subscriptions go to connections that already have subscriptions, not reviving empty ones awaiting reaping', async () => {
    const { pool, sub, labels } = makePool();
    const first = Array.from({ length: MAX }, () => sub());
    sub();
    for (const s of first) s.unsub();
    const next = sub();
    expect(next.conn.label).toBe('test#1');
    await sleep(PAST_WINDOW_MS);
    expect(labels()).toEqual(['test#1']);
    pool.close();
  });

  test('close() clears pending reap timers and never closes an already closed connection again', async () => {
    const { pool, sub } = makePool();
    for (let i = 0; i < MAX; i++) sub();
    const overflow = sub();
    overflow.unsub();
    pool.close();
    await sleep(PAST_WINDOW_MS);
    expect(overflow.conn.closeCalls).toBe(1);
    expect(() => pool.pick()).toThrow('test ws closed');
  });
});
