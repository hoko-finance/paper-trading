import {
  type Candle,
  candle,
  type OptionQuote,
  type OrderBook,
  optionQuote,
  orderBook,
  type Ticker,
  ticker,
} from '@hoko/schemas';
import { useEffect } from 'react';
import { AUTH_ENABLED, notifyUnauthorized } from '@/lib/auth';
import type { MarketEnv } from '@/lib/market-live';
import { getAccessToken } from '@/lib/privy-token';
import { type Keyed, liveKey, useMarketStore } from '@/stores/market';

const BACKOFF_BASE_MS = 1_000;
const BACKOFF_MAX_MS = 30_000;
const HIDDEN_DISCONNECT_MS = 5 * 60_000;
const FLUSH_MS = 200;

type PushFrame = {
  op: string;
  channel?: string;
  ok?: boolean;
  data?: unknown;
  error?: string;
};

function channelEnv(channel: string): MarketEnv | undefined {
  const env = channel.split(':')[3];
  return env === 'live' || env === 'demo' ? env : undefined;
}

export class MarketWsClient {
  private ws?: WebSocket;
  private wanted = new Map<string, number>();
  private ready = false;
  private tokenRejects = 0;
  private attempts = 0;
  private reconnectTimer?: ReturnType<typeof setTimeout>;
  private starts = 0;
  private suspended = false;
  private hiddenTimer?: ReturnType<typeof setTimeout>;
  private awakeHolds = 0;
  private awakeChannels = new Map<string, number>();
  private slim = false;
  private visibilityHandler?: () => void;
  private pendingTickers = new Map<string, Keyed<Ticker>>();
  private pendingQuotes = new Map<string, Keyed<OptionQuote>>();
  private pendingBooks = new Map<string, Keyed<OrderBook>>();
  private pendingChannels = new Set<string>();
  private readonly pushListeners = new Map<
    string,
    Set<(data: unknown) => void>
  >();
  // biome-ignore lint/correctness/noUnusedPrivateClassMembers: the read at `??=` isn't recognized
  private flushTimer?: ReturnType<typeof setTimeout>;

  start(): void {
    this.starts += 1;
    if (this.starts !== 1) return;
    this.watchVisibility();
    this.connect();
  }

  stop(): void {
    this.starts -= 1;
    if (this.starts > 0) return;
    this.unwatchVisibility();
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.suspended = false;
    this.slim = false;
    this.ready = false;
    this.ws?.close();
    this.ws = undefined;
    useMarketStore.getState().setWsStatus('disconnected');
  }

  private watchVisibility(): void {
    if (typeof document === 'undefined' || this.visibilityHandler) return;
    this.visibilityHandler = () => {
      if (document.visibilityState === 'hidden') {
        this.hiddenTimer ??= setTimeout(
          () => this.suspend(),
          HIDDEN_DISCONNECT_MS,
        );
        return;
      }
      if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
      this.hiddenTimer = undefined;
      if (this.slim) this.leaveSlim();
      if (!this.suspended) return;
      this.suspended = false;
      this.attempts = 0;
      if (this.starts > 0 && !this.ws) this.connect();
    };
    document.addEventListener('visibilitychange', this.visibilityHandler);
    this.visibilityHandler();
  }

