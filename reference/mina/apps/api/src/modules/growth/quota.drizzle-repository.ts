import type { MembershipSource, QuotaKind } from '@mina/contracts/modules/growth'
import { sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import type { QuotaCharge, QuotaRepository, QuotaUsageSnapshot, TaskQuotaKind } from './quota.repository'

/** Fixed identifiers per kind; never built from input. */
const columns = {
  image: { used: 'images_used', limit: 'image_limit', remaining: 'image_remaining', granted: 'image_granted' },
  video: { used: 'videos_used', limit: 'video_limit', remaining: 'video_remaining', granted: 'video_granted' },
  token: { used: 'tokens_used', limit: 'token_limit', remaining: 'token_remaining', granted: 'token_granted' },
} as const
const ident = (name: string) => sql.raw(name)
/** A call's overrun spreads over at most this many reward grants before the window takes the rest. */
const MAX_GRANTS_PER_SPEND = 8

/**
 * The tier an account is on right now: its own while unexpired, otherwise the default — unless a
 * membership is required, in which case there is no tier and the statement matches nothing.
 */
const tierCte = (accountId: string, requireMembership: boolean) => sql`tier as (
  select t.window_hours, t.image_limit, t.video_limit, t.token_limit
  from membership_tiers t
  where t.id = coalesce(
    (select a.membership_tier_id from accounts a where a.id = ${accountId}
      and (a.membership_expires_at is null or a.membership_expires_at > now())),
    ${requireMembership ? sql`null` : sql`(select d.id from membership_tiers d where d.is_default limit 1)`})
)`

const hasMembershipSql = (accountId: string) => sql`exists (select 1 from accounts a where a.id = ${accountId}
  and a.membership_tier_id is not null and (a.membership_expires_at is null or a.membership_expires_at > now()))`
/** Reward grants are spent only on top of a membership when one is required. */
const grantGate = (accountId: string, requireMembership: boolean) => requireMembership ? sql`and ${hasMembershipSql(accountId)}` : sql``

/** The usage row, locked, so `expired` and the counters are the latest committed values. */
const curCte = (accountId: string) => sql`cur as (
  select u.account_id, u.tokens_used, u.window_ends_at <= now() as expired
  from account_quota_usage u where u.account_id = ${accountId} for update
)`

/** A counter as it stands once a closed window has been reset. */
const base = (column: string) => sql`(case when cur.expired then 0 else u.${ident(column)} end)`

/** Resets every counter when the window has closed, then adds `delta` to the chosen one. */
const windowAssignments = (kind: QuotaKind, delta: SQL) => sql`
  window_started_at = case when cur.expired then now() else u.window_started_at end,
  window_ends_at = case when cur.expired then now() + make_interval(hours => tier.window_hours) else u.window_ends_at end,
  images_used = ${base('images_used')}${kind === 'image' ? sql` + ${delta}` : sql``},
  videos_used = ${base('videos_used')}${kind === 'video' ? sql` + ${delta}` : sql``},
  tokens_used = ${base('tokens_used')}${kind === 'token' ? sql` + ${delta}` : sql``},
  updated_at = now()`

const iso = (value: unknown): string | undefined =>
  value === null || value === undefined ? undefined : new Date(value as string | Date).toISOString()
/**
 * Timestamps leave the database as ISO-8601 UTC text ending in `Z`, with microseconds, so
 * they satisfy the contracts' datetime format and still compare exactly when cast back.
 * (`to_json` writes `+00:00`, which the task contract once rejected and stalled the scheduler.)
 */
const jsonTime = (expression: SQL) => sql`to_char(${expression} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`

export class DrizzleQuotaRepository implements QuotaRepository {
  constructor(
    private readonly db: MinaDbClient | MinaDbTransaction,
    /** Read on every statement, never cached here. */
    private readonly requireMembership: () => boolean = () => false,
  ) {}

  forTransaction(tx: MinaDbTransaction) { return new DrizzleQuotaRepository(tx, this.requireMembership) }

  async refundOnce(accountId: string, kind: TaskQuotaKind, taskId: string): Promise<void> {
    await this.db.transaction(async tx => {
      const [row] = await tx.execute<{ quota_charge: QuotaCharge }>(sql`
        update tasks set quota_refunded_at = now()
        where id = ${taskId} and account_id = ${accountId} and status in ('failed', 'cancelled')
          and quota_charge is not null and quota_refunded_at is null
          and kind = ${kind === 'video' ? 'video_generation' : 'image_generation'}
        returning quota_charge`)
      if (row) await this.forTransaction(tx).refund(accountId, kind, 1, row.quota_charge)
    })
  }

  async hasMembership(accountId: string): Promise<boolean> {
    const [row] = await this.db.execute<{ member: boolean }>(sql`select ${hasMembershipSql(accountId)} as member`)
    return Boolean(row?.member)
  }

  async ensureDefaultTier(): Promise<void> {
    await this.db.execute(sql`
      insert into membership_tiers (id, name, description, rank, is_default, window_hours)
      select 'tier_default', '基础会员', null, 0, true, 5
      where not exists (select 1 from membership_tiers where is_default)
      on conflict do nothing`)
  }

  async consumeWindow(accountId: string, kind: TaskQuotaKind, amount: number): Promise<QuotaCharge | undefined> {
    const column = columns[kind]
    const statement = sql`with ${tierCte(accountId, this.requireMembership())}, ${curCte(accountId)}
      update account_quota_usage u set ${windowAssignments(kind, sql`${amount}`)}
      from cur, tier
      where u.account_id = cur.account_id
        and (tier.${ident(column.limit)} is null or ${base(column.used)} + ${amount} <= tier.${ident(column.limit)})
      returning ${jsonTime(sql`u.window_started_at`)} as window_started_at`
    const [row] = await this.withUsageRow(accountId, () => this.db.execute<{ window_started_at: string }>(statement))
    return row ? { bucket: 'window', windowStartedAt: row.window_started_at } : undefined
  }

  async consumeGrant(accountId: string, kind: TaskQuotaKind, amount: number): Promise<QuotaCharge | undefined> {
    const remaining = ident(columns[kind].remaining)
    const [row] = await this.db.execute<{ id: string }>(sql`
      update quota_grants g set ${remaining} = g.${remaining} - ${amount}
      from (
        select id from quota_grants
        where account_id = ${accountId} and ${remaining} >= ${amount} and (expires_at is null or expires_at > now())
          ${grantGate(accountId, this.requireMembership())}
        order by expires_at asc nulls last, created_at asc
        limit 1 for update skip locked
      ) s
      where g.id = s.id
      returning g.id`)
    return row ? { bucket: 'grant', grantId: row.id } : undefined
  }

  async hasTokens(accountId: string): Promise<boolean> {
    const [row] = await this.db.execute<{ available: boolean }>(sql`with ${tierCte(accountId, this.requireMembership())}
      select coalesce((
        select tier.token_limit is null
          or coalesce(case when u.window_ends_at <= now() then 0 else u.tokens_used end, 0) < tier.token_limit
        from tier left join account_quota_usage u on u.account_id = ${accountId}
      ), false) or exists (
        select 1 from quota_grants
        where account_id = ${accountId} and token_remaining > 0 and (expires_at is null or expires_at > now())
          ${grantGate(accountId, this.requireMembership())}
      ) as available`)
    return Boolean(row?.available)
  }

  async spendTokens(accountId: string, amount: number): Promise<void> {
    // The window takes what still fits under its limit (all of it when unlimited), opening a new window if the last one closed.
    const fits = sql`(case when tier.token_limit is null then ${amount}::bigint
      else least(${amount}::bigint, greatest(tier.token_limit - ${base('tokens_used')}, 0)) end)`
    const [window] = await this.withUsageRow(accountId, () => this.db.execute<{ taken: string | number }>(sql`
      with ${tierCte(accountId, this.requireMembership())}, ${curCte(accountId)}
      update account_quota_usage u set ${windowAssignments('token', fits)}
      from cur, tier
      where u.account_id = cur.account_id
      returning u.tokens_used - (case when cur.expired then 0 else cur.tokens_used end) as taken`))
    // No tier: a membership is required and the account has none, so there is nothing to count against.
    if (!window) return
    let rest = amount - Number(window.taken)
    // Then rewards, soonest-expiring first; each statement empties one grant or settles the rest.
    for (let grants = 0; rest > 0 && grants < MAX_GRANTS_PER_SPEND; grants++) {
      const [grant] = await this.db.execute<{ taken: string | number }>(sql`
        update quota_grants g set token_remaining = g.token_remaining - least(g.token_remaining, ${rest}::bigint)
        from (
          select id, token_remaining as before from quota_grants
          where account_id = ${accountId} and token_remaining > 0 and (expires_at is null or expires_at > now())
            ${grantGate(accountId, this.requireMembership())}
          order by expires_at asc nulls last, created_at asc
          limit 1 for update skip locked
        ) s
        where g.id = s.id
        returning s.before - g.token_remaining as taken`)
      if (!grant) break
      rest -= Number(grant.taken)
    }
    // The call already happened: what nothing covered still counts, past the window's limit.
    if (rest > 0) {
      await this.db.execute(sql`update account_quota_usage set tokens_used = tokens_used + ${rest}::bigint, updated_at = now()
        where account_id = ${accountId}`)
    }
  }

  async refund(accountId: string, kind: TaskQuotaKind, amount: number, charge: QuotaCharge): Promise<void> {
    if (amount <= 0) return
    const column = columns[kind]
    if (charge.bucket === 'window') {
      // A window that has since closed already started over; there is nothing to give back.
      await this.db.execute(sql`
        update account_quota_usage set ${ident(column.used)} = greatest(${ident(column.used)} - ${amount}, 0), updated_at = now()
        where account_id = ${accountId} and window_started_at = ${charge.windowStartedAt}::timestamptz`)
      return
    }
    await this.db.execute(sql`
      update quota_grants set ${ident(column.remaining)} = least(${ident(column.remaining)} + ${amount}, ${ident(column.granted)})
      where id = ${charge.grantId} and account_id = ${accountId}`)
  }

  async windowEndsAt(accountId: string): Promise<string | undefined> {
    const [row] = await this.db.execute<{ ends_at: string }>(sql`
      select ${jsonTime(sql`window_ends_at`)} as ends_at from account_quota_usage
      where account_id = ${accountId} and window_ends_at > now()`)
    return row?.ends_at
  }

  async snapshot(accountId: string): Promise<QuotaUsageSnapshot> {
    const required = this.requireMembership()
    const [row] = await this.db.execute<{
      tier_id: string | null; name: string | null; description: string | null; is_default: boolean | null; window_hours: number | null
      member: boolean; membership_source: MembershipSource | null
      image_limit: number | null; video_limit: number | null; token_limit: string | number | null; expires_at: string | null
      window_started_at: string | null; window_ends_at: string | null
      images_used: number | null; videos_used: number | null; tokens_used: string | number | null
      bonus_image: string | number; bonus_video: string | number; bonus_token: string | number; bonus_expires_at: string | null
    }>(sql`
      select t.id as tier_id, t.name, t.description, t.is_default, t.window_hours, t.image_limit, t.video_limit, t.token_limit,
        (a.membership_tier_id is not null and (a.membership_expires_at is null or a.membership_expires_at > now())) as member,
        a.membership_source,
        case when t.id = a.membership_tier_id then ${jsonTime(sql`a.membership_expires_at`)} end as expires_at,
        case when u.window_ends_at > now() then ${jsonTime(sql`u.window_started_at`)} end as window_started_at,
        case when u.window_ends_at > now() then ${jsonTime(sql`u.window_ends_at`)} end as window_ends_at,
        u.images_used, u.videos_used, u.tokens_used,
        g.bonus_image, g.bonus_video, g.bonus_token, ${jsonTime(sql`g.bonus_expires_at`)} as bonus_expires_at
      from accounts a
      left join membership_tiers t on t.id = coalesce(
        case when a.membership_expires_at is null or a.membership_expires_at > now() then a.membership_tier_id end,
        ${required ? sql`null` : sql`(select d.id from membership_tiers d where d.is_default limit 1)`})
      left join account_quota_usage u on u.account_id = a.id
      left join lateral (
        select coalesce(sum(image_remaining), 0) as bonus_image, coalesce(sum(video_remaining), 0) as bonus_video,
          coalesce(sum(token_remaining), 0) as bonus_token, min(expires_at) as bonus_expires_at
        from quota_grants
        where account_id = a.id and (expires_at is null or expires_at > now())
          and (image_remaining > 0 or video_remaining > 0 or token_remaining > 0)
      ) g on true
      where a.id = ${accountId}`)
    if (!row) throw new Error('Account not found.')
    if (!row.tier_id && !required) throw new Error('Account has no membership tier.')
    const optional = (value: string | number | null) => value === null ? null : Number(value)
    return {
      access: row.member ? row.membership_source === 'trial' ? 'trial' : 'member' : required ? 'none' : 'default',
      ...(row.tier_id ? { limits: {
        tierId: row.tier_id,
        name: row.name!,
        ...(row.description ? { description: row.description } : {}),
        isDefault: row.is_default!,
        windowHours: row.window_hours!,
        imageLimit: optional(row.image_limit),
        videoLimit: optional(row.video_limit),
        tokenLimit: optional(row.token_limit),
        ...(row.expires_at ? { expiresAt: iso(row.expires_at)! } : {}),
      } } : {}),
      ...(row.window_started_at && row.window_ends_at ? { window: {
        startedAt: iso(row.window_started_at)!,
        endsAt: iso(row.window_ends_at)!,
        imagesUsed: Number(row.images_used ?? 0),
        videosUsed: Number(row.videos_used ?? 0),
        tokensUsed: Number(row.tokens_used ?? 0),
      } } : {}),
      bonus: {
        image: Number(row.bonus_image),
        video: Number(row.bonus_video),
        token: Number(row.bonus_token),
        ...(row.bonus_expires_at ? { nextExpiresAt: iso(row.bonus_expires_at)! } : {}),
      },
    }
  }

  /**
   * The counters live in one row per account, created on first use. Creating it with a
   * window that has already ended lets the same statement open the first real window.
   */
  private async withUsageRow<T>(accountId: string, run: () => Promise<T[]>): Promise<T[]> {
    const rows = await run()
    if (rows.length) return rows
    // No row back means "out of allowance" or "no row yet". Make sure the row exists and ask
    // once more: a concurrent first use may have created it, which must not read as "out".
    // The placeholder's window ended at -infinity, so every statement — whatever its own
    // `now()` — sees it as closed and opens the real window. Ending it at the inserter's
    // `now()` let a statement whose transaction began a moment earlier count into the
    // placeholder, and the next reset lost that unit: one over the limit.
    await this.db.execute(sql`
      insert into account_quota_usage (account_id, window_started_at, window_ends_at)
      values (${accountId}, '-infinity', '-infinity')
      on conflict (account_id) do nothing`)
    return run()
  }
}
