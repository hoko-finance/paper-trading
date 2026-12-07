import { afterAll, describe, expect, test } from 'bun:test';
import type { TelegramInbound } from '@hoko/notifications';
import { redis } from '../apps/api/src/lib/redis';
import {
  startTelegramBot,
  stopTelegramBot,
  telegramLeaderDeps,
} from '../apps/api/src/lib/telegram-link';
import { infraUp } from './infra';

const LOCK_KEY = 'lock:telegram-poll:leader';

const REDIS_UP = await infraUp({
  tag: 'telegram-leader',
  probe: () => redis.ping(),
  what: 'Redis',
  group: 'Telegram 主位接管测试',
});

const LOCK_FREE = REDIS_UP && (await redis.exists(LOCK_KEY)) === 0;

async function waitFor(cond: () => boolean, ms = 3_000): Promise<void> {
  const until = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > until) throw new Error('waitFor timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

afterAll(async () => {
  if (REDIS_UP) await stopTelegramBot();
});

describe.skipIf(!LOCK_FREE)('Telegram polling leader', () => {
  test('becomes leader at startup, yields after the lock key is cleared, and can take over again later', async () => {
    let starts = 0;
    let stops = 0;
    Object.assign(telegramLeaderDeps, {
      configured: () => true,
      inboundMode: () => 'polling' as const,
      startInbound: async () => {
        starts += 1;
        return {
          mode: 'polling',
          handleWebhook: async () => new Response(null),
          stop: async () => {
            stops += 1;
          },
        } satisfies TelegramInbound;
      },
      lockTtlMs: 2_000,
      renewMs: 100,
      retryMs: 200,
    });

    await startTelegramBot();
    expect(starts).toBe(1);
    expect(await redis.exists(LOCK_KEY)).toBe(1);

    await redis.del(LOCK_KEY);
    await waitFor(() => stops === 1);

    await waitFor(() => starts === 2);
    expect(await redis.exists(LOCK_KEY)).toBe(1);

    await stopTelegramBot();
    expect(stops).toBe(2);
    expect(await redis.exists(LOCK_KEY)).toBe(0);
  });
});
