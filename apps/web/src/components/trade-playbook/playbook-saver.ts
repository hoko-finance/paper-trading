import type {
  TradePlaybookDoc,
  TradePlaybookUpdateRequest,
  TradePlaybookView,
} from '@hoko/schemas';
import type { PutPlaybookResult } from '@/lib/trade-playbooks';

export const PLAYBOOK_SAVE_DELAY_MS = 1000;

export type PlaybookSaveStatus =
  | { kind: 'idle' }
  | { kind: 'pending' }
  | { kind: 'saving' }
  | { kind: 'saved' }
  | { kind: 'error' }
  | { kind: 'too-long' }
  | { kind: 'conflict'; latest: TradePlaybookView }
  | { kind: 'gone' };

export interface PlaybookSaverDeps {
  put: (
    id: string,
    req: TradePlaybookUpdateRequest,
  ) => Promise<PutPlaybookResult>;
  onSaved: (p: TradePlaybookView) => void;
  tooLong: (doc: TradePlaybookDoc) => boolean;
  delayMs?: number;
}

export class PlaybookSaver {
  private base: number;
  private body: TradePlaybookDoc | null = null;
  private title: string | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inflight = false;
  private again = false;
  private status: PlaybookSaveStatus = { kind: 'idle' };
  private listener: ((s: PlaybookSaveStatus) => void) | null = null;
  private onLost: (() => void) | null = null;
  private discarded = false;

  constructor(
    readonly id: string,
    baseUpdatedAt: number,
    private readonly deps: PlaybookSaverDeps,
  ) {
    this.base = baseUpdatedAt;
  }

  get state(): PlaybookSaveStatus {
    return this.status;
  }

  get baseUpdatedAt(): number {
    return this.base;
  }

  get dirty(): boolean {
    return this.body !== null || this.title !== null || this.inflight;
  }

  subscribe(cb: (s: PlaybookSaveStatus) => void): () => void {
    this.listener = cb;
    return () => {
      if (this.listener === cb) this.listener = null;
    };
  }

  edit(doc: TradePlaybookDoc): void {
    this.body = doc;
    if (this.blocked()) return;
    this.clearTimer();
    if (this.deps.tooLong(doc)) {
      this.set({ kind: 'too-long' });
      return;
    }
    if (!this.inflight) this.set({ kind: 'pending' });
    this.timer = setTimeout(
      () => this.flush(),
      this.deps.delayMs ?? PLAYBOOK_SAVE_DELAY_MS,
    );
  }

  rename(title: string): void {
    this.title = title;
    this.flush();
  }

  flush(): void {
    this.clearTimer();
    if (this.inflight) {
      this.again = true;
      return;
    }
    if (this.blocked()) return;
    const body = this.body && !this.deps.tooLong(this.body) ? this.body : null;
    const title = this.title;
    if (body === null && title === null) {
      if (this.body !== null) this.set({ kind: 'too-long' });
      return;
    }
    const req: TradePlaybookUpdateRequest = {
      baseUpdatedAt: this.base,
      ...(body ? { body } : {}),
      ...(title !== null ? { title } : {}),
    };
    if (body) this.body = null;
    this.title = null;
    this.inflight = true;
    this.set({ kind: 'saving' });
    void this.deps.put(this.id, req).then((r) => this.settle(r, body, title));
  }

  overwrite(): void {
    if (this.status.kind !== 'conflict') return;
    this.base = this.status.latest.updatedAt;
    this.set({ kind: 'pending' });
    this.flush();
  }

  takeLatest(): TradePlaybookView | null {
    if (this.status.kind !== 'conflict') return null;
    const latest = this.status.latest;
    this.body = null;
    this.title = null;
    this.base = latest.updatedAt;
    this.deps.onSaved(latest);
    this.set({ kind: 'idle' });
    return latest;
  }

  adopt(p: TradePlaybookView): boolean {
    if (this.dirty || this.blocked() || p.updatedAt <= this.base) return false;
    this.base = p.updatedAt;
    this.set({ kind: 'idle' });
    return true;
  }

  detach(onLost: () => void): void {
    this.listener = null;
    this.onLost = onLost;
    this.flush();
    if (this.status.kind === 'too-long' && this.body !== null) onLost();
  }

  discard(): void {
    this.discarded = true;
    this.listener = null;
    this.onLost = null;
    this.clearTimer();
    this.body = null;
    this.title = null;
    this.status = { kind: 'gone' };
  }

  private settle(
    r: PutPlaybookResult,
    sentBody: TradePlaybookDoc | null,
    sentTitle: string | null,
  ): void {
    this.inflight = false;
    if (this.discarded) return;
    const again = this.again;
    this.again = false;
    switch (r.kind) {
      case 'ok':
        this.base = r.playbook.updatedAt;
        this.deps.onSaved(r.playbook);
        if (this.body === null && this.title === null) {
          this.set({ kind: 'saved' });
        } else if (again || this.title !== null || this.onLost) {
          this.flush();
        } else if (this.timer === null) {
          this.flush();
        } else {
          this.set({ kind: 'pending' });
        }
        return;
      case 'conflict':
        this.restore(sentBody, sentTitle);
        this.set({ kind: 'conflict', latest: r.playbook });
        break;
      case 'not-found':
        this.body = null;
        this.title = null;
        this.set({ kind: 'gone' });
        break;
      case 'error':
        this.restore(sentBody, sentTitle);
        this.set({ kind: 'error' });
        break;
    }
    this.clearTimer();
    this.onLost?.();
  }

  private restore(body: TradePlaybookDoc | null, title: string | null): void {
    this.body ??= body;
    this.title ??= title;
  }

  private blocked(): boolean {
    return this.status.kind === 'conflict' || this.status.kind === 'gone';
  }

  private clearTimer(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
  }

  private set(s: PlaybookSaveStatus): void {
    this.status = s;
    this.listener?.(s);
  }
}
