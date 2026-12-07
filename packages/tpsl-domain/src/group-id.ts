import { createHash } from 'node:crypto';

function uuidShapedSha256(input: string): string {
  const h = createHash('sha256').update(input).digest('hex');
  return [
    h.slice(0, 8),
    h.slice(8, 12),
    h.slice(12, 16),
    h.slice(16, 20),
    h.slice(20, 32),
  ].join('-');
}

export function positionProtectionGroupId(scope: {
  accountId: string;
  symbol: string;
  positionSide?: 'long' | 'short' | undefined;
  marginMode?: 'cross' | 'isolated' | undefined;
  idempotencyKey: string;
}): string {
  return uuidShapedSha256(
    `pos:${scope.accountId}:${scope.symbol}:${scope.positionSide ?? '-'}:${scope.marginMode ?? '-'}:${scope.idempotencyKey}`,
  );
}

export function optionPositionProtectionGroupId(scope: {
  accountId: string;
  symbol: string;
  idempotencyKey: string;
}): string {
  return uuidShapedSha256(
    `opos:${scope.accountId}:${scope.symbol}:${scope.idempotencyKey}`,
  );
}
