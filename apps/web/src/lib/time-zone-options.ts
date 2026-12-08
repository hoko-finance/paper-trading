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

export interface TimeZoneOption<V extends string = DisplayTimeZone> {
  value: V;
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

function namedOption<V extends string>(
  zone: V,
  city: string,
  now: number,
): TimeZoneOption<V> & { city: string } {
  const offset = zoneOffsetMin(now, zone);
  return {
    value: zone,
    label: `${offsetTag(offset)} ${city}`,
    keywords: zone,
    offset,
    city,
  };
}

function byOffset<V extends string>(
  rows: (TimeZoneOption<V> & { city: string })[],
): TimeZoneOption<V>[] {
  return rows
    .sort((a, b) => a.offset - b.offset || a.city.localeCompare(b.city))
    .map(({ city: _city, ...o }) => o);
}

function fixedOptions(now: number): TimeZoneOption[] {
  const browser = zoneOffsetMin(now, browserTimeZone());
  const exchange = zoneOffsetMin(now, EXCHANGE_TIME_ZONE);
  return [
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
}

export function timeZoneOptions(now: number = Date.now()): TimeZoneOption[] {
  return [
    ...fixedOptions(now),
    ...byOffset(
      DISPLAY_TIME_ZONES.map((zone) => namedOption(zone, cityOf(zone), now)),
    ),
  ];
}

export const ALERT_EXTRA_TIME_ZONES: Readonly<Record<string, string>> = {
  'Etc/GMT+12': 'International Date Line West',
  'Pacific/Pago_Pago': 'Pago Pago',
  'Pacific/Marquesas': 'Marquesas Islands',
  'America/St_Johns': "St. John's",
  'America/Noronha': 'Fernando de Noronha',
  'Australia/Eucla': 'Eucla',
  'Australia/Lord_Howe': 'Lord Howe Island',
  'Pacific/Noumea': 'Nouméa',
  'Pacific/Apia': 'Apia',
  'Pacific/Kiritimati': 'Kiritimati',
};

export function alertTimeZoneOptions(
  now: number = Date.now(),
): TimeZoneOption<string>[] {
  return [
    ...fixedOptions(now),
    ...byOffset<string>([
      ...DISPLAY_TIME_ZONES.map((zone) => namedOption(zone, cityOf(zone), now)),
      ...Object.entries(ALERT_EXTRA_TIME_ZONES).map(([zone, city]) =>
        namedOption(zone, city, now),
      ),
    ]),
  ];
}

export function timeZoneChoiceLabel(
  tz: DisplayTimeZone,
  now: number = Date.now(),
): string {
  return timeZoneOptions(now).find((o) => o.value === tz)?.label ?? String(tz);
}
