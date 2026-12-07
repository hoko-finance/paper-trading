import { API_POSITIONS_LANE_MAX, API_READ_SYNC_MAX } from '@hoko/db';

export interface TriggerGate {
  tryEnter(): (() => void) | null;
  readonly active: number;
  readonly limit: number;
}

export function createTriggerGate(limit: number): TriggerGate {
  let active = 0;
  return {
    tryEnter() {
      if (active >= limit) return null;
      active++;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        active--;
      };
    },
    get active() {
      return active;
    },
    limit,
  };
}

export function runIfAdmitted<T>(
  gate: TriggerGate,
  run: () => Promise<T>,
  onSkip: () => void,
): Promise<T> | undefined {
  const release = gate.tryEnter();
  if (!release) {
    onSkip();
    return undefined;
  }
  let task: Promise<T>;
  try {
    task = run();
  } catch (e) {
    release();
    return Promise.reject(e);
  }
  return task.finally(release);
}

const readSyncGate = createTriggerGate(API_READ_SYNC_MAX);
const positionsLaneGate = createTriggerGate(API_POSITIONS_LANE_MAX);

const skipCounts = { option: 0, perp: 0, perpPositions: 0 };

export function triggeredSyncSkipCounts(): Readonly<{
  option: number;
  perp: number;
  perpPositions: number;
}> {
  return { ...skipCounts };
}

export interface ReadSyncThrottle {
  inflight: ReadonlyMap<string, unknown>;
  lastAttemptAt: ReadonlyMap<string, number>;
  minIntervalMs: number;
}

export function readTriggerWouldStart(
  accountId: string,
  throttle: ReadSyncThrottle,
  now: number = Date.now(),
): boolean {
  if (throttle.inflight.has(accountId)) return false;
  const attempted = throttle.lastAttemptAt.get(accountId);
  return !(attempted && now - attempted < throttle.minIntervalMs);
}

export function admitStaleReadSync<T>(
  kind: 'option' | 'perp',
  accountId: string,
  throttle: ReadSyncThrottle,
  run: () => Promise<T>,
): Promise<T> | undefined {
  if (!readTriggerWouldStart(accountId, throttle)) return undefined;
  return admitReadTriggeredSync(kind, run);
}

export function admitReadTriggeredSync<T>(
  kind: 'option' | 'perp',
  run: () => Promise<T>,
): Promise<T> | undefined {
  return runIfAdmitted(readSyncGate, run, () => {
    skipCounts[kind]++;
  });
}

export function admitPositionsFastLane<T>(
  run: () => Promise<T>,
): Promise<T> | undefined {
  return runIfAdmitted(positionsLaneGate, run, () => {
    skipCounts.perpPositions++;
  });
}

export function triggerGateUsage(): Readonly<{
  readSync: number;
  positionsLane: number;
}> {
  return {
    readSync: readSyncGate.active,
    positionsLane: positionsLaneGate.active,
  };
}
