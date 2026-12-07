import type { ExchangeAccount, ExchangeId } from '@hoko/schemas';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface TradeAccountState {
  byExchange: Partial<Record<ExchangeId, string>>;
  setAccount: (exchange: ExchangeId, accountId: string) => void;
}

export const useTradeAccountStore = create<TradeAccountState>()(
  persist(
    (set) => ({
      byExchange: {},
      setAccount: (exchange, accountId) =>
        set((s) => ({
          byExchange: { ...s.byExchange, [exchange]: accountId },
        })),
    }),
    { name: 'hoko-trade-account' },
  ),
);

export function tradeAccountsOf(
  accounts: readonly ExchangeAccount[] | undefined,
  exchange: ExchangeId,
): ExchangeAccount[] {
  return (accounts ?? [])
    .filter((a) => a.exchange === exchange && a.status === 'active')
    .reverse();
}

export function pickTradeAccountId(
  accounts: readonly ExchangeAccount[] | undefined,
  exchange: ExchangeId,
  stored: string | undefined,
): string | undefined {
  const usable = tradeAccountsOf(accounts, exchange);
  if (stored && usable.some((a) => a.id === stored)) return stored;
  return usable[0]?.id;
}
