import { afterAll, describe, expect, test } from 'bun:test';
import type { Db } from '@hoko/db';
import {
  accountLine,
  bodyLines,
  emitNotification,
  escapeLikePrefix,
  normalizeBotUserName,
  nt,
  optionThreadKey,
  orderThreadKey,
  pushTagOf,
  renderMessage,
  resetNotificationConfig,
  telegramLinkable,
  threadHashtag,
} from '@hoko/notifications';
import {
  isQuietHourAt,
  type NotificationPreferences,
  notificationPreferences,
  sanitizeNotificationPath,
  shouldDeliver,
} from '@hoko/schemas';
import { legThreadKey } from '../apps/engine/src/lib/notify-events';
import { liquidationBucket } from '../apps/engine/src/liq-alerts/monitor';

const CST = -480;
const UTC = 0;

function utc(hour: number, minute = 0): number {
  return Date.UTC(2026, 7, 27, hour, minute);
}

describe('quiet hours are judged in the time zone of the user', () => {
  test('UTC 15:00 = 23:00 UTC+8, quiet hours for a UTC+8 user', () => {
    expect(isQuietHourAt(utc(15), CST)).toBe(true);
    expect(isQuietHourAt(utc(15), UTC)).toBe(false);
  });

  test('UTC 06:00 = 14:00 UTC+8, not quiet hours for a UTC+8 user', () => {
    expect(isQuietHourAt(utc(6), CST)).toBe(false);
    expect(isQuietHourAt(utc(6), UTC)).toBe(true);
  });

  test('a range crossing midnight uses "or": 23:00 and 07:59 are inside, 08:00 and 22:59 are outside', () => {
    expect(isQuietHourAt(utc(23), UTC)).toBe(true);
    expect(isQuietHourAt(utc(7, 59), UTC)).toBe(true);
    expect(isQuietHourAt(utc(8), UTC)).toBe(false);
    expect(isQuietHourAt(utc(22, 59), UTC)).toBe(false);
  });
});

describe('shouldDeliver', () => {
  const quiet: NotificationPreferences = {
    categories: {},
    quietHours: true,
    tzOffsetMinutes: CST,
  };

  test('quiet hours swallow normal categories', () => {
    expect(shouldDeliver('fill', quiet, utc(15))).toBe(false);
    expect(shouldDeliver('tpsl', quiet, utc(15))).toBe(false);
  });

  test('liquidation alerts ignore quiet hours', () => {
    expect(shouldDeliver('liq', quiet, utc(15))).toBe(true);
  });

  test('a single urgent event bypasses quiet hours (#416: a broken Key = platform-managed stop-loss will not trigger)', () => {
    expect(shouldDeliver('account', quiet, utc(15))).toBe(false);
    expect(
      shouldDeliver('account', quiet, utc(15), { bypassQuietHours: true }),
    ).toBe(true);
  });

  test('even urgent events do not override a category toggle the user turned off — that is an explicit user choice', () => {
    expect(
      shouldDeliver(
        'account',
        { ...quiet, categories: { account: false } },
        utc(12),
        { bypassQuietHours: true },
      ),
    ).toBe(false);
  });

  test('with quiet hours off, normal categories deliver as usual', () => {
    expect(
      shouldDeliver('fill', { ...quiet, quietHours: false }, utc(15)),
    ).toBe(true);
  });

  test('a category toggle turned off means no delivery, taking precedence over the quiet-hours exemption', () => {
    const off: NotificationPreferences = {
      categories: { liq: false },
      quietHours: false,
      tzOffsetMinutes: CST,
    };
    expect(shouldDeliver('liq', off, utc(12))).toBe(false);
  });

  test('a key missing from preferences is treated as on (a new category must not silently mute existing subscriptions)', () => {
    const partial: NotificationPreferences = {
      categories: { fill: true },
      quietHours: false,
    };
    expect(shouldDeliver('expiry', partial, utc(12))).toBe(true);
  });

  test('no preference snapshot at all is treated as all on', () => {
    expect(shouldDeliver('fill', null, utc(12))).toBe(true);
    expect(shouldDeliver('fill', undefined, utc(12))).toBe(true);
  });

  test('market / commission go only to the in-app list and are never sent externally', () => {
    const allOn: NotificationPreferences = {
      categories: { market: true, commission: true },
      quietHours: false,
      tzOffsetMinutes: UTC,
    };
    expect(shouldDeliver('market', allOn, utc(12))).toBe(false);
    expect(shouldDeliver('commission', allOn, utc(12))).toBe(false);
  });

  test('without tzOffsetMinutes never mute; never default to judging in UTC', () => {
    const noTz: NotificationPreferences = { categories: {}, quietHours: true };
    expect(shouldDeliver('fill', noTz, utc(2))).toBe(true);
    expect(shouldDeliver('fill', noTz, utc(12))).toBe(true);
    expect(shouldDeliver('fill', null, utc(2))).toBe(true);
  });

  test('once a time zone is reported, quiet hours follow the local schedule of the user', () => {
    const cst: NotificationPreferences = {
      categories: {},
      quietHours: true,
      tzOffsetMinutes: CST,
    };
    expect(shouldDeliver('fill', cst, Date.UTC(2026, 7, 26, 18))).toBe(false);
    expect(shouldDeliver('fill', cst, Date.UTC(2026, 7, 27, 1))).toBe(true);
  });
});

