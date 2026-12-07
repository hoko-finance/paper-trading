import { describe, expect, test } from 'bun:test';
import {
  type AccountOrder,
  type AccountPosition,
  pendingCloseBaseQty,
  pendingCloseOrders,
} from './option-position-close';

const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const SYMBOL = 'BTC-USD-261113-77000-P';

const short: AccountPosition = {
  ref: { exchange: 'okx', symbol: SYMBOL, marketType: 'option' },
  side: 'short',
  quantity: '0.01',
  contracts: '1',
  accountId: A,
} as AccountPosition;

const order = (o: Partial<AccountOrder>): AccountOrder =>
  ({
    ref: { exchange: 'okx', symbol: SYMBOL, marketType: 'option' },
    orderId: 'x',
    side: 'buy',
    type: 'limit',
    price: '0.0315',
    quantity: '0.01',
    filledQuantity: '0',
    accountId: A,
    createdTs: 1,
    ...o,
  }) as AccountOrder;

describe('pendingCloseOrders', () => {
  test("another account's resting order on the same contract takes nothing", () => {
    const orders = [order({ orderId: 'b', accountId: B })];
    expect(pendingCloseOrders(short, orders)).toEqual([]);
    expect(pendingCloseBaseQty(short, orders)).toBe(0);
  });

  test("this account's opposite-side order takes its unfilled part", () => {
    const orders = [
      order({ orderId: 'a', quantity: '0.03', filledQuantity: '0.02' }),
    ];
    expect(pendingCloseOrders(short, orders).map((o) => o.orderId)).toEqual([
      'a',
    ]);
    expect(pendingCloseBaseQty(short, orders)).toBeCloseTo(0.01, 12);
  });

  test('same-side, other-contract and fully filled rows are dropped', () => {
    const orders = [
      order({ orderId: 'same-side', side: 'sell' }),
      order({ orderId: 'other', ref: { ...short.ref, symbol: 'X' } }),
      order({ orderId: 'filled', filledQuantity: '0.01' }),
      order({
        orderId: 'other-ex',
        ref: { ...short.ref, exchange: 'deribit' },
      }),
    ];
    expect(pendingCloseOrders(short, orders)).toEqual([]);
  });

  test('listed oldest first', () => {
    const orders = [
      order({ orderId: 'new', createdTs: 20 }),
      order({ orderId: 'old', createdTs: 10 }),
    ];
    expect(pendingCloseOrders(short, orders).map((o) => o.orderId)).toEqual([
      'old',
      'new',
    ]);
  });
});
