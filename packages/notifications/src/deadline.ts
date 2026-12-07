export const SEND_TIMEOUT_MS = 10_000;

export class SendTimeoutError extends Error {
  readonly label: string;
  readonly ms: number;
  constructor(label: string, ms: number) {
    super(`${label}_timeout_${ms}ms`);
    this.name = 'SendTimeoutError';
    this.label = label;
    this.ms = ms;
  }
}

export function isSendTimeout(error: unknown): error is SendTimeoutError {
  return error instanceof SendTimeoutError;
}

export async function withSendDeadline<T>(
  task: Promise<T>,
  label: string,
  ms: number = SEND_TIMEOUT_MS,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      task,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new SendTimeoutError(label, ms)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