describe('quiet hours follow the named display time zone (#1876)', () => {
  const winter = (h: number) => Date.UTC(2026, 11, 1, h);
  const summer = (h: number) => Date.UTC(2026, 6, 1, h);
  const ny: NotificationPreferences = {
    categories: {},
    quietHours: true,
    timeZone: 'America/New_York',
  };

  test('the window moves with DST: 03:30 UTC is 22:30 (summer, open) vs. 23:30 (winter, quiet)', () => {
    expect(shouldDeliver('fill', ny, Date.UTC(2026, 6, 1, 2, 30))).toBe(true);
    expect(shouldDeliver('fill', ny, Date.UTC(2026, 11, 1, 4, 30))).toBe(false);
    expect(shouldDeliver('fill', ny, summer(12) + 30 * 60_000)).toBe(true);
    expect(shouldDeliver('fill', ny, winter(12) + 30 * 60_000)).toBe(false);
  });

  test('the name wins over a stale offset snapshot', () => {
    const both = { ...ny, tzOffsetMinutes: CST };
    expect(shouldDeliver('fill', both, winter(15))).toBe(true);
  });

  test('old preferences without a name keep using the offset', () => {
    const old = { categories: {}, quietHours: true, tzOffsetMinutes: CST };
    expect(shouldDeliver('fill', old, utc(15))).toBe(false);
    expect(shouldDeliver('fill', old, utc(3))).toBe(true);
  });

  test('liquidation alerts and urgent events still pass', () => {
    expect(shouldDeliver('liq', ny, winter(5))).toBe(true);
    expect(
      shouldDeliver('account', ny, winter(5), { bypassQuietHours: true }),
    ).toBe(true);
  });

  test('the server drops zone names its Intl does not know, keeping the rest', () => {
    expect(notificationPreferences.parse({ timeZone: 'UTC' }).timeZone).toBe(
      'UTC',
    );
    expect(
      notificationPreferences.parse({ timeZone: 'America/New_York' }).timeZone,
    ).toBe('America/New_York');
    const unknown = notificationPreferences.safeParse({
      categories: { fill: false },
      tzOffsetMinutes: -480,
      timeZone: 'Mars/Olympus',
    });
    expect(unknown.success).toBe(true);
    expect(unknown.data?.timeZone).toBeUndefined();
    expect(unknown.data?.tzOffsetMinutes).toBe(-480);
    expect(unknown.data?.categories).toEqual({ fill: false });
    expect(JSON.parse(JSON.stringify(unknown.data))).not.toHaveProperty(
      'timeZone',
    );
    expect(
      notificationPreferences.parse({ timeZone: 42 } as never).timeZone,
    ).toBeUndefined();
    expect(
      notificationPreferences.parse({ timeZone: 'x'.repeat(65) }).timeZone,
    ).toBeUndefined();
  });
});

