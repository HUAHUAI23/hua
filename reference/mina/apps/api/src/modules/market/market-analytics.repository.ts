/**
 * Market analytics read only the daily statistics (and, for conversion, two indexed tables) with
 * a statement timeout, so a wide range never scans the sales history.
 */
import { sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'

export interface MarketAnalyticsRows {
  summary: { gross: number; commission: number; sellerIncome: number; refunds: number; orders: number; freeClaims: number; trialAccounts: number }
  buyers: number
  converted: number
  trend: Array<{ day: string; gross: number; commission: number; orders: number }>
  topListings: Array<{ id: string; title: string; orders: number; gross: number }>
  topSellers: Array<{ accountId: string; name: string; orders: number; gross: number }>
  pendingSettlement: number
}

export class MarketAnalyticsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async read(from: string, to: string): Promise<MarketAnalyticsRows> {
    return this.db.transaction(async tx => {
      await tx.execute(sql`set local statement_timeout = '4s'`)
      const range = sql`day between ${from}::date and ${to}::date`
      const statsRange = sql`s.day between ${from}::date and ${to}::date`
      const [summary] = await tx.execute<{ gross: string; commission: string; seller_income: string; refunds: string; orders: number; free_claims: number; trial_accounts: number }>(sql`
        select coalesce(sum(gross), 0) as gross, coalesce(sum(commission), 0) as commission, coalesce(sum(seller_income), 0) as seller_income,
          coalesce(sum(refund_amount), 0) as refunds, coalesce(sum(orders), 0)::int as orders, coalesce(sum(free_claims), 0)::int as free_claims,
          coalesce(sum(trial_accounts), 0)::int as trial_accounts
        from market_listing_daily_stats where ${range}`)
      const trend = await tx.execute<{ day: string; gross: string; commission: string; orders: number }>(sql`
        select d::date::text as day, coalesce(sum(s.gross), 0) as gross, coalesce(sum(s.commission), 0) as commission, coalesce(sum(s.orders), 0)::int as orders
        from generate_series(${from}::date, ${to}::date, interval '1 day') d
        left join market_listing_daily_stats s on s.day = d::date
        group by d order by d`)
      const topListings = await tx.execute<{ id: string; title: string; orders: number; gross: string }>(sql`
        select s.listing_id as id, l.title, sum(s.ranked_orders)::int as orders, sum(s.gross) as gross
        from market_listing_daily_stats s join market_listings l on l.id = s.listing_id
        where ${statsRange}
        group by s.listing_id, l.title order by sum(s.ranked_orders) desc, sum(s.gross) desc limit 10`)
      const topSellers = await tx.execute<{ account_id: string; name: string; orders: number; gross: string }>(sql`
        select s.seller_account_id as account_id, coalesce(u.display_name, u.username, a.name) as name, sum(s.ranked_orders)::int as orders, sum(s.gross) as gross
        from market_listing_daily_stats s join accounts a on a.id = s.seller_account_id left join users u on u.id = a.owner_user_id
        where ${statsRange}
        group by s.seller_account_id, u.display_name, u.username, a.name order by sum(s.gross) desc limit 10`)
      const [buyers] = await tx.execute<{ count: number }>(sql`
        select count(distinct buyer_account_id)::int as count from market_purchases
        where created_at >= ${from}::date::timestamp at time zone 'UTC' and created_at < (${to}::date + 1)::timestamp at time zone 'UTC'`)
      // Accounts that first tried a listing in the range and bought that same listing in the range.
      const [converted] = await tx.execute<{ count: number }>(sql`
        select count(*)::int as count from market_trial_usage t
        where t.first_used_at >= ${from}::date::timestamp at time zone 'UTC' and t.first_used_at < (${to}::date + 1)::timestamp at time zone 'UTC'
          and exists (select 1 from market_purchases p where p.buyer_account_id = t.account_id and p.listing_id = t.listing_id
            and p.created_at >= t.first_used_at and p.created_at < (${to}::date + 1)::timestamp at time zone 'UTC')`)
      const [pending] = await tx.execute<{ sum: string }>(sql`select coalesce(sum(seller_amount), 0) as sum from market_purchases where settlement_status = 'pending'`)
      return {
        summary: {
          gross: Number(summary?.gross ?? 0), commission: Number(summary?.commission ?? 0), sellerIncome: Number(summary?.seller_income ?? 0),
          refunds: Number(summary?.refunds ?? 0), orders: summary?.orders ?? 0, freeClaims: summary?.free_claims ?? 0, trialAccounts: summary?.trial_accounts ?? 0,
        },
        buyers: buyers?.count ?? 0,
        converted: converted?.count ?? 0,
        trend: trend.map(row => ({ day: row.day, gross: Number(row.gross), commission: Number(row.commission), orders: row.orders })),
        topListings: topListings.map(row => ({ id: row.id, title: row.title, orders: row.orders, gross: Number(row.gross) })),
        topSellers: topSellers.map(row => ({ accountId: row.account_id, name: row.name, orders: row.orders, gross: Number(row.gross) })),
        pendingSettlement: Number(pending?.sum ?? 0),
      }
    })
  }
}
