import type { ConnectionStatus } from '../../core/subscription';
import { ReconnectingWs } from '../../core/ws';
import {
  type PendingOp as CorePendingOp,
  drainPending as coreDrainPending,
} from '../../core/ws-pending';
import { WsConnPool } from '../../core/ws-pool';

export interface BitgetWsArg {
  instType: string;
  topic: string;
  symbol: string;
  interval?: string;
}

export interface BitgetWsMessage {
  arg: BitgetWsArg;
  action?: string;
  data?: Record<string, unknown>[];
  ts?: number;
}

type MessageHandler = (msg: BitgetWsMessage) => void;

const DEFAULT_WS = 'wss://ws.bitget.com/v3/ws/public';
export const MAX_TOPICS_PER_CONN = 40;
const FLUSH_INTERVAL_MS = 250;
const ARGS_PER_MESSAGE = 20;
const MSGS_PER_FLUSH = 2;

function topicKey(arg: BitgetWsArg): string {
  return `${arg.instType}|${arg.topic}|${arg.symbol}|${arg.interval ?? ''}`;
}

export type PendingOp = CorePendingOp<BitgetWsArg>;

export function drainPending(
  pending: PendingOp[],
  maxMessages: number,
  argsPerMessage: number = ARGS_PER_MESSAGE,
): { op: PendingOp['op']; args: BitgetWsArg[] }[] {
  return coreDrainPending(pending, maxMessages, argsPerMessage);
}

class BitgetConn {
  readonly ws: ReconnectingWs;
  readonly topics = new Map<string, BitgetWsArg>();
  private pending: PendingOp[] = [];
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
      pingIdleMs: 20_000,
      pingMode: 'interval',
      pongTimeoutMs: 10_000,
      buildPing: () => 'ping',
    });
    this.flushTimer = setInterval(() => this.flush(), FLUSH_INTERVAL_MS);
  }

  subscribe(arg: BitgetWsArg): void {
    this.topics.set(topicKey(arg), arg);
    this.pending.push({ op: 'subscribe', arg });
  }

  unsubscribe(arg: BitgetWsArg): void {
    this.topics.delete(topicKey(arg));
    this.pending.push({ op: 'unsubscribe', arg });
  }

  private flush(): void {
    if (!this.ws.isOpen) return;
    for (const msg of drainPending(this.pending, MSGS_PER_FLUSH)) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  close(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.ws.close();
  }
}

export class BitgetPublicWs {
  private readonly pool: WsConnPool<BitgetConn>;
  private handlers = new Map<string, Set<MessageHandler>>();

  constructor(url: string = DEFAULT_WS, opts: { idleReapMs?: number } = {}) {
    this.pool = new WsConnPool({
      name: 'bitget-public',
      maxTopicsPerConn: MAX_TOPICS_PER_CONN,
      idleReapMs: opts.idleReapMs,
      open: (label, onStatus) =>
        new BitgetConn(url, label, (text) => this.route(text), onStatus),
    });
  }

  subscribe(arg: BitgetWsArg, handler: MessageHandler): () => void {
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

  ensureConnected(): void {
    this.pool.pick();
  }

  private route(text: string): void {
    if (text === 'pong') return;
    let msg: BitgetWsMessage & { event?: string; code?: number; msg?: string };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.event) {
      if (msg.event === 'error') {
        console.warn(
          `[bitget-ws] subscribe error code=${msg.code}: ${msg.msg ?? ''}`,
        );
      }
      return;
    }
    if (!msg.arg || !msg.data) return;
    const set = this.handlers.get(topicKey(msg.arg));
    if (!set) return;
    for (const handler of set) {
      try {
        handler(msg);
      } catch (e) {
        console.warn(
          `[bitget-ws] handler failed ${topicKey(msg.arg)}: ${e instanceof Error ? e.message : e}`,
        );
      }
    }
  }

  close(): void {
    this.pool.close();
    this.handlers.clear();
  }
}
