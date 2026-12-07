import {
  afterAll,
  beforeAll,
  describe,
  expect,
  setSystemTime,
  test,
} from 'bun:test';
import {
  environmentManager,
  focusManager,
  QueryClient,
  QueryObserver,
  type TimeoutProvider,
  timeoutManager,
} from '@tanstack/react-query';
import {
  POSITIONS_POLL_FAST_MS,
  POSITIONS_POLL_MIN_GAP_MS,
  POSITIONS_POLL_MS,
  sendAnchoredBeat,
} from './perp-positions-poll';

const PERIOD = POSITIONS_POLL_FAST_MS;
const MIN_GAP = POSITIONS_POLL_MIN_GAP_MS;
const READ_MS = 1_500;
const SLOW_READ_MS = 5_000;
const RUN_MS = 20_000;

interface VirtualTimer {
  at: number;
  seq: number;
  every?: number;
  fn: () => void;
}

class VirtualClock {
  now = Date.UTC(2026, 0, 1);
  #seq = 0;
  #nextId = 1;
  readonly #timers = new Map<number, VirtualTimer>();

  setTimeout(fn: () => void, delay: number, every?: number): number {
    const id = this.#nextId++;
    const step = Math.max(1, delay);
    this.#timers.set(id, {
      at: this.now + step,
      seq: this.#seq++,
      every: every === undefined ? undefined : step,
      fn,
    });
    return id;
  }

  setInterval(fn: () => void, delay: number): number {
    return this.setTimeout(fn, delay, delay);
  }

  clear(id: number): void {
    this.#timers.delete(id);
  }

  sleep(ms: number): Promise<void> {
    return new Promise((resolve) => this.setTimeout(resolve, ms));
  }

  async advance(ms: number): Promise<void> {
    const until = this.now + ms;
    for (;;) {
      let next: [number, VirtualTimer] | undefined;
      for (const entry of this.#timers) {
        const [, t] = entry;
        if (t.at > until) continue;
        if (
          !next ||
          t.at < next[1].at ||
          (t.at === next[1].at && t.seq < next[1].seq)
        ) {
          next = entry;
        }
      }
      if (!next) break;
      const [id, timer] = next;
      this.#tick(timer.at);
      if (timer.every === undefined) this.#timers.delete(id);
      else {
        timer.at += timer.every;
        timer.seq = this.#seq++;
      }
      timer.fn();
      await new Promise((resolve) => setImmediate(resolve));
    }
    this.#tick(until);
  }

  #tick(at: number): void {
    this.now = at;
    setSystemTime(new Date(at));
  }
}

let activeClock: VirtualClock | undefined;
let pollTicks = 0;
const routedProvider: TimeoutProvider = {
  setTimeout: (cb, delay) =>
    activeClock ? activeClock.setTimeout(cb, delay) : setTimeout(cb, delay),
  clearTimeout: (id) => {
    if (typeof id === 'number') activeClock?.clear(id);
    else clearTimeout(id as unknown as Timer);
  },
  setInterval: (cb, delay) => {
    if (!activeClock) return setInterval(cb, delay);
    return activeClock.setInterval(() => {
      pollTicks += 1;
      cb();
    }, delay);
  },
  clearInterval: (id) => {
    if (typeof id === 'number') activeClock?.clear(id);
    else clearInterval(id as unknown as Timer);
  },
};

interface Probe {
  gaps: number[];
  sends: number;
  stop: () => void;
}

