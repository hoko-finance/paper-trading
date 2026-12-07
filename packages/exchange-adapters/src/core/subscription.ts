import type { NormalizedError } from './errors';

export interface Subscription<T> {
  [Symbol.asyncIterator](): AsyncIterator<T>;
  unsubscribe(): void;
}

export interface ConnectionStatus {
  state: 'connecting' | 'connected' | 'degraded' | 'disconnected';
  since: number;
  lastError?: NormalizedError;
}

export class PushSubscription<T> implements Subscription<T> {
  private queue: T[] = [];
  private waiters: Array<{
    resolve: (r: IteratorResult<T>) => void;
    reject: (e: unknown) => void;
  }> = [];
  private closed = false;
  private failure: NormalizedError | undefined;

  push(value: T): void {
    if (this.closed) return;
    const waiter = this.waiters.shift();
    if (waiter) waiter.resolve({ value, done: false });
    else this.queue.push(value);
  }

  unsubscribe(): void {
    this.closed = true;
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve({ value: undefined, done: true });
    }
    this.onUnsubscribe?.();
  }

  fail(err: NormalizedError): void {
    if (this.closed) return;
    this.closed = true;
    const waiter = this.waiters.shift();
    if (waiter) waiter.reject(err);
    else this.failure = err;
    for (const rest of this.waiters.splice(0)) {
      rest.resolve({ value: undefined, done: true });
    }
    this.onUnsubscribe?.();
  }

  onUnsubscribe?: () => void;

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return {
      next: (): Promise<IteratorResult<T>> => {
        const value = this.queue.shift();
        if (value !== undefined) return Promise.resolve({ value, done: false });
        if (this.failure) {
          const err = this.failure;
          this.failure = undefined;
          return Promise.reject(err);
        }
        if (this.closed)
          return Promise.resolve({ value: undefined, done: true });
        return new Promise((resolve, reject) =>
          this.waiters.push({ resolve, reject }),
        );
      },
      return: (): Promise<IteratorResult<T>> => {
        this.unsubscribe();
        return Promise.resolve({ value: undefined, done: true });
      },
    };
  }
}
