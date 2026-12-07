import {
  DISPLAY_TIME_ZONES,
  type DisplayNamedTimeZone,
  type DisplayTimeZone,
} from '@hoko/schemas';
import { t } from '@/i18n';
import {
  browserTimeZone,
  EXCHANGE_TIME_ZONE,
  zoneOffsetMin,
} from './display-time';
import { tzLabelOf } from './local-datetime';

export interface TimeZoneOption {
  value: DisplayTimeZone;
  label: string;
  keywords: string;
  offset: number;
}

const CITY_NAMES: Partial<Record<DisplayNamedTimeZone, string>> = {
  'America/El_Salvador': 'San Salvador',
  'America/Argentina/Buenos_Aires': 'Buenos Aires',
  'Asia/Ashkhabad': 'Ashgabat',
  'Pacific/Auckland': 'New Zealand',
  'Pacific/Chatham': 'Chatham Islands',
  'Pacific/Fakaofo': 'Tokelau',
  'Pacific/Norfolk': 'Norfolk Island',
  'US/Mountain': 'Denver',
};

export function cityOf(zone: DisplayNamedTimeZone): string {
  return (
    CITY_NAMES[zone] ?? (zone.split('/').pop() ?? zone).replaceAll('_', ' ')
  );
}

function offsetTag(offset: number): string {
  return offset === 0 ? '(UTC)' : `(${tzLabelOf(offset)})`;
}

export function timeZoneOptions(now: number = Date.now()): TimeZoneOption[] {
  const browser = zoneOffsetMin(now, browserTimeZone());
  const exchange = zoneOffsetMin(now, EXCHANGE_TIME_ZONE);
  const fixed: TimeZoneOption[] = [
    {
      value: 'browser',
      label: `${t('shell-time-zone-browser')} ${offsetTag(browser)}`,
      keywords: `browser local ${browserTimeZone()}`,
      offset: browser,
    },
    {
      value: 'exchange',
      label: `${t('shell-time-zone-exchange')} ${offsetTag(exchange)}`,
      keywords: 'exchange okx bitget',
      offset: exchange,
    },
    { value: 'UTC', label: 'UTC', keywords: 'utc gmt', offset: 0 },
  ];
  const named = DISPLAY_TIME_ZONES.map((zone) => {
    const offset = zoneOffsetMin(now, zone);
    const city = cityOf(zone);
    return {
      value: zone,
      label: `${offsetTag(offset)} ${city}`,
      keywords: zone,
      offset,
      city,
    };
  })
    .sort((a, b) => a.offset - b.offset || a.city.localeCompare(b.city))
    .map(({ city: _city, ...o }) => o);
  return [...fixed, ...named];
}

export function timeZoneChoiceLabel(
  tz: DisplayTimeZone,
  now: number = Date.now(),
): string {
  return timeZoneOptions(now).find((o) => o.value === tz)?.label ?? String(tz);
}
