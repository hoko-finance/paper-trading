import { and, eq, gte, isNull, lt, or, type SQL } from 'drizzle-orm';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

export function encodeCursor(ts: Date | null, id: string): string {
  return Buffer.from(`${ts ? ts.getTime() : ''}:${id}`).toString('base64url');
}

export function decodeCursor(
  raw: string | undefined,
): { ts: Date | null; id: string } | undefined {
  if (!raw) return undefined;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const sep = decoded.indexOf(':');
    if (sep < 0) return undefined;
    const tsPart = decoded.slice(0, sep);
    const id = decoded.slice(sep + 1);
    if (!id) return undefined;
    if (tsPart === '') return { ts: null, id };
    const ms = Number(tsPart);
    if (!Number.isFinite(ms)) return undefined;
    return { ts: new Date(ms), id };
  } catch {
    return undefined;
  }
}

const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 200;

export function pageSize(limit: number | undefined): number {
  if (!limit || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(Math.max(Math.trunc(limit), 1), MAX_LIMIT);
}

export function keysetAfter(
  tsCol: AnyPgColumn,
  idCol: AnyPgColumn,
  cursor: { ts: Date | null; id: string },
): SQL {
  if (cursor.ts === null) {
    return and(isNull(tsCol), lt(idCol, cursor.id)) as SQL;
  }
  return or(
    lt(tsCol, cursor.ts),
    isNull(tsCol),
    and(eq(tsCol, cursor.ts), lt(idCol, cursor.id)),
  ) as SQL;
}

export interface TimeRange {
  fromTs?: number | undefined;
  toTs?: number | undefined;
}

export function timeRange(tsCol: AnyPgColumn, range: TimeRange): SQL[] {
  return [
    ...(range.fromTs !== undefined ? [gte(tsCol, new Date(range.fromTs))] : []),
    ...(range.toTs !== undefined ? [lt(tsCol, new Date(range.toTs))] : []),
  ];
}

export function inTimeRange(ms: number, range: TimeRange): boolean {
  return (
    (range.fromTs === undefined || ms >= range.fromTs) &&
    (range.toTs === undefined || ms < range.toTs)
  );
}

export interface ListOpts {
  limit?: number;
  cursor?: string;
}
