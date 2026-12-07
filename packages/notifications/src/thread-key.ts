export function optionThreadKey(
  exchangeAccountId: string,
  symbol: string,
): string {
  return `option:${exchangeAccountId}:${symbol}`;
}

export function orderThreadKey(
  orderId: string | null | undefined,
): string | undefined {
  return orderId ? `order:${orderId}` : undefined;
}

export function perpPositionKey(
  exchangeAccountId: string,
  symbol: string,
  side: 'long' | 'short',
  marginMode: 'cross' | 'isolated',
): string {
  return `${exchangeAccountId}:${symbol}:${side}:${marginMode}`;
}

export function positionThreadKey(positionKey: string, epoch: Date): string {
  return `position:${positionKey}:${epoch.getTime()}`;
}
