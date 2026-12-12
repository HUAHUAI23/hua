import type {
  AdminUserAuthEvent,
  AdminUserBlockFilter,
  AdminUserIpUsage,
  AdminUserListQuery,
  AdminUserSession,
  AdminUserSummary,
} from '@mina/contracts/modules/admin'
import type { Account, User } from '@mina/contracts/modules/accounts'

import type {
  AdminUserListResult,
  AdminUsersRepository,
  BlockAdminUserRecord,
  UnblockAdminUserRecord,
  UpdateAdminUserRiskRecord,
  UpdateAdminUserRoleRecord,
  UpdateAdminUserStatusRecord,
} from '../../../modules/admin/admin-users.repository'
import type { AuthEventInput } from '../../../modules/security/security.repository'
import { adminUserSearchRank } from '../../../modules/admin/admin-user-search'
import type { FakeAccountsRepository } from '../accounts/fake-accounts.repository'
import type { FakeBillingRepository } from '../billing/fake-billing.repository'
import type { FakeSecurityRepository } from '../security/fake-security.repository'
import { clone } from '../shared/clone'

const matchesBlockFilter = (user: User, block: AdminUserBlockFilter): boolean => {
  if (user.status !== 'blocked') {
    return false
  }
  const until = user.blockedUntil ? Date.parse(user.blockedUntil) : undefined
  switch (block) {
    case 'permanent':
      return until === undefined
    case 'temporary':
      return until !== undefined && until > Date.now()
    case 'expired':
      return until !== undefined && until <= Date.now()
    default:
      return until === undefined || until > Date.now()
  }
}

/**
 * Reads through the accounts and security doubles rather than keeping its own
 * copies, so a user registered in a test is immediately visible here and a
 * block written here is seen by the login path.
 */
export class FakeAdminUsersRepository implements AdminUsersRepository {
  constructor(
    private readonly accounts: FakeAccountsRepository,
    private readonly security: FakeSecurityRepository,
    private readonly billing: FakeBillingRepository,
  ) {}

  async blockUser(input: BlockAdminUserRecord): Promise<void> {
    this.writeUser(input.userId, (user) => ({
      ...user,
      blockedAt: input.now,
      blockedByUserId: input.blockedByUserId,
      blockedReason: input.reason,
      ...(input.blockedUntil ? { blockedUntil: input.blockedUntil } : { blockedUntil: undefined }),
      status: 'blocked',
      updatedAt: input.now,
    }))
    this.writeOwnedAccount(input.userId, (account) => ({
      ...account,
      riskReason: input.reason,
      status: 'blocked',
      updatedAt: input.now,
    }))
  }

  async unblockUser(input: UnblockAdminUserRecord): Promise<void> {
    this.writeUser(input.userId, (user) => ({
      ...user,
      blockedAt: undefined,
      blockedByUserId: undefined,
      blockedReason: undefined,
      blockedUntil: undefined,
      status: 'active',
      updatedAt: input.now,
    }))
    this.writeOwnedAccount(input.userId, (account) => ({
      ...account,
      ...(input.reason === undefined ? {} : { riskReason: input.reason }),
      status: 'active',
      updatedAt: input.now,
    }))
  }

  async releaseExpiredBlocks(nowIso: string): Promise<number> {
    const expired = this.accounts
      .snapshotUsers()
      .filter((user) =>
        user.status === 'blocked'
        && Boolean(user.blockedUntil)
        && Date.parse(user.blockedUntil as string) <= Date.parse(nowIso))

    for (const user of expired) {
      await this.unblockUser({ now: nowIso, userId: user.id })
    }
    return expired.length
  }

  async countAdmins(): Promise<number> {
    return this.accounts.snapshotUsers().filter((user) => user.role === 'admin' && !user.deletedAt).length
  }

  async findAccountIdByOwnerUserId(userId: string): Promise<string | undefined> {
    return this.accounts.snapshotAccounts().find((account) => account.ownerUserId === userId)?.id
  }

  async findUserSummary(userId: string): Promise<AdminUserSummary | undefined> {
    const user = this.accounts.snapshotUsers().find((item) => item.id === userId)
    return user ? this.toSummary(user) : undefined
  }

  async listAuthEvents(userId: string, limit: number): Promise<AdminUserAuthEvent[]> {
    return this.userAuthEvents(userId)
      .slice(0, limit)
      .map((event) => ({
        ...(event.city ? { city: event.city } : {}),
        ...(event.country ? { country: event.country } : {}),
        createdAt: event.timestamp,
        id: event.id,
        ...(event.ipAddress ? { ipAddress: event.ipAddress } : {}),
        kind: event.kind,
        ...(event.region ? { region: event.region } : {}),
        ...(event.userAgent ? { userAgent: event.userAgent } : {}),
      }))
  }