describe('sanitizeNotificationPath', () => {
  test('accepts same-origin relative paths', () => {
    expect(sanitizeNotificationPath('/perps')).toBe('/perps');
    expect(sanitizeNotificationPath('/options?tab=positions')).toBe(
      '/options?tab=positions',
    );
  });

  test('rejects absolute and protocol-relative URLs', () => {
    expect(sanitizeNotificationPath('https://evil.com')).toBeUndefined();
    expect(sanitizeNotificationPath('//evil.com')).toBeUndefined();
    expect(sanitizeNotificationPath('javascript:alert(1)')).toBeUndefined();
  });

  test('rejects backslashes (some browsers parse /\\evil.com as cross-site)', () => {
    expect(sanitizeNotificationPath('/\\evil.com')).toBeUndefined();
  });

  test('rejects all non-strings, no fallback', () => {
    expect(sanitizeNotificationPath(undefined)).toBeUndefined();
    expect(sanitizeNotificationPath(42)).toBeUndefined();
  });
});

describe('liquidation alert tiers', () => {
  const px = (markPrice: number) => ({
    side: 'long' as const,
    entryPrice: 100,
    liquidationPrice: 50,
    markPrice,
  });

  test('takes the strictest tier hit', () => {
    expect(liquidationBucket(px(80))).toBeUndefined();
    expect(liquidationBucket(px(75))).toBe(50);
    expect(liquidationBucket(px(65))).toBe(70);
    expect(liquidationBucket(px(56))).toBe(85);
  });

  test('hits when exactly equal to the tier value (inclusive)', () => {
    expect(liquidationBucket(px(75.1))).toBeUndefined();
    expect(liquidationBucket(px(75))).toBe(50);
  });

  test('just opened (price unmoved) does not alert, even at only 4% from liquidation', () => {
    expect(
      liquidationBucket({
        side: 'long',
        entryPrice: 100,
        liquidationPrice: 96,
        markPrice: 100,
      }),
    ).toBeUndefined();
  });
});

describe('Telegram bot username normalization', () => {
  test('accepts the @ prefix and t.me link forms', () => {
    expect(normalizeBotUserName('HokoTerminalBot')).toBe('HokoTerminalBot');
    expect(normalizeBotUserName('@HokoTerminalBot')).toBe('HokoTerminalBot');
    expect(normalizeBotUserName('https://t.me/HokoTerminalBot')).toBe(
      'HokoTerminalBot',
    );
  });

  test('display names (with spaces) are always treated as not filled in', () => {
    expect(normalizeBotUserName('Hoko Terminal')).toBeNull();
    expect(normalizeBotUserName('  Hoko  Terminal ')).toBeNull();
    expect(normalizeBotUserName('')).toBeNull();
    expect(normalizeBotUserName('   ')).toBeNull();
  });
});

describe('account line in the notification body', () => {
  test('exchange name uppercased, followed by the masked Key', () => {
    expect(
      accountLine(
        {
          exchange: 'bitget',
          apiKeyMasked: 'bg_1a*****',
          simulated: false,
        },
        'zh',
      ),
    ).toBe('BITGET · bg_1a*****');
  });

  test('demo must be labeled — when the user runs live and demo at once, it is the only way to tell them apart', () => {
    expect(
      accountLine(
        {
          exchange: 'okx',
          apiKeyMasked: 'cabec*****',
          simulated: true,
        },
        'zh',
      ),
    ).toBe('OKX · cabec*****（模拟盘）');
  });

  test('the demo label for English accounts follows the language', () => {
    expect(
      accountLine(
        { exchange: 'okx', apiKeyMasked: 'cabec*****', simulated: true },
        'en',
      ),
    ).toBe('OKX · cabec***** (demo)');
  });

  test('without a masked Key only the exchange name is shown, with no empty separator left behind', () => {
    expect(accountLine({ exchange: 'deribit', simulated: false }, 'zh')).toBe(
      'DERIBIT',
    );
    expect(
      accountLine(
        { exchange: 'deribit', apiKeyMasked: null, simulated: true },
        'zh',
      ),
    ).toBe('DERIBIT（模拟盘）');
  });

  test('bodyLines drops empty fragments', () => {
    expect(bodyLines('永续卖出 0.1266 @ 79600.2', 'BITGET · bg_1a*****')).toBe(
      '永续卖出 0.1266 @ 79600.2\nBITGET · bg_1a*****',
    );
    expect(bodyLines('只有一行', undefined, null, '')).toBe('只有一行');
  });
});

