import {
  CME_CALENDAR,
  ICE_BRENT_CALENDAR,
  KRX_CALENDAR,
  NYSE_CALENDAR,
  OSE_CALENDAR,
  type TradingCalendar,
} from './trading-calendars';
import {
  DAY_MS,
  isWeekend,
  type Segment,
  type SessionDays,
  sessionsIn,
  type Zone,
} from './zones';

export type Weekday = 1 | 2 | 3 | 4 | 5;

export interface SessionHours {
  since?: string;
  hours: string;
  weekdays?: Partial<Record<Weekday, string>>;
}

export interface TradFiSession {
  id: string;
  tv: string;
  zone: string;
  regular: readonly SessionHours[];
  extended: readonly SessionHours[];
  calendar: TradingCalendar;
  overnight?: { since: string; hours: string };
  futures?: true;
}

const US_OVERNIGHT = { since: '2026-12-07', hours: '2100-0400' } as const;

const usEquity = (tv: string): TradFiSession => ({
  id: 'us-equity',
  tv,
  zone: 'America/New_York',
  regular: [{ hours: '0930-1600' }],
  extended: [{ hours: '0400-2000' }],
  overnight: US_OVERNIGHT,
  calendar: NYSE_CALENDAR,
});

const cmeFuture = (tv: string): TradFiSession => ({
  id: 'cme-globex',
  tv,
  zone: 'America/New_York',
  regular: [{ hours: '0930-1615' }],
  extended: [{ hours: '1800-1700' }],
  calendar: CME_CALENDAR,
  futures: true,
});

const ICE_BRENT_HOURS: readonly SessionHours[] = [
  { hours: '2000-1800', weekdays: { 1: '1800-1800' } },
];
const ICE_BRENT_RTH: readonly SessionHours[] = [{ hours: '0930-1615' }];

const OSE_NIKKEI: TradFiSession = {
  id: 'ose-nikkei',
  tv: 'OSE:NK2251!',
  zone: 'Asia/Tokyo',
  regular: [{ hours: '0845-1546' }],
  extended: [
    {
      hours: '1700F-0601U0845-1546',
      weekdays: { 1: '1700F3-0601F2U0845-1546' },
    },
  ],
  calendar: OSE_CALENDAR,
  futures: true,
};

const KRX_EQUITY: TradFiSession = {
  id: 'krx-equity',
  tv: 'KRX:000660',
  zone: 'Asia/Seoul',
  regular: [{ hours: '0900-1535' }],
  extended: [
    { hours: '0900-1535' },
    { since: '2026-09-14', hours: '0900-2000' },
  ],
  calendar: KRX_CALENDAR,
};

const US_EQUITY_TV: Readonly<Record<string, string>> = {
  AAPL: 'NASDAQ:AAPL',
  AMD: 'NASDAQ:AMD',
  AMZN: 'NASDAQ:AMZN',
  ANT: 'NASDAQ:ANT',
  COIN: 'NASDAQ:COIN',
  CRCL: 'NYSE:CRCL',
  GOOGL: 'NASDAQ:GOOGL',
  META: 'NASDAQ:META',
  MSFT: 'NASDAQ:MSFT',
  MSTR: 'NASDAQ:MSTR',
  MU: 'NASDAQ:MU',
  NVDA: 'NASDAQ:NVDA',
  QQQ: 'NASDAQ:QQQ',
  SKHY: 'NASDAQ:SKHY',
  SNDK: 'NASDAQ:SNDK',
  SOXL: 'AMEX:SOXL',
  SOXS: 'AMEX:SOXS',
  SQQQ: 'NASDAQ:SQQQ',
  TQQQ: 'NASDAQ:TQQQ',
  TSLA: 'NASDAQ:TSLA',
};

export const US_EQUITY_BASES: readonly string[] = Object.keys(US_EQUITY_TV);

