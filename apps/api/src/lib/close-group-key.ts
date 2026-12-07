import { type SQL, sql } from 'drizzle-orm';

interface CloseGroupKeyParts {
  closeOrderId: SQL;
  exchangeAccountId: SQL;
  settlementId: SQL;
  closeFillId: SQL;
  symbol: SQL;
  side: SQL;
  closedAtMs: SQL;
}

function tiers(p: CloseGroupKeyParts): SQL {
  return sql`coalesce(
    'o:' || ${p.closeOrderId},
    'x:' || ${p.exchangeAccountId} || ':' || (
      select f.exchange_order_id from hoko.fills f where f.id = ${p.closeFillId}
    ),
    's:' || ${p.settlementId},
    'f:' || ${p.closeFillId},
    'r:' || ${p.exchangeAccountId} || ':' || ${p.symbol} || ':'
      || ${p.side} || ':' || ${p.closedAtMs}
  )`;
}

export function closeGroupKeySql(v: {
  closeOrderId: string | null;
  exchangeAccountId: string;
  settlementId: string | null;
  closeFillId: string | null;
  symbol: string;
  side: 'long' | 'short';
  closedAtMs: number;
}): SQL {
  return tiers({
    closeOrderId: sql`${v.closeOrderId}::uuid::text`,
    exchangeAccountId: sql`${v.exchangeAccountId}::uuid::text`,
    settlementId: sql`${v.settlementId}::uuid::text`,
    closeFillId: sql`${v.closeFillId}::uuid`,
    symbol: sql`${v.symbol}::text`,
    side: sql`${v.side}::text`,
    closedAtMs: sql`${Math.trunc(v.closedAtMs)}::bigint::text`,
  });
}

export function closeGroupKeyRefreshSql(
  next: { closeOrderId?: string | null; settlementId?: string | null } = {},
): SQL {
  const col = (name: string, override: string | null | undefined): SQL =>
    override === undefined
      ? sql.raw(`${name}::text`)
      : sql`${override}::uuid::text`;
  return tiers({
    closeOrderId: col('close_order_id', next.closeOrderId),
    exchangeAccountId: sql.raw('exchange_account_id::text'),
    settlementId: col('settlement_id', next.settlementId),
    closeFillId: sql.raw('close_fill_id'),
    symbol: sql.raw('symbol'),
    side: sql.raw('side'),
    closedAtMs: sql.raw('(extract(epoch from closed_at) * 1000)::bigint::text'),
  });
}