  private unwatchVisibility(): void {
    if (this.hiddenTimer) clearTimeout(this.hiddenTimer);
    this.hiddenTimer = undefined;
    if (this.visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this.visibilityHandler);
    }
    this.visibilityHandler = undefined;
  }

  keepAwake(channels: readonly string[] = []): () => void {
    this.awakeHolds += 1;
    for (const c of channels) {
      const n = this.awakeChannels.get(c) ?? 0;
      this.awakeChannels.set(c, n + 1);
      if (n === 0 && this.slim && this.ready && this.wanted.has(c)) {
        this.send({ op: 'subscribe', channel: c });
      }
    }
    if (this.awakeHolds === 1 && this.suspended) {
      this.suspended = false;
      this.attempts = 0;
      this.slim = true;
      if (this.starts > 0 && !this.ws) this.connect();
    }
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.awakeHolds -= 1;
      for (const c of channels) {
        const n = this.awakeChannels.get(c) ?? 0;
        if (n > 1) {
          this.awakeChannels.set(c, n - 1);
          continue;
        }
        this.awakeChannels.delete(c);
        if (this.slim && this.ready && this.wanted.has(c)) {
          this.send({ op: 'unsubscribe', channel: c });
        }
      }
      if (
        this.awakeHolds === 0 &&
        this.starts > 0 &&
        typeof document !== 'undefined' &&
        document.visibilityState === 'hidden'
      ) {
        this.hiddenTimer ??= setTimeout(
          () => this.suspend(),
          HIDDEN_DISCONNECT_MS,
        );
      }
    };
  }

  private live(channel: string): boolean {
    return !this.slim || this.awakeChannels.has(channel);
  }

  private enterSlim(): void {
    if (this.slim) return;
    this.slim = true;
    if (!this.ready) return;
    for (const channel of this.wanted.keys()) {
      if (!this.awakeChannels.has(channel)) {
        this.send({ op: 'unsubscribe', channel });
      }
    }
  }

  private leaveSlim(): void {
    this.slim = false;
    if (!this.ready) return;
    let market = false;
    for (const channel of this.wanted.keys()) {
      if (this.awakeChannels.has(channel)) continue;
      this.send({ op: 'subscribe', channel });
      if (channel.startsWith('md:')) market = true;
    }
    if (market) useMarketStore.getState().noteFeedResumed();
  }

  private suspend(): void {
    this.hiddenTimer = undefined;
    if (this.starts === 0) return;
    if (this.awakeHolds > 0) {
      this.enterSlim();
      return;
    }
    this.suspended = true;
    this.slim = false;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = undefined;
    this.ready = false;
    this.ws?.close();
    this.ws = undefined;
    useMarketStore.getState().setWsStatus('disconnected');
  }

  onPush(channel: string, handler: (data: unknown) => void): () => void {
    let set = this.pushListeners.get(channel);
    if (!set) {
      set = new Set();
      this.pushListeners.set(channel, set);
    }
    set.add(handler);
    return () => {
      set.delete(handler);
      if (set.size === 0 && this.pushListeners.get(channel) === set) {
        this.pushListeners.delete(channel);
      }
    };
  }

  subscribe(channel: string): () => void {
    const count = this.wanted.get(channel) ?? 0;
    this.wanted.set(channel, count + 1);
    if (count === 0 && this.ready && this.live(channel)) {
      this.send({ op: 'subscribe', channel });
    }
    return () => {
      const current = this.wanted.get(channel);
      if (current === undefined) return;
      if (current <= 1) {
        this.wanted.delete(channel);
        if (this.ready && this.live(channel)) {
          this.send({ op: 'unsubscribe', channel });
        }
      } else {
        this.wanted.set(channel, current - 1);
      }
    };
  }

  marketChannels(): string[] {
    return [...this.wanted.keys()].filter(
      (c) => c.startsWith('md:') && this.live(c),
    );
  }

  private connect(): void {
    if (this.suspended) return;
    const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${protocol}://${location.host}/api/ws`);
    this.ws = ws;
    useMarketStore.getState().setWsStatus('connecting');

    ws.onopen = () => {
      this.attempts = 0;
      useMarketStore.getState().setWsStatus('connected');
      if (AUTH_ENABLED) {
        void getAccessToken()
          .then((token) => {
            if (this.ws !== ws || !token) return;
            this.send({ op: 'auth', token });
          })
          .catch(() => {});
      } else {
        this.ready = true;
        this.flushSubscriptions();
      }
    };

    ws.onmessage = (evt: MessageEvent) => {
      if (typeof evt.data !== 'string') return;
      let frame: PushFrame;
      try {
        frame = JSON.parse(evt.data) as PushFrame;
      } catch {
        return;
      }
      if (frame.op === 'push' && frame.channel) {
        this.dispatch(frame.channel, frame.data);
      } else if (frame.op === 'auth' && frame.ok) {
        this.ready = true;
        this.tokenRejects = 0;
        this.flushSubscriptions();
      } else if (frame.op === 'error' && frame.error === 'invalid token') {
        this.tokenRejects += 1;
        if (this.tokenRejects >= 2) notifyUnauthorized();
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = undefined;
      this.ready = false;
      useMarketStore.getState().setWsStatus('disconnected');
      if (this.starts > 0 && !this.suspended) this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    const cap = Math.min(
      BACKOFF_MAX_MS,
      BACKOFF_BASE_MS * 2 ** Math.min(this.attempts, 10),
    );
    this.attempts += 1;
    this.reconnectTimer = setTimeout(() => this.connect(), Math.random() * cap);
  }

  private flushSubscriptions(): void {
    for (const channel of this.wanted.keys()) {
      if (this.live(channel)) this.send({ op: 'subscribe', channel });
    }
  }

  private send(msg: object): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  private dispatch(channel: string, data: unknown): void {
    if (channel.startsWith('acct:')) {
      const listeners = this.pushListeners.get(channel);
      if (listeners) for (const fn of listeners) fn(data);
      return;
    }
    const env = channelEnv(channel);
    if (!env) return;
    if (channel.startsWith('md:candle:')) {
      const parsed = candle.safeParse(data);
      if (!parsed.success) return;
      const listeners = this.pushListeners.get(channel);
      if (listeners) for (const fn of listeners) fn(parsed.data);
      this.pendingChannels.add(channel);
      this.flushTimer ??= setTimeout(() => this.flushPending(), FLUSH_MS);
      return;
    }
    if (channel.startsWith('md:ticker:')) {
      const parsed = ticker.safeParse(data);
      if (!parsed.success) return;
      const msg = parsed.data;
      this.pendingTickers.set(liveKey(msg.ref.exchange, env, msg.ref.symbol), {
        env,
        data: msg,
      });
    } else if (channel.startsWith('md:option:')) {
      const parsed = optionQuote.safeParse(data);
      if (!parsed.success) return;
      const q = parsed.data;
      this.pendingQuotes.set(liveKey(q.ref.exchange, env, q.ref.symbol), {
        env,
        data: q,
      });
    } else if (channel.startsWith('md:book:')) {
      const parsed = orderBook.safeParse(data);
      if (!parsed.success) return;
      const b = parsed.data;
      this.pendingBooks.set(liveKey(b.ref.exchange, env, b.ref.symbol), {
        env,
        data: b,
      });
    } else {
      return;
    }
    this.pendingChannels.add(channel);
    this.flushTimer ??= setTimeout(() => this.flushPending(), FLUSH_MS);
  }

  private flushPending(): void {
    this.flushTimer = undefined;
    useMarketStore.getState().applyBatch({
      tickers: [...this.pendingTickers.values()],
      optionQuotes: [...this.pendingQuotes.values()],
      books: [...this.pendingBooks.values()],
      channels: [...this.pendingChannels],
    });
    this.pendingTickers.clear();
    this.pendingQuotes.clear();
    this.pendingBooks.clear();
    this.pendingChannels.clear();
  }
}

export const marketWs = new MarketWsClient();

export function subscribeCandles(
  channel: string,
  onCandle: (c: Candle) => void,
): () => void {
  const off = marketWs.onPush(channel, (d) => onCandle(d as Candle));
  const unsubscribe = marketWs.subscribe(channel);
  return () => {
    unsubscribe();
    off();
  };
}

export function useMarketWs() {
  useEffect(() => {
    marketWs.start();
    return () => marketWs.stop();
  }, []);
}

export function useMarketChannel(channel: string | undefined) {
  useEffect(() => {
    if (!channel) return;
    return marketWs.subscribe(channel);
  }, [channel]);
}

export function useMarketChannels(channels: readonly string[]) {
  const key = channels.join(',');
  useEffect(() => {
    if (!key) return;
    const unsubs = key.split(',').map((c) => marketWs.subscribe(c));
    return () => {
      for (const unsub of unsubs) unsub();
    };
  }, [key]);
}
