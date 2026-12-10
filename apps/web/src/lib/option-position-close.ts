import type { Order, Position } from '@hoko/schemas';
import { t } from '@/i18n';
import { exchangeName } from '@/lib/exchanges';
import {
  decStr,
  fmtMarkPx,
  fmtPx,
  fmtQty,
  fmtSignedPnl,
  isBullishOnUnderlying,
  parseOptionSymbol,
} from '@/lib/option-format';
import type { CloseOptionPositionRequest } from '@/lib/option-orders';
import { fmtSignedUsd, fmtUsd } from '@/lib/perp-format';

export function pendingCloseBaseQty(
  p: AccountPosition,
  orders: AccountOrder[],
): number {
  return pendingCloseOrders(p, orders).reduce(
    (sum, o) => sum + unfilledBase(o),
    0,
  );
}

export type AccountPosition = Position & { accountId: string };
export type AccountOrder = Order & { accountId: string };

export function unfilledBase(o: Order): number {
  return Math.max(0, Number(o.quantity) - Number(o.filledQuantity));
}

export function pendingCloseOrders<O extends AccountOrder>(
  p: AccountPosition,
  orders: O[],
): O[] {
  const closeSide = p.side === 'long' ? 'sell' : 'buy';
  return orders
    .filter(
      (o) =>
        o.accountId === p.accountId &&
        o.ref.exchange === p.ref.exchange &&
        o.ref.symbol === p.ref.symbol &&
        o.side === closeSide &&
        unfilledBase(o) > 0,
    )
    .sort((a, b) => a.createdTs - b.createdTs);
}

export function optionPositionQtyText(
  p: Pick<Position, 'ref' | 'quantity' | 'contracts'>,
  base: number | undefined,
  wholeContracts: boolean | undefined,
): string {
  const asset = parseOptionSymbol(p.ref.symbol).asset;
  const contracts = Number(p.contracts);
  if (contracts > 0 && wholeContracts !== false) {
    if (base === undefined) {
      return t('option-v0-contract', { v0: fmtQty(p.contracts as string) });
    }
    const multiplier = Number(p.quantity) / contracts;
    return t('option-v0-contract', { v0: fmtQty(decStr(base / multiplier)) });
  }
  return base === undefined
    ? `${fmtQty(p.quantity)} ${asset}`
    : `${fmtQty(decStr(base))} ${asset}`;
}

export function optionMarketCloseVars(
  p: Position & { accountId: string },
  pendingBase: number,
  wholeContracts?: boolean | undefined,
): { vars: CloseOptionPositionRequest; qtyText: string } {
  const availBase = Math.max(0, Number(p.quantity) - pendingBase);
  const multiplier =
    Number(p.contracts) > 0 ? Number(p.quantity) / Number(p.contracts) : 1;
  return {
    qtyText:
      pendingBase > 0
        ? optionPositionQtyText(p, availBase, wholeContracts)
        : optionPositionQtyText(p, undefined, wholeContracts),
    vars: {
      exchange: p.ref.exchange,
      accountId: p.accountId,
      symbol: p.ref.symbol,
      positionSide: p.side,
      baseQty: pendingBase > 0 ? decStr(availBase) : p.quantity,
      contracts:
        pendingBase > 0
          ? Number(p.contracts) > 0
            ? decStr(availBase / multiplier)
            : undefined
          : p.contracts,
      marginMode:
        p.marginMode === 'cross' || p.marginMode === 'isolated'
          ? p.marginMode
          : undefined,
      execution: 'market',
    },
  };
}

export function approxPnlUsdText(
  pnl: number,
  unit: string,
  spot: number | undefined,
): string | undefined {
  if (unit === 'USD' || !Number.isFinite(pnl)) return undefined;
  if (spot === undefined || !(spot > 0)) return undefined;
  return `≈ ${fmtSignedUsd(pnl * spot)}`;
}

export function optionCloseDetailRows(
  p: Position,
  close: { qtyText: string; vars: CloseOptionPositionRequest },
  spot?: number,
): [string, string][] {
  const s = parseOptionSymbol(p.ref.symbol);
  const bullish = isBullishOnUnderlying(p.side, s.isPut);
  const rows: [string, string][] = [
    [t('misc-instrument'), p.ref.symbol],
    [t('perp-exchange'), exchangeName(p.ref.exchange)],
    [
      t('order-side'),
      `${bullish ? t('positions-long') : t('positions-short')}·${s.kind}`,
    ],
    [t('option-close-size'), close.qtyText],
    [t('perp-avg-entry-price'), `${fmtPx(p.entryPrice)} ${s.unit}`],
    [t('positions-mark-price'), `${fmtMarkPx(p.markPrice)} ${s.unit}`],
  ];
  const closeBase = Number(close.vars.baseQty);
  const est =
    (Number(p.markPrice) - Number(p.entryPrice)) *
    closeBase *
    (p.side === 'long' ? 1 : -1);
  if (!Number.isFinite(est) || !(closeBase > 0)) {
    rows.push([
      t('misc-unrealized-pnl'),
      fmtSignedPnl(p.unrealizedPnl, s.unit),
    ]);
    return rows;
  }
  if (Math.abs(closeBase - Number(p.quantity)) > Number(p.quantity) * 1e-9) {
    rows.push([
      t('positions-unrealized-pnl-whole-position'),
      fmtSignedPnl(p.unrealizedPnl, s.unit),
    ]);
  }
  rows.push([t('positions-estimated-pnl'), fmtSignedPnl(est, s.unit)]);
  const estUsd = approxPnlUsdText(est, s.unit, spot);
  if (estUsd && spot !== undefined) {
    rows.push([t('positions-estimated-pnl-usd'), estUsd]);
    rows.push([t('perp-index-price'), fmtUsd(spot)]);
  }
  return rows;
}
