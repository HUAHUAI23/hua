import type { AccountStorageOverview } from '@mina/contracts/modules/accounts'
import type {
  AdjustAdminUserCreditsInput,
  BlockAdminUserInput,
  UnblockAdminUserInput,
  AdminCreditAdjustmentResponse,
  AdminStorageObjectAction,
  AdminStorageObjectListQuery,
  AdminStorageObjectListResponse,
  AdminUserBillingOverview,
  AdminUserDetail,
  AdminUserListQuery,
  AdminUserListResponse,
  AdminUserStorageOverview,
  AdminUserSummary,
  UpdateAdminUserRiskInput,
  UpdateAdminUserAiProcessInput,
  UpdateAdminUserRoleInput,
  UpdateAdminUserStatusInput,
  UpdateAdminUserStorageQuotaInput,
} from '@mina/contracts/modules/admin'
import type {
  StartStorageCleanupInput,
  StorageCleanupPreview,
  StorageCleanupRun,
  StorageCleanupRunListQuery,
  StorageMutationResult,
  StorageOrphanScanInput,
  StorageOrphanScanResult,
  StorageRetentionPolicyView,
  UpdateStorageRetentionPolicyInput,
  UpdateRuntimeRetentionPolicyInput,
} from '@mina/contracts/modules/storage'
import type {
  BillingTransactionDetail,
  BillingTransactionListResponse,
  BillingTransactionsQuery,
  BillingTrendRange,
  BillingTrendResponse,
} from '@mina/contracts/modules/billing'

import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin, assertNotImpersonated } from '../accounts/authorization'
import type { BillingService } from '../billing/billing.service'
import type { SecurityService } from '../security/security.service'
import type { StorageLifecycleService } from '../storage/storage-lifecycle.service'
import type { AdminStorageRepository } from './admin-storage.repository'
import type { AdminUsersRepository } from './admin-users.repository'

/**
 * The storage half of the console. It reads the quota through the same
 * overview the upload guard uses, so an adjusted ceiling is visibly the one
 * being enforced rather than a second number that only the console believes.
 */
export interface AdminStorageDeps {
  defaultQuotaBytes: number
  /** Everything except the quota: usage, the object list, the recycle bin. */
  lifecycle: StorageLifecycleService
  readOverview(accountId: string): Promise<AccountStorageOverview>
  /** What the account's quota would be without its own ceiling: its tier's, or the platform's. */
  readQuotaWithoutOverride?(accountId: string): Promise<number>
  repository: AdminStorageRepository
}

const MS_PER_HOUR = 60 * 60 * 1000
const SESSION_HISTORY_LIMIT = 25
const AUTH_EVENT_LIMIT = 50
const IP_USAGE_LIMIT = 25

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const userNotFound = (): HttpError =>
  new HttpError(404, 'ADMIN_USER_NOT_FOUND', {
    fallbackMessage: 'User not found.',
    messageKey: 'api_error_admin_user_not_found',
  })

/**
 * An administrator moderating their own account is how a deployment loses its
 * last administrator. Every state-changing call refuses to target the caller,
 * so a second admin always has to do it.
 */
const selfModificationForbidden = (): HttpError =>
  new HttpError(409, 'ADMIN_SELF_MODIFICATION_FORBIDDEN', {
    fallbackMessage: 'Administrators cannot moderate their own account.',
    messageKey: 'api_error_admin_self_modification_forbidden',
  })

const lastAdminProtected = (): HttpError =>
  new HttpError(409, 'ADMIN_LAST_ADMIN_PROTECTED', {
    fallbackMessage: 'The last administrator cannot be demoted.',
    messageKey: 'api_error_admin_last_admin_protected',
  })

const accountMissing = (): HttpError =>
  new HttpError(409, 'ADMIN_USER_ACCOUNT_MISSING', {
    fallbackMessage: 'This user has no billable account.',
    messageKey: 'api_error_admin_user_account_missing',
  })

