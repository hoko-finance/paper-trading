import { flushQuietDigests } from '@hoko/notifications';
import { db } from './db';
import { withLock } from './lock';

const PASS_INTERVAL_MS = 60_000;

const SCHEDULER_LOCK_KEY = 'lock:quiet-digest:scheduler';
const SCHEDULER_LOCK_TTL_MS = PASS_INTERVAL_MS * 2;

let timer: ReturnType<typeof setInterval> | null = null;
let passRunning = false;

export function startQuietDigestScheduler(): void {
  timer = setInterval(() => {
    if (passRunning) return;
    passRunning = true;
    void withLock(SCHEDULER_LOCK_KEY, SCHEDULER_LOCK_TTL_MS, async () => {
      const sent = await flushQuietDigests(db, Date.now());
      if (sent > 0) console.log(`[quiet-digest] sent=${sent}`);
    })
      .catch((e) => {
        console.warn(
          `[quiet-digest] pass failed: ${e instanceof Error ? e.message : e}`,
        );
      })
      .finally(() => {
        passRunning = false;
      });
  }, PASS_INTERVAL_MS);
  timer.unref?.();
  console.log(
    `[quiet-digest] scheduler started interval=${PASS_INTERVAL_MS}ms`,
  );
}

export function stopQuietDigestScheduler(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
