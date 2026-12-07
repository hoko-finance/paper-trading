import type { ExchangeAccount, ExchangeId } from '@hoko/schemas';
import { useExchangeAccounts } from '@/lib/exchange-accounts';
import {
  pickTradeAccountId,
  tradeAccountsOf,
  useTradeAccountStore,
} from '@/lib/trade-account-store';

export { pickTradeAccountId, tradeAccountsOf };

export function useTradeAccountId(
  exchange: ExchangeId | undefined,
): string | undefined {
  const { data } = useExchangeAccounts();
  const stored = useTradeAccountStore((s) =>
    exchange ? s.byExchange[exchange] : undefined,
  );
  return exchange ? pickTradeAccountId(data, exchange, stored) : undefined;
}

export function useTradeAccount(
  exchange: ExchangeId | undefined,
): ExchangeAccount | undefined {
  const { data } = useExchangeAccounts();
  const id = useTradeAccountId(exchange);
  return id ? data?.find((a) => a.id === id) : undefined;
}

export function useSetTradeAccount(): (
  exchange: ExchangeId,
  accountId: string,
) => void {
  return useTradeAccountStore((s) => s.setAccount);
}

export function tradeAccountLabel(a: ExchangeAccount): string {
  return a.label?.trim() || a.apiKeyMasked || a.id.slice(0, 6);
}

export interface TradeTargetOption {
  value: string;
  exchange: ExchangeId;
  accountId?: string;
  label: string;
}

export function encodeTradeTarget(
  exchange: ExchangeId,
  accountId: string | undefined,
): string {
  return accountId ? `${exchange}:${accountId}` : exchange;
}

export function decodeTradeTarget(value: string): {
  exchange: ExchangeId;
  accountId?: string;
} {
  const at = value.indexOf(':');
  if (at < 0) return { exchange: value as ExchangeId };
  return {
    exchange: value.slice(0, at) as ExchangeId,
    accountId: value.slice(at + 1),
  };
}

export function tradeTargetOptions(
  accounts: readonly ExchangeAccount[] | undefined,
  exchanges: readonly { id: ExchangeId; name: string }[],
): TradeTargetOption[] {
  return exchanges.flatMap(({ id, name }) => {
    const usable = tradeAccountsOf(accounts, id);
    if (usable.length === 0) {
      return [
        { value: encodeTradeTarget(id, undefined), exchange: id, label: name },
      ];
    }
    if (usable.length === 1) {
      const [a] = usable as [ExchangeAccount];
      return [
        {
          value: encodeTradeTarget(id, a.id),
          exchange: id,
          accountId: a.id,
          label: a.label?.trim()
            ? `${name} · ${a.label.trim()}`
            : a.apiKeyMasked
              ? `${name} (${a.apiKeyMasked})`
              : name,
        },
      ];
    }
    return usable.map((a) => ({
      value: encodeTradeTarget(id, a.id),
      exchange: id,
      accountId: a.id,
      label: `${name} · ${tradeAccountLabel(a)}`,
    }));
  });
}

export function useTradeTargetOptions(
  exchanges: readonly { id: ExchangeId; name: string }[],
): TradeTargetOption[] {
  const { data } = useExchangeAccounts();
  return tradeTargetOptions(data, exchanges);
}

export function tradeTargetLabel(
  accounts: readonly ExchangeAccount[] | undefined,
  exchange: ExchangeId,
  name: string,
  stored: string | undefined,
): string {
  const accountId = pickTradeAccountId(accounts, exchange, stored);
  return (
    tradeTargetOptions(accounts, [{ id: exchange, name }]).find(
      (o) => o.accountId === accountId,
    )?.label ?? name
  );
}

export function useTradeTargetLabel(): (
  exchange: ExchangeId,
  name: string,
) => string {
  const { data } = useExchangeAccounts();
  const byExchange = useTradeAccountStore((s) => s.byExchange);
  return (exchange, name) =>
    tradeTargetLabel(data, exchange, name, byExchange[exchange]);
}

export type AccountScoped<T> = Omit<T, 'accountId'> & {
  accountId: string | undefined;
};
