import { type SQL, sql } from 'drizzle-orm';

export function lotGroupsSql(lotWhere: SQL): SQL {
  return sql`
    l as (
      select l.id, l.exchange_account_id as acc, l.exchange, l.market_type,
             l.symbol, l.side, l.margin_mode, l.simulated,
             l.open_qty::numeric as qty, l.entry_price::numeric as entry_price,
             l.opened_at, l.source, l.template_id, l.order_id,
             case when l.remaining_qty::numeric > 0 then null
                  else coalesce(
                    (select max(c.closed_at) from hoko.position_lot_closes c
                      where c.lot_id = l.id),
                    l.closed_at, l.opened_at)
             end as ended_at
        from hoko.position_lots l
       where ${lotWhere}
    ),
    s as (
      select l.*,
             max(coalesce(ended_at, 'infinity'::timestamptz)) over (
               partition by acc, market_type, symbol, side, margin_mode
               order by opened_at, id
               rows between unbounded preceding and 1 preceding) as prev_end
        from l
    ),
    g as (
      select s.*,
             sum(case when prev_end is null or opened_at > prev_end then 1 else 0 end)
               over (partition by acc, market_type, symbol, side, margin_mode
                     order by opened_at, id) as pos_no
        from s
    ),
    lp as (
      select g.*,
             first_value(id) over (
               partition by acc, market_type, symbol, side, margin_mode, pos_no
               order by opened_at, id) as pid
        from g
    )`;
}
