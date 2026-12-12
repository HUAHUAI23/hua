import { sql } from 'drizzle-orm'
import { UserActivityOverviewSchema, UserActivityUsersResponseSchema, UserActivityVisitUsersResponseSchema, type UserActivityUserQuery, type UserActivityVisitUsersQuery } from '@mina/contracts/modules/admin'
import type { MinaDbClient } from '../../db/client'
import type { UserActivityRepository, UserActivityWindow } from './user-activity.repository'

const STATEMENT_TIMEOUT = '4s'

export class DrizzleUserActivityRepository implements UserActivityRepository {
  constructor(private readonly db: MinaDbClient) {}

  async overview(w: UserActivityWindow) {
    const [item] = await this.db.transaction(async tx => {
      await tx.execute(sql`select set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`)
      return tx.execute<{ item: unknown }>(sql`
        with bounds as (
          select ${w.from}::date as first_day, ${w.to}::date as last_day,
            ${w.from}::date::timestamp at time zone 'UTC' as lo,
            (${w.to}::date + 1)::timestamp at time zone 'UTC' as hi,
            ${w.asOf}::timestamptz as stamp
        ), visits as (
          select v.user_id, v.visit_date as day
          from user_activity_visits v join users u on u.id = v.user_id, bounds b
          where u.deleted_at is null and v.visit_date >= b.first_day and v.visit_date <= b.last_day
            and v.first_visited_at <= b.stamp
        ), new_user_daily as (
          select (u.created_at at time zone 'UTC')::date as day, count(*)::int as new_users
          from users u, bounds b where u.deleted_at is null and u.created_at >= b.lo and u.created_at < b.hi and u.created_at <= b.stamp
          group by (u.created_at at time zone 'UTC')::date
        ), task_daily as (
          select a.owner_user_id as user_id, (t.created_at at time zone 'UTC')::date as day,
            count(*) filter (where t.kind = 'image_generation')::int as image_tasks,
            count(*) filter (where t.kind = 'video_generation')::int as video_tasks,
            count(*) filter (where t.status = 'succeeded')::int as succeeded_tasks,
            count(*)::int as total_tasks
          from tasks t join accounts a on a.id = t.account_id join users u on u.id = a.owner_user_id, bounds b
          where a.deleted_at is null and u.deleted_at is null and t.kind in ('image_generation', 'video_generation')
            and t.created_at >= b.lo and t.created_at < b.hi and t.created_at <= b.stamp
          group by a.owner_user_id, (t.created_at at time zone 'UTC')::date
        ), ai_daily as (
          select a.owner_user_id as user_id, (c.started_at at time zone 'UTC')::date as day, count(*)::int as ai_calls
          from agent_llm_calls c join accounts a on a.id = c.account_id join users u on u.id = a.owner_user_id, bounds b
          where a.deleted_at is null and u.deleted_at is null and c.started_at >= b.lo and c.started_at < b.hi and c.started_at <= b.stamp
            and c.finish_reason is not null and c.finish_reason <> 'pending'
          group by a.owner_user_id, (c.started_at at time zone 'UTC')::date
        ), active_daily as (
          select user_id, day from task_daily where total_tasks > 0
          union
          select user_id, day from ai_daily where ai_calls > 0
        ), visitor_counts as (
          select day, count(distinct user_id)::int as website_visitors from visits group by day
        ), active_counts as (
          select day, count(distinct user_id)::int as active_users from active_daily group by day
        ), daily as (
          select g.day::date as day,
            coalesce(v.website_visitors, 0)::int as website_visitors,
            coalesce(a.active_users, 0)::int as active_users,
            coalesce(n.new_users, 0)::int as new_users
          from bounds b cross join generate_series(b.first_day::timestamp, b.last_day::timestamp, interval '1 day') g(day)
          left join visitor_counts v on v.day = g.day::date
          left join active_counts a on a.day = g.day::date
          left join new_user_daily n on n.day = g.day::date
        ), totals as (
          select (select count(distinct user_id)::int from visits) as visitor_users,
            (select count(distinct user_id)::int from active_daily) as active_users,
            (select count(distinct v.user_id)::int from (select distinct user_id from visits) v
              join (select distinct user_id from active_daily) a on a.user_id = v.user_id) as both_users
            , (select count(*)::int from users u, bounds b where u.deleted_at is null and u.created_at >= b.lo and u.created_at < b.hi and u.created_at <= b.stamp) as new_users
        ), task_totals as (
          select coalesce(sum(image_tasks), 0)::int as image_tasks, coalesce(sum(video_tasks), 0)::int as video_tasks,
            coalesce(sum(succeeded_tasks), 0)::int as succeeded_tasks, coalesce(sum(total_tasks), 0)::int as total_tasks
          from task_daily
        ), ai_totals as (select coalesce(sum(ai_calls), 0)::int as ai_calls from ai_daily),
        recharge_totals as (
          select coalesce(sum(t.payment_amount), 0)::numeric as amount, count(distinct a.owner_user_id)::int as users
          from billing_top_ups t join accounts a on a.id = t.account_id join users u on u.id = a.owner_user_id, bounds b
          where t.status = 'succeeded' and t.completed_at >= b.lo and t.completed_at < b.hi and t.completed_at <= b.stamp and a.deleted_at is null and u.deleted_at is null
        )
        select jsonb_build_object(
          'asOf', ${w.asOf}::text, 'from', ${w.from}::text, 'to', ${w.to}::text, 'timeZone', 'UTC',
          'summary', jsonb_build_object(
            'websiteVisitors', coalesce((select visitor_users from totals), 0),
            'activeUsers', coalesce((select active_users from totals), 0),
            'newUsers', coalesce((select new_users from totals), 0),
            'visitorToUseRate', (select both_users::float / nullif(visitor_users, 0) from totals),
            'imageTasks', (select image_tasks from task_totals), 'videoTasks', (select video_tasks from task_totals),
            'succeededTasks', (select succeeded_tasks from task_totals), 'totalTasks', (select total_tasks from task_totals),
            'taskSuccessRate', (select succeeded_tasks::float / nullif(total_tasks, 0) from task_totals),
            'aiCalls', (select ai_calls from ai_totals), 'rechargeAmount', (select amount from recharge_totals),
            'rechargeCurrency', 'CNY', 'rechargeUsers', (select users from recharge_totals)
          ),
          'trend', (select coalesce(jsonb_agg(jsonb_build_object('date', to_char(d.day, 'YYYY-MM-DD'),
            'websiteVisitors', d.website_visitors, 'activeUsers', d.active_users, 'newUsers', d.new_users) order by d.day), '[]'::jsonb) from daily d)
        ) as item
      `)
    }, { accessMode: 'read only' })
    return UserActivityOverviewSchema.parse(item?.item)
  }