export class AdminUsersService {
  constructor(
    private readonly repository: AdminUsersRepository,
    private readonly billingService: BillingService,
    private readonly storage: AdminStorageDeps,
    private readonly securityService?: SecurityService,
  ) {}

  async listUsers(actor: AuthActor, query: AdminUserListQuery): Promise<AdminUserListResponse> {
    assertAdmin(actor)
    const { items, totalCount } = await this.repository.listUsers(query)
    return { items, limit: query.limit, offset: query.offset, totalCount }
  }

  async getUserDetail(actor: AuthActor, userId: string): Promise<AdminUserDetail> {
    assertAdmin(actor)
    const user = await this.requireUser(userId)
    const [authEvents, ipUsage, sessions] = await Promise.all([
      this.repository.listAuthEvents(userId, AUTH_EVENT_LIMIT),
      this.repository.listIpUsage(userId, IP_USAGE_LIMIT),
      this.repository.listSessions(userId, SESSION_HISTORY_LIMIT),
    ])
    return { authEvents, ipUsage, sessions, user }
  }

  /**
   * Blocking or restricting a user has to end their live sessions too, or the
   * account keeps working from every browser it is already signed in on until
   * the token expires a week later.
   */
  async updateStatus(
    actor: AuthActor,
    userId: string,
    input: UpdateAdminUserStatusInput,
  ): Promise<AdminUserSummary> {
    assertAdmin(actor)
    this.assertNotSelf(actor, userId)
    await this.requireUser(userId)

    await this.repository.updateUserStatus({
      ...(input.reason ? { reason: input.reason } : {}),
      status: input.status,
      updatedAt: nowIso(),
      userId,
    })
    if (input.status !== 'active') {
      await this.repository.revokeUserSessions(userId, nowIso())
    }
    await this.recordModeration(actor, userId, 'status', {
      reason: input.reason,
      status: input.status,
    })
    return this.requireUser(userId)
  }

  /**
   * The blacklist entry. A duration is turned into a deadline here rather than
   * in the browser, so a wrong client clock cannot shorten or extend a ban, and
   * live sessions end with it — a blocked account that keeps working in the tab
   * it is already signed in on is not blocked.
   */
  async blockUser(
    actor: AuthActor,
    userId: string,
    input: BlockAdminUserInput,
    at = new Date(),
  ): Promise<AdminUserSummary> {
    assertAdmin(actor)
    this.assertNotSelf(actor, userId)
    await this.requireUser(userId)

    const blockedUntil = input.durationHours === null
      ? undefined
      : new Date(at.getTime() + input.durationHours * MS_PER_HOUR).toISOString()

    await this.repository.blockUser({
      blockedByUserId: actor.userId,
      ...(blockedUntil ? { blockedUntil } : {}),
      now: at.toISOString(),
      reason: input.reason,
      userId,
    })
    await this.repository.revokeUserSessions(userId, at.toISOString())
    await this.recordModeration(actor, userId, 'block', {
      blockedUntil: blockedUntil ?? null,
      durationHours: input.durationHours,
      reason: input.reason,
    })
    return this.requireUser(userId)
  }

  async unblockUser(
    actor: AuthActor,
    userId: string,
    input: UnblockAdminUserInput,
    at = new Date(),
  ): Promise<AdminUserSummary> {
    assertAdmin(actor)
    this.assertNotSelf(actor, userId)
    await this.requireUser(userId)

    await this.repository.unblockUser({
      now: at.toISOString(),
      ...(input.reason ? { reason: input.reason } : {}),
      userId,
    })
    await this.recordModeration(actor, userId, 'unblock', { reason: input.reason })
    return this.requireUser(userId)
  }

  /** Called by the background scheduler; see `releaseExpiredBlocks`. */
  async releaseExpiredBlocks(at = new Date()): Promise<number> {
    return this.repository.releaseExpiredBlocks(at.toISOString())
  }

