import type { EditionSchedulersSeam } from './cloud-seam-types';
import { type DailyTasksHandle, startDailyTasks } from './lib/daily-tasks';
import { SELF_HOSTED_DAILY_TASKS } from './lib/self-hosted-tasks';

let handle: DailyTasksHandle | null = null;

export const startEditionSchedulers: EditionSchedulersSeam['startEditionSchedulers'] =
  () => {
    if (handle) return;
    handle = startDailyTasks(SELF_HOSTED_DAILY_TASKS);
  };

export const stopEditionSchedulers: EditionSchedulersSeam['stopEditionSchedulers'] =
  async () => {
    const h = handle;
    handle = null;
    await h?.stop();
  };
