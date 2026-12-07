import type { ConnectionStatus } from '../../core/subscription';
import { ReconnectingWs } from '../../core/ws';

type DataHandler = (data: unknown) => void;

const FLUSH_INTERVAL_MS = 200;
const CHANNELS_PER_MESSAGE = 50;

export class DeribitPublicWs {
  private readonly ws: ReconnectingWs;
  private handlers = new Map<string, Set<DataHandler>>();
  private pendingSub: string[] = [];
  private pendingUnsub: string[] = [];
  private flushTimer?: ReturnType<typeof setInterval>;
  private statusListeners = new Set<(s: ConnectionStatus) => void>();
  private nextId = 1;

  constructor(url: string) {
    this.ws = new ReconnectingWs({
      url,
      label: 'deribit-public',
      onOpen: () => {
        this.rpc('public/set_heartbeat', { interval: 30 });
        this.pendingSub = [...this.handlers.keys()];
        this.pendingUnsub = [];
        this.inflightSub.clear();
        this.flush();
      },
      onMessage: (text) => this.route(text),
      onStatus: (s) => {
        for (const listener of this.statusListeners) {
          try {
            listener(s);
          } catch {}
        }
      },
      pingIdleMs: 25_000,
      pongTimeoutMs: 10_000,
      buildPing: () =>
        JSON.stringify({
          jsonrpc: '2.0',
          id: 0,
          method: 'public/test',
          params: {},
        }),
    });
    this.flushTimer = setInterval(() => this.flush(), FLUSH_INTERVAL_MS);
  }

  subscribe(channel: string, handler: DataHandler): () => void {
    let set = this.handlers.get(channel);
    if (!set) {
      set = new Set();
      this.handlers.set(channel, set);
      this.pendingSub.push(channel);
    }
    set.add(handler);
    return () => {
      const current = this.handlers.get(channel);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) {
        this.handlers.delete(channel);
        this.pendingUnsub.push(channel);
      }
    };
  }

  onStatus(listener: (s: ConnectionStatus) => void): () => void {
    this.statusListeners.add(listener);
    listener(this.ws.currentStatus);
    return () => this.statusListeners.delete(listener);
  }

  get status(): ConnectionStatus {
    return this.ws.currentStatus;
  }

  private readonly inflightSub = new Map<number, string[]>();

  private rpc(method: string, params: Record<string, unknown>): void {
    this.ws.send(
      JSON.stringify({ jsonrpc: '2.0', id: this.nextId++, method, params }),
    );
  }

  private flush(): void {
    if (!this.ws.isOpen) return;
    while (this.pendingSub.length) {
      const channels = this.pendingSub.splice(0, CHANNELS_PER_MESSAGE);
      this.inflightSub.set(this.nextId, channels);
      this.rpc('public/subscribe', { channels });
    }
    while (this.pendingUnsub.length) {
      const channels = this.pendingUnsub.splice(0, CHANNELS_PER_MESSAGE);
      this.rpc('public/unsubscribe', { channels });
    }
  }

  private route(text: string): void {
    let msg: {
      id?: number;
      method?: string;
      params?: { type?: string; channel?: string; data?: unknown };
      result?: unknown;
      error?: { code: number; message: string };
    };
    try {
      msg = JSON.parse(text);
    } catch {
      return;
    }
    if (msg.method === 'heartbeat') {
      if (msg.params?.type === 'test_request') this.rpc('public/test', {});
      return;
    }
    if (msg.method === 'subscription') {
      const channel = msg.params?.channel;
      if (!channel) return;
      const set = this.handlers.get(channel);
      if (!set) return;
      for (const handler of set) {
        try {
          handler(msg.params?.data);
        } catch (e) {
          console.warn(
            `[deribit-ws] handler failed channel=${channel}: ${e instanceof Error ? e.message : e}`,
          );
        }
      }
      return;
    }
    if (msg.error) {
      this.inflightSub.delete(msg.id as number);
      console.warn(
        `[deribit-ws] rpc error ${msg.error.code}: ${msg.error.message}`,
      );
      return;
    }
    const requested =
      typeof msg.id === 'number' ? this.inflightSub.get(msg.id) : undefined;
    if (requested) {
      this.inflightSub.delete(msg.id as number);
      const granted = new Set(
        Array.isArray(msg.result) ? (msg.result as string[]) : [],
      );
      const rejected = requested.filter((c) => !granted.has(c));
      if (rejected.length > 0) {
        console.warn(`[deribit-ws] subscribe rejected: ${rejected.join(', ')}`);
      }
    }
  }

  close(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.ws.close();
    this.handlers.clear();
    this.statusListeners.clear();
    this.inflightSub.clear();
  }
}
