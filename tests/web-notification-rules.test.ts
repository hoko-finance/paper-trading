import { expect, test } from 'bun:test';
import {
  isQuietHour,
  isSuppressedNow,
  parseNotificationPayload,
  QUIET_HOURS,
  safeNotificationUrl,
} from '../apps/web/src/lib/notification-payload';

function at(hour: number): Date {
  return new Date(2026, 7, 26, hour, 30, 0);
}

test('quiet hours across midnight: anything between 23:00 and 08:00 the next day counts', () => {
  expect(QUIET_HOURS).toEqual({ startHour: 23, endHour: 8 });
  for (const hour of [23, 0, 3, 7]) {
    expect(isQuietHour(at(hour))).toBe(true);
  }
  for (const hour of [8, 12, 18, 22]) {
    expect(isQuietHour(at(hour))).toBe(false);
  }
});

test('liquidation alerts are exempt from quiet hours; other categories are muted as usual', () => {
  expect(isSuppressedNow('liq', at(3))).toBe(false);
  expect(isSuppressedNow('fill', at(3))).toBe(true);
  expect(isSuppressedNow('tpsl', at(3))).toBe(true);
  expect(isSuppressedNow(undefined, at(3))).toBe(true);
});

test('outside quiet hours everything passes, including liquidation alerts', () => {
  expect(isSuppressedNow('liq', at(14))).toBe(false);
  expect(isSuppressedNow('fill', at(14))).toBe(false);
});

test('push payload parsing: missing title or non-object is always invalid, left to the caller fallback', () => {
  expect(parseNotificationPayload(null)).toBeNull();
  expect(parseNotificationPayload('成交了')).toBeNull();
  expect(parseNotificationPayload({ body: '只有正文' })).toBeNull();
  expect(parseNotificationPayload({ title: '   ' })).toBeNull();
});

test('push payload parsing: known fields are kept, unknown categories are dropped rather than passed through', () => {
  const parsed = parseNotificationPayload({
    title: '  止盈已触发  ',
    body: '+$38.60',
    category: 'tpsl',
    url: '/perps',
    tag: 'tpsl:BTC',
    timestamp: 1_770_000_000_000,
    extra: '协议演进多出来的字段',
  });
  expect(parsed).toEqual({
    title: '止盈已触发',
    body: '+$38.60',
    category: 'tpsl',
    url: '/perps',
    tag: 'tpsl:BTC',
    timestamp: 1_770_000_000_000,
  });
  expect(parseNotificationPayload({ title: 'x', category: 'liq  ' })).toEqual({
    title: 'x',
  });
});

test('click navigation only accepts same-origin relative paths; otherwise falls back to the notification center', () => {
  const origin = 'https://app.hoko.finance';
  const fallback = `${origin}/notifications`;

  expect(safeNotificationUrl('/perps', origin)).toBe(`${origin}/perps`);
  expect(safeNotificationUrl('/options/pro?symbol=BTC', origin)).toBe(
    `${origin}/options/pro?symbol=BTC`,
  );

  expect(safeNotificationUrl('//evil.com/phish', origin)).toBe(fallback);
  expect(safeNotificationUrl('https://evil.com', origin)).toBe(fallback);
  expect(safeNotificationUrl('javascript:alert(1)', origin)).toBe(fallback);
  expect(safeNotificationUrl(undefined, origin)).toBe(fallback);
  expect(safeNotificationUrl(42, origin)).toBe(fallback);
});