  async listIpUsage(userId: string, limit: number): Promise<AdminUserIpUsage[]> {
    const seen = new Map<string, AdminUserIpUsage>()
    const observations = [
      ...this.userSessions(userId).map((session) => ({
        city: session.city,
        country: session.country,
        ipAddress: session.ipAddress,
        region: session.region,
        seenAt: session.createdAt,
      })),
      ...this.userAuthEvents(userId).map((event) => ({
        city: event.city,
        country: event.country,
        ipAddress: event.ipAddress,
        region: event.region,
        seenAt: event.timestamp,
      })),
    ].filter((observation) => Boolean(observation.ipAddress))

    for (const observation of observations) {
      const ipAddress = observation.ipAddress as string
      const existing = seen.get(ipAddress)
      if (!existing) {
        seen.set(ipAddress, {
          ...(observation.city ? { city: observation.city } : {}),
          ...(observation.country ? { country: observation.country } : {}),
          eventCount: 1,
          firstSeenAt: observation.seenAt,
          ipAddress,
          lastSeenAt: observation.seenAt,
          ...(observation.region ? { region: observation.region } : {}),
        })
        continue
      }
      existing.eventCount += 1
      if (Date.parse(observation.seenAt) < Date.parse(existing.firstSeenAt)) {
        existing.firstSeenAt = observation.seenAt
      }
      if (Date.parse(observation.seenAt) > Date.parse(existing.lastSeenAt)) {
        existing.lastSeenAt = observation.seenAt
      }
    }

    return [...seen.values()]
      .sort((left, right) => Date.parse(right.lastSeenAt) - Date.parse(left.lastSeenAt))
      .slice(0, limit)
  }

  async listSessions(userId: string, limit: number): Promise<AdminUserSession[]> {
    return this.userSessions(userId)
      .slice(0, limit)
      .map((session) => ({
        ...(session.city ? { city: session.city } : {}),
        ...(session.country ? { country: session.country } : {}),
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        id: session.id,
        ...(session.ipAddress ? { ipAddress: session.ipAddress } : {}),
        ...(session.region ? { region: session.region } : {}),
        ...(session.revokedAt ? { revokedAt: session.revokedAt } : {}),
        ...(session.userAgent ? { userAgent: session.userAgent } : {}),
      }))
  }

  async listUsers(query: AdminUserListQuery): Promise<AdminUserListResult> {
    const matched = this.accounts
      .snapshotUsers()
      .filter((user) => !user.deletedAt)
      .filter((user) => (query.search ? adminUserSearchRank(user, query.search) < 3 : true))
      .filter(user => !query.aiProcess || (user.role === 'admin' || user.aiProcessVisible === true) === (query.aiProcess === 'allowed'))
      .filter((user) => (query.role ? user.role === query.role : true))
      .filter((user) => (query.status ? user.status === query.status : true))
      .filter((user) => (query.riskStatus ? user.riskStatus === query.riskStatus : true))
      .filter((user) => (query.block ? matchesBlockFilter(user, query.block) : true))
      .map((user) => this.toSummary(user))

    const sorted = [...matched].sort((left, right) => {
      if (query.search) {
        const relevance = adminUserSearchRank(left, query.search) - adminUserSearchRank(right, query.search)
        if (relevance) return relevance
      }
      const ascending = ['created_asc', 'credit_asc', 'block_expiry_asc'].includes(query.sort)
      const idOrder = left.id < right.id ? -1 : left.id > right.id ? 1 : 0
      const tie = ascending ? idOrder : -idOrder
      switch (query.sort) {
        case 'created_asc':
          return Date.parse(left.createdAt) - Date.parse(right.createdAt) || tie
        case 'last_login_desc':
          return Date.parse(right.lastLoginAt ?? '1970-01-01T00:00:00.000Z') -
            Date.parse(left.lastLoginAt ?? '1970-01-01T00:00:00.000Z') || tie
        case 'credit_asc':
          return left.accountCreditBalance - right.accountCreditBalance || tie
        case 'credit_desc':
          return right.accountCreditBalance - left.accountCreditBalance || tie
        case 'blocked_desc':
          return Date.parse(right.blockedAt ?? '1970-01-01T00:00:00.000Z')
            - Date.parse(left.blockedAt ?? '1970-01-01T00:00:00.000Z') || tie
        case 'block_expiry_asc':
          return Date.parse(left.blockedUntil ?? '9999-12-31T00:00:00.000Z')
            - Date.parse(right.blockedUntil ?? '9999-12-31T00:00:00.000Z') || tie
        default:
          return Date.parse(right.createdAt) - Date.parse(left.createdAt) || tie
      }
    })

    return {
      items: sorted.slice(query.offset, query.offset + query.limit),
      totalCount: sorted.length,
    }
  }

  async revokeUserSessions(userId: string, revokedAtIso: string): Promise<number> {
    return this.accounts.revokeSessionsForUser(userId, revokedAtIso)
  }

