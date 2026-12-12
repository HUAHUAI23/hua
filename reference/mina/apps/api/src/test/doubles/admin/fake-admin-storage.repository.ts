import type { AdminStorageRepository } from '../../../modules/admin/admin-storage.repository'
import type { FakeAccountsRepository } from '../accounts/fake-accounts.repository'

/**
 * The account's ceiling, written through the accounts double so a quota set
 * here is the one the upload guard reads back.
 */
export class FakeAdminStorageRepository implements AdminStorageRepository {
  constructor(private readonly accounts: FakeAccountsRepository) {}

  async findAccountQuotaOverride(accountId: string): Promise<number | null | undefined> {
    const account = this.accounts.snapshotAccounts().find((item) => item.id === accountId)
    if (!account) {
      return undefined
    }
    return account.storageQuotaBytes ?? null
  }

  async updateAccountStorageQuota(
    accountId: string,
    quotaBytes: number | null,
    updatedAtIso: string,
  ): Promise<void> {
    const account = this.accounts.snapshotAccounts().find((item) => item.id === accountId)
    if (!account) {
      return
    }
    const { storageQuotaBytes: _cleared, ...rest } = account
    this.accounts.writeAccount({
      ...rest,
      ...(quotaBytes === null ? {} : { storageQuotaBytes: quotaBytes }),
      updatedAt: updatedAtIso,
    })
  }
}
