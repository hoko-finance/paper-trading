import type { NormalizedError } from './errors';
import type { ConnectionStatus } from './subscription';

export interface ReconnectingWsOptions {
  url: string;
  onOpen: () => void;
  onMessage: (text: string) => void;
  onStatus?: (status: ConnectionStatus) => void;
  pingIdleMs?: number;
  pingMode?: 'idle' | 'interval';
  pongTimeoutMs?: number;
  buildPing?: () => string;
  label?: string;
}

const BACKOFF_BASE_MS = 500;
const BACKOFF_CAP_MS = 30_000;

export class ReconnectingWs {
  private ws?: WebSocket;
  private closed = false;
  private attempt = 0;
  private lastMessageAt = 0;
  private lastPingAt = 0;
  private pingTimer?: ReturnType<typeof setInterval>;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private status: ConnectionStatus = { state: 'connecting', since: Date.now() };

  constructor(private readonly opts: ReconnectingWsOptions) {
    this.connect();
  }

  get currentStatus(): ConnectionStatus {
    return this.status;
  }

  private setStatus(
    state: ConnectionStatus['state'],
    lastError?: NormalizedError,
  ): void {
    if (this.status.state === state) return;
    this.status = { state, since: Date.now(), lastError };
    this.opts.onStatus?.(this.status);
  }

  private connect(): void {
    if (this.closed) return;
    this.setStatus(this.attempt === 0 ? 'connecting' : 'degraded');
    let ws: WebSocket;
    try {
      ws = new WebSocket(this.opts.url);
    } catch (e) {
      this.scheduleReconnect(e);
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.closed) return;
      this.attempt = 0;
      this.lastMessageAt = Date.now();
      this.lastPingAt = Date.now();
      this.setStatus('connected');
      this.startPing();
      try {
        this.opts.onOpen();
      } catch (e) {
        console.warn(`[ws:${this.label}] onOpen handler failed: ${msg(e)}`);
      }
    };
    ws.onmessage = (evt) => {
      this.lastMessageAt = Date.now();
      if (typeof evt.data !== 'string') return;
      try {
        this.opts.onMessage(evt.data);
      } catch (e) {
        console.warn(`[ws:${this.label}] onMessage handler failed: ${msg(e)}`);
      }
    };
    ws.onerror = () => {};
    ws.onclose = (evt) => {
      if (this.ws !== ws) return;
      if (!this.closed) {
        console.warn(
          `[ws:${this.label}] closed by peer code=${evt.code} reason=${evt.reason || '-'}`,
        );
      }
      this.stopPing();
      this.scheduleReconnect();
    };
  }

  private startPing(): void {
    this.stopPing();
    const idle = this.opts.pingIdleMs ?? 0;
    if (!idle) return;
    const pongTimeout = this.opts.pongTimeoutMs ?? 10_000;
    const mode = this.opts.pingMode ?? 'idle';
    this.pingTimer = setInterval(
      () => {
        const now = Date.now();
        const silence = now - this.lastMessageAt;
        if (silence >= idle + pongTimeout) {
          console.warn(`[ws:${this.label}] heartbeat timeout, reconnecting`);
          this.terminate();
          return;
        }
        const due =
          mode === 'interval' ? now - this.lastPingAt >= idle : silence >= idle;
        if (due) {
          const ping = this.opts.buildPing?.();
          if (ping !== undefined && this.send(ping)) this.lastPingAt = now;
        }
      },
      Math.max(1_000, Math.floor(idle / 2)),
    );
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = undefined;
  }

  private scheduleReconnect(err?: unknown): void {
    if (this.closed || this.reconnectTimer) return;
    this.setStatus(this.attempt >= 3 ? 'disconnected' : 'degraded');
    const cap = Math.min(
      BACKOFF_CAP_MS,
      BACKOFF_BASE_MS * 2 ** Math.min(this.attempt, 10),
    );
    const delay = Math.floor(Math.random() * cap);
    this.attempt += 1;
    if (err) {
      console.warn(
        `[ws:${this.label}] connect failed (attempt ${this.attempt}): ${msg(err)}`,
      );
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
  }

  send(text: string): boolean {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(text);
      return true;
    }
    return false;
  }

  get isOpen(): boolean {
    return this.ws?.readyState === WebSocket.OPEN;
  }

  private terminate(): void {
    const ws = this.ws;
    if (!ws) return;
    try {
      ws.close();
    } catch {}
  }

  close(): void {
    this.closed = true;
    this.stopPing();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.setStatus('disconnected');
    try {
      this.ws?.close();
    } catch {}
    this.ws = undefined;
  }

  private get label(): string {
    return this.opts.label ?? this.opts.url;
  }
}

function msg(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}