describe('Telegram link usability check', () => {
  const original = process.env.PUBLIC_WEB_ORIGIN;
  const linkableWith = (origin: string) => {
    process.env.PUBLIC_WEB_ORIGIN = origin;
    resetNotificationConfig();
    return telegramLinkable();
  };
  afterAll(() => {
    if (original === undefined) delete process.env.PUBLIC_WEB_ORIGIN;
    else process.env.PUBLIC_WEB_ORIGIN = original;
    resetNotificationConfig();
  });

  test('public https/http domains can have links', () => {
    expect(linkableWith('https://app.hoko.finance')).toBe(true);
    expect(linkableWith('http://app.hoko.finance')).toBe(true);
  });

  test('loopback addresses of local development get no link', () => {
    expect(linkableWith('http://localhost:5173')).toBe(false);
    expect(linkableWith('http://127.0.0.1:5173')).toBe(false);
  });

  test('private network addresses get no link either (Telegram servers are on the public internet and cannot reach them)', () => {
    expect(linkableWith('http://192.168.1.5:5173')).toBe(false);
    expect(linkableWith('http://10.0.0.8:5173')).toBe(false);
    expect(linkableWith('http://172.16.3.9:5173')).toBe(false);
    expect(linkableWith('http://172.32.0.1')).toBe(true);
  });

  test('intranet short names without a TLD and non-http protocols never get links', () => {
    expect(linkableWith('http://intranet:5173')).toBe(false);
    expect(linkableWith('ftp://app.hoko.finance')).toBe(false);
    expect(linkableWith('不是个地址')).toBe(false);
  });
});

describe('notification suppression window', () => {
  function fakeDb(recent: boolean) {
    const inserted: { dedupeKey: string }[] = [];
    let cooldownQueries = 0;
    const db = {
      query: {
        notifications: {
          findFirst: async () => {
            cooldownQueries += 1;
            return recent ? { id: 'n1' } : undefined;
          },
        },
        pushSubscriptions: { findMany: async () => [] },
        telegramBindings: { findMany: async () => [] },
        users: { findFirst: async () => ({ lang: 'zh' }) },
      },
      insert: () => ({
        values: (v: { dedupeKey: string }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              inserted.push(v);
              return [{ id: 'x' }];
            },
          }),
        }),
      }),
    };
    return {
      db: db as unknown as Db,
      inserted,
      queries: () => cooldownQueries,
    };
  }

  const event = {
    userId: 'u1',
    category: 'tpsl' as const,
    render: () => ({ title: '⚠️ 止损执行失败 · BTC-30AUG26-60000-C' }),
    dedupeKey: 'tpsl:fail:c1:3:900',
    cooldown: { keyPrefix: 'tpsl:fail:c1:', windowMs: 30 * 60_000 },
  };

  test('same prefix sent within the window → nothing is sent, not even to the in-app list', async () => {
    const f = fakeDb(true);
    expect(await emitNotification(f.db, event)).toBe(false);
    expect(f.inserted).toHaveLength(0);
  });

  test('outside the window → persisted and sent externally as usual', async () => {
    const f = fakeDb(false);
    expect(await emitNotification(f.db, event)).toBe(true);
    expect(f.inserted.map((r) => r.dedupeKey)).toEqual(['tpsl:fail:c1:3:900']);
  });

  test('event sources without cooldown cost not a single extra query', async () => {
    const f = fakeDb(true);
    const { cooldown: _drop, ...plain } = event;
    expect(await emitNotification(f.db, plain)).toBe(true);
    expect(f.queries()).toBe(0);
  });
});

