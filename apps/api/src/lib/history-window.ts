import { getAdapter } from '@hoko/exchange-adapters';
import type { ExchangeId } from '@hoko/schemas';

const DEEP_MARGIN = 0.8;

const ORDER_HISTORY_OVERLAP_MS = 7 * 86_400_000;

export interface HistoryWindowPlan {
  since: number;
  deep: boolean;
}

export function planHistoryWindow(args: {
  now: number;
  cursorAt: number | undefined;
  windowMs: number | undefined;
  deepWindowMs: number | undefined;
  overlapMs?: number;
}): HistoryWindowPlan | undefined {
  const shallow = args.windowMs;
  if (!shallow || shallow <= 0) return undefined;
  const deepAvailable = (args.deepWindowMs ?? 0) > shallow;
  if (args.cursorAt === undefined) {
    const window = deepAvailable ? (args.deepWindowMs as number) : shallow;
    return { since: args.now - window, deep: deepAvailable };
  }
  const lag = args.now - args.cursorAt;
  const deep = deepAvailable && lag > shallow * DEEP_MARGIN;
  const window = deep ? (args.deepWindowMs as number) : shallow;
  return {
    since: Math.max(args.cursorAt - (args.overlapMs ?? 0), args.now - window),
    deep,
  };
}

function historyCaps(exchange: ExchangeId) {
  return getAdapter(exchange).capabilities.history ?? undefined;
}

export function planFillsWindow(args: {
  exchange: ExchangeId;
  now: number;
  cursorAt: number | undefined;
  overlapMs: number;
}): HistoryWindowPlan | undefined {
  const caps = historyCaps(args.exchange);
  return planHistoryWindow({
    now: args.now,
    cursorAt: args.cursorAt,
    windowMs: caps?.fillsWindowMs,
    deepWindowMs: caps?.fillsDeepWindowMs,
    overlapMs: args.overlapMs,
  });
}

export function planOrderHistoryPasses(args: {
  exchange: ExchangeId;
  now: number;
  cursorAt: number | undefined;
}): HistoryWindowPlan[] {
  const caps = historyCaps(args.exchange);
  if (!caps?.orderHistory) return [];
  const plan = planHistoryWindow({
    now: args.now,
    cursorAt: args.cursorAt,
    windowMs: caps.orderHistoryWindowMs,
    deepWindowMs: caps.orderHistoryDeepWindowMs,
    overlapMs: Math.min(
      ORDER_HISTORY_OVERLAP_MS,
      caps.orderHistoryWindowMs ?? ORDER_HISTORY_OVERLAP_MS,
    ),
  });
  if (!plan) return [];
  if (!plan.deep) return [plan];
  return [
    plan,
    { since: args.now - (caps.orderHistoryWindowMs ?? 0), deep: false },
  ];
}

export function fillsFloor(exchange: ExchangeId, now: number): number {
  const caps = historyCaps(exchange);
  const window =
    caps?.fillsDeepWindowMs ?? caps?.fillsWindowMs ?? 3 * 86_400_000;
  return now - window;
}