  async updateRisk(
    actor: AuthActor,
    userId: string,
    input: UpdateAdminUserRiskInput,
  ): Promise<AdminUserSummary> {
    assertAdmin(actor)
    this.assertNotSelf(actor, userId)
    await this.requireUser(userId)

    await this.repository.updateUserRisk({
      ...(input.reason ? { reason: input.reason } : {}),
      riskStatus: input.riskStatus,
      updatedAt: nowIso(),
      userId,
    })
    if (input.riskStatus === 'blocked') {
      await this.repository.revokeUserSessions(userId, nowIso())
    }
    await this.recordModeration(actor, userId, 'risk', {
      reason: input.reason,
      riskStatus: input.riskStatus,
    })
    return this.requireUser(userId)
  }

  async updateRole(
    actor: AuthActor,
    userId: string,
    input: UpdateAdminUserRoleInput,
  ): Promise<AdminUserSummary> {
    assertAdmin(actor)
    this.assertNotSelf(actor, userId)
    const user = await this.requireUser(userId)

    if (user.role === 'admin' && input.role !== 'admin' && (await this.repository.countAdmins()) <= 1) {
      throw lastAdminProtected()
    }
    if (user.role === input.role) {
      return user
    }

    await this.repository.updateUserRole({ role: input.role, updatedAt: nowIso(), userId })
    // The role is read from the user row on every request, but an open session
    // carries the old privileges into any cached actor; ending them makes the
    // change take effect on the next sign-in rather than eventually.
    await this.repository.revokeUserSessions(userId, nowIso())
    await this.recordModeration(actor, userId, 'role', { role: input.role })
    return this.requireUser(userId)
  }

  /**
   * Lets one user read AI work details (prompts, models, module routing, call traces) the way
   * administrators do. The flag is read from the user row on every request, so open sessions
   * follow it at once; nothing needs to be signed out.
   */
  async updateAiProcessVisibility(
    actor: AuthActor,
    userId: string,
    input: UpdateAdminUserAiProcessInput,
  ): Promise<AdminUserSummary> {
    assertAdmin(actor)
    const user = await this.requireUser(userId)
    if (user.aiProcessVisible === input.visible) return user
    await this.repository.updateUserAiProcessVisibility({ userId, visible: input.visible, updatedAt: nowIso() })
    await this.recordModeration(actor, userId, 'ai_process_visibility', { visible: input.visible })
    return this.requireUser(userId)
  }

  /**
   * Moves credit on the user's own account. Positive tops up, negative deducts;
   * the ledger records it as an `admin_adjustment` so the user sees the same
   * entry on their billing page that the administrator made here.
   */
  async adjustCredits(
    actor: AuthActor,
    userId: string,
    input: AdjustAdminUserCreditsInput,
  ): Promise<AdminCreditAdjustmentResponse> {
    assertAdmin(actor)
    await this.requireUser(userId)

    const transaction = await this.billingService.adjustCredits({
      accountId: await this.requireAccountId(userId),
      amount: input.amount,
      description: input.reason,
      idempotencyKey: createId('admin_adjust'),
      metadata: {
        actorUserId: actor.userId,
        reason: input.reason,
        targetUserId: userId,
      },
    })
    await this.recordModeration(actor, userId, 'credit_adjustment', {
      amount: input.amount,
      reason: input.reason,
      transactionId: transaction.id,
    })

    return { creditBalance: transaction.balanceAfter, item: await this.requireUser(userId) }
  }

  /**
   * The same billing page the user sees on their own account, opened by an
   * administrator against someone else's. Every read goes through the account
   * the user owns, so a support question is answered from the same ledger the
   * user is looking at rather than from a second, admin-only view of it.
   */
  async getUserBillingOverview(actor: AuthActor, userId: string): Promise<AdminUserBillingOverview> {
    assertAdmin(actor)
    const user = await this.requireUser(userId)
    return {
      overview: await this.billingService.getOverview(await this.requireAccountId(userId)),
      user,
    }
  }

