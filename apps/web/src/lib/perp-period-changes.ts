import type { Candle, ExchangeId } from '@hoko/schemas';
import { useQuery } from '@tanstack/react-query';
import { api, queryInit } from '@/lib/api';
import { marketEnvOf } from '@/lib/market-live';

export const PERIODS = [
  { key: 'today', days: 0 },
  { key: '7d', days: 7 },
  { key: '30d', days: 30 },
  { key: '90d', days: 90 },
  { key: '180d', days: 180 },
] as const;

export type PeriodKey = (typeof PERIODS)[number]['key'];

const DAILY_BARS_NEEDED = 181;

export function periodChanges(
  daily: Candle[],
  last?: number,
): Record<PeriodKey, number | undefined> {
  const n = daily.length;
  const today = daily[n - 1];
  const price =
    last !== undefined && Number.isFinite(last) && last > 0
      ? last
      : Number(today?.close);
  const change = (base: number | undefined) =>
    base !== undefined && base > 0 && Number.isFinite(price)
      ? price / base - 1
      : undefined;
  const out = {} as Record<PeriodKey, number | undefined>;
  for (const p of PERIODS) {
    if (p.days === 0) {
      out[p.key] = change(today ? Number(today.open) : undefined);
      continue;
    }
    const bar = daily[n - 1 - p.days];
    out[p.key] = change(bar ? Number(bar.close) : undefined);
  }
  return out;
}

export async function fetchDailyForPeriods(
  fetchPage: (before?: number) => Promise<Candle[]>,
): Promise<Candle[]> {
  let rows = await fetchPage();
  for (let i = 0; i < 3 && rows.length < DAILY_BARS_NEEDED; i++) {
    const first = rows[0];
    if (!first) break;
    const older = (await fetchPage(first.ts)).filter((c) => c.ts < first.ts);
    if (!older.length) break;
    rows = [...older, ...rows];
  }
  return rows;
}

export function usePerpDailyCandles(
  exchange: ExchangeId | undefined,
  simulated: boolean | undefined,
  symbol: string,
) {
  const env = marketEnvOf(simulated);
  return useQuery({
    queryKey: ['perp-daily-periods', exchange, env, symbol],
    queryFn: ({ signal }) =>
      fetchDailyForPeriods(async (before) => {
        const res = await api.perps.candles.$get(
          {
            query: {
              exchange: exchange as ExchangeId,
              symbol,
              interval: '1D',
              limit: '300',
              simulated: simulated ? 'true' : 'false',
              ...(before === undefined ? {} : { before: String(before) }),
            },
          },
          queryInit(signal),
        );
        if (!res.ok) throw new Error((await res.json()).error);
        return res.json();
      }),
    enabled: exchange !== undefined && simulated !== undefined,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
