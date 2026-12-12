/**
 * The account's storage ceiling. Everything else the console shows about
 * storage — usage, the object list, the recycle bin — is read through the
 * shared storage repository, so the owner's screen and the operator's screen
 * cannot disagree about what an account is holding.
 */
export interface AdminStorageRepository {
  /**
   * The account's own quota, or `null` when it is on the platform default.
   * `undefined` means there is no such account.
   */
  findAccountQuotaOverride(accountId: string): Promise<number | null | undefined>
  /** `null` clears the override and returns the account to the platform default. */
  updateAccountStorageQuota(accountId: string, quotaBytes: number | null, updatedAtIso: string): Promise<void>
}