  async getUserBillingTrend(
    actor: AuthActor,
    userId: string,
    range: BillingTrendRange,
  ): Promise<BillingTrendResponse> {
    assertAdmin(actor)
    await this.requireUser(userId)
    return this.billingService.getTrend(await this.requireAccountId(userId), range)
  }

  async listUserBillingTransactions(
    actor: AuthActor,
    userId: string,
    query: BillingTransactionsQuery,
  ): Promise<BillingTransactionListResponse> {
    assertAdmin(actor)
    await this.requireUser(userId)
    return this.billingService.listTransactions({
      accountId: await this.requireAccountId(userId),
      ...(query.billingMetric ? { billingMetric: query.billingMetric } : {}),
      ...(query.createdFrom ? { createdFrom: query.createdFrom } : {}),
      ...(query.createdTo ? { createdTo: query.createdTo } : {}),
      ...(query.cursor ? { cursor: query.cursor } : {}),
      limit: query.limit,
      ...(query.model ? { model: query.model } : {}),
      ...(query.provider ? { provider: query.provider } : {}),
      ...(query.sourceType ? { sourceType: query.sourceType } : {}),
      ...(query.taskKind ? { taskKind: query.taskKind } : {}),
      ...(query.type ? { type: query.type } : {}),
    })
  }

  async getUserBillingTransactionDetail(
    actor: AuthActor,
    userId: string,
    transactionId: string,
  ): Promise<BillingTransactionDetail> {
    assertAdmin(actor)
    await this.requireUser(userId)
    return this.billingService.getTransactionDetail(await this.requireAccountId(userId), transactionId)
  }

  /**
   * What the account is holding, next to the ceiling it is held to. The
   * breakdown is what makes the number actionable: an account at 98% because
   * of task outputs is a different conversation from one at 98% because of
   * uploads it could clear itself.
   */
  async getUserStorageOverview(actor: AuthActor, userId: string): Promise<AdminUserStorageOverview> {
    assertAdmin(actor)
    const user = await this.requireUser(userId)
    const accountId = await this.requireAccountId(userId)
    const [usage, withoutOverride] = await Promise.all([
      this.storage.lifecycle.getUsage(accountId),
      this.storage.readQuotaWithoutOverride?.(accountId),
    ])

    return {
      ...usage,
      accountId,
      defaultQuotaBytes: withoutOverride ?? this.storage.defaultQuotaBytes,
      // What the bin is holding, both halves of it: bytes an owner can still
      // recover and bytes nobody can, which the cleanup sweep has yet to reach.
      deletedBytes: usage.trashBytes + usage.pendingPurgeBytes,
      user,
    }
  }

  async listUserStorageObjects(
    actor: AuthActor,
    userId: string,
    query: AdminStorageObjectListQuery,
  ): Promise<AdminStorageObjectListResponse> {
    assertAdmin(actor)
    await this.requireUser(userId)
    return this.storage.lifecycle.listObjects(await this.requireAccountId(userId), query)
  }

  async createStorageObjectReadUrl(actor: AuthActor, userId: string, objectId: string): Promise<string> {
    assertAdmin(actor)
    await this.requireUser(userId)
    return this.storage.lifecycle.createObjectReadUrl(await this.requireAccountId(userId), objectId)
  }

  /**
   * An operator acting on someone else's files. Deleting puts them in that
   * account's own recycle bin under the same grace window the owner would get,
   * so a support action taken in error is recoverable by the person it was
   * taken for; only an explicit purge is final.
   */
  async deleteUserStorageObjects(
    actor: AuthActor,
    userId: string,
    input: AdminStorageObjectAction,
  ): Promise<StorageMutationResult> {
    return this.moderateStorage(actor, userId, 'storage_delete', input, (accountId) =>
      this.storage.lifecycle.trash({ accountId, actorUserId: actor.userId, ids: input.ids, origin: 'admin' }))
  }

