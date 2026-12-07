import { describe, expect, test } from 'bun:test';
import type { ConditionalOrderView } from '@hoko/schemas';
import { conditionalFailReason } from '../apps/web/src/lib/conditional-rows';

describe('soft-retry reasons have a text in both tables (#1571)', () => {
  test('engine notifications and web rows', async () => {
    const { SOFT_RETRY_REASONS } = await import(
      '../apps/engine/src/conditional-orders/monitor'
    );
    const { failReasonHasText } = await import(
      '../apps/engine/src/lib/notify-events'
    );
    const missing = [...SOFT_RETRY_REASONS].flatMap((code) => {
      const row = conditionalFailReason({
        status: 'failed',
        error: code,
      } as ConditionalOrderView);
      return [
        ...(failReasonHasText(code) ? [] : [`engine:${code}`]),
        ...(row ? [] : [`web:${code}`]),
      ];
    });
    expect(missing).toEqual([]);
    expect(SOFT_RETRY_REASONS.has('close_lock_lost')).toBe(true);
  });
});
