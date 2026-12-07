import { afterEach, describe, expect, test } from 'bun:test';
import { forgetSecrets, scrubSecrets } from '@hoko/telemetry';
import { notificationConfig, resetNotificationConfig } from './config';

describe('notificationConfig registers platform secrets (#683)', () => {
  const snapshot = { ...process.env };
  afterEach(() => {
    process.env = { ...snapshot };
    resetNotificationConfig();
    forgetSecrets();
  });

  test('after reading, all three secrets are scrubbed from any outbound text', () => {
    process.env.TELEGRAM_BOT_TOKEN = '123456789:FAKE-bot-token-683';
    process.env.TELEGRAM_WEBHOOK_SECRET_TOKEN = 'fake-webhook-secret-683';
    process.env.VITE_VAPID_PUBLIC_KEY = 'fake-vapid-public-683';
    process.env.VAPID_PRIVATE_KEY = 'fake-vapid-private-683';
    resetNotificationConfig();
    forgetSecrets();
    notificationConfig();
    expect(
      scrubSecrets(
        'fetch failed path=https://api.telegram.org/bot123456789:FAKE-bot-token-683/sendMessage',
      ),
    ).toBe('fetch failed path=https://api.telegram.org/bot***/sendMessage');
    expect(
      scrubSecrets('s=fake-webhook-secret-683 k=fake-vapid-private-683'),
    ).toBe('s=*** k=***');
    expect(scrubSecrets('pub=fake-vapid-public-683')).toBe(
      'pub=fake-vapid-public-683',
    );
  });
});
