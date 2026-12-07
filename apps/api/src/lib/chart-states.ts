import { schema } from '@hoko/db';
import {
  CHART_STATES_MAX,
  type ChartStateEntry,
  type ChartStateKey,
} from '@hoko/schemas';
import { and, count, eq, inArray } from 'drizzle-orm';
import { db } from './db';

const { chartStates } = schema;

export async function readChartStates(
  userId: string,
  keys: readonly ChartStateKey[],
): Promise<ChartStateEntry[]> {
  if (keys.length === 0) return [];
  const rows = await db
    .select({
      key: chartStates.key,
      value: chartStates.value,
      updatedAt: chartStates.updatedAt,
    })
    .from(chartStates)
    .where(
      and(eq(chartStates.userId, userId), inArray(chartStates.key, [...keys])),
    );
  return rows.map((r) => ({
    key: r.key as ChartStateKey,
    value: r.value,
    updatedAt: r.updatedAt.getTime(),
  }));
}

export type WriteChartStateResult =
  | { ok: true; updatedAt: number | null }
  | { ok: false; error: 'chart_states_full' };

export async function writeChartState(
  userId: string,
  key: ChartStateKey,
  value: unknown,
  now: Date = new Date(),
): Promise<WriteChartStateResult> {
  const mine = and(eq(chartStates.userId, userId), eq(chartStates.key, key));
  if (value === null) {
    await db.delete(chartStates).where(mine);
    return { ok: true, updatedAt: null };
  }
  const [{ n } = { n: 0 }] = await db
    .select({ n: count() })
    .from(chartStates)
    .where(eq(chartStates.userId, userId));
  if (n >= CHART_STATES_MAX) {
    const existing = await db
      .select({ key: chartStates.key })
      .from(chartStates)
      .where(mine)
      .limit(1);
    if (existing.length === 0) return { ok: false, error: 'chart_states_full' };
  }
  await db
    .insert(chartStates)
    .values({ userId, key, value, updatedAt: now })
    .onConflictDoUpdate({
      target: [chartStates.userId, chartStates.key],
      set: { value, updatedAt: now },
    });
  return { ok: true, updatedAt: now.getTime() };
}
