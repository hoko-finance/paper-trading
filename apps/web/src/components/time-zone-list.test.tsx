import { afterEach, describe, expect, test } from 'bun:test';
import { fireEvent, render, within } from '@testing-library/react';
import { t } from '@/i18n';
import { displayTimeZone, setDisplayTimeZone } from '@/lib/display-time';
import { fmtTime } from '@/lib/time-format';
import { timeZoneChoiceLabel, timeZoneOptions } from '@/lib/time-zone-options';
import { updateDisplayTimeZone } from '@/stores/display-prefs';
import { setupDom, typeInto } from '../test/dom';
import { TimeZoneList } from './time-zone-list';

setupDom();

afterEach(() => {
  updateDisplayTimeZone('browser');
  setDisplayTimeZone(undefined);
});

const WINTER = Date.parse('2026-12-01T06:32:05Z');
const SUMMER = Date.parse('2026-07-01T12:00:00Z');

describe('time zone options (#1873)', () => {
  test('browser / exchange / UTC on top, then named zones by offset', () => {
    const o = timeZoneOptions(WINTER);
    expect(o.slice(0, 3).map((x) => x.value)).toEqual([
      'browser',
      'exchange',
      'UTC',
    ]);
    const named = o.slice(3);
    for (let i = 1; i < named.length; i++) {
      expect(named[i - 1]!.offset).toBeLessThanOrEqual(named[i]!.offset);
    }
    expect(o[1]!.label).toBe(`${t('shell-time-zone-exchange')} (UTC+8)`);
  });

  test('labels read like TradingView and follow DST at the given instant', () => {
    const at = (now: number, v: string) =>
      timeZoneOptions(now).find((x) => x.value === v)?.label;
    expect(at(WINTER, 'America/New_York')).toBe('(UTC-5) New York');
    expect(at(SUMMER, 'America/New_York')).toBe('(UTC-4) New York');
    expect(at(WINTER, 'Asia/Kathmandu')).toBe('(UTC+5:45) Kathmandu');
    expect(at(WINTER, 'Europe/London')).toBe('(UTC) London');
    expect(at(WINTER, 'US/Mountain')).toBe('(UTC-7) Denver');
    expect(at(WINTER, 'Pacific/Chatham')).toBe('(UTC+13:45) Chatham Islands');
    expect(timeZoneChoiceLabel('UTC', WINTER)).toBe('UTC');
  });
});

describe('TimeZoneList (#1873)', () => {
  test('marks the current choice, and a pick changes every formatted time', () => {
    let picked = 0;
    const { container } = render(<TimeZoneList onPicked={() => picked++} />);
    const view = within(container);
    const current = container.querySelector('[data-current="true"]');
    expect(current?.textContent).toContain(t('shell-time-zone-browser'));

    const ny = view.getByText(/\) New York$/);
    fireEvent.click(ny);
    expect(picked).toBe(1);
    expect(displayTimeZone()).toBe('America/New_York');
    expect(fmtTime(WINTER)).toBe('2026-12-01 01:32');
  });

  test('the search box filters by city and by IANA id', () => {
    const { container } = render(<TimeZoneList />);
    const input = container.querySelector('input');
    if (!input) throw new Error('no search box');
    typeInto(input, 'kolkata');
    const rows = [...container.querySelectorAll('[cmdk-item]')].filter(
      (r) => r.getAttribute('aria-hidden') !== 'true',
    );
    expect(rows.map((r) => r.textContent)).toEqual(['(UTC+5:30) Kolkata']);
  });
});
