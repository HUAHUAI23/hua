import type {
  AdminUserAuthEvent,
  AdminUserIpUsage,
  AdminUserListQuery,
  AdminUserSession,
  AdminUserSummary,
} from '@mina/contracts/modules/admin'
import {
  AdminUserAuthEventSchema,
  AdminUserIpUsageSchema,
  AdminUserSessionSchema,
  AdminUserSummarySchema,
} from '@mina/contracts/modules/admin'
import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or, sql, type SQL } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { accounts, authEvents, membershipTiers, sessions, users } from '../../db/schema'
import { adminPhoneSearchTerm, adminUserTextSearchFields } from './admin-user-search'
import type {
  AdminUserListResult,
  AdminUsersRepository,
  BlockAdminUserRecord,
  UnblockAdminUserRecord,
  UpdateAdminUserRiskRecord,
  UpdateAdminUserRoleRecord,
  UpdateAdminUserStatusRecord,
} from './admin-users.repository'

const toIso = (value: Date): string => value.toISOString()

/**
 * Values produced by a raw `sql` fragment bypass Drizzle's column decoder, so a
 * timestamp arrives as the driver's own representation — a string here, not a
 * Date. Column-backed reads still hand back a Date, so both have to be accepted.
 */
const toIsoValue = (value: Date | string): string =>
  value instanceof Date ? value.toISOString() : new Date(value).toISOString()

const escapeLike = (value: string): string => value.replace(/[\\%_]/g, (match) => `\\${match}`)

/** Use the same fields and phone normalization for filtering and every ranking tier. */
const userSearchMatch = (search: string, match: 'exact' | 'prefix' | 'contains'): SQL => {
  const fields = [
    ...adminUserTextSearchFields.map(field => ({ value: users[field], term: search })),
    { value: sql`substring(${users.phone} from 4)`, term: adminPhoneSearchTerm(search) },
  ]
  return or(...fields.map(({ value, term }) => {
    const literal = escapeLike(term)
    const pattern = match === 'exact' ? literal : match === 'prefix' ? `${literal}%` : `%${literal}%`
    return sql`${value} ilike ${pattern} escape '\\'`
  }))!
}

/**
 * The account a user owns. Every user gets exactly one at registration, but the
 * join stays a left join so a half-registered row still lists instead of
 * vanishing from the admin table — an account that failed to create is exactly
 * the kind of thing an administrator is looking for.
 */
const summarySelection = {
  accountCreditBalance: accounts.creditBalance,
  accountId: accounts.id,
  accountRiskStatus: accounts.riskStatus,
  accountStatus: accounts.status,
  aiProcessVisible: users.aiProcessVisible,
  avatarUpdatedAt: users.avatarUpdatedAt,
  blockedAt: users.blockedAt,
  blockedByUserId: users.blockedByUserId,
  blockedReason: users.blockedReason,
  blockedUntil: users.blockedUntil,
  createdAt: users.createdAt,
  displayName: users.displayName,
  email: users.email,
  phone: users.phone,
  id: users.id,
  preferredLocale: users.preferredLocale,
  registeredCity: users.registeredCity,
  registeredCountry: users.registeredCountry,
  registeredIpAddress: users.registeredIpAddress,
  registeredRegion: users.registeredRegion,
  riskStatus: users.riskStatus,
  role: users.role,
  status: users.status,
  updatedAt: users.updatedAt,
  username: users.username,
  lastLoginAt: sql<Date | string | null>`(
    select max(${sessions.createdAt}) from ${sessions} where ${sessions.userId} = ${users.id}
  )`,
  lastLoginCountry: sql<string | null>`(
    select ${sessions.country} from ${sessions}
    where ${sessions.userId} = ${users.id}
    order by ${sessions.createdAt} desc limit 1
  )`,
  lastLoginIpAddress: sql<string | null>`(
    select ${sessions.ipAddress} from ${sessions}
    where ${sessions.userId} = ${users.id}
    order by ${sessions.createdAt} desc limit 1
  )`,
  sessionCount: sql<number>`(
    select count(*) from ${sessions}
    where ${sessions.userId} = ${users.id}
      and ${sessions.revokedAt} is null
      and ${sessions.expiresAt} > now()
  )::int`,
}

