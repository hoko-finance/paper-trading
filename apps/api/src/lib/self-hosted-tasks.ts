import {
  ADHOC_TEMPLATE_REAP_TIME_BUDGET_MS,
  reapOrphanAdhocTemplates,
} from './adhoc-template-reaper';
import type { DailyTask } from './daily-tasks';
import { db } from './db';
import { withLock } from './lock';
import { clearPushSubscriptionUserAgents } from './notifications';

const LOCK_TTL_MS = 10 * 60_000;

async function locked(
  name: string,
  fn: () => Promise<string>,
): Promise<string | undefined> {
  const r = await withLock(`lock:daily-task:${name}`, LOCK_TTL_MS, fn);
  return r.acquired ? r.value : '另一个实例正在跑，跳过';
}

export const PUSH_UA_CLEAR_TASK: DailyTask = {
  name: 'push-subscription-ua-clear',
  hourUtc: 3,
  minuteUtc: 0,
  run: () =>
    locked('push-subscription-ua-clear', async () => {
      const n = await clearPushSubscriptionUserAgents();
      return `cleared=${n}`;
    }),
};

export const ADHOC_TEMPLATE_REAP_TASK: DailyTask = {
  name: 'adhoc-template-reap',
  hourUtc: 4,
  minuteUtc: 0,
  run: () =>
    locked('adhoc-template-reap', async () => {
      const r = await reapOrphanAdhocTemplates(db);
      if (r.more) {
        console.warn(
          `[daily-task] adhoc-template-reap: backlog remains after ${ADHOC_TEMPLATE_REAP_TIME_BUDGET_MS}ms budget (reaped=${r.reaped})`,
        );
      }
      return `reaped=${r.reaped} more=${r.more}`;
    }),
};

export const SELF_HOSTED_DAILY_TASKS: readonly DailyTask[] = [
  PUSH_UA_CLEAR_TASK,
  ADHOC_TEMPLATE_REAP_TASK,
];
