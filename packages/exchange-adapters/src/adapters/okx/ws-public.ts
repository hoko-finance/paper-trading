import type { ConnectionStatus } from '../../core/subscription';
import { ReconnectingWs } from '../../core/ws';
import { drainPending, type PendingOp } from '../../core/ws-pending';
import { WsConnPool } from '../../core/ws-pool';
import { OKX_WS_HEARTBEAT } from './ws-heartbeat';

export interface OkxWsArg {
  channel: string;
  instId?: string;
  instFamily?: string;
}

type DataHandler = (data: Record<string, string>[]) => void;

const DEFAULT_WS = 'wss://ws.okx.com:8443/ws/v5/public';
export const MAX_TOPICS_PER_CONN = 200;
const FLUSH_INTERVAL_MS = 200;
const ARGS_PER_MESSAGE = 20;

function topicKey(arg: OkxWsArg): string {
  return `${arg.channel}|${arg.instId ?? arg.instFamily ?? ''}`;
}

class OkxConn {
  readonly ws: ReconnectingWs;
  readonly topics = new Map<string, OkxWsArg>();
  private pending: PendingOp<OkxWsArg>[] = [];
  private flushTimer?: ReturnType<typeof setInterval>;

  constructor(
    url: string,
    label: string,
    onMessage: (text: string) => void,
    onStatus: (status: ConnectionStatus) => void,
  ) {
    this.ws = new ReconnectingWs({
      url,
      label,
      onOpen: () => {
        this.pending = [...this.topics.values()].map((arg) => ({
          op: 'subscribe' as const,
          arg,
        }));
        this.flush();
      },
      onMessage,
      onStatus,
      ...OKX_WS_HEARTBEAT,
    });
    this.flushTimer = setInterval(() => this.flush(), FLUSH_INTERVAL_MS);
  }

  subscribe(arg: OkxWsArg): void {
    this.topics.set(topicKey(arg), arg);
    this.pending.push({ op: 'subscribe', arg });
  }

  unsubscribe(arg: OkxWsArg): void {
    this.topics.delete(topicKey(arg));
    this.pending.push({ op: 'unsubscribe', arg });
  }

  private flush(): void {
    if (!this.ws.isOpen) return;
    const msgs = drainPending(
      this.pending,
      Number.POSITIVE_INFINITY,
      ARGS_PER_MESSAGE,
    );
    for (const msg of msgs) this.ws.send(JSON.stringify(msg));
  }

  close(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.ws.close();
  }
}

export class OkxPublicWs {
  private readonly pool: WsConnPool<OkxConn>;
  private handlers = new Map<string, Set<DataHandler>>();

  constructor(
    url: string = DEFAULT_WS,
    opts: {
      idleReapMs?: number;
      name?: string;
    } = {},
  ) {
    this.pool = new WsConnPool({
      name: opts.name ?? 'okx-public',
      maxTopicsPerConn: MAX_TOPICS_PER_CONN,
      idleReapMs: opts.idleReapMs,
      open: (label, onStatus) =>
        new OkxConn(url, label, (text) => this.route(text), onStatus),
    });
  }

  subscribe(arg: OkxWsArg, handler: DataHandler): () => void {
    const key = topicKey(arg);
    let set = this.handlers.get(key);
    if (!set) {
      set = new Set();
      this.handlers.set(key, set);
      this.pool.pick().subscribe(arg);
    }
    set.add(handler);
    return () => {
      const current = this.handlers.get(key);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(key);
        for (const conn of this.pool.connections) {
          if (!conn.topics.has(key)) continue;
          conn.unsubscribe(arg);
          this.pool.released(conn);
        }
      }
    };
  }

  onStatus(listener: (s: ConnectionStatus) => void): () => void {
    return this.pool.onStatus(listener);
  }

  get status(): ConnectionStatus {
    return this.pool.status;
  }

  private route(text: string): void {
    if (text === 'pong') return;
    let msg: {
      event?: string;
      code?: string;
      msg?: string;
      arg?: OkxWsArg;
      data?: Record<string, string>[];
    };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.event) {
      if (msg.event === 'error') {
        console.warn(
          `[okx-ws] subscribe error code=${msg.code}: ${msg.msg ?? ''} arg=${JSON.stringify(msg.arg ?? {})}`,
        );
      }
      return;
    }
    if (!msg.arg || !msg.data) return;
    const keys = [
      `${msg.arg.channel}|${msg.arg.instId ?? ''}`,
      `${msg.arg.channel}|${msg.arg.instFamily ?? ''}`,
    ];
    for (const key of keys) {
      const set = this.handlers.get(key);
      if (!set) continue;
      for (const handler of set) {
        try {
          handler(msg.data);
        } catch (e) {
          console.warn(
            `[okx-ws] handler failed key=${key}: ${e instanceof Error ? e.message : e}`,
          );
        }
      }
      break;
    }
  }

  close(): void {
    this.pool.close();
    this.handlers.clear();
  }
}