describe('prefix escaping for the suppression window', () => {
  test('both wildcards and the escape character itself are escaped', () => {
    expect(escapeLikePrefix('tpsl:fail:c1:')).toBe('tpsl:fail:c1:');
    expect(escapeLikePrefix('fill:BTC_USDT:')).toBe('fill:BTC\\_USDT:');
    expect(escapeLikePrefix('a%b')).toBe('a\\%b');
    expect(escapeLikePrefix('a\\b')).toBe('a\\\\b');
  });
});

describe('group tag', () => {
  test('the same thread_key always yields the same tag', () => {
    const key = 'order:7f3a9c21-4b5e-4d0a-9c31-8e2f6a1d0b77';
    expect(threadHashtag(key)).toBe(threadHashtag(key));
    expect(threadHashtag(key)).toMatch(/^#hoko_[0-9a-f]{8}$/);
  });

  test('different thread_keys yield different tags', () => {
    expect(
      threadHashtag('order:aaaaaaaa-0000-0000-0000-000000000000'),
    ).not.toBe(threadHashtag('order:bbbbbbbb-0000-0000-0000-000000000000'));
  });

  test('valid character set (Telegram hashtags accept only [A-Za-z0-9_])', () => {
    for (const k of [
      'order:7f3a9c21-4b5e-4d0a-9c31-8e2f6a1d0b77',
      'position:5542b751-67a6-47f3-83e7-bcf3515ba9ca:BTC-USDT-PERP',
    ]) {
      expect(threadHashtag(k).slice(1)).toMatch(/^[A-Za-z0-9_]+$/);
    }
  });

  test('order threads and position threads never share a tag', () => {
    expect(threadHashtag('order:x')).not.toBe(threadHashtag('position:x'));
  });
});

describe('group key dispatch', () => {
  const ACCT = '5542b751-67a6-47f3-83e7-bcf3515ba9ca';
  const OTHER_ACCT = '9f0798c9-dec0-4f88-b238-9131f6fa90fc';
  const OPT = 'BTC-15SEP26-77500-P';

  test('same account, same contract: buy, sell and expiry reminders share a key', () => {
    const key = optionThreadKey(ACCT, OPT);
    expect(optionThreadKey(ACCT, OPT)).toBe(key);
    expect(threadHashtag(optionThreadKey(ACCT, OPT))).toBe(threadHashtag(key));
  });

  test('the same contract across accounts is in different threads', () => {
    expect(optionThreadKey(ACCT, OPT)).not.toBe(
      optionThreadKey(OTHER_ACCT, OPT),
    );
  });

  test('option threads and order threads never share a tag', () => {
    expect(threadHashtag(optionThreadKey(ACCT, OPT))).not.toBe(
      threadHashtag(`order:${ACCT}`),
    );
  });

  test('perps still group by order, and do not group when ownership is unavailable', () => {
    expect(orderThreadKey('7f3a9c21-4b5e-4d0a-9c31-8e2f6a1d0b77')).toBe(
      'order:7f3a9c21-4b5e-4d0a-9c31-8e2f6a1d0b77',
    );
    expect(orderThreadKey(null)).toBeUndefined();
    expect(orderThreadKey(undefined)).toBeUndefined();
  });

  test('engine and api compute the same key', () => {
    expect(
      legThreadKey({
        marketType: 'option',
        exchangeAccountId: ACCT,
        symbol: OPT,
        groupId: 'aaaaaaaa-0000-0000-0000-000000000000',
      }),
    ).toBe(optionThreadKey(ACCT, OPT));
  });

  test('engine-side perp legs prefer groupId over sourceOrderId', () => {
    expect(
      legThreadKey({
        marketType: 'perp',
        groupId: 'aaaaaaaa-0000-0000-0000-000000000000',
        sourceOrderId: 'bbbbbbbb-0000-0000-0000-000000000000',
      }),
    ).toBe('order:aaaaaaaa-0000-0000-0000-000000000000');
  });

  test('option legs missing an account or contract are not grouped', () => {
    expect(legThreadKey({ marketType: 'option', symbol: OPT })).toBeUndefined();
    expect(
      legThreadKey({ marketType: 'option', exchangeAccountId: ACCT }),
    ).toBeUndefined();
  });
});

describe('Web Push tag', () => {
  const ACCT = '5542b751-67a6-47f3-83e7-bcf3515ba9ca';
  const OPT = 'BTC-15SEP26-77500-P';

  test('defaults to the dedupe key, not the group key', () => {
    const event = {
      dedupeKey: 'fill:o1:0.02',
      threadKey: optionThreadKey(ACCT, OPT),
    };
    expect(pushTagOf(event)).toBe('fill:o1:0.02');
    expect(pushTagOf(event)).not.toBe(event.threadKey);
  });

  test('buy and sell fills of the same contract have different tags', () => {
    const threadKey = optionThreadKey(ACCT, OPT);
    expect(pushTagOf({ dedupeKey: 'fill:buy-order:0.02', threadKey })).not.toBe(
      pushTagOf({ dedupeKey: 'fill:sell-order:0.02', threadKey }),
    );
  });

  test('an explicit tag takes precedence', () => {
    expect(pushTagOf({ tag: 'custom', dedupeKey: 'fill:o1:0.02' })).toBe(
      'custom',
    );
  });
});

describe('notification copy language', () => {
  function fakeDb(lang: string | null) {
    const inserted: { title: string; body: string | null }[] = [];
    const db = {
      query: {
        notifications: { findFirst: async () => undefined },
        pushSubscriptions: { findMany: async () => [] },
        telegramBindings: { findMany: async () => [] },
        users: { findFirst: async () => ({ lang }) },
      },
      insert: () => ({
        values: (v: { title: string; body: string | null }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              inserted.push(v);
              return [{ id: 'x' }];
            },
          }),
        }),
      }),
    };
    return { db: db as unknown as Db, inserted };
  }

  const event = (userId = 'u1') => ({
    userId,
    category: 'tpsl' as const,
    render: (lang: 'zh' | 'en') => ({
      title: nt(lang, 'cond-kind-failed-symbol', {
        kind: nt(lang, 'cond-stop-loss'),
        symbol: 'BTC-30AUG26-60000-C',
      }),
      body: nt(lang, 'cond-reason-reason', {
        reason: nt(lang, 'fail-insufficient-balance'),
      }),
    }),
    dedupeKey: `tpsl:fail:lang:${userId}`,
  });

  test('account language is English → English is persisted', async () => {
    const f = fakeDb('en');
    await emitNotification(f.db, event('u-en'));
    expect(f.inserted[0]?.title).toBe(
      '⚠️ Stop-loss failed · BTC-30AUG26-60000-C',
    );
    expect(f.inserted[0]?.body).toBe('Reason: Insufficient available margin.');
  });

  test('account language is Chinese → the original Chinese is persisted', async () => {
    const f = fakeDb('zh');
    await emitNotification(f.db, event('u-zh'));
    expect(f.inserted[0]?.title).toBe('⚠️ 止损执行失败 · BTC-30AUG26-60000-C');
    expect(f.inserted[0]?.body).toBe('原因：账户可用保证金不足。');
  });

  test('never set (null) → falls back to Chinese and still sends', async () => {
    const f = fakeDb(null);
    await expect(emitNotification(f.db, event('u-null'))).resolves.toBe(true);
    expect(f.inserted[0]?.title).toBe('⚠️ 止损执行失败 · BTC-30AUG26-60000-C');
  });

  test('an unrecognized dirty value in the column → falls back too, never blocking the notification', async () => {
    const f = fakeDb('klingon');
    await expect(emitNotification(f.db, event('u-bad'))).resolves.toBe(true);
    expect(f.inserted[0]?.title).toBe('⚠️ 止损执行失败 · BTC-30AUG26-60000-C');
  });

  test('the "Demo" label on the account line also follows the language', () => {
    const account = {
      exchange: 'okx',
      apiKeyMasked: 'abcde*****',
      simulated: true,
    };
    expect(accountLine(account, 'zh')).toBe('OKX · abcde*****（模拟盘）');
    expect(accountLine(account, 'en')).toBe('OKX · abcde***** (demo)');
  });
});