  async restoreUserStorageObjects(
    actor: AuthActor,
    userId: string,
    input: AdminStorageObjectAction,
  ): Promise<StorageMutationResult> {
    return this.moderateStorage(actor, userId, 'storage_restore', input, (accountId) =>
      this.storage.lifecycle.restore({ accountId, actorUserId: actor.userId, ids: input.ids, ignoreQuota: true }))
  }

  /** Ends the grace window now, which hands the objects to the cleanup queue. */
  async expireUserStorageObjects(
    actor: AuthActor,
    userId: string,
    input: AdminStorageObjectAction,
  ): Promise<StorageMutationResult> {
    assertNotImpersonated(actor)
    return this.moderateStorage(actor, userId, 'storage_expire', input, (accountId) =>
      this.storage.lifecycle.expire({ accountId, actorUserId: actor.userId, ids: input.ids }))
  }

  private async moderateStorage(
    actor: AuthActor,
    userId: string,
    action: string,
    input: AdminStorageObjectAction,
    run: (accountId: string) => Promise<StorageMutationResult>,
  ): Promise<StorageMutationResult> {
    assertAdmin(actor)
    await this.requireUser(userId)
    const result = await run(await this.requireAccountId(userId))
    await this.recordModeration(actor, userId, action, {
      affectedCount: result.affectedCount,
      byteSize: result.byteSize,
      requestedCount: input.ids.length,
      reason: input.reason,
    })
    return result
  }

  async getStoragePolicy(actor: AuthActor): Promise<StorageRetentionPolicyView> {
    assertAdmin(actor)
    return this.storage.lifecycle.resolvePolicy()
  }

  async getRuntimeRetention(actor: AuthActor) {
    assertAdmin(actor)
    return this.storage.lifecycle.getRuntimeRetention()
  }

  async updateRuntimeRetention(actor: AuthActor, input: UpdateRuntimeRetentionPolicyInput) {
    assertAdmin(actor)
    const view = await this.storage.lifecycle.updateRuntimeRetention(actor.userId, input)
    await this.recordModeration(actor, actor.userId, 'storage_policy', { runtimeRetention: view })
    return view
  }

  async previewRuntimeRetention(actor: AuthActor) {
    assertAdmin(actor)
    return this.storage.lifecycle.previewRuntimeRetention()
  }

  async listRuntimeRetentionRuns(actor: AuthActor) {
    assertAdmin(actor)
    return this.storage.lifecycle.listRuntimeRetentionRuns()
  }

  /**
   * Editing the policy changes what the platform does next, not what it already
   * promised: every object in a recycle bin carries the deadline it was given
   * when it was deleted, so a shorter grace period cannot retract one.
   */
  async updateStoragePolicy(
    actor: AuthActor,
    input: UpdateStorageRetentionPolicyInput,
  ): Promise<StorageRetentionPolicyView> {
    assertAdmin(actor)
    const view = await this.storage.lifecycle.updatePolicy(actor.userId, input)
    await this.recordModeration(actor, actor.userId, 'storage_policy', { ...view.policy, revision: view.revision })
    return view
  }

  async previewStorageCleanup(actor: AuthActor, userId?: string): Promise<StorageCleanupPreview> {
    assertAdmin(actor)
    if (!userId) {
      return this.storage.lifecycle.previewCleanup()
    }
    await this.requireUser(userId)
    return this.storage.lifecycle.previewCleanup(await this.requireAccountId(userId))
  }

  async listStorageCleanupRuns(actor: AuthActor, query: StorageCleanupRunListQuery) {
    assertAdmin(actor)
    return this.storage.lifecycle.listCleanupRuns(query)
  }