const SESSIONS: Readonly<Record<string, TradFiSession>> = {
  ...Object.fromEntries(
    Object.entries(US_EQUITY_TV).map(([b, tv]) => [b, usEquity(tv)]),
  ),
  XAU: cmeFuture('COMEX:GC1!'),
  XAG: cmeFuture('COMEX:SI1!'),
  XPT: cmeFuture('NYMEX:PL1!'),
  XPD: cmeFuture('NYMEX:PA1!'),
  XCU: cmeFuture('COMEX:HG1!'),
  CL: cmeFuture('NYMEX:CL1!'),
  NG: cmeFuture('NYMEX:NG1!'),
  BZ: {
    id: 'ice-brent',
    tv: 'ICEEUR:BRN1!',
    zone: 'America/New_York',
    regular: ICE_BRENT_RTH,
    extended: ICE_BRENT_HOURS,
    calendar: ICE_BRENT_CALENDAR,
    futures: true,
  },
  JP225: OSE_NIKKEI,
  SKHYNIX: KRX_EQUITY,
};

export const NYSE_SESSION: TradFiSession = usEquity('NASDAQ:AAPL');

export const SESSION_BASES = Object.keys(SESSIONS);

export function sessionSpecOfBase(base: string): TradFiSession | null {
  return SESSIONS[base.toUpperCase()] ?? null;
}

export function sessionSpecById(id: string): TradFiSession | null {
  for (const s of Object.values(SESSIONS)) if (s.id === id) return s;
  return null;
}

const CRYPTO_ETF_TV: Readonly<Record<string, string>> = {
  BTC: 'NASDAQ:IBIT',
  ETH: 'NASDAQ:ETHA',
};

const CRYPTO_ETF_SESSIONS: Readonly<Record<string, TradFiSession>> =
  Object.fromEntries(
    Object.entries(CRYPTO_ETF_TV).map(([b, tv]) => [b, usEquity(tv)]),
  );

export const CRYPTO_ETF_BASES: readonly string[] = Object.keys(CRYPTO_ETF_TV);

export function etfSessionSpecOfBase(base: string): TradFiSession | null {
  return CRYPTO_ETF_SESSIONS[base.toUpperCase()] ?? null;
}

export function hasDistinctRth(spec: TradFiSession): boolean {
  return spec.regular !== spec.extended;
}

const segmentCache = new Map<string, readonly Segment[]>();
const SPAN = /^(\d{2})(\d{2})(F(\d*))?-(\d{2})(\d{2})(F(\d*))?$/;

export function parseTvHours(hours: string): readonly Segment[] {
  const hit = segmentCache.get(hours);
  if (hit) return hit;
  const out: Segment[] = [];
  for (const part of hours.split(/[U,]/)) {
    const m = SPAN.exec(part);
    if (!m) throw new Error(`bad session hours "${hours}"`);
    const [, h1, m1, f1, n1, h2, m2, f2, n2] = m;
    const back = (f: string | undefined, n: string | undefined) =>
      f ? Number(n || 1) * 1440 : 0;
    let start = Number(h1) * 60 + Number(m1) - back(f1, n1);
    const end = Number(h2) * 60 + Number(m2) - back(f2, n2);
    if (!f1 && !f2 && end <= start) start -= 1440;
    if (end <= start) throw new Error(`bad session hours "${hours}"`);
    out.push([start, end]);
  }
  out.sort((a, b) => a[0] - b[0]);
  segmentCache.set(hours, out);
  return out;
}

