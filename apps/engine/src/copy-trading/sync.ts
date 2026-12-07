import { DEFAULT_MAX_CONSECUTIVE_COPY_FAILURES } from '@hoko/schemas';

export class CopyTradingSync {
  async start(): Promise<void> {
    void DEFAULT_MAX_CONSECUTIVE_COPY_FAILURES;
  }

  async stop(): Promise<void> {}
}