  async users(q: UserActivityUserQuery, asOf: string) {
    const pattern = q.q ? `%${q.q.replace(/[\\%_]/g, value => `\\${value}`)}%` : undefined
    let cursorValue: number | undefined
    let cursorId: string | undefined
    if (q.cursor) {
      try {
        const cursor = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()) as { sort: string; direction: string; value: number; id: string; asOf: string }
        if (cursor.sort !== q.sort || cursor.direction !== q.direction || !Number.isFinite(cursor.value) || !cursor.id || cursor.asOf !== asOf) throw new Error()
        cursorValue = cursor.value; cursorId = cursor.id
      } catch { throw new Error('Invalid user activity cursor.') }
    }
    const comparison = q.direction === 'asc' ? sql`>` : sql`<`
    const direction = q.direction === 'asc' ? sql`asc` : sql`desc`
    const [row] = await this.db.transaction(async tx => {
      await tx.execute(sql`select set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`)
      return tx.execute<{ items: unknown[] }>(sql`
        with bounds as (
          select ${q.from}::date::timestamp at time zone 'UTC' as lo,
            (${q.to}::date + 1)::timestamp at time zone 'UTC' as hi,
            ${asOf}::timestamptz as stamp, (${asOf}::timestamptz - interval '30 days') as recharge_from
        ), activity_rows as (
          select a.owner_user_id as user_id, (t.created_at at time zone 'UTC')::date as day, t.created_at as happened_at,
            (t.kind = 'image_generation')::int as image_tasks, (t.kind = 'video_generation')::int as video_tasks, 0::int as ai_calls
          from tasks t join accounts a on a.id = t.account_id join users u on u.id = a.owner_user_id, bounds b
          where a.deleted_at is null and u.deleted_at is null and t.kind in ('image_generation', 'video_generation')
            and t.created_at >= b.lo and t.created_at < b.hi and t.created_at <= b.stamp
          union all
          select a.owner_user_id, (c.started_at at time zone 'UTC')::date, c.started_at, 0, 0, 1
          from agent_llm_calls c join accounts a on a.id = c.account_id join users u on u.id = a.owner_user_id, bounds b
          where a.deleted_at is null and u.deleted_at is null and c.started_at >= b.lo and c.started_at < b.hi and c.started_at <= b.stamp
            and c.finish_reason is not null and c.finish_reason <> 'pending'
        ), activity as (
          select user_id, count(distinct day)::int as active_days, max(happened_at) as last_active_at,
            sum(image_tasks)::int as image_tasks, sum(video_tasks)::int as video_tasks, sum(ai_calls)::int as ai_calls
          from activity_rows group by user_id
        ), recharge as (
          select a.owner_user_id as user_id, sum(t.payment_amount)::numeric as amount
          from billing_top_ups t join accounts a on a.id = t.account_id join users u on u.id = a.owner_user_id, bounds b
          where t.status = 'succeeded' and t.completed_at >= b.recharge_from and t.completed_at <= b.stamp and a.deleted_at is null and u.deleted_at is null
          group by a.owner_user_id
        ), candidates as (
          select u.id, coalesce(u.display_name, u.username, u.email, u.phone, u.id) as name,
            u.email, u.phone, act.last_active_at, act.active_days, act.image_tasks, act.video_tasks, act.ai_calls,
            coalesce(r.amount, 0)::numeric as recharge_amount,
            case ${q.sort}
              when 'lastActiveAt' then extract(epoch from act.last_active_at)::numeric
              when 'activeDays' then act.active_days::numeric
              when 'imageTasks' then act.image_tasks::numeric
              when 'videoTasks' then act.video_tasks::numeric
              when 'aiCalls' then act.ai_calls::numeric
              else coalesce(r.amount, 0)::numeric
            end as sort_value
          from activity act join users u on u.id = act.user_id
          left join recharge r on r.user_id = u.id
          where u.deleted_at is null
            and (${pattern ?? null}::text is null or u.display_name ilike ${pattern ?? ''}
              or u.username ilike ${pattern ?? ''} or u.email ilike ${pattern ?? ''}
              or u.phone ilike ${pattern ?? ''} or u.id ilike ${pattern ?? ''})
        ), filtered as (
          select * from candidates where ${cursorValue ?? null}::numeric is null or sort_value ${comparison} ${cursorValue ?? 0}::numeric
            or (sort_value = ${cursorValue ?? 0}::numeric and id ${comparison} ${cursorId ?? ''})
        )
        select coalesce(jsonb_agg(item order by sort_value ${direction}, id ${direction}), '[]'::jsonb) as items from (
          select id, sort_value, jsonb_build_object('_sortValue', sort_value, 'id', id, 'name', name, 'email', email, 'phone', phone,
            'lastActiveAt', last_active_at, 'activeDays', active_days, 'imageTasks', image_tasks,
            'videoTasks', video_tasks, 'aiCalls', ai_calls, 'recharge30dAmount', recharge_amount) as item
          from filtered order by sort_value ${direction}, id ${direction} limit ${q.limit + 1}
        ) page
      `)
    }, { accessMode: 'read only' })
    const all = row?.items ?? []
    const items = all.slice(0, q.limit).map(item => {
      const normalized = { ...(item as Record<string, unknown>) }
      if (typeof normalized.lastActiveAt === 'string') normalized.lastActiveAt = new Date(normalized.lastActiveAt).toISOString()
      return normalized
    })
    let nextCursor: string | undefined
    if (all.length > q.limit) {
      const last = all[q.limit - 1] as Record<string, unknown>
      const sortValue = Number(last._sortValue)
      const id = String(last.id)
      nextCursor = Buffer.from(JSON.stringify({ sort: q.sort, direction: q.direction, value: sortValue, id, asOf })).toString('base64url')
    }
    return UserActivityUsersResponseSchema.parse({ asOf, items, ...(nextCursor ? { nextCursor } : {}) })
  }

  async recordVisit(userId: string) {
    await this.db.execute(sql`insert into user_activity_visits (user_id, visit_date)
      values (${userId}, (now() at time zone 'UTC')::date) on conflict (user_id, visit_date) do nothing`)
  }

  async visitUsers(q: UserActivityVisitUsersQuery) {
    const pattern = q.q ? `%${q.q.replace(/[\\%_]/g, value => `\\${value}`)}%` : undefined
    let cursorAt: string | undefined
    let cursorId: string | undefined
    if (q.cursor) {
      try { const cursor = JSON.parse(Buffer.from(q.cursor, 'base64url').toString()) as { at: string; id: string; date: string }
        if (cursor.date !== q.date || !cursor.at || !cursor.id) throw new Error()
        cursorAt = cursor.at; cursorId = cursor.id
      } catch { throw new Error('Invalid visitor cursor.') }
    }
    const [row] = await this.db.transaction(async tx => {
      await tx.execute(sql`select set_config('statement_timeout', ${STATEMENT_TIMEOUT}, true)`)
      return tx.execute<{ items: unknown[] }>(sql`
      select coalesce(jsonb_agg(item order by first_visited_at asc, id asc), '[]'::jsonb) as items from (
        select u.id, v.first_visited_at, jsonb_build_object('id', u.id,
          'name', coalesce(u.display_name, u.username, u.email, u.phone, u.id), 'email', u.email, 'phone', u.phone,
          'firstVisitedAt', v.first_visited_at) as item
        from user_activity_visits v join users u on u.id = v.user_id
        where v.visit_date = ${q.date}::date and u.deleted_at is null
          and (${pattern ?? null}::text is null or u.display_name ilike ${pattern ?? ''} or u.username ilike ${pattern ?? ''}
            or u.email ilike ${pattern ?? ''} or u.phone ilike ${pattern ?? ''} or u.id ilike ${pattern ?? ''})
          and (${cursorAt ?? null}::timestamptz is null or (v.first_visited_at, u.id) > (${cursorAt ?? '1970-01-01'}::timestamptz, ${cursorId ?? ''}))
        order by v.first_visited_at asc, u.id asc limit ${q.limit + 1}
      ) page
      `)
    }, { accessMode: 'read only' })
    const all = row?.items ?? []
    const items = all.slice(0, q.limit).map(item => ({ ...(item as Record<string, unknown>), firstVisitedAt: new Date(String((item as Record<string, unknown>).firstVisitedAt)).toISOString() }))
    const last = all[q.limit - 1] as Record<string, unknown> | undefined
    const nextCursor = all.length > q.limit && last ? Buffer.from(JSON.stringify({ date: q.date, at: String(last.firstVisitedAt), id: String(last.id) })).toString('base64url') : undefined
    return UserActivityVisitUsersResponseSchema.parse({ date: q.date, items, ...(nextCursor ? { nextCursor } : {}) })
  }
}