export function dayKeyOf(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

const holidaySets = new WeakMap<TradingCalendar, ReadonlySet<string>>();
function holidaysOf(cal: TradingCalendar): ReadonlySet<string> {
  let s = holidaySets.get(cal);
  if (!s) {
    s = new Set(cal.holidays);
    holidaySets.set(cal, s);
  }
  return s;
}

export function calendarCovers(cal: TradingCalendar, day: number): boolean {
  const key = dayKeyOf(day);
  return key >= cal.from && key <= `${cal.through}-12-31`;
}

export type SessionKind = 'regular' | 'extended' | 'overnight';

export function segmentsOn(
  spec: TradFiSession,
  kind: SessionKind,
  day: number,
): readonly Segment[] | null {
  if (isWeekend(day)) return null;
  if (kind === 'overnight') {
    const night = spec.overnight;
    if (!night || dayKeyOf(day) < night.since) return null;
    return holidaysOf(spec.calendar).has(dayKeyOf(day))
      ? null
      : parseTvHours(night.hours);
  }
  const cal = spec.calendar;
  const key = dayKeyOf(day);
  if (holidaysOf(cal).has(key)) return null;
  const odd = cal[kind][key];
  if (odd) return parseTvHours(odd);
  return parseTvHours(hoursOn(spec[kind], day));
}

function hoursOn(eras: readonly SessionHours[], day: number): string {
  const key = dayKeyOf(day);
  let era = eras[0] as SessionHours;
  for (const e of eras) {
    if (!e.since || e.since <= key) era = e;
  }
  const wd = ((((day + 4) % 7) + 7) % 7) as Weekday;
  return era.weekdays?.[wd] ?? era.hours;
}

function lookbackDays(spec: TradFiSession): number {
  let min = 0;
  for (const s of allHours(spec)) {
    for (const [a] of parseTvHours(s)) min = Math.min(min, a);
  }
  return Math.ceil(-min / 1440);
}

export function allHours(spec: TradFiSession): string[] {
  const eras = [...spec.regular, ...spec.extended];
  return [
    ...eras.map((e) => e.hours),
    ...(spec.overnight ? [spec.overnight.hours] : []),
    ...eras.flatMap((e) => Object.values(e.weekdays ?? {})),
    ...Object.values(spec.calendar.regular),
    ...Object.values(spec.calendar.extended),
  ];
}

const lookbacks = new WeakMap<TradFiSession, number>();

export function sessionDays(
  spec: TradFiSession,
  kind: SessionKind,
): SessionDays {
  let lb = lookbacks.get(spec);
  if (lb === undefined) {
    lb = lookbackDays(spec);
    lookbacks.set(spec, lb);
  }
  return { segmentsOf: (day) => segmentsOn(spec, kind, day), lookbackDays: lb };
}

export type Window = readonly [start: number, end: number];

function windows(
  spec: TradFiSession,
  kind: SessionKind,
  from: number,
  to: number,
): Window[] {
  if (!(to > from)) return [];
  const zone: Zone = { kind: 'iana', name: spec.zone };
  const spans: Array<[number, number]> = [];
  for (const s of sessionsIn(
    zone,
    [],
    true,
    from,
    to,
    sessionDays(spec, kind),
  )) {
    for (const [a, b] of s.spans) {
      const lo = Math.max(a, from);
      const hi = Math.min(b, to);
      if (hi > lo) spans.push([lo, hi]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out: Array<[number, number]> = [];
  for (const sp of spans) {
    const last = out[out.length - 1];
    if (last && sp[0] <= last[1]) last[1] = Math.max(last[1], sp[1]);
    else out.push([sp[0], sp[1]]);
  }
  return out;
}

export function rthWindows(
  spec: TradFiSession,
  from: number,
  to: number,
): Window[] {
  return windows(spec, 'regular', from, to);
}

export function ethWindows(
  spec: TradFiSession,
  from: number,
  to: number,
): Window[] {
  return windows(spec, 'extended', from, to);
}

export function overnightWindows(
  spec: TradFiSession,
  from: number,
  to: number,
): Window[] {
  return spec.overnight ? windows(spec, 'overnight', from, to) : [];
}

export function offHours(
  spec: TradFiSession,
  from: number,
  to: number,
): Window[] {
  const out: Window[] = [];
  let at = from;
  for (const [a, b] of ethWindows(spec, from, to)) {
    if (a > at) out.push([at, a]);
    at = b;
  }
  if (to > at) out.push([at, to]);
  return out;
}

export type SessionPhase = 'regular' | 'extended' | 'overnight' | 'closed';

export function sessionPhaseAt(spec: TradFiSession, t: number): SessionPhase {
  if (rthWindows(spec, t, t + 1).length > 0) return 'regular';
  if (ethWindows(spec, t, t + 1).length > 0) return 'extended';
  if (overnightWindows(spec, t, t + 1).length > 0) return 'overnight';
  return 'closed';
}

export function calendarEnd(cal: TradingCalendar): number {
  return Date.UTC(cal.through + 1, 0, 1);
}
