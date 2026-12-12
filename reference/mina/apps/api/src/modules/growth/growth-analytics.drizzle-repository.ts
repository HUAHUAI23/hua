import { sql } from 'drizzle-orm'
import { GrowthOverviewSchema, GrowthMemberListResponseSchema, type GrowthMemberFilter } from '@mina/contracts/modules/growth'
import type { MinaDbClient } from '../../db/client'
import type { GrowthAnalyticsRepository, GrowthAnalyticsWindow } from './growth-analytics.repository'

/** One SQL statement per read gives all aggregates the same PostgreSQL snapshot. */
export class DrizzleGrowthAnalyticsRepository implements GrowthAnalyticsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async overview(w: GrowthAnalyticsWindow) {
    const [row] = await this.db.execute<{ item: unknown }>(sql`
      with bounds as (
        select ${w.from}::date::timestamp at time zone 'UTC' as lo,
          (${w.to}::date + 1)::timestamp at time zone 'UTC' as hi, ${w.asOf}::timestamptz as stamp
      ), scoped as (
        select o.*, m.name as method_name, m.id as method_id, p.status as payment_status
        from membership_orders o join payments p on p.id = o.payment_id
        join payment_methods m on m.id = p.method_id
        where m.environment = ${w.environment}
      ), paid as (
        select o.* from scoped o, bounds b
        where o.status = 'paid' and o.payment_status = 'succeeded' and o.paid_at >= b.lo and o.paid_at < b.hi and o.paid_at <= b.stamp
      ), live as (
        select a.* from accounts a join users u on u.id = a.owner_user_id, bounds b
        where a.deleted_at is null and a.membership_tier_id is not null
          and (a.membership_expires_at is null or a.membership_expires_at > b.stamp)
      ), trend as (
        select to_char(d.day, 'YYYY-MM-DD') as date, coalesce(sum(p.amount_minor), 0)::bigint as amount,
          count(p.id)::int as count
        from bounds b cross join generate_series(${w.from}::date::timestamp, ${w.to}::date::timestamp, interval '1 day') d(day)
        left join paid p on (p.paid_at at time zone 'UTC')::date = d.day::date group by d.day order by d.day
      ), first_paid as (
        select account_id, min(paid_at) as first_at from scoped where status = 'paid' and payment_status = 'succeeded' group by account_id
      ), closed as (
        select count(*) filter (where status = 'paid' and payment_status = 'succeeded') as paid,
          count(*) filter (where status <> 'pending') as total
        from scoped, bounds b where created_at >= b.lo and created_at < b.hi and created_at <= b.stamp
      ), tier_stats as (
        select t.id, t.name, (select count(*) from live l where l.membership_tier_id = t.id)::int as members,
          coalesce((select sum(p.amount_minor) from paid p where p.tier_id = t.id), 0)::bigint as amount
        from membership_tiers t
        union all
        select 'removed:' || p.tier_name, p.tier_name, 0, sum(p.amount_minor)::bigint from paid p where p.tier_id is null group by p.tier_name
      ), methods as (
        select method_id, method_name, count(*)::int as count, sum(amount_minor)::bigint as amount from paid group by method_id, method_name
      )
      select jsonb_build_object(
        'asOf', ${w.asOf}::text, 'from', ${w.from}::text, 'to', ${w.to}::text, 'timeZone', 'UTC', 'currency', 'CNY', 'environment', ${w.environment}::text,
        'summary', jsonb_build_object(
          'amountMinor', coalesce((select sum(amount_minor) from paid), 0), 'paidOrderCount', (select count(*) from paid),
          'newPaidMemberCount', (select count(*) from first_paid f, bounds b where f.first_at >= b.lo and f.first_at < b.hi and f.first_at <= b.stamp),
          'activeMemberCount', (select count(*) from live), 'trialMemberCount', (select count(*) from live where membership_source = 'trial'),
          'expiringMemberCount', (select count(*) from live, bounds b where membership_expires_at <= b.stamp + interval '7 days'),
          'pendingOrderCount', (select count(*) from scoped, bounds b where status = 'pending' and expires_at > b.stamp),
          'paymentSuccessRate', (select paid::float / nullif(total, 0) from closed)
        ),
        'trend', (select coalesce(jsonb_agg(jsonb_build_object('date', date, 'amountMinor', amount, 'orderCount', count) order by date), '[]') from trend),
        'tiers', (select coalesce(jsonb_agg(jsonb_build_object('id', id, 'name', name, 'memberCount', members, 'amountMinor', amount) order by members desc, name), '[]') from tier_stats where members > 0 or amount > 0),
        'methods', (select coalesce(jsonb_agg(jsonb_build_object('id', method_id, 'name', method_name, 'orderCount', count, 'amountMinor', amount) order by amount desc), '[]') from methods)
      ) as item
    `)
    return GrowthOverviewSchema.parse(row?.item)
  }

  async members(q: GrowthMemberFilter, asOf: string) {
    const pattern = q.q ? `%${q.q.replace(/[\\%_]/g, v => `\\${v}`)}%` : undefined
    const active = sql`(a.membership_expires_at is null or a.membership_expires_at > ${asOf}::timestamptz)`
    const status = q.status === 'active' ? active
      : q.status === 'expiring' ? sql`a.membership_expires_at > ${asOf}::timestamptz and a.membership_expires_at <= ${asOf}::timestamptz + interval '7 days'`
      : q.status === 'expired' ? sql`a.membership_expires_at <= ${asOf}::timestamptz`
      : q.status === 'permanent' ? sql`a.membership_expires_at is null` : sql`true`
    const [row] = await this.db.execute<{ items: unknown[] }>(sql`
      select coalesce(jsonb_agg(item order by id desc), '[]') as items from (
        select a.id, jsonb_strip_nulls(jsonb_build_object(
          'id', a.id, 'userId', u.id, 'name', coalesce(u.display_name, u.username, u.email, u.phone, u.id),
          'email', u.email, 'phone', u.phone, 'tierId', a.membership_tier_id, 'tierName', t.name, 'source', a.membership_source,
          'startsAt', (select min(mp.starts_at) from membership_periods mp where mp.account_id = a.id and mp.superseded_at is null and mp.tier_id = a.membership_tier_id),
          'expiresAt', a.membership_expires_at,
          'status', case when a.membership_expires_at is null then 'permanent'
            when a.membership_expires_at <= ${asOf}::timestamptz then 'expired'
            when a.membership_expires_at <= ${asOf}::timestamptz + interval '7 days' then 'expiring' else 'active' end,
          'lastPaidAt', last_order.paid_at, 'lastPaidAmountMinor', last_order.amount_minor
        )) as item
        from accounts a join users u on u.id = a.owner_user_id join membership_tiers t on t.id = a.membership_tier_id
        left join lateral (
          select o.paid_at, o.amount_minor from membership_orders o join payments p on p.id = o.payment_id
          join payment_methods m on m.id = p.method_id
          where o.account_id = a.id and o.status = 'paid' and p.status = 'succeeded' and m.environment = 'production'
          order by o.paid_at desc, o.id desc limit 1
        ) last_order on true
        where a.deleted_at is null and ${status}
          and ${q.cursor ? sql`a.id < ${q.cursor}` : sql`true`}
          and ${q.tierId ? sql`a.membership_tier_id = ${q.tierId}` : sql`true`}
          and ${q.source ? sql`a.membership_source = ${q.source}` : sql`true`}
          and ${pattern ? sql`(u.display_name ilike ${pattern} or u.username ilike ${pattern} or u.email ilike ${pattern} or u.phone ilike ${pattern} or u.id ilike ${pattern})` : sql`true`}
        order by a.id desc limit ${q.limit + 1}
      ) page
    `)
    const all = row?.items ?? []
    const items = all.slice(0, q.limit).map(item => {
      const normalized = { ...(item as Record<string, unknown>) }
      for (const key of ['startsAt', 'expiresAt', 'lastPaidAt']) {
        if (typeof normalized[key] === 'string') normalized[key] = new Date(normalized[key]).toISOString()
      }
      return normalized
    })
    return GrowthMemberListResponseSchema.parse({ asOf, items,
      ...(all.length > q.limit ? { nextCursor: (items.at(-1) as { id: string }).id } : {}) })
  }
}