/** Read only while growth is on, so with it off the user table runs its original query. */
const membershipSelection = {
  membershipTierId: accounts.membershipTierId,
  membershipExpiresAt: accounts.membershipExpiresAt,
  membershipTierName: sql<string | null>`(
    select ${membershipTiers.name} from ${membershipTiers} where ${membershipTiers.id} = ${accounts.membershipTierId}
  )`,
}

type Columns<T> = {
  [K in keyof T]: K extends 'aiProcessVisible' ? boolean
    : K extends 'accountCreditBalance' ? string | null
    : K extends 'lastLoginAt' ? Date | string | null
      : K extends 'sessionCount' ? number | string
        : K extends 'createdAt' | 'updatedAt' ? Date
          : K extends 'avatarUpdatedAt' | 'blockedAt' | 'blockedUntil' | 'membershipExpiresAt' ? Date | null
            : string | null
}
type SummaryRow = Columns<typeof summarySelection> & Partial<Columns<typeof membershipSelection>>

const summaryFromRow = (row: SummaryRow): AdminUserSummary =>
  AdminUserSummarySchema.parse({
    accountCreditBalance: Number(row.accountCreditBalance ?? 0),
    ...(row.accountId ? { accountId: row.accountId } : {}),
    accountRiskStatus: row.accountRiskStatus ?? 'normal',
    accountStatus: row.accountStatus ?? 'active',
    aiProcessVisible: row.aiProcessVisible === true,
    ...(row.avatarUpdatedAt ? { avatarUpdatedAt: toIso(row.avatarUpdatedAt as Date) } : {}),
    ...(row.blockedAt ? { blockedAt: toIso(row.blockedAt as Date) } : {}),
    ...(row.blockedByUserId ? { blockedByUserId: row.blockedByUserId } : {}),
    ...(row.blockedReason ? { blockedReason: row.blockedReason } : {}),
    ...(row.blockedUntil ? { blockedUntil: toIso(row.blockedUntil as Date) } : {}),
    createdAt: toIso(row.createdAt as Date),
    ...(row.displayName ? { displayName: row.displayName } : {}),
    ...(row.email ? { email: row.email } : {}),
    ...(row.phone ? { phone: row.phone } : {}),
    id: row.id,
    ...(row.lastLoginAt ? { lastLoginAt: toIsoValue(row.lastLoginAt) } : {}),
    ...(row.lastLoginCountry ? { lastLoginCountry: row.lastLoginCountry } : {}),
    ...(row.lastLoginIpAddress ? { lastLoginIpAddress: row.lastLoginIpAddress } : {}),
    // A lapsed assignment is shown as what it is in effect: the default tier.
    ...(row.membershipTierId && (!row.membershipExpiresAt || (row.membershipExpiresAt as Date) > new Date()) ? {
      membershipTierId: row.membershipTierId,
      ...(row.membershipTierName ? { membershipTierName: row.membershipTierName } : {}),
      ...(row.membershipExpiresAt ? { membershipExpiresAt: toIso(row.membershipExpiresAt as Date) } : {}),
    } : {}),
    ...(row.preferredLocale ? { preferredLocale: row.preferredLocale } : {}),
    ...(row.registeredCity ? { registeredCity: row.registeredCity } : {}),
    ...(row.registeredCountry ? { registeredCountry: row.registeredCountry } : {}),
    ...(row.registeredIpAddress ? { registeredIpAddress: row.registeredIpAddress } : {}),
    ...(row.registeredRegion ? { registeredRegion: row.registeredRegion } : {}),
    riskStatus: row.riskStatus,
    role: row.role,
    sessionCount: Number(row.sessionCount),
    status: row.status,
    updatedAt: toIso(row.updatedAt as Date),
    ...(row.username ? { username: row.username } : {}),
  })

/** The four columns that together are one blacklist entry. */
const clearedBlock = {
  blockedAt: null,
  blockedByUserId: null,
  blockedReason: null,
  blockedUntil: null,
} as const

export class DrizzleAdminUsersRepository implements AdminUsersRepository {
  constructor(
    private readonly db: MinaDbClient,
    /** The growth switch: tier columns are joined in only while it is on. */
    private readonly includeMembership: () => boolean = () => false,
  ) {}

