import type { MembershipAccess, QuotaKind } from '@mina/contracts/modules/growth'

/** Where a consumed unit came from, so a refund returns it to the same place. */
export type QuotaCharge =
  | { bucket: 'window'; windowStartedAt: string }
  | { bucket: 'grant'; grantId: string }

/** The counted-per-task kinds; tokens are charged by what a call actually used instead. */
export type TaskQuotaKind = Exclude<QuotaKind, 'token'>

export interface ResolvedTierLimits {
  tierId: string
  name: string
  description?: string
  isDefault: boolean
  windowHours: number
  imageLimit: number | null
  videoLimit: number | null
  tokenLimit: number | null
  expiresAt?: string
}

export interface QuotaUsageSnapshot {
  access: MembershipAccess
  /** Absent only when a membership is required and the account has none. */
  limits?: ResolvedTierLimits
  window?: { startedAt: string; endsAt: string; imagesUsed: number; videosUsed: number; tokensUsed: number }
  bonus: { image: number; video: number; token: number; nextExpiresAt?: string }
}

export interface QuotaRepository {
  /** Use the existing task transaction so the task key also owns its quota unit. */
  forTransaction?(tx: import('../../db/client').MinaDbTransaction): QuotaRepository
  refundOnce?(accountId: string, kind: TaskQuotaKind, taskId: string): Promise<void>
  /** Makes sure a default tier exists, so every account always resolves to one. */
  ensureDefaultTier(): Promise<void>
  /** Counts `amount` against the window; undefined when it does not fit. */
  consumeWindow(accountId: string, kind: TaskQuotaKind, amount: number): Promise<QuotaCharge | undefined>
  /** Takes `amount` from the soonest-expiring reward grant that can cover it. */
  consumeGrant(accountId: string, kind: TaskQuotaKind, amount: number): Promise<QuotaCharge | undefined>
  /** Whether a model call may start: the window has tokens left, or a live reward does. */
  hasTokens(accountId: string): Promise<boolean>
  /**
   * Charges what a finished call used: the window up to its limit, then rewards soonest-expiring
   * first. What is still left overruns the window, so the next call is refused until it resets.
   */
  spendTokens(accountId: string, amount: number): Promise<void>
  refund(accountId: string, kind: TaskQuotaKind, amount: number, charge: QuotaCharge): Promise<void>
  /** When the open window closes, for the "back at" hint on an exhausted quota. */
  windowEndsAt(accountId: string): Promise<string | undefined>
  snapshot(accountId: string): Promise<QuotaUsageSnapshot>
  /** An unexpired membership of the account's own (trial, bought or assigned). */
  hasMembership(accountId: string): Promise<boolean>
}