describe('Telegram message language', () => {
  const previousOrigin = process.env.PUBLIC_WEB_ORIGIN;
  afterAll(() => {
    if (previousOrigin === undefined) delete process.env.PUBLIC_WEB_ORIGIN;
    else process.env.PUBLIC_WEB_ORIGIN = previousOrigin;
    resetNotificationConfig();
  });

  const message = (lang: 'zh' | 'en') => ({
    title: lang === 'en' ? 'Stop-loss failed' : '止损执行失败',
    body: lang === 'en' ? 'Insufficient margin' : '保证金不足',
    url: '/perps',
    lang,
    threadKey: 'order:x1',
  });
  const markdownOf = (m: Parameters<typeof renderMessage>[0]) => {
    process.env.PUBLIC_WEB_ORIGIN = 'https://app.hoko.finance';
    resetNotificationConfig();
    return JSON.stringify(renderMessage(m));
  };

  test('English: no Chinese characters anywhere in the message (including the "View in Hoko" line)', () => {
    expect(markdownOf(message('en'))).not.toMatch(/[\u4e00-\u9fff]/);
    expect(markdownOf(message('en'))).toContain('View in Hoko');
  });

  test('Chinese: still the original Chinese', () => {
    expect(markdownOf(message('zh'))).toContain('在 Hoko 中查看');
  });

  test('without lang falls back to Chinese rather than rendering blanks or keys', () => {
    const { lang: _drop, ...noLang } = message('zh');
    expect(markdownOf(noLang)).toContain('在 Hoko 中查看');
  });
});