  private get selection() {
    return this.includeMembership() ? { ...summarySelection, ...membershipSelection } : summarySelection
  }

  /**
   * The account moves with the user. The login gate reads `users.status`, but
   * the operation guard reads the account's too, so a block written to only one
   * of them stops sign-in while leaving queued work spending credit.
   */
  async blockUser(input: BlockAdminUserRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          blockedAt: new Date(input.now),
          blockedByUserId: input.blockedByUserId,
          blockedReason: input.reason,
          blockedUntil: input.blockedUntil ? new Date(input.blockedUntil) : null,
          status: 'blocked',
          updatedAt: new Date(input.now),
        })
        .where(eq(users.id, input.userId))
      await tx
        .update(accounts)
        .set({ riskReason: input.reason, status: 'blocked', updatedAt: new Date(input.now) })
        .where(eq(accounts.ownerUserId, input.userId))
    })
  }

  async unblockUser(input: UnblockAdminUserRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ ...clearedBlock, status: 'active', updatedAt: new Date(input.now) })
        .where(eq(users.id, input.userId))
      await tx
        .update(accounts)
        .set({
          ...(input.reason === undefined ? {} : { riskReason: input.reason }),
          status: 'active',
          updatedAt: new Date(input.now),
        })
        .where(eq(accounts.ownerUserId, input.userId))
    })
  }

  async releaseExpiredBlocks(nowIso: string): Promise<number> {
    return this.db.transaction(async (tx) => {
      const released = await tx
        .update(users)
        .set({ ...clearedBlock, status: 'active', updatedAt: new Date(nowIso) })
        .where(and(
          eq(users.status, 'blocked'),
          isNotNull(users.blockedUntil),
          lte(users.blockedUntil, new Date(nowIso)),
        ))
        .returning({ id: users.id })

      if (released.length > 0) {
        // `riskReason` is left alone: it is also where the separate risk flow
        // keeps its note, and a lapsed ban is not a reason to erase that.
        await tx
          .update(accounts)
          .set({ status: 'active', updatedAt: new Date(nowIso) })
          .where(inArray(accounts.ownerUserId, released.map((row) => row.id)))
      }
      return released.length
    })
  }

  async countAdmins(): Promise<number> {
    const [row] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .where(and(eq(users.role, 'admin'), isNull(users.deletedAt)))
    return row?.count ?? 0
  }

  async findAccountIdByOwnerUserId(userId: string): Promise<string | undefined> {
    const [row] = await this.db
      .select({ id: accounts.id })
      .from(accounts)
      .where(eq(accounts.ownerUserId, userId))
      .limit(1)
    return row?.id
  }

  async findUserSummary(userId: string): Promise<AdminUserSummary | undefined> {
    const [row] = await this.db
      .select(this.selection)
      .from(users)
      .leftJoin(accounts, eq(accounts.ownerUserId, users.id))
      .where(eq(users.id, userId))
      .limit(1)
    return row ? summaryFromRow(row as SummaryRow) : undefined
  }

  async listAuthEvents(userId: string, limit: number): Promise<AdminUserAuthEvent[]> {
    const rows = await this.db
      .select()
      .from(authEvents)
      .where(eq(authEvents.userId, userId))
      .orderBy(desc(authEvents.createdAt))
      .limit(limit)
    return rows.map((row) =>
      AdminUserAuthEventSchema.parse({
        ...(row.city ? { city: row.city } : {}),
        ...(row.country ? { country: row.country } : {}),
        createdAt: toIso(row.createdAt),
        id: row.id,
        ...(row.ipAddress ? { ipAddress: row.ipAddress } : {}),
        kind: row.kind,
        ...(row.region ? { region: row.region } : {}),
        ...(row.userAgent ? { userAgent: row.userAgent } : {}),
      }),
    )
  }

  /**
   * Distinct addresses the user has been seen from. Sessions and auth events are
   * unioned because they answer different halves of the question: sessions are
   * where the account is actually being used, auth events include the attempts
   * that never became a session.
   */
  async listIpUsage(userId: string, limit: number): Promise<AdminUserIpUsage[]> {
    const rows = await this.db.execute<{
      city: string | null
      country: string | null
      event_count: number
      first_seen_at: Date
      ip_address: string
      last_seen_at: Date
      region: string | null
    }>(sql`
      with seen as (
        select ${sessions.ipAddress} as ip_address, ${sessions.city} as city,
               ${sessions.country} as country, ${sessions.region} as region,
               ${sessions.createdAt} as seen_at
        from ${sessions}
        where ${sessions.userId} = ${userId} and ${sessions.ipAddress} is not null
        union all
        select ${authEvents.ipAddress}, ${authEvents.city},
               ${authEvents.country}, ${authEvents.region}, ${authEvents.createdAt}
        from ${authEvents}
        where ${authEvents.userId} = ${userId} and ${authEvents.ipAddress} is not null
      )
      select ip_address,
             max(city) as city,
             max(country) as country,
             max(region) as region,
             count(*)::int as event_count,
             min(seen_at) as first_seen_at,
             max(seen_at) as last_seen_at
      from seen
      group by ip_address
      order by max(seen_at) desc
      limit ${limit}
    `)

    return [...rows].map((row) =>
      AdminUserIpUsageSchema.parse({
        ...(row.city ? { city: row.city } : {}),
        ...(row.country ? { country: row.country } : {}),
        eventCount: Number(row.event_count),
        firstSeenAt: toIso(new Date(row.first_seen_at)),
        ipAddress: row.ip_address,
        lastSeenAt: toIso(new Date(row.last_seen_at)),
        ...(row.region ? { region: row.region } : {}),
      }),
    )
  }

  async listSessions(userId: string, limit: number): Promise<AdminUserSession[]> {
    const rows = await this.db
      .select()
      .from(sessions)
      .where(eq(sessions.userId, userId))
      .orderBy(desc(sessions.createdAt))
      .limit(limit)
    return rows.map((row) =>
      AdminUserSessionSchema.parse({
        ...(row.city ? { city: row.city } : {}),
        ...(row.country ? { country: row.country } : {}),
        createdAt: toIso(row.createdAt),
        expiresAt: toIso(row.expiresAt),
        id: row.id,
        ...(row.ipAddress ? { ipAddress: row.ipAddress } : {}),
        ...(row.region ? { region: row.region } : {}),
        ...(row.revokedAt ? { revokedAt: toIso(row.revokedAt) } : {}),
        ...(row.userAgent ? { userAgent: row.userAgent } : {}),
      }),
    )
  }

  async listUsers(query: AdminUserListQuery): Promise<AdminUserListResult> {
    const where = this.buildListFilter(query)
    const [totalRow] = await this.db
      .select({ count: sql<number>`count(*)::int` })
      .from(users)
      .leftJoin(accounts, eq(accounts.ownerUserId, users.id))
      .where(where)

    const rows = await this.db
      .select(this.selection)
      .from(users)
      .leftJoin(accounts, eq(accounts.ownerUserId, users.id))
      .where(where)
      .orderBy(...listOrderBy(query.sort, query.search))
      .limit(query.limit)
      .offset(query.offset)

    return {
      items: rows.map((row) => summaryFromRow(row as SummaryRow)),
      totalCount: totalRow?.count ?? 0,
    }
  }

  async revokeUserSessions(userId: string, revokedAtIso: string): Promise<number> {
    const revoked = await this.db
      .update(sessions)
      .set({ revokedAt: new Date(revokedAtIso), revocationReason: 'security' })
      .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
      .returning({ id: sessions.id })
    return revoked.length
  }

  async updateUserRisk(input: UpdateAdminUserRiskRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({ riskStatus: input.riskStatus, updatedAt: new Date(input.updatedAt) })
        .where(eq(users.id, input.userId))
      // The operation guard reads the account's risk too, so the owned account
      // has to move with the user or the block only half-applies.
      await tx
        .update(accounts)
        .set({
          riskReason: input.reason ?? null,
          riskStatus: input.riskStatus,
          updatedAt: new Date(input.updatedAt),
        })
        .where(eq(accounts.ownerUserId, input.userId))
    })
  }

  async updateUserAiProcessVisibility(input: { userId: string; visible: boolean; updatedAt: string }): Promise<void> {
    await this.db.update(users).set({ aiProcessVisible: input.visible, updatedAt: new Date(input.updatedAt) }).where(eq(users.id, input.userId))
  }

  async updateUserRole(input: UpdateAdminUserRoleRecord): Promise<void> {
    await this.db
      .update(users)
      .set({ role: input.role, updatedAt: new Date(input.updatedAt) })
      .where(eq(users.id, input.userId))
  }

  /**
   * The generic status control, which also owns the blacklist record: moving a
   * user to `blocked` here is a permanent ban, and moving them off it clears
   * the entry. Leaving the columns behind would show a released account as
   * still banned on the blacklist page.
   */
  async updateUserStatus(input: UpdateAdminUserStatusRecord): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(users)
        .set({
          ...(input.status === 'blocked'
            ? {
              blockedAt: new Date(input.updatedAt),
              blockedReason: input.reason ?? null,
              blockedUntil: null,
            }
            : clearedBlock),
          status: input.status,
          updatedAt: new Date(input.updatedAt),
        })
        .where(eq(users.id, input.userId))
      await tx
        .update(accounts)
        .set({
          ...(input.reason === undefined ? {} : { riskReason: input.reason }),
          status: input.status,
          updatedAt: new Date(input.updatedAt),
        })
        .where(eq(accounts.ownerUserId, input.userId))
    })
  }

  private buildListFilter(query: AdminUserListQuery): SQL | undefined {
    const conditions: Array<SQL | undefined> = [isNull(users.deletedAt)]

    if (query.search) {
      conditions.push(userSearchMatch(query.search, 'contains'))
    }
    if (query.aiProcess === 'allowed') conditions.push(or(eq(users.role, 'admin'), eq(users.aiProcessVisible, true)))
    if (query.aiProcess === 'denied') conditions.push(and(sql`${users.role} <> 'admin'`, eq(users.aiProcessVisible, false)))
    if (query.role) {
      conditions.push(eq(users.role, query.role))
    }
    if (query.status) {
      conditions.push(eq(users.status, query.status))
    }
    if (query.riskStatus) {
      conditions.push(eq(users.riskStatus, query.riskStatus))
    }
    if (query.block) {
      conditions.push(eq(users.status, 'blocked'))
    }
    if (query.block === 'in_force') {
      conditions.push(sql`(${users.blockedUntil} is null or ${users.blockedUntil} > now())`)
    }
    if (query.block === 'permanent') {
      conditions.push(isNull(users.blockedUntil))
    }
    if (query.block === 'temporary') {
      conditions.push(sql`${users.blockedUntil} > now()`)
    }
    if (query.block === 'expired') {
      conditions.push(sql`${users.blockedUntil} <= now()`)
    }

    return and(...conditions.filter((condition): condition is SQL => condition !== undefined))
  }
}

