const reported = new WeakSet<object>();

let suppressDepth = 0;

export function markErrorReported(error: unknown): void {
  if (typeof error === 'object' && error !== null) reported.add(error);
}

export function isErrorReported(error: unknown): boolean {
  let cur: unknown = error;
  for (let i = 0; i < 8; i++) {
    if (typeof cur !== 'object' || cur === null) return false;
    if (reported.has(cur)) return true;
    cur = (cur as { cause?: unknown }).cause;
  }
  return false;
}

export function isReportingSuppressed(): boolean {
  return suppressDepth > 0;
}

export function withoutReporting<T>(fn: () => T): T {
  suppressDepth += 1;
  try {
    return fn();
  } finally {
    suppressDepth -= 1;
  }
}

export function warnLocal(...args: unknown[]): void {
  withoutReporting(() => console.warn(...args));
}

export function warnUnlessReported(err: unknown, ...args: unknown[]): void {
  if (isErrorReported(err)) warnLocal(...args);
  else console.warn(...args);
}
