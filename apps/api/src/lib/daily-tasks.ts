export interface DailyTask {
  name: string;
  hourUtc: number;
  minuteUtc: number;
  run: () => Promise<string | undefined>;
}

export interface DailyTasksHandle {
  stop: () => Promise<void>;
}

export const DAILY_TASK_STARTUP_DELAY_MS = 60_000;

const DAY_MS = 24 * 60 * 60_000;

export function msUntilNextUtc(
  nowMs: number,
  hourUtc: number,
  minuteUtc: number,
): number {
  const d = new Date(nowMs);
  const target = Date.UTC(
    d.getUTCFullYear(),
    d.getUTCMonth(),
    d.getUTCDate(),
    hourUtc,
    minuteUtc,
  );
  const diff = target - nowMs;
  return diff > 0 ? diff : diff + DAY_MS;
}

export function startDailyTasks(
  tasks: readonly DailyTask[],
  opts: {
    startupDelayMs?: number;
    now?: () => number;
    setTimer?: (fn: () => void, ms: number) => unknown;
    clearTimer?: (t: unknown) => void;
  } = {},
): DailyTasksHandle {
  const startupDelayMs = opts.startupDelayMs ?? DAILY_TASK_STARTUP_DELAY_MS;
  const now = opts.now ?? Date.now;
  const setTimer =
    opts.setTimer ??
    ((fn: () => void, ms: number) => {
      const t = setTimeout(fn, ms);
      t.unref?.();
      return t;
    });
  const clearTimer =
    opts.clearTimer ??
    ((t: unknown) => clearTimeout(t as ReturnType<typeof setTimeout>));

  let stopped = false;
  const timers = new Map<string, unknown>();
  const inflight = new Map<string, Promise<void>>();

  const runOnce = (task: DailyTask): void => {
    if (inflight.has(task.name)) return;
    const p = task
      .run()
      .then((summary) => {
        if (summary) console.log(`[daily-task] ${task.name}: ${summary}`);
      })
      .catch((e) => {
        console.warn(
          `[daily-task] ${task.name} failed: ${e instanceof Error ? e.message : e}`,
        );
      })
      .finally(() => {
        inflight.delete(task.name);
      });
    inflight.set(task.name, p);
  };

  const schedule = (task: DailyTask, ms: number): void => {
    if (stopped) return;
    timers.set(
      task.name,
      setTimer(() => {
        if (stopped) return;
        runOnce(task);
        schedule(task, msUntilNextUtc(now(), task.hourUtc, task.minuteUtc));
      }, ms),
    );
  };

  for (const task of tasks) schedule(task, startupDelayMs);
  console.log(
    `[daily-task] started: ${tasks.map((t) => `${t.name}@${String(t.hourUtc).padStart(2, '0')}:${String(t.minuteUtc).padStart(2, '0')}Z`).join(', ')}`,
  );

  return {
    stop: async () => {
      stopped = true;
      for (const t of timers.values()) clearTimer(t);
      timers.clear();
      await Promise.allSettled([...inflight.values()]);
    },
  };
}
