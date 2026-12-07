import { schema } from '@hoko/db';
import { PERP_CHASE_RAW_KEY } from '@hoko/schemas';
import { eq, type SQL, sql } from 'drizzle-orm';

const { orders } = schema;

export type ChaseSide = 'buy' | 'sell';

export type ChaseDecision =
  | { kind: 'hold' }
  | { kind: 'amend'; target: number }
  | { kind: 'cap'; target: number; cap: number };

export interface ChaseState {
  side: ChaseSide;
  currentPrice: number;
  initialPrice: number;
}

export interface ChasePolicy {
  name: string;
  marketType: 'option' | 'perp';
  where: SQL[];
  decide: (
    state: ChaseState,
    book: { bid: string; ask: string },
  ) => ChaseDecision;
  priceRounding?: (side: ChaseSide) => 'down' | 'up';
}

export const OPTION_MIN_MOVE_RATIO = 0.0005;
export const OPTION_MAX_CHASE_PCT = 10;

export function decideOptionAskChase(
  state: ChaseState,
  book: { bid: string; ask: string },
): ChaseDecision {
  const ask = Number(book.ask);
  if (!(ask > 0)) return { kind: 'hold' };
  if (ask <= state.currentPrice * (1 + OPTION_MIN_MOVE_RATIO)) {
    return { kind: 'hold' };
  }
  const cap = state.initialPrice * (1 + OPTION_MAX_CHASE_PCT / 100);
  if (ask > cap) return { kind: 'cap', target: ask, cap };
  return { kind: 'amend', target: ask };
}

export const OPTION_ASK_CHASE: ChasePolicy = {
  name: 'ask-chase',
  marketType: 'option',
  where: [
    eq(orders.side, 'buy'),
    sql`${orders.raw}->>'priceOption' = 'ask_chase'`,
  ],
  decide: decideOptionAskChase,
};

export const PERP_MAX_CHASE_PCT = 5;

export function decidePerpBookChase(
  state: ChaseState,
  book: { bid: string; ask: string },
): ChaseDecision {
  const target = Number(state.side === 'buy' ? book.bid : book.ask);
  if (!(target > 0) || !Number.isFinite(target)) return { kind: 'hold' };
  if (state.side === 'buy') {
    if (target <= state.currentPrice) return { kind: 'hold' };
    const cap = state.initialPrice * (1 + PERP_MAX_CHASE_PCT / 100);
    if (target > cap) return { kind: 'cap', target, cap };
    return { kind: 'amend', target };
  }
  if (target >= state.currentPrice) return { kind: 'hold' };
  const cap = state.initialPrice * (1 - PERP_MAX_CHASE_PCT / 100);
  if (target < cap) return { kind: 'cap', target, cap };
  return { kind: 'amend', target };
}

export const PERP_BOOK_CHASE: ChasePolicy = {
  name: 'perp-chase',
  marketType: 'perp',
  where: [
    eq(orders.type, 'limit'),
    sql`${orders.raw}->${PERP_CHASE_RAW_KEY}->>'mode' = 'book'`,
  ],
  decide: decidePerpBookChase,

  priceRounding: (side) => (side === 'buy' ? 'down' : 'up'),
};
