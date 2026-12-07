import type { ConnectionStatus } from './subscription';

export interface PooledConn {
  readonly topics: { readonly size: number };
  readonly ws: { readonly currentStatus: ConnectionStatus };
  close(): void;
}

export interface WsConnPoolOptions<C extends PooledConn> {
  name: string;
  maxTopicsPerConn: number;
  idleReapMs?: number;
  open: (label: string, onStatus: () => void) => C;
}

export const DEFAULT_IDLE_REAP_MS = 60_000;

const STATUS_RANK: Record<ConnectionStatus['state'], number> = {
  connected: 0,
  connecting: 1,
  degraded: 2,
  disconnected: 3,
};

export class WsConnPool<C extends PooledConn> {
  private conns: C[] = [];
  private seq = 0;
  private readonly reapTimers = new Map<C, ReturnType<typeof setTimeout>>();
  private readonly statusListeners = new Set<(s: ConnectionStatus) => void>();
  private aggregated: ConnectionStatus = {
    state: 'connecting',
    since: Date.now(),
  };
  private closed = false;

  constructor(private readonly opts: WsConnPoolOptions<C>) {}

  get connections(): readonly C[] {
    return this.conns;
  }

  pick(): C {
    if (this.closed) throw new Error(`${this.opts.name} ws closed`);
    const max = this.opts.maxTopicsPerConn;
    const fit =
      this.conns.find((c) => c.topics.size > 0 && c.topics.size < max) ??
      this.conns.find((c) => c.topics.size < max);
    if (fit) return fit;
    const conn = this.opts.open(`${this.opts.name}#${this.seq++}`, () =>
      this.recomputeStatus(),
    );
    this.conns.push(conn);
    return conn;
  }

  released(conn: C): void {
    if (this.closed || conn.topics.size > 0) return;
    const prev = this.reapTimers.get(conn);
    if (prev) clearTimeout(prev);
    this.reapTimers.set(
      conn,
      setTimeout(() => {
        this.reapTimers.delete(conn);
        this.reap(conn);
      }, this.opts.idleReapMs ?? DEFAULT_IDLE_REAP_MS),
    );
  }

  private reap(conn: C): void {
    if (this.closed || conn.topics.size > 0) return;
    if (this.conns.length <= 1) return;
    const i = this.conns.indexOf(conn);
    if (i < 0) return;
    this.conns.splice(i, 1);
    conn.close();
    this.recomputeStatus();
  }

  onStatus(listener: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.aggregated);
    return () => this.statusListeners.delete(listener);
  }

  get status(): ConnectionStatus {
    return this.aggregated;
  }

  private recomputeStatus(): void {
    let worst: ConnectionStatus = { state: 'connected', since: Date.now() };
    for (const conn of this.conns) {
      const s = conn.ws.currentStatus;
      if (STATUS_RANK[s.state] > STATUS_RANK[worst.state]) worst = s;
    }
    if (worst.state === this.aggregated.state) return;
    this.aggregated = worst;
    for (const listener of this.statusListeners) {
      try {
        listener(worst);
      } catch {}
    }
  }

  close(): void {
    this.closed = true;
    for (const timer of this.reapTimers.values()) clearTimeout(timer);
    this.reapTimers.clear();
    for (const conn of this.conns) conn.close();
    this.conns = [];
    this.statusListeners.clear();
  }
}
