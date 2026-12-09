import { renameSync, rmSync, writeFileSync } from 'node:fs';
import type { EngineHealthRecord } from './health-judge';
import { taskProgressAt } from './metrics';

export function startHealthFile(
  path: string,
  intervalMs = 10_000,
  clock: () => number = Date.now,
): () => void {
  const write = () => {
    const rec: EngineHealthRecord = {
      pid: process.pid,
      writtenAt: clock(),
      progressAt: taskProgressAt(),
    };
    const tmp = `${path}.${process.pid}.tmp`;
    try {
      writeFileSync(tmp, JSON.stringify(rec));
      renameSync(tmp, path);
    } catch (e) {
      console.warn('[engine] health file write failed:', e);
    }
  };
  write();
  const timer = setInterval(write, intervalMs);
  timer.unref?.();
  return () => {
    clearInterval(timer);
    rmSync(path, { force: true });
  };
}