describe('per-event delivery channels (#2025)', () => {
  function fakeDb() {
    const reads = { push: 0, telegram: 0 };
    const db = {
      query: {
        notifications: { findFirst: async () => undefined },
        pushSubscriptions: {
          findMany: async () => {
            reads.push += 1;
            return [];
          },
        },
        telegramBindings: {
          findMany: async () => {
            reads.telegram += 1;
            return [];
          },
        },
        users: { findFirst: async () => ({ lang: 'zh' }) },
      },
      insert: () => ({
        values: () => ({
          onConflictDoNothing: () => ({
            returning: async () => [{ id: 'x' }],
          }),
        }),
      }),
    };
    return { db: db as unknown as Db, reads };
  }
  const event = {
    userId: 'u1',
    category: 'price' as const,
    render: () => ({ title: 'BTC 价格提醒' }),
    dedupeKey: 'price:a1:1',
  };

  test('absent = every channel', async () => {
    const f = fakeDb();
    await emitNotification(f.db, event);
    expect(f.reads).toEqual({ push: 1, telegram: 1 });
  });

  test('telegram off → its bindings are never read (no send, no hold)', async () => {
    const f = fakeDb();
    await emitNotification(f.db, {
      ...event,
      channels: { push: true, telegram: false },
    });
    expect(f.reads).toEqual({ push: 1, telegram: 0 });
  });

  test('push off → its subscriptions are never read', async () => {
    const f = fakeDb();
    await emitNotification(f.db, {
      ...event,
      channels: { push: false, telegram: true },
    });
    expect(f.reads).toEqual({ push: 0, telegram: 1 });
  });

  test('price is pushable and quiet hours hold it (user decision: not exempt)', () => {
    const prefs: NotificationPreferences = {
      categories: {},
      quietHours: true,
      tzOffsetMinutes: CST,
    };
    expect(shouldDeliver('price', prefs, utc(6))).toBe(true);
    expect(shouldDeliver('price', prefs, utc(16))).toBe(false);
    expect(
      shouldDeliver('price', prefs, utc(16), { bypassQuietHours: true }),
    ).toBe(true);
  });
});