  async updateUserRisk(input: UpdateAdminUserRiskRecord): Promise<void> {
    this.writeUser(input.userId, (user) => ({
      ...user,
      riskStatus: input.riskStatus,
      updatedAt: input.updatedAt,
    }))
    this.writeOwnedAccount(input.userId, (account) => ({
      ...account,
      ...(input.reason === undefined ? {} : { riskReason: input.reason }),
      riskStatus: input.riskStatus,
      updatedAt: input.updatedAt,
    }))
  }

  async updateUserAiProcessVisibility(input: { userId: string; visible: boolean; updatedAt: string }): Promise<void> {
    this.writeUser(input.userId, (user) => {
      const { aiProcessVisible: _previous, ...rest } = user
      return { ...rest, ...(input.visible ? { aiProcessVisible: true } : {}), updatedAt: input.updatedAt }
    })
  }

  async updateUserRole(input: UpdateAdminUserRoleRecord): Promise<void> {
    this.writeUser(input.userId, (user) => ({ ...user, role: input.role, updatedAt: input.updatedAt }))
  }

  async updateUserStatus(input: UpdateAdminUserStatusRecord): Promise<void> {
    this.writeUser(input.userId, (user) => ({
      ...user,
      ...(input.status === 'blocked'
        ? {
          blockedAt: input.updatedAt,
          blockedReason: input.reason,
          blockedUntil: undefined,
        }
        : { blockedAt: undefined, blockedByUserId: undefined, blockedReason: undefined, blockedUntil: undefined }),
      status: input.status,
      updatedAt: input.updatedAt,
    }))
    this.writeOwnedAccount(input.userId, (account) => ({
      ...account,
      ...(input.reason === undefined ? {} : { riskReason: input.reason }),
      status: input.status,
      updatedAt: input.updatedAt,
    }))
  }

  private toSummary(user: User): AdminUserSummary {
    const account = this.accounts.snapshotAccounts().find((item) => item.ownerUserId === user.id)
    const sessions = this.userSessions(user.id)
    const latest = sessions[0]
    const now = Date.now()

    return {
      accountCreditBalance: account ? this.billing.readBalance(account.id) : 0,
      ...(account ? { accountId: account.id } : {}),
      accountRiskStatus: account?.riskStatus ?? 'normal',
      accountStatus: account?.status ?? 'active',
      aiProcessVisible: user.aiProcessVisible === true,
      ...(user.avatarUpdatedAt ? { avatarUpdatedAt: user.avatarUpdatedAt } : {}),
      ...(user.blockedAt ? { blockedAt: user.blockedAt } : {}),
      ...(user.blockedByUserId ? { blockedByUserId: user.blockedByUserId } : {}),
      ...(user.blockedReason ? { blockedReason: user.blockedReason } : {}),
      ...(user.blockedUntil ? { blockedUntil: user.blockedUntil } : {}),
      createdAt: user.createdAt,
      ...(user.displayName ? { displayName: user.displayName } : {}),
      email: user.email,
      phone: user.phone,
      id: user.id,
      ...(latest ? { lastLoginAt: latest.createdAt } : {}),
      ...(latest?.country ? { lastLoginCountry: latest.country } : {}),
      ...(latest?.ipAddress ? { lastLoginIpAddress: latest.ipAddress } : {}),
      ...(user.preferredLocale ? { preferredLocale: user.preferredLocale } : {}),
      ...(user.registeredCity ? { registeredCity: user.registeredCity } : {}),
      ...(user.registeredCountry ? { registeredCountry: user.registeredCountry } : {}),
      ...(user.registeredIpAddress ? { registeredIpAddress: user.registeredIpAddress } : {}),
      ...(user.registeredRegion ? { registeredRegion: user.registeredRegion } : {}),
      riskStatus: user.riskStatus,
      role: user.role,
      sessionCount: sessions.filter(
        (session) => !session.revokedAt && Date.parse(session.expiresAt) > now,
      ).length,
      status: user.status,
      updatedAt: user.updatedAt,
      ...(user.username ? { username: user.username } : {}),
    }
  }

  private userAuthEvents(userId: string): AuthEventInput[] {
    return this.security.authEvents
      .filter((event) => event.userId === userId)
      .sort((left, right) => Date.parse(right.timestamp) - Date.parse(left.timestamp))
      .map((event) => clone(event))
  }

  private userSessions(userId: string) {
    return this.accounts
      .snapshotSessions()
      .filter((session) => session.userId === userId)
      .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
  }

  private writeUser(userId: string, update: (user: User) => User): void {
    const user = this.accounts.snapshotUsers().find((item) => item.id === userId)
    if (user) {
      this.accounts.writeUser(update(user))
    }
  }

  private writeOwnedAccount(userId: string, update: (account: Account) => Account): void {
    const account = this.accounts.snapshotAccounts().find((item) => item.ownerUserId === userId)
    if (account) {
      this.accounts.writeAccount(update(account))
    }
  }
}
