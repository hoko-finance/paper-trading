import { readFileSync } from 'node:fs';
import { judgeEngineHealth } from '../src/lib/health-judge';

const path = process.argv[2] ?? process.env.ENGINE_HEALTH_FILE;
if (!path) {
  console.error('health-check: no path (argument or ENGINE_HEALTH_FILE)');
  process.exit(1);
}
let raw: string | undefined;
try {
  raw = readFileSync(path, 'utf8');
} catch {
  raw = undefined;
}
const health = judgeEngineHealth(raw, Date.now());
if (!health.ok) {
  console.error(`engine unhealthy: ${health.reason}`);
  process.exit(1);
}