function probe(
  clock: VirtualClock,
  opts: {
    readMs: number;
    anchored: boolean;
    rerenderEveryMs?: number;
    rerenderOffsetMs?: number;
    refetchInBackground?: boolean;
  },
): Probe {
  const client = new QueryClient();
  const beat = sendAnchoredBeat(MIN_GAP);
  const sent: number[] = [];
  const options = () => ({
    queryKey: ['probe'],
    queryFn: async () => {
      sent.push(Date.now());
      beat.markSent();
      try {
        await clock.sleep(opts.readMs);
        return sent.length;
      } finally {
        beat.markSettled();
      }
    },
    retry: false,
    networkMode: 'always' as const,
    refetchIntervalInBackground: opts.refetchInBackground ?? true,
    refetchInterval: opts.anchored ? () => beat.remaining(PERIOD) : PERIOD,
  });
  const observer = new QueryObserver(client, options());
  const unsubscribe = observer.subscribe(() => undefined);
  let rerender: number | undefined;
  const every = opts.rerenderEveryMs;
  if (every) {
    rerender = clock.setTimeout(
      () => {
        observer.setOptions(options());
        rerender = clock.setInterval(
          () => observer.setOptions(options()),
          every,
        );
      },
      opts.rerenderOffsetMs ?? every / 2,
    );
  }
  const result: Probe = {
    gaps: [],
    sends: 0,
    stop: () => {
      if (rerender !== undefined) clock.clear(rerender);
      unsubscribe();
      client.clear();
      result.sends = sent.length;
      result.gaps = sent.slice(1).map((v, i) => v - (sent[i] as number));
    },
  };
  return result;
}

describe('position polling cadence (real QueryObserver + fake clock)', () => {
  let anchored: Probe;
  let control: Probe;
  let slowRead: Probe;
  let rerendered: Probe;
  let aligned: Probe;
  const wasServer = environmentManager.isServer();
  beforeAll(async () => {
    environmentManager.setIsServer(() => false);
    timeoutManager.setTimeoutProvider(routedProvider);
    const clock = new VirtualClock();
    setSystemTime(new Date(clock.now));
    activeClock = clock;
    try {
      anchored = probe(clock, { readMs: READ_MS, anchored: true });
      control = probe(clock, { readMs: READ_MS, anchored: false });
      slowRead = probe(clock, { readMs: SLOW_READ_MS, anchored: true });
      rerendered = probe(clock, {
        readMs: READ_MS,
        anchored: true,
        rerenderEveryMs: 50,
      });
      aligned = probe(clock, {
        readMs: READ_MS,
        anchored: true,
        rerenderEveryMs: 50,
        rerenderOffsetMs: 50,
      });
      await clock.advance(RUN_MS);
      for (const p of [anchored, control, slowRead, rerendered, aligned]) {
        p.stop();
      }
    } finally {
      activeClock = undefined;
      setSystemTime();
    }
  });
  afterAll(() => environmentManager.setIsServer(() => wasServer));

  test('anchored at send time: with a 1.5s read the cadence is the period, not stretched by read time', () => {
    expect(anchored.gaps.length).toBeGreaterThanOrEqual(4);
    expect(anchored.gaps).toEqual(anchored.gaps.map(() => PERIOD));
  });

  test('control (numeric period): cadence = period + read time', () => {
    expect(control.gaps.length).toBeGreaterThanOrEqual(3);
    expect(control.gaps).toEqual(control.gaps.map(() => PERIOD + READ_MS));
  });

  test('reads slower than the period: the next request waits one floor after the previous returns, no back-to-back requests', () => {
    expect(slowRead.gaps.length).toBeGreaterThanOrEqual(2);
    expect(slowRead.gaps).toEqual(
      slowRead.gaps.map(() => SLOW_READ_MS + MIN_GAP),
    );
  });

  test('frequent re-renders do not push the tick back', () => {
    expect(rerendered.gaps.length).toBeGreaterThanOrEqual(4);
    expect(rerendered.gaps).toEqual(rerendered.gaps.map(() => PERIOD));
  });

  test('re-render and due time at the same instant (render first, then due): the tick is not pushed back by a floor (#606)', () => {
    expect(aligned.gaps.length).toBeGreaterThanOrEqual(4);
    expect(aligned.gaps).toEqual(aligned.gaps.map(() => PERIOD));
  });
});

