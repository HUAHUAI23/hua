import type {
  AdminUserAuthEvent,
  AdminUserIpUsage,
  AdminUserListQuery,
  AdminUserSession,
  AdminUserSummary,
} from '@mina/contracts/modules/admin'
import type { RiskStatus, UserRole, UserStatus } from '@mina/contracts/modules/accounts'

export interface AdminUserListResult {
  items: AdminUserSummary[]
  totalCount: number
}

export interface AdminUserModerationInput {
  reason?: string
  updatedAt: string
  userId: string
}

export interface UpdateAdminUserStatusRecord extends AdminUserModerationInput {
  status: UserStatus
}

export interface UpdateAdminUserRiskRecord extends AdminUserModerationInput {
  riskStatus: RiskStatus
}

export interface UpdateAdminUserRoleRecord {
  role: UserRole
  updatedAt: string
  userId: string
}

/** Adding a user to the blacklist. No `blockedUntil` means a permanent ban. */
export interface BlockAdminUserRecord {
  blockedByUserId: string
  blockedUntil?: string | undefined
  now: string
  reason: string
  userId: string
}

export interface UnblockAdminUserRecord {
  now: string
  reason?: string | undefined
  userId: string
}

export interface AdminUsersRepository {
  /** Blocks the user and the account they own, in one transaction. */
  blockUser(input: BlockAdminUserRecord): Promise<void>
  countAdmins(): Promise<number>
  findAccountIdByOwnerUserId(userId: string): Promise<string | undefined>
  findUserSummary(userId: string): Promise<AdminUserSummary | undefined>
  listAuthEvents(userId: string, limit: number): Promise<AdminUserAuthEvent[]>
  listIpUsage(userId: string, limit: number): Promise<AdminUserIpUsage[]>
  listSessions(userId: string, limit: number): Promise<AdminUserSession[]>
  listUsers(query: AdminUserListQuery): Promise<AdminUserListResult>
  /**
   * Lifts every ban whose deadline has passed. The login gate already treats a
   * lapsed ban as lifted, so this only keeps the stored status honest for the
   * console, the operation guard and anyone who never signs in again.
   */
  releaseExpiredBlocks(nowIso: string): Promise<number>
  /** Revokes every live session so a block or demotion takes effect immediately. */
  revokeUserSessions(userId: string, revokedAtIso: string): Promise<number>
  unblockUser(input: UnblockAdminUserRecord): Promise<void>
  updateUserRisk(input: UpdateAdminUserRiskRecord): Promise<void>
  updateUserRole(input: UpdateAdminUserRoleRecord): Promise<void>
  updateUserAiProcessVisibility(input: { userId: string; visible: boolean; updatedAt: string }): Promise<void>
  updateUserStatus(input: UpdateAdminUserStatusRecord): Promise<void>
}
