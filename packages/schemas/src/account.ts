import { z } from 'zod';
import { decimal, timestampMs } from './common';
import { type ExchangeId, exchangeId, instrumentRef } from './exchange';

export const balance = z.object({
  currency: z.string(),
  total: decimal,
  available: decimal,
  frozen: decimal,
  usdValue: decimal.optional(),
  walletBalance: decimal.optional(),
});
export type Balance = z.infer<typeof balance>;

export const equityErrorCode = z.enum([
  'ip_rejected',
  'invalid_key',
  'unsupported',
  'unavailable',
]);
export type EquityErrorCode = z.infer<typeof equityErrorCode>;

export function isIpRejection(
  exchange: ExchangeId,
  code: string | undefined,
  detail?: string,
): boolean {
  switch (exchange) {
    case 'okx':
      return code === '50110';
    case 'bitget':
      return code === '40018';
    case 'deribit':
      return code === '13009' && detail === 'bad_ip';
    default:
      return false;
  }
}

const REASON_DETAIL_RE = /^[a-z0-9_]{1,48}$/i;

export function reasonDetail(raw: string | undefined): string | undefined {
  return raw && REASON_DETAIL_RE.test(raw) ? raw : undefined;
}

export const accountEquity = z.object({
  accountId: z.string(),
  exchange: exchangeId,
  simulated: z.boolean(),
  apiKeyMasked: z.string().optional(),
  readOnly: z.boolean().optional(),
  equityUsd: decimal.optional(),
  coinBalances: z
    .array(z.object({ currency: z.string(), available: decimal }))
    .optional(),
  balances: z.array(balance).optional(),
  equityError: equityErrorCode.optional(),
});
export type AccountEquity = z.infer<typeof accountEquity>;

export const todayPnlView = z.discriminatedUnion('status', [
  z.object({
    status: z.literal('ok'),
    pnlUsd: decimal,
    sinceTs: z.number(),
    transfers: z.discriminatedUnion('known', [
      z.object({ known: z.literal(true), netUsd: decimal }),
      z.object({ known: z.literal(false) }),
    ]),
    excluded: z.object({
      added: z.number().int(),
      removed: z.number().int(),
      failed: z.number().int(),
    }),
  }),
  z.object({ status: z.literal('no_baseline') }),
  z.object({ status: z.literal('no_live') }),
]);
export type TodayPnlView = z.infer<typeof todayPnlView>;

export const portfolioSummary = z.object({
  totalUsd: decimal,
  accounts: z.array(accountEquity),
  todayPnl: todayPnlView,
  egressIps: z.array(z.string()).optional(),
});
export type PortfolioSummary = z.infer<typeof portfolioSummary>;

export const position = z.object({
  ref: instrumentRef,
  side: z.enum(['long', 'short']),
  quantity: decimal,
  contracts: decimal.optional(),
  notionalUsd: decimal.optional(),
  entryPrice: decimal,
  markPrice: decimal,
  unrealizedPnl: decimal,
  unrealizedPnlRatio: decimal.optional(),
  unrealizedPnlUsd: decimal.optional(),
  realizedPnl: decimal.optional(),
  realizedPnlUsd: decimal.optional(),
  realizedPnlParts: z
    .object({ closingPnl: decimal, funding: decimal, fee: decimal })
    .optional(),
  leverage: z.number().optional(),
  marginMode: z.enum(['cross', 'isolated']).optional(),
  liquidationPrice: decimal.optional(),
  breakEvenPrice: decimal.optional(),
  marginUsed: decimal.optional(),
  openedTs: timestampMs.optional(),
  ts: timestampMs,
});
export type Position = z.infer<typeof position>;

export const accountPositions = z.object({
  accountId: z.string(),
  exchange: exchangeId,
  simulated: z.boolean(),
  positions: z.array(position),
  syncedAt: timestampMs.optional(),
  error: equityErrorCode.optional(),
});
export type AccountPositions = z.infer<typeof accountPositions>;

export const positionsSummary = z.object({
  accounts: z.array(accountPositions),
});
export type PositionsSummary = z.infer<typeof positionsSummary>;

export const apiKeyCheckResult = z.object({
  valid: z.boolean(),
  reason: z
    .object({
      code: z.string().optional(),
      message: z.string().optional(),
      detail: z.string().optional(),
      ipRejected: z.boolean().optional(),
      egressIps: z.array(z.string()).optional(),
    })
    .optional(),
  permissions: z.object({
    read: z.boolean(),
    trade: z.boolean(),
    withdraw: z.boolean(),
    transfer: z.boolean().optional(),
    manageAccount: z.boolean().optional(),
  }),
  ipWhitelisted: z.union([z.boolean(), z.literal('unknown')]),
  ipWhitelist: z
    .object({ entries: z.array(z.string()), complete: z.boolean() })
    .optional(),
  accountId: z.string().optional(),
  accountKind: z.enum(['master', 'sub']).optional(),
  masterAccountId: z.string().optional(),
  brokerAffiliation: z.enum(['self', 'other', 'none', 'unknown']).optional(),
  channelCode: z.string().optional(),
  accountMode: z.enum(['classic', 'uta']).optional(),
  unknownScopes: z.array(z.string()).optional(),
});
export type ApiKeyCheckResult = z.infer<typeof apiKeyCheckResult>;

export function hasBlockedPermissions(check: ApiKeyCheckResult): boolean {
  return check.permissions.withdraw || (check.unknownScopes?.length ?? 0) > 0;
}

const IPV4_LITERAL = /^\d{1,3}(?:\.\d{1,3}){3}$/;
const IPV6_LITERAL = /^[0-9a-fA-F:]+$/;
function isPlainIp(v: string): boolean {
  return IPV4_LITERAL.test(v) || (v.includes(':') && IPV6_LITERAL.test(v));
}

export function missingEgressIps(
  check: ApiKeyCheckResult,
  egressIps: string[],
): string[] {
  if (egressIps.length === 0) return [];
  if (check.ipWhitelisted !== true) return [];
  const wl = check.ipWhitelist;
  if (!wl?.complete) return [];
  const entries = wl.entries.map((e) => e.trim()).filter(Boolean);
  if (entries.length === 0) return [];
  const listed = new Set(entries);
  const missing = egressIps.filter((ip) => !listed.has(ip.trim()));
  if (missing.length === 0) return [];
  return entries.every(isPlainIp) ? missing : [];
}
