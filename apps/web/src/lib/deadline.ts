export const TIMED_OUT = Symbol('timed-out');

export function withTimeout<T>(
  task: Promise<T>,
  ms: number,
): Promise<T | typeof TIMED_OUT> {
  return Promise.race([
    task,
    new Promise<typeof TIMED_OUT>((resolve) =>
      setTimeout(() => resolve(TIMED_OUT), ms),
    ),
  ]);
}

export function errDetail(e: unknown): string {
  const text = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
  return text.length > 120 ? `${text.slice(0, 120)}…` : text;
}
