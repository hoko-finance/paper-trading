import type { OptionSettle } from '@hoko/schemas';

const USD_SETTLE_CCY: Record<string, string> = {
  okx: 'USDC',
  deribit: 'USDC',
};

export function usdSettleCcy(exchange: string): string {
  return USD_SETTLE_CCY[exchange] ?? 'USDC';
}

export function settleCcyOf(
  exchange: string,
  settle: OptionSettle,
  underlying: string,
): string {
  return settle === 'coin' ? underlying : usdSettleCcy(exchange);
}

export function balanceCcyOf(exchange: string, settleCcy: string): string {
  return settleCcy === 'USD' ? usdSettleCcy(exchange) : settleCcy;
}
