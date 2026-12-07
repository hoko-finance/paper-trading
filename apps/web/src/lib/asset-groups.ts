import type { AccountEquity, Balance, ExchangeId } from '@hoko/schemas';

export interface UsdSums {
  value: number;
  available: number;
  frozen: number;
  unvalued: number;
}

export interface AccountAssets {
  account: AccountEquity;
  balances: Balance[];
  sums: UsdSums;
  failed: boolean;
}

export interface ExchangeAssetGroup {
  key: string;
  exchange: ExchangeId;
  simulated: boolean;
  accounts: AccountAssets[];
  sums: UsdSums;
  coins: number;
  failedAccounts: number;
}

function usdOf(b: Balance): number | undefined {
  if (b.usdValue === undefined) return undefined;
  const v = Number(b.usdValue);
  return Number.isFinite(v) ? v : undefined;
}

export function sortBalances(balances: Balance[]): Balance[] {
  const usd = (b: Balance) => usdOf(b) ?? -1;
  return [...balances].sort(
    (x, y) => usd(y) - usd(x) || x.currency.localeCompare(y.currency),
  );
}

function emptySums(): UsdSums {
  return { value: 0, available: 0, frozen: 0, unvalued: 0 };
}

export function balanceUsdSums(balances: Balance[]): UsdSums {
  const s = emptySums();
  for (const b of balances) {
    const value = usdOf(b);
    if (value === undefined) {
      s.unvalued += 1;
      continue;
    }
    s.value += value;
    const total = Number(b.total);
    const price = total > 0 ? value / total : 0;
    s.available += Number(b.available) * price;
    s.frozen += Number(b.frozen) * price;
  }
  return s;
}

function addSums(a: UsdSums, b: UsdSums): UsdSums {
  return {
    value: a.value + b.value,
    available: a.available + b.available,
    frozen: a.frozen + b.frozen,
    unvalued: a.unvalued + b.unvalued,
  };
}

export function groupAssetsByExchange(
  accounts: AccountEquity[],
): ExchangeAssetGroup[] {
  const groups = new Map<string, ExchangeAssetGroup>();
  for (const account of accounts) {
    const key = `${account.exchange}:${account.simulated ? 'demo' : 'live'}`;
    let g = groups.get(key);
    if (!g) {
      g = {
        key,
        exchange: account.exchange,
        simulated: account.simulated,
        accounts: [],
        sums: emptySums(),
        coins: 0,
        failedAccounts: 0,
      };
      groups.set(key, g);
    }
    const balances = sortBalances(account.balances ?? []);
    const sums = balanceUsdSums(balances);
    const failed = account.balances === undefined;
    g.accounts.push({ account, balances, sums, failed });
    g.sums = addSums(g.sums, sums);
    g.coins += balances.length;
    if (failed) g.failedAccounts += 1;
  }
  const out = [...groups.values()];
  for (const g of out) {
    g.accounts.sort(
      (x, y) =>
        Number(x.failed) - Number(y.failed) ||
        y.sums.value - x.sums.value ||
        x.account.accountId.localeCompare(y.account.accountId),
    );
  }
  return out.sort(
    (x, y) =>
      y.sums.value - x.sums.value ||
      Number(x.simulated) - Number(y.simulated) ||
      x.exchange.localeCompare(y.exchange),
  );
}