  /**
   * The manual sweep. It reclaims only what the retention policy already
   * considers reclaimable, so pressing the button early cannot shorten anyone's
   * grace window — it only stops the platform waiting for the next tick.
   */
  async startStorageCleanup(actor: AuthActor, input: StartStorageCleanupInput): Promise<StorageCleanupRun> {
    assertAdmin(actor)
    assertNotImpersonated(actor)
    const accountId = input.userId ? await this.resolveAccountForCleanup(input.userId) : undefined
    const run = await this.storage.lifecycle.runCleanup({
      ...(accountId ? { accountId } : {}),
      ...(input.limit === undefined ? {} : { limit: input.limit }),
      ...(input.reason ? { reason: input.reason } : {}),
      requestedByUserId: actor.userId,
      scope: accountId ? 'account' : 'platform',
      trigger: 'manual',
    })
    await this.recordModeration(actor, input.userId ?? actor.userId, 'storage_cleanup', {
      byteSize: run.byteSize,
      objectCount: run.objectCount,
      reason: input.reason,
      runId: run.id,
      scope: run.scope,
      status: run.status,
    })
    return run
  }

  /**
   * Bytes in the bucket that no row points at. The scan reports before it
   * deletes, because this is the one place where the database cannot say what
   * a key was, so a wrong deletion here leaves nothing to appeal to.
   */
  async scanUserStorageOrphans(
    actor: AuthActor,
    userId: string,
    input: StorageOrphanScanInput,
  ): Promise<StorageOrphanScanResult> {
    assertAdmin(actor)
    if (input.deleteOrphans) {
      assertNotImpersonated(actor)
    }
    await this.requireUser(userId)
    const result = await this.storage.lifecycle.scanOrphans(await this.requireAccountId(userId), input)
    if (input.deleteOrphans) {
      await this.recordModeration(actor, userId, 'storage_orphan_cleanup', {
        byteSize: result.byteSize,
        orphanCount: result.orphanCount,
      })
    }
    return result
  }

  private async resolveAccountForCleanup(userId: string): Promise<string> {
    await this.requireUser(userId)
    return this.requireAccountId(userId)
  }

  /**
   * Raises or lowers the account's ceiling; `quotaBytes: null` puts it back on
   * the platform default. Lowering below current usage is allowed on purpose —
   * it stops new uploads without deleting anything the user already has, which
   * is the containment an operator actually wants.
   */
  async updateUserStorageQuota(
    actor: AuthActor,
    userId: string,
    input: UpdateAdminUserStorageQuotaInput,
  ): Promise<AdminUserStorageOverview> {
    assertAdmin(actor)
    await this.requireUser(userId)
    const accountId = await this.requireAccountId(userId)

    await this.storage.repository.updateAccountStorageQuota(accountId, input.quotaBytes, nowIso())
    await this.recordModeration(actor, userId, 'storage_quota', {
      quotaBytes: input.quotaBytes,
      reason: input.reason,
    })
    return this.getUserStorageOverview(actor, userId)
  }

  private async requireAccountId(userId: string): Promise<string> {
    const accountId = await this.repository.findAccountIdByOwnerUserId(userId)
    if (!accountId) {
      throw accountMissing()
    }
    return accountId
  }

  private assertNotSelf(actor: AuthActor, userId: string): void {
    if (actor.userId === userId) {
      throw selfModificationForbidden()
    }
  }

  private async requireUser(userId: string): Promise<AdminUserSummary> {
    const user = await this.repository.findUserSummary(userId)
    if (!user) {
      throw userNotFound()
    }
    return user
  }

  /**
   * Moderation is written to the auth event log so the account's own history
   * carries the reason it was blocked, next to the logins it was blocked for.
   */
  private async recordModeration(
    actor: AuthActor,
    userId: string,
    action: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.securityService?.recordAuthEvent({
      kind: 'admin_moderation',
      metadata: {
        ...metadata,
        actorUserId: actor.userId,
        adminAction: action,
      },
      userId,
    })
  }
}