describe('long overdue: idle callbacks are bounded (real QueryObserver + fake clock)', () => {
  const RERENDER_MS = 50;
  let hidden: Probe;
  let ticks = 0;
  const wasServer = environmentManager.isServer();
  beforeAll(async () => {
    environmentManager.setIsServer(() => false);
    timeoutManager.setTimeoutProvider(routedProvider);
    const clock = new VirtualClock();
    setSystemTime(new Date(clock.now));
    activeClock = clock;
    pollTicks = 0;
    focusManager.setFocused(false);
    try {
      hidden = probe(clock, {
        readMs: READ_MS,
        anchored: true,
        rerenderEveryMs: RERENDER_MS,
        refetchInBackground: false,
      });
      await clock.advance(RUN_MS);
      hidden.stop();
      ticks = pollTicks;
    } finally {
      focusManager.setFocused(undefined);
      activeClock = undefined;
      setSystemTime();
    }
  });
  afterAll(() => environmentManager.setIsServer(() => wasServer));

  test('only the request at subscription, overdue ever since', () => {
    expect(hidden.sends).toBe(1);
  });

  test('idle count ≤ grace period / pending short interval + one per floor after that', () => {
    const graceTicks = MIN_GAP / (RERENDER_MS / 2);
    const afterGraceTicks = (RUN_MS - PERIOD - MIN_GAP) / MIN_GAP;
    expect(ticks).toBeGreaterThan(0);
    expect(ticks).toBeLessThanOrEqual(graceTicks + afterGraceTicks + 2);
  });
});

describe('sendAnchoredBeat.remaining', () => {
  test('never sent: returns the floor (send one ASAP), always positive — 0 disables polling in react-query', () => {
    const beat = sendAnchoredBeat(MIN_GAP);
    expect(beat.remaining(PERIOD, 1_000)).toBe(MIN_GAP);
  });

  test('just sent: returns the whole period; halfway: returns the remaining half', () => {
    const beat = sendAnchoredBeat(MIN_GAP);
    beat.markSent(1_000);
    expect(beat.remaining(PERIOD, 1_000)).toBe(PERIOD);
    expect(beat.remaining(PERIOD, 1_000 + PERIOD / 2)).toBe(PERIOD / 2);
  });

  test('returns a fixed value when overdue: repeated evaluation gives the same result, the timer is not restarted', () => {
    const beat = sendAnchoredBeat(MIN_GAP);
    beat.markSent(1_000);
    beat.markSettled(1_050);
    expect(beat.remaining(PERIOD, 50_000)).toBe(MIN_GAP);
    expect(beat.remaining(PERIOD, 90_000)).toBe(MIN_GAP);
  });

  test('just overdue, within the grace period: reuses the last returned value, the pending callback fires when due (#606)', () => {
    const beat = sendAnchoredBeat(MIN_GAP);
    beat.markSent(1_000);
    const due = 1_000 + PERIOD;
    expect(beat.remaining(PERIOD, due - 25)).toBe(25);
    expect(beat.remaining(PERIOD, due)).toBe(25);
    expect(beat.remaining(PERIOD, due + 7)).toBe(25);
    expect(beat.remaining(PERIOD, due + MIN_GAP - 1)).toBe(25);
    expect(beat.remaining(PERIOD, due + MIN_GAP)).toBe(MIN_GAP);
    expect(beat.remaining(PERIOD, due + MIN_GAP + 1)).toBe(MIN_GAP);
    beat.markSent(due + MIN_GAP + 1);
    expect(beat.remaining(PERIOD, due + MIN_GAP + 1)).toBe(PERIOD);
  });

  test('no previous value within the grace period (already overdue on first evaluation): returns the floor', () => {
    const beat = sendAnchoredBeat(MIN_GAP);
    beat.markSent(1_000);
    expect(beat.remaining(PERIOD, 1_000 + PERIOD + 1)).toBe(MIN_GAP);
  });

  test('fast and slow tiers tracked separately: an overdue tier reuses the value of its own tier', () => {
    const beat = sendAnchoredBeat(MIN_GAP);
    beat.markSent(0);
    const fast = POSITIONS_POLL_FAST_MS;
    const slow = POSITIONS_POLL_MS;
    expect(beat.remaining(fast, fast - 40)).toBe(40);
    expect(beat.remaining(slow, fast - 40)).toBe(slow - fast + 40);
    expect(beat.remaining(fast, fast + 1)).toBe(40);
    expect(beat.remaining(slow, fast + 1)).toBe(slow - fast - 1);
  });
});