const listOrderBy = (sort: AdminUserListQuery['sort'], search?: string): SQL[] => [
  // Rank the complete result before LIMIT/OFFSET; the selected sort resolves
  // ties inside a tier, with the existing ID tie-breaker keeping pages stable.
  ...(search ? [sql`case
    when ${userSearchMatch(search, 'exact')} then 0
    when ${userSearchMatch(search, 'prefix')} then 1
    else 2 end`] : []),
  ...listSortOrderBy(sort),
]

const listSortOrderBy = (sort: AdminUserListQuery['sort']): SQL[] => {
  switch (sort) {
    case 'created_asc':
      return [asc(users.createdAt), asc(users.id)]
    case 'last_login_desc':
      return [
        sql`(select max(${sessions.createdAt}) from ${sessions} where ${sessions.userId} = ${users.id}) desc nulls last`,
        desc(users.id),
      ]
    case 'credit_asc':
      return [sql`coalesce(${accounts.creditBalance}, 0) asc`, asc(users.id)]
    case 'credit_desc':
      return [sql`coalesce(${accounts.creditBalance}, 0) desc`, desc(users.id)]
    case 'blocked_desc':
      return [sql`${users.blockedAt} desc nulls last`, desc(users.id)]
    // Whoever comes off the blacklist next, first. A permanent ban has no
    // deadline and sorts to the end rather than to the front as a null would.
    case 'block_expiry_asc':
      return [sql`${users.blockedUntil} asc nulls last`, asc(users.id)]
    default:
      return [desc(users.createdAt), desc(users.id)]
  }
}
